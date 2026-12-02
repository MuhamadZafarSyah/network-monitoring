import {
  putRequest,
  getRequestsByTab,
  clearTabRequests,
  clearAllRequests,
  pruneTabRequests,
  deleteTabsExcept
} from '../shared/db.js';
import { normalizeUrlForMatch } from '../shared/formatters.js';
import { getSettings } from './settings.js';

const CORRELATION_WINDOW_MS = 3500;
const RECENT_TTL_MS = 20000;

/** @type {Map<string, object>} */
const recentEntries = new Map();
/** @type {Map<string, string>} */
const webRequestIndex = new Map();
/** @type {Map<string, string>} */
const hookIndex = new Map();
/** @type {Map<string, string>} */
const cdpIndex = new Map();

/** @type {Map<number, number>} */
const pruneTimers = new Map();
/** @type {Set<chrome.runtime.Port>} */
const uiPorts = new Set();

/**
 * Register a connected UI port for real-time updates.
 * @param {chrome.runtime.Port} port
 */
export function registerUiPort(port) {
  uiPorts.add(port);
  port.onDisconnect.addListener(() => {
    uiPorts.delete(port);
  });
}

/**
 * Broadcast an event message to all open UI panels/tabs.
 * @param {object} payload
 */
export function broadcastToUi(payload) {
  for (const port of uiPorts) {
    try {
      port.postMessage(payload);
    } catch {
      uiPorts.delete(port);
    }
  }
}

/**
 * Sweep stale correlation entries from RAM (data stays in IndexedDB).
 */
function sweepRecentEntries() {
  const cutoff = Date.now() - RECENT_TTL_MS;
  for (const [id, entry] of recentEntries.entries()) {
    if ((entry.updatedAt || entry.startTime) < cutoff && entry.completed) {
      recentEntries.delete(id);
      if (entry.webRequestId) webRequestIndex.delete(entry.webRequestId);
      if (entry.hookId) hookIndex.delete(`${entry.tabId}:${entry.hookId}`);
      if (entry.cdpRequestId) cdpIndex.delete(`${entry.tabId}:${entry.cdpRequestId}`);
    }
  }
}

/**
 * Schedule debounced ring-buffer pruning per tab.
 * @param {number} tabId
 */
function schedulePrune(tabId) {
  if (pruneTimers.has(tabId)) return;
  const timer = setTimeout(async () => {
    pruneTimers.delete(tabId);
    const { maxRequestsPerTab } = getSettings();
    try {
      const deleted = await pruneTabRequests(tabId, maxRequestsPerTab);
      if (deleted > 0) {
        broadcastToUi({ type: 'TAB_PRUNED', tabId });
      }
    } catch (err) {
      console.warn('[NetPulse] Prune failed for tab', tabId, err);
    }
  }, 500);
  pruneTimers.set(tabId, timer);
}

/**
 * Persist an entry and broadcast to UI.
 * @param {object} entry
 * @param {boolean} isNew
 */
async function commitEntry(entry, isNew) {
  entry.updatedAt = Date.now();
  recentEntries.set(entry.id, entry);

  if (recentEntries.size > 400) {
    sweepRecentEntries();
  }

  broadcastToUi({
    type: isNew ? 'ENTRY_ADDED' : 'ENTRY_UPDATED',
    tabId: entry.tabId,
    entry
  });

  try {
    await putRequest(entry);
    if (isNew) {
      schedulePrune(entry.tabId);
    }
  } catch (err) {
    console.warn('[NetPulse] Failed to persist request:', err);
  }
}

/**
 * Find an unclaimed recent entry for correlation between webRequest and page-hook.
 * @param {number} tabId
 * @param {string} method
 * @param {string[]} candidateUrls
 * @param {number} startTime
 * @param {'hook'|'webRequest'} incomingSource
 * @returns {object|null}
 */
