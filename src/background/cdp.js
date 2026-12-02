import { STORAGE_KEYS } from '../shared/constants.js';
import {
  isUrlIgnored,
  shouldSkipBodyByMime,
  shouldSkipBodyByUrl,
  isStreamingMime,
  truncateTextByBytes
} from '../shared/formatters.js';
import { getSettings } from './settings.js';
import { upsertFromCdp, broadcastToUi, clearTabHistory } from './store.js';

/** @type {Set<number>} */
const deepTabs = new Set();
/** @type {Map<string, { url: string, mimeType: string }>} */
const cdpRequestMeta = new Map();

/**
 * Restore active deep-mode tab list from session storage after SW wake-up.
 */
export async function restoreDeepTabs() {
  try {
    const res = await chrome.storage.session.get(STORAGE_KEYS.DEEP_TABS);
    const list = res[STORAGE_KEYS.DEEP_TABS];
    if (Array.isArray(list)) {
      for (const tabId of list) deepTabs.add(tabId);
    }
  } catch {
    // storage.session may not be available in older environments
  }
}

async function persistDeepTabs() {
  try {
    await chrome.storage.session.set({
      [STORAGE_KEYS.DEEP_TABS]: Array.from(deepTabs)
    });
  } catch {
    // ignore
  }
}

/**
 * Check if Deep Mode (chrome.debugger) is currently attached to tabId.
 * @param {number} tabId
 * @returns {boolean}
 */
export function isDeepModeActive(tabId) {
  return deepTabs.has(tabId);
}

/**
 * Get all tabIds currently in Deep Mode.
 * @returns {number[]}
 */
export function getDeepModeTabs() {
  return Array.from(deepTabs);
}

/**
 * Convert CDP headers object { Name: Value } into [{ name, value }].
 * @param {Record<string, string>|undefined} obj
 * @returns {Array<{name: string, value: string}>}
 */
function objectToHeaderArray(obj) {
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj).map(([name, value]) => ({
    name,
    value: String(value ?? '')
  }));
}

/**
 * Attach chrome.debugger to a tab and enable Network domain.
 * @param {number} tabId
 * @returns {Promise<{ enabled: boolean, error?: string }>}
 */
export async function enableDeepMode(tabId) {
  if (deepTabs.has(tabId)) return { enabled: true };

  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    const { maxBodyBytes } = getSettings();
    await chrome.debugger.sendCommand({ tabId }, 'Network.enable', {
      maxPostDataSize: maxBodyBytes
    });
    deepTabs.add(tabId);
    await persistDeepTabs();
    broadcastToUi({ type: 'DEEP_MODE_CHANGED', tabId, enabled: true });
    return { enabled: true };
  } catch (err) {
    deepTabs.delete(tabId);
    await persistDeepTabs();
    return { enabled: false, error: err?.message || String(err) };
  }
}

/**
 * Detach chrome.debugger from a tab.
 * @param {number} tabId
 * @returns {Promise<{ enabled: boolean }>}
 */
export async function disableDeepMode(tabId) {
  deepTabs.delete(tabId);
  await persistDeepTabs();
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    // Already detached
  }
  broadcastToUi({ type: 'DEEP_MODE_CHANGED', tabId, enabled: false });
  return { enabled: false };
}

/**
 * Toggle Deep Mode for a tab.
 * @param {number} tabId
 */
export function toggleDeepMode(tabId) {
  if (deepTabs.has(tabId)) {
    return disableDeepMode(tabId);
  }
  return enableDeepMode(tabId);
}

/**
 * Initialize global chrome.debugger event & detach listeners.
 */
