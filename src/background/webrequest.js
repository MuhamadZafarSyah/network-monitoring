import {
  isUrlIgnored,
  findHeaderValue,
  truncateTextByBytes
} from '../shared/formatters.js';
import { getSettings } from './settings.js';
import { upsertFromWebRequest, clearTabHistory } from './store.js';

/**
 * Decode chrome.webRequest.onBeforeRequest requestBody into readable text.
 * @param {chrome.webRequest.WebRequestBody|undefined} bodyObj
 * @param {number} maxBytes
 * @returns {{ text: string|null, truncated: boolean }}
 */
function parseWebRequestBody(bodyObj, maxBytes) {
  if (!bodyObj) return { text: null, truncated: false, bodyKind: null, formData: null };

  if (bodyObj.formData) {
    try {
      const formData = [];
      const flatObj = {};
      for (const [key, vals] of Object.entries(bodyObj.formData)) {
        const arr = Array.isArray(vals) ? vals : [vals];
        for (const v of arr) {
          if (formData.length < 500) {
            formData.push({ name: key, isFile: false, value: String(v) });
          }
        }
        flatObj[key] = arr.length === 1 ? arr[0] : arr;
      }
      const json = JSON.stringify(flatObj, null, 2);
      const res = truncateTextByBytes(json, maxBytes);
      return { text: res.text, truncated: res.truncated, bodyKind: 'formdata', formData };
    } catch {
      return { text: null, truncated: false, bodyKind: null, formData: null };
    }
  }

  if (Array.isArray(bodyObj.raw) && bodyObj.raw.length > 0) {
    try {
      const decoder = new TextDecoder('utf-8', { fatal: false });
      const chunks = [];
      let totalBytes = 0;
      let truncated = false;

      for (const part of bodyObj.raw) {
        if (!part.bytes) continue;
        const view = new Uint8Array(part.bytes);
        if (totalBytes + view.byteLength > maxBytes) {
          const remaining = Math.max(0, maxBytes - totalBytes);
          if (remaining > 0) {
            chunks.push(decoder.decode(view.slice(0, remaining), { stream: true }));
          }
          truncated = true;
          break;
        }
        totalBytes += view.byteLength;
        chunks.push(decoder.decode(view, { stream: true }));
      }
      chunks.push(decoder.decode());
      const combined = chunks.join('');
      return { text: combined || null, truncated, bodyKind: 'text', formData: null };
    } catch {
      return { text: '[Binary request payload]', truncated: false, bodyKind: 'binary', formData: null };
    }
  }

  return { text: null, truncated: false, bodyKind: null, formData: null };
}

/**
 * Parse HTTP status text from statusLine (e.g. "HTTP/1.1 200 OK").
 * @param {string} statusLine
 * @returns {string}
 */
function parseStatusText(statusLine) {
  if (!statusLine) return '';
  const match = statusLine.match(/^HTTP\/\S+\s+\d+\s*(.*)$/i);
  return match ? match[1].trim() : '';
}

/**
 * Check if webRequest capture should handle this request.
 * @param {object} details
 * @param {(tabId: number) => boolean} isDeepModeActive
 * @returns {boolean}
 */
function shouldCapture(details, isDeepModeActive) {
  const settings = getSettings();
  if (settings.capturePaused) return false;
  if (details.tabId == null || details.tabId < 0) return false;
  if (isDeepModeActive(details.tabId)) return false;
  if (isUrlIgnored(details.url, settings.blacklistDomains)) return false;
  return true;
}

/**
 * Register Chrome webRequest listeners for passive capture.
 * @param {(tabId: number) => boolean} isDeepModeActive
 */