function findCorrelatedEntry(tabId, method, candidateUrls, startTime, incomingSource) {
  const upperMethod = (method || 'GET').toUpperCase();
  const normalizedCandidates = new Set(candidateUrls.filter(Boolean).map(normalizeUrlForMatch));
  let bestMatch = null;
  let bestDiff = Infinity;

  for (const entry of recentEntries.values()) {
    if (entry.tabId !== tabId) continue;
    if (entry.captureMode === 'cdp') continue;
    if ((entry.method || 'GET').toUpperCase() !== upperMethod) continue;

    if (incomingSource === 'hook' && entry.hookId) continue;
    if (incomingSource === 'webRequest' && entry.webRequestId) continue;

    const entryUrls = [
      normalizeUrlForMatch(entry.url),
      normalizeUrlForMatch(entry.initialUrl)
    ];
    const urlMatches = entryUrls.some((u) => normalizedCandidates.has(u));
    if (!urlMatches) continue;

    const diff = Math.abs((entry.startTime || 0) - startTime);
    if (diff <= CORRELATION_WINDOW_MS && diff < bestDiff) {
      bestDiff = diff;
      bestMatch = entry;
    }
  }

  return bestMatch;
}

/**
 * Create a normalized base entry object.
 * @param {object} base
 * @returns {object}
 */
function createBaseEntry(base) {
  return {
    id: base.id,
    tabId: base.tabId,
    frameId: base.frameId ?? 0,
    url: base.url,
    initialUrl: base.url,
    redirectChain: [],
    method: (base.method || 'GET').toUpperCase(),
    resourceType: base.resourceType || 'other',
    captureMode: base.captureMode || 'passive',
    sources: base.sources || [],
    initiator: base.initiator || '',
    startTime: base.startTime || Date.now(),
    endTime: null,
    durationMs: null,
    statusCode: null,
    statusText: '',
    mimeType: '',
    protocol: '',
    ip: '',
    fromCache: false,
    requestHeaders: [],
    responseHeaders: [],
    requestBody: null,
    requestBodyTruncated: false,
    requestBodyKind: null,
    requestFormData: null,
    responseBody: null,
    responseBodyTruncated: false,
    responseBodySkippedReason: null,
    responseSize: null,
    error: null,
    completed: false,
    timings: {
      startedAt: base.startTime || Date.now(),
      headersSentAt: null,
      responseStartedAt: null,
      completedAt: null
    },
    wsFrames: null,
    webRequestId: base.webRequestId || null,
    hookId: base.hookId || null,
    cdpRequestId: base.cdpRequestId || null,
    updatedAt: Date.now()
  };
}

/**
 * Merge header lists without losing extraHeaders from webRequest.
 * @param {Array} existing
 * @param {Array} incoming
 * @param {boolean} preferIncoming
 * @returns {Array}
 */
function mergeHeaders(existing = [], incoming = [], preferIncoming = false) {
  if (!incoming || incoming.length === 0) return existing;
  if (!existing || existing.length === 0) return incoming;
  return preferIncoming ? incoming : existing;
}

/**
 * Handle webRequest lifecycle events.
 * @param {string} stage
 * @param {object} data
 */