export function initCdpListeners() {
  chrome.debugger.onDetach.addListener((source) => {
    const tabId = source?.tabId;
    if (tabId == null) return;
    if (deepTabs.has(tabId)) {
      deepTabs.delete(tabId);
      persistDeepTabs();
      broadcastToUi({ type: 'DEEP_MODE_CHANGED', tabId, enabled: false });
    }
  });

  chrome.debugger.onEvent.addListener(async (source, method, params) => {
    const tabId = source?.tabId;
    if (tabId == null || !deepTabs.has(tabId)) return;

    const settings = getSettings();
    if (settings.capturePaused) return;

    const reqId = params?.requestId;
    const metaKey = reqId ? `${tabId}:${reqId}` : '';

    if (method === 'Network.requestWillBeSent') {
      const url = params.request?.url || '';
      if (isUrlIgnored(url, settings.blacklistDomains)) return;

      if (params.type === 'Document' && !params.redirectResponse && !settings.preserveLog) {
        await clearTabHistory(tabId);
      }

      cdpRequestMeta.set(metaKey, { url, mimeType: '' });

      let reqBody = params.request?.postData ?? null;
      let reqTruncated = false;
      if (reqBody != null) {
        const res = truncateTextByBytes(reqBody, settings.maxBodyBytes);
        reqBody = res.text;
        reqTruncated = res.truncated;
      }

      const startTime = params.wallTime ? params.wallTime * 1000 : Date.now();
      const initiator =
        params.initiator?.url ||
        params.initiator?.stack?.callFrames?.[0]?.url ||
        params.initiator?.type ||
        '';

      await upsertFromCdp(tabId, reqId, 'requestWillBeSent', {
        url,
        method: params.request?.method || 'GET',
        resourceType: String(params.type || 'other').toLowerCase(),
        initiator,
        startTime,
        requestHeaders: objectToHeaderArray(params.request?.headers),
        requestBody: reqBody,
        requestBodyTruncated: reqTruncated,
        redirectFromUrl: params.redirectResponse ? params.redirectResponse.url : null,
        redirectStatusCode: params.redirectResponse?.status
      });
    } else if (method === 'Network.responseReceived') {
      const meta = cdpRequestMeta.get(metaKey);
      if (!meta) return;

      const resp = params.response || {};
      meta.mimeType = resp.mimeType || '';

      await upsertFromCdp(tabId, reqId, 'responseReceived', {
        statusCode: resp.status,
        statusText: resp.statusText,
        mimeType: resp.mimeType,
        protocol: resp.protocol,
        ip: resp.remoteIPAddress || '',
        fromCache: Boolean(resp.fromDiskCache || resp.fromServiceWorker),
        responseHeaders: objectToHeaderArray(resp.headers),
        timestamp: Date.now()
      });
    } else if (method === 'Network.loadingFinished') {
      const meta = cdpRequestMeta.get(metaKey);
      if (!meta) return;
      cdpRequestMeta.delete(metaKey);

      let responseBody = null;
      let responseBodyTruncated = false;
      let responseBodySkippedReason = null;

      if (isStreamingMime(meta.mimeType)) {
        responseBodySkippedReason = 'Streaming response (SSE) — metadata only';
      } else if (shouldSkipBodyByMime(meta.mimeType) || shouldSkipBodyByUrl(meta.url)) {
        responseBodySkippedReason = `Skipped binary/media body (${meta.mimeType || 'asset'})`;
      } else {
        try {
          const bodyRes = await chrome.debugger.sendCommand(
            { tabId },
            'Network.getResponseBody',
            { requestId: reqId }
          );
          if (bodyRes?.body != null) {
            if (bodyRes.base64Encoded) {
              responseBodySkippedReason = `Base64 binary body (${meta.mimeType || 'binary'})`;
            } else {
              const res = truncateTextByBytes(bodyRes.body, settings.maxBodyBytes);
              responseBody = res.text;
              responseBodyTruncated = res.truncated;
            }
          }
        } catch {
          // Body may be unavailable for redirects, preflights, or evicted cache
        }
      }

      await upsertFromCdp(tabId, reqId, 'loadingFinished', {
        responseSize: params.encodedDataLength ?? null,
        responseBody,
        responseBodyTruncated,
        responseBodySkippedReason,
        timestamp: Date.now()
      });
    } else if (method === 'Network.loadingFailed') {
      if (!cdpRequestMeta.has(metaKey)) return;
      cdpRequestMeta.delete(metaKey);
      await upsertFromCdp(tabId, reqId, 'loadingFailed', {
        error: params.errorText || (params.canceled ? 'Canceled' : 'Failed'),
        timestamp: Date.now()
      });
    } else if (method === 'Network.webSocketCreated') {
      if (isUrlIgnored(params.url, settings.blacklistDomains)) return;
      cdpRequestMeta.set(metaKey, { url: params.url, mimeType: 'websocket' });
      await upsertFromCdp(tabId, reqId, 'webSocketCreated', {
        url: params.url,
        initiator: params.initiator?.url || '',
        startTime: Date.now()
      });
    } else if (method === 'Network.webSocketFrameSent' || method === 'Network.webSocketFrameReceived') {
      if (!cdpRequestMeta.has(metaKey)) return;
      const payload = String(params.response?.payloadData ?? '');
      const truncated = truncateTextByBytes(payload, 32 * 1024);
      await upsertFromCdp(tabId, reqId, 'webSocketFrame', {
        frame: {
          direction: method === 'Network.webSocketFrameSent' ? 'out' : 'in',
          time: Date.now(),
          data: truncated.text,
          truncated: truncated.truncated
        }
      });
    } else if (method === 'Network.webSocketClosed') {
      cdpRequestMeta.delete(metaKey);
      await upsertFromCdp(tabId, reqId, 'webSocketClosed', {
        timestamp: Date.now()
      });
    }
  });
}