export function initWebRequestCapture(isDeepModeActive) {
  const filter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };

  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (!shouldCapture(details, isDeepModeActive)) return;

      const settings = getSettings();
      if (details.type === 'main_frame' && !settings.preserveLog) {
        clearTabHistory(details.tabId).catch(() => {});
      }

      const parsedBody = parseWebRequestBody(details.requestBody, settings.maxBodyBytes);

      upsertFromWebRequest('onBeforeRequest', {
        requestId: details.requestId,
        tabId: details.tabId,
        frameId: details.frameId,
        url: details.url,
        method: details.method,
        resourceType: details.type,
        initiator: details.initiator || details.documentUrl || '',
        startTime: details.timeStamp || Date.now(),
        requestBody: parsedBody.text,
        requestBodyTruncated: parsedBody.truncated,
        requestBodyKind: parsedBody.bodyKind,
        requestFormData: parsedBody.formData
      }).catch(() => {});
    },
    filter,
    ['requestBody']
  );

  const sendHeadersOpts = ['requestHeaders', 'extraHeaders'];
  try {
    chrome.webRequest.onSendHeaders.addListener(
      (details) => {
        if (!shouldCapture(details, isDeepModeActive)) return;
        upsertFromWebRequest('onSendHeaders', {
          requestId: details.requestId,
          tabId: details.tabId,
          requestHeaders: details.requestHeaders || [],
          timestamp: details.timeStamp || Date.now()
        }).catch(() => {});
      },
      filter,
      sendHeadersOpts
    );
  } catch {
    chrome.webRequest.onSendHeaders.addListener(
      (details) => {
        if (!shouldCapture(details, isDeepModeActive)) return;
        upsertFromWebRequest('onSendHeaders', {
          requestId: details.requestId,
          tabId: details.tabId,
          requestHeaders: details.requestHeaders || [],
          timestamp: details.timeStamp || Date.now()
        }).catch(() => {});
      },
      filter,
      ['requestHeaders']
    );
  }

  chrome.webRequest.onBeforeRedirect.addListener(
    (details) => {
      if (!shouldCapture(details, isDeepModeActive)) return;
      upsertFromWebRequest('onBeforeRedirect', {
        requestId: details.requestId,
        tabId: details.tabId,
        redirectUrl: details.redirectUrl,
        statusCode: details.statusCode
      }).catch(() => {});
    },
    filter
  );

  const responseHeadersOpts = ['responseHeaders', 'extraHeaders'];
  const onHeadersReceived = (details) => {
    if (!shouldCapture(details, isDeepModeActive)) return;
    const headers = details.responseHeaders || [];
    const mimeType = findHeaderValue(headers, 'content-type');
    upsertFromWebRequest('onHeadersReceived', {
      requestId: details.requestId,
      tabId: details.tabId,
      responseHeaders: headers,
      statusCode: details.statusCode,
      statusText: parseStatusText(details.statusLine),
      mimeType
    }).catch(() => {});
  };

  try {
    chrome.webRequest.onHeadersReceived.addListener(onHeadersReceived, filter, responseHeadersOpts);
  } catch {
    chrome.webRequest.onHeadersReceived.addListener(onHeadersReceived, filter, ['responseHeaders']);
  }

  const onResponseStarted = (details) => {
    if (!shouldCapture(details, isDeepModeActive)) return;
    upsertFromWebRequest('onResponseStarted', {
      requestId: details.requestId,
      tabId: details.tabId,
      statusCode: details.statusCode,
      ip: details.ip || '',
      fromCache: details.fromCache,
      responseHeaders: details.responseHeaders || [],
      timestamp: details.timeStamp || Date.now()
    }).catch(() => {});
  };

  try {
    chrome.webRequest.onResponseStarted.addListener(onResponseStarted, filter, responseHeadersOpts);
  } catch {
    chrome.webRequest.onResponseStarted.addListener(onResponseStarted, filter, ['responseHeaders']);
  }

  const onCompleted = (details) => {
    if (!shouldCapture(details, isDeepModeActive)) return;
    const headers = details.responseHeaders || [];
    const contentLenStr = findHeaderValue(headers, 'content-length');
    const contentLen = contentLenStr ? Number(contentLenStr) : null;

    upsertFromWebRequest('onCompleted', {
      requestId: details.requestId,
      tabId: details.tabId,
      statusCode: details.statusCode,
      ip: details.ip || '',
      fromCache: details.fromCache,
      responseHeaders: headers,
      responseSize: Number.isFinite(contentLen) ? contentLen : null,
      timestamp: details.timeStamp || Date.now()
    }).catch(() => {});
  };

  try {
    chrome.webRequest.onCompleted.addListener(onCompleted, filter, responseHeadersOpts);
  } catch {
    chrome.webRequest.onCompleted.addListener(onCompleted, filter, ['responseHeaders']);
  }

  chrome.webRequest.onErrorOccurred.addListener(
    (details) => {
      if (!shouldCapture(details, isDeepModeActive)) return;
      upsertFromWebRequest('onErrorOccurred', {
        requestId: details.requestId,
        tabId: details.tabId,
        error: details.error,
        timestamp: details.timeStamp || Date.now()
      }).catch(() => {});
    },
    filter
  );
}