export async function upsertFromWebRequest(stage, data) {
  const { requestId, tabId } = data;
  if (tabId == null || tabId < 0) return;

  let entryId = webRequestIndex.get(requestId);
  let entry = entryId ? recentEntries.get(entryId) : null;
  let isNew = false;

  if (!entry && stage === 'onBeforeRequest') {
    const correlated = findCorrelatedEntry(
      tabId,
      data.method,
      [data.url],
      data.startTime,
      'webRequest'
    );
    if (correlated) {
      entry = correlated;
      entry.webRequestId = requestId;
      webRequestIndex.set(requestId, entry.id);
    } else {
      entryId = `wr_${requestId}_${Math.random().toString(36).slice(2, 7)}`;
      entry = createBaseEntry({
        id: entryId,
        tabId,
        frameId: data.frameId,
        url: data.url,
        method: data.method,
        resourceType: data.resourceType,
        captureMode: 'passive',
        sources: ['webRequest'],
        initiator: data.initiator,
        startTime: data.startTime,
        webRequestId: requestId
      });
      webRequestIndex.set(requestId, entryId);
      isNew = true;
    }
  }

  if (!entry) return;

  if (!entry.sources.includes('webRequest')) {
    entry.sources.push('webRequest');
  }

  if (stage === 'onBeforeRequest') {
    if (data.requestBody && !entry.requestBody) {
      entry.requestBody = data.requestBody;
      entry.requestBodyTruncated = Boolean(data.requestBodyTruncated);
    }
    if (data.requestBodyKind && !entry.requestBodyKind) {
      entry.requestBodyKind = data.requestBodyKind;
    }
    if (data.requestFormData?.length && !entry.requestFormData) {
      entry.requestFormData = data.requestFormData;
    }
    if (data.resourceType && entry.resourceType === 'other') {
      entry.resourceType = data.resourceType;
    }
    if (data.initiator && !entry.initiator) {
      entry.initiator = data.initiator;
    }
  } else if (stage === 'onSendHeaders') {
    entry.requestHeaders = mergeHeaders(entry.requestHeaders, data.requestHeaders, true);
    entry.timings.headersSentAt = data.timestamp;
  } else if (stage === 'onBeforeRedirect') {
    if (data.redirectUrl && data.redirectUrl !== entry.url) {
      entry.redirectChain.push({
        url: entry.url,
        statusCode: data.statusCode
      });
      entry.url = data.redirectUrl;
    }
  } else if (stage === 'onHeadersReceived') {
    entry.responseHeaders = mergeHeaders(entry.responseHeaders, data.responseHeaders, true);
    if (data.statusCode) entry.statusCode = data.statusCode;
    if (data.statusText) entry.statusText = data.statusText;
    if (data.mimeType) entry.mimeType = data.mimeType;
  } else if (stage === 'onResponseStarted') {
    entry.timings.responseStartedAt = data.timestamp;
    if (data.statusCode) entry.statusCode = data.statusCode;
    if (data.ip) entry.ip = data.ip;
    if (data.fromCache != null) entry.fromCache = Boolean(data.fromCache);
    if (data.responseHeaders?.length) {
      entry.responseHeaders = mergeHeaders(entry.responseHeaders, data.responseHeaders, true);
    }
  } else if (stage === 'onCompleted') {
    entry.completed = true;
    entry.endTime = data.timestamp;
    entry.timings.completedAt = data.timestamp;
    if (entry.durationMs == null && entry.startTime) {
      entry.durationMs = Math.max(0, data.timestamp - entry.startTime);
    }
    if (data.statusCode) entry.statusCode = data.statusCode;
    if (data.ip) entry.ip = data.ip;
    if (data.fromCache != null) entry.fromCache = Boolean(data.fromCache);
    if (data.responseHeaders?.length) {
      entry.responseHeaders = mergeHeaders(entry.responseHeaders, data.responseHeaders, true);
    }
    if (data.responseSize != null && entry.responseSize == null) {
      entry.responseSize = data.responseSize;
    }
  } else if (stage === 'onErrorOccurred') {
    entry.completed = true;
    entry.endTime = data.timestamp;
    entry.timings.completedAt = data.timestamp;
    if (entry.durationMs == null && entry.startTime) {
      entry.durationMs = Math.max(0, data.timestamp - entry.startTime);
    }
    entry.error = data.error || 'Network error';
  }

  await commitEntry(entry, isNew);
}

/**
 * Handle fetch/XHR page-hook events forwarded via bridge.js.
 * @param {number} tabId
 * @param {number} frameId
 * @param {object} payload
 */
export async function upsertFromPageHook(tabId, frameId, payload) {
  if (tabId == null || tabId < 0 || !payload?.hookId) return;

  const hookKey = `${tabId}:${payload.hookId}`;
  let entryId = hookIndex.get(hookKey);
  let entry = entryId ? recentEntries.get(entryId) : null;
  let isNew = false;

  if (!entry) {
    const candidates = [payload.requestUrl, payload.responseUrl].filter(Boolean);
    const correlated = findCorrelatedEntry(
      tabId,
      payload.method,
      candidates,
      payload.startTime || Date.now(),
      'hook'
    );
    if (correlated) {
      entry = correlated;
      entry.hookId = payload.hookId;
      hookIndex.set(hookKey, entry.id);
    } else {
      entryId = `hk_${tabId}_${payload.hookId}`;
      entry = createBaseEntry({
        id: entryId,
        tabId,
        frameId,
        url: payload.responseUrl || payload.requestUrl,
        method: payload.method,
        resourceType: payload.kind === 'xhr' ? 'xmlhttprequest' : 'fetch',
        captureMode: 'passive',
        sources: ['hook'],
        startTime: payload.startTime || Date.now(),
        hookId: payload.hookId
      });
      entry.initialUrl = payload.requestUrl || entry.url;
      hookIndex.set(hookKey, entryId);
      isNew = true;
    }
  }

  if (!entry.sources.includes('hook')) {
    entry.sources.push('hook');
  }

  if (payload.requestFormData?.length) {
    // Page hook sees real File metadata (name, size, type) that webRequest omits
    entry.requestFormData = payload.requestFormData;
    entry.requestBodyKind = payload.requestBodyKind || 'formdata';
    if (payload.requestBody != null) {
      entry.requestBody = payload.requestBody;
      entry.requestBodyTruncated = Boolean(payload.requestBodyTruncated);
    }
  } else if (payload.requestBody != null && !entry.requestBody) {
    entry.requestBody = payload.requestBody;
    entry.requestBodyTruncated = Boolean(payload.requestBodyTruncated);
    if (payload.requestBodyKind) {
      entry.requestBodyKind = payload.requestBodyKind;
    }
  }
  if (payload.requestHeaders?.length && entry.requestHeaders.length === 0) {
    entry.requestHeaders = payload.requestHeaders;
  }

  if (payload.phase === 'complete' || payload.phase === 'error') {
    if (payload.statusCode && !entry.statusCode) {
      entry.statusCode = payload.statusCode;
    }
    if (payload.statusText && !entry.statusText) {
      entry.statusText = payload.statusText;
    }
    if (payload.mimeType && !entry.mimeType) {
      entry.mimeType = payload.mimeType;
    }
    if (payload.responseHeaders?.length && entry.responseHeaders.length === 0) {
      entry.responseHeaders = payload.responseHeaders;
    }
    if (payload.responseBody != null) {
      entry.responseBody = payload.responseBody;
      entry.responseBodyTruncated = Boolean(payload.responseBodyTruncated);
    }
    if (payload.responseBodySkippedReason) {
      entry.responseBodySkippedReason = payload.responseBodySkippedReason;
    }
    if (payload.responseSize != null) {
      entry.responseSize = payload.responseSize;
    }
    if (payload.durationMs != null && entry.durationMs == null) {
      entry.durationMs = payload.durationMs;
    }
    if (payload.error && !entry.error) {
      entry.error = payload.error;
    }
    entry.completed = true;
    entry.endTime = payload.endTime || Date.now();
  }

  await commitEntry(entry, isNew);
}

/**
 * Handle Chrome DevTools Protocol (Deep Mode) network events.
 * @param {number} tabId
 * @param {string} cdpRequestId
 * @param {string} stage
 * @param {object} data
 */
export async function upsertFromCdp(tabId, cdpRequestId, stage, data) {
  if (tabId == null || tabId < 0 || !cdpRequestId) return;

  const key = `${tabId}:${cdpRequestId}`;
  let entryId = cdpIndex.get(key);
  let entry = entryId ? recentEntries.get(entryId) : null;
  let isNew = false;

  if (!entry && (stage === 'requestWillBeSent' || stage === 'webSocketCreated')) {
    entryId = `cdp_${tabId}_${cdpRequestId}`;
    entry = createBaseEntry({
      id: entryId,
      tabId,
      url: data.url,
      method: data.method || (stage === 'webSocketCreated' ? 'WS' : 'GET'),
      resourceType: data.resourceType || (stage === 'webSocketCreated' ? 'websocket' : 'other'),
      captureMode: 'cdp',
      sources: ['cdp'],
      initiator: data.initiator || '',
      startTime: data.startTime || Date.now(),
      cdpRequestId
    });
    if (stage === 'webSocketCreated') {
      entry.wsFrames = [];
    }
    cdpIndex.set(key, entryId);
    isNew = true;
  }

  if (!entry) return;

  if (stage === 'requestWillBeSent') {
    if (data.redirectFromUrl) {
      entry.redirectChain.push({
        url: data.redirectFromUrl,
        statusCode: data.redirectStatusCode || 302
      });
      entry.url = data.url;
    }
    if (data.requestHeaders?.length) entry.requestHeaders = data.requestHeaders;
    if (data.requestBody != null) {
      entry.requestBody = data.requestBody;
      entry.requestBodyTruncated = Boolean(data.requestBodyTruncated);
    }
  } else if (stage === 'responseReceived') {
    entry.statusCode = data.statusCode;
    entry.statusText = data.statusText || '';
    entry.mimeType = data.mimeType || '';
    entry.protocol = data.protocol || '';
    entry.ip = data.ip || '';
    entry.fromCache = Boolean(data.fromCache);
    if (data.responseHeaders?.length) entry.responseHeaders = data.responseHeaders;
    entry.timings.responseStartedAt = data.timestamp || Date.now();
  } else if (stage === 'loadingFinished') {
    entry.completed = true;
    entry.endTime = data.timestamp || Date.now();
    entry.timings.completedAt = entry.endTime;
    if (entry.startTime) {
      entry.durationMs = Math.max(0, entry.endTime - entry.startTime);
    }
    if (data.responseSize != null) entry.responseSize = data.responseSize;
    if (data.responseBody != null) {
      entry.responseBody = data.responseBody;
      entry.responseBodyTruncated = Boolean(data.responseBodyTruncated);
    }
    if (data.responseBodySkippedReason) {
      entry.responseBodySkippedReason = data.responseBodySkippedReason;
    }
  } else if (stage === 'loadingFailed') {
    entry.completed = true;
    entry.endTime = data.timestamp || Date.now();
    entry.timings.completedAt = entry.endTime;
    if (entry.startTime) {
      entry.durationMs = Math.max(0, entry.endTime - entry.startTime);
    }
    entry.error = data.error || 'Failed';
  } else if (stage === 'webSocketFrame') {
    if (!entry.wsFrames) entry.wsFrames = [];
    if (entry.wsFrames.length < 100) {
      entry.wsFrames.push(data.frame);
    }
    entry.statusCode = entry.statusCode || 101;
    entry.statusText = 'Switching Protocols';
  } else if (stage === 'webSocketClosed') {
    entry.completed = true;
    entry.endTime = data.timestamp || Date.now();
    if (entry.startTime) {
      entry.durationMs = Math.max(0, entry.endTime - entry.startTime);
    }
  }

  await commitEntry(entry, isNew);
}

/**
 * Retrieve all stored entries for a tab from IndexedDB.
 * @param {number} tabId
 * @returns {Promise<object[]>}
 */
export function getTabHistory(tabId) {
  return getRequestsByTab(tabId);
}

/**
 * Clear stored entries and correlation state for a specific tab.
 * @param {number} tabId
 */
export async function clearTabHistory(tabId) {
  for (const [id, entry] of recentEntries.entries()) {
    if (entry.tabId === tabId) {
      recentEntries.delete(id);
      if (entry.webRequestId) webRequestIndex.delete(entry.webRequestId);
      if (entry.hookId) hookIndex.delete(`${tabId}:${entry.hookId}`);
      if (entry.cdpRequestId) cdpIndex.delete(`${tabId}:${entry.cdpRequestId}`);
    }
  }
  await clearTabRequests(tabId);
  broadcastToUi({ type: 'TAB_CLEARED', tabId });
}

/**
 * Clear all stored history across all tabs.
 */
export async function clearAllHistory() {
  recentEntries.clear();
  webRequestIndex.clear();
  hookIndex.clear();
  cdpIndex.clear();
  await clearAllRequests();
  broadcastToUi({ type: 'ALL_CLEARED' });
}

/**
 * Prune IndexedDB records belonging to tabs no longer open.
 * @param {Set<number>} openTabIds
 */
export function pruneClosedTabs(openTabIds) {
  return deleteTabsExcept(openTabIds);
}
