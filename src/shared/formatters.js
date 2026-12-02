import {
  SKIP_BODY_MIME_EXACT,
  SKIP_BODY_MIME_PREFIXES,
  STREAMING_MIME_PREFIXES,
  RESOURCE_GROUPS
} from './constants.js';

/**
 * Strip URL hash fragment for reliable correlation between page hooks and webRequest.
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeUrlForMatch(rawUrl) {
  if (!rawUrl) return '';
  const hashIdx = rawUrl.indexOf('#');
  return hashIdx === -1 ? rawUrl : rawUrl.slice(0, hashIdx);
}

/**
 * Determine whether a URL should be ignored based on scheme and blacklist rules.
 * @param {string} rawUrl
 * @param {string[]} blacklistDomains
 * @returns {boolean}
 */
export function isUrlIgnored(rawUrl, blacklistDomains = []) {
  if (!rawUrl || typeof rawUrl !== 'string') return true;
  if (
    !rawUrl.startsWith('http://') &&
    !rawUrl.startsWith('https://') &&
    !rawUrl.startsWith('ws://') &&
    !rawUrl.startsWith('wss://')
  ) {
    return true;
  }

  if (!blacklistDomains || blacklistDomains.length === 0) return false;

  let hostname = '';
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return true;
  }

  for (const rawPattern of blacklistDomains) {
    const pattern = String(rawPattern || '').trim().toLowerCase();
    if (!pattern) continue;

    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(2);
      if (hostname === suffix || hostname.endsWith('.' + suffix)) {
        return true;
      }
    } else if (hostname === pattern || hostname.endsWith('.' + pattern)) {
      return true;
    }
  }

  return false;
}

/**
 * Normalize Content-Type header string to lowercase bare MIME type.
 * @param {string} mime
 * @returns {string}
 */
export function normalizeMime(mime) {
  if (!mime) return '';
  return String(mime).split(';')[0].trim().toLowerCase();
}

/**
 * Check whether a MIME type represents a streaming endpoint (SSE, etc.).
 * @param {string} mime
 * @returns {boolean}
 */
export function isStreamingMime(mime) {
  const clean = normalizeMime(mime);
  if (!clean) return false;
  return STREAMING_MIME_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

/**
 * Check whether body capture should be skipped for heavy binary/media MIME types.
 * @param {string} mime
 * @returns {boolean}
 */
export function shouldSkipBodyByMime(mime) {
  const clean = normalizeMime(mime);
  if (!clean) return false;
  if (SKIP_BODY_MIME_EXACT.includes(clean)) return true;
  return SKIP_BODY_MIME_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

/**
 * Check whether URL extension strongly indicates a static binary/media asset.
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function shouldSkipBodyByUrl(rawUrl) {
  try {
    const pathname = new URL(rawUrl).pathname.toLowerCase();
    return /\.(png|jpe?g|gif|webp|avif|ico|bmp|svg|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|m4a|zip|gz|tar|pdf|wasm)$/i.test(
      pathname
    );
  } catch {
    return false;
  }
}

/**
 * Truncate UTF-8 text safely so encoded size does not exceed maxBytes.
 * @param {string} text
 * @param {number} maxBytes
 * @returns {{ text: string, truncated: boolean, byteLength: number }}
 */
export function truncateTextByBytes(text, maxBytes) {
  if (typeof text !== 'string') {
    return { text: '', truncated: false, byteLength: 0 };
  }
  const encoder = new TextEncoder();
  const encoded = encoder.encode(text);
  if (encoded.byteLength <= maxBytes) {
    return { text, truncated: false, byteLength: encoded.byteLength };
  }
  const sliced = encoded.slice(0, maxBytes);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  return {
    text: decoder.decode(sliced),
    truncated: true,
    byteLength: encoded.byteLength
  };
}

/**
 * Classify a request resourceType into a UI filter group.
 * @param {string} resourceType
 * @returns {string}
 */
export function getResourceGroup(resourceType) {
  const t = String(resourceType || '').toLowerCase();
  if (t === 'xmlhttprequest' || t === 'fetch' || t === 'xhr') {
    return RESOURCE_GROUPS.FETCH_XHR;
  }
  if (t === 'main_frame' || t === 'sub_frame' || t === 'document') {
    return RESOURCE_GROUPS.DOC;
  }
  if (t === 'stylesheet' || t === 'script' || t === 'image' || t === 'font' || t === 'media') {
    return RESOURCE_GROUPS.ASSETS;
  }
  if (t === 'websocket') {
    return RESOURCE_GROUPS.WS;
  }
  return RESOURCE_GROUPS.OTHER;
}

/**
 * Parse a URL into display parts and query parameter pairs.
 * @param {string} rawUrl
 * @returns {{ host: string, pathname: string, filename: string, query: string, queryParams: Array<{name: string, value: string}> }}
 */
export function parseUrlParts(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const segments = u.pathname.split('/').filter(Boolean);
    const lastSeg = segments.length > 0 ? segments[segments.length - 1] : '/';
    const filename = u.search ? `${lastSeg}${u.search}` : lastSeg;
    const queryParams = [];
    for (const [name, value] of u.searchParams.entries()) {
      queryParams.push({ name, value });
    }
    return {
      host: u.host,
      pathname: u.pathname,
      filename,
      query: u.search,
      queryParams
    };
  } catch {
    return {
      host: '',
      pathname: rawUrl || '',
      filename: rawUrl || '(unknown)',
      query: '',
      queryParams: []
    };
  }
}

/**
 * Format byte sizes into human-readable units.
 * @param {number|null|undefined} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Format duration in milliseconds.
 * @param {number|null|undefined} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1) return '<1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/**
 * Try parsing and pretty-printing JSON text.
 * @param {string|null|undefined} text
 * @returns {{ isJson: boolean, formatted: string, parsed: any }}
 */
export function tryPrettyJson(text) {
  if (typeof text !== 'string') {
    return { isJson: false, formatted: '', parsed: null };
  }
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return { isJson: false, formatted: text, parsed: null };
  }
  try {
    const parsed = JSON.parse(trimmed);
    return {
      isJson: true,
      formatted: JSON.stringify(parsed, null, 2),
      parsed
    };
  } catch {
    return { isJson: false, formatted: text, parsed: null };
  }
}

/**
 * Escape single quotes for POSIX shell single-quoted strings.
 * @param {string} str
 * @returns {string}
 */
function shellQuote(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

const RESTRICTED_CURL_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'accept-encoding'
]);

/**
 * Generate a copy-ready cURL command from a captured network entry.
 * @param {object} entry
 * @returns {string}
 */
export function toCurlCommand(entry) {
  const parts = [`curl ${shellQuote(entry.url)}`];
  const method = (entry.method || 'GET').toUpperCase();
  if (method !== 'GET') {
    parts.push(`-X ${method}`);
  }

  for (const h of entry.requestHeaders || []) {
    if (!h?.name) continue;
    if (RESTRICTED_CURL_HEADERS.has(h.name.toLowerCase())) continue;
    parts.push(`-H ${shellQuote(`${h.name}: ${h.value ?? ''}`)}`);
  }

  if (entry.requestBody && method !== 'GET' && method !== 'HEAD') {
    parts.push(`--data-raw ${shellQuote(entry.requestBody)}`);
  }

  return parts.join(' \\\n  ');
}

/**
 * Generate a JavaScript fetch() snippet from a captured network entry.
 * @param {object} entry
 * @returns {string}
 */
export function toFetchSnippet(entry) {
  const method = (entry.method || 'GET').toUpperCase();
  const headers = {};
  for (const h of entry.requestHeaders || []) {
    if (!h?.name) continue;
    const lower = h.name.toLowerCase();
    if (RESTRICTED_CURL_HEADERS.has(lower) || lower === 'cookie' || lower === 'user-agent') {
      continue;
    }
    headers[h.name] = h.value ?? '';
  }

  const options = { method };
  if (Object.keys(headers).length > 0) {
    options.headers = headers;
  }
  if (entry.requestBody && method !== 'GET' && method !== 'HEAD') {
    options.body = entry.requestBody;
  }

  return `fetch(${JSON.stringify(entry.url)}, ${JSON.stringify(options, null, 2)});`;
}

/**
 * Extract header value case-insensitively.
 * @param {Array<{name: string, value?: string}>} headers
 * @param {string} targetName
 * @returns {string}
 */
export function findHeaderValue(headers, targetName) {
  if (!Array.isArray(headers)) return '';
  const lower = targetName.toLowerCase();
  const match = headers.find((h) => h?.name && h.name.toLowerCase() === lower);
  return match?.value || '';
}

/**
 * Build a standard HAR 1.2 export object from captured entries.
 * @param {object[]} entries
 * @param {{ title?: string, url?: string }} pageInfo
 * @returns {object}
 */
export function buildHarArchive(entries, pageInfo = {}) {
  const pageId = 'page_1';
  const sorted = [...entries].sort((a, b) => (a.startTime || 0) - (b.startTime || 0));
  const startedDateTime = sorted.length
    ? new Date(sorted[0].startTime || Date.now()).toISOString()
    : new Date().toISOString();

  const harEntries = sorted.map((e) => {
    const parsed = parseUrlParts(e.url);
    const reqMime = findHeaderValue(e.requestHeaders, 'content-type') || 'text/plain';
    const resMime = e.mimeType || findHeaderValue(e.responseHeaders, 'content-type') || 'application/octet-stream';
    const duration = Number.isFinite(e.durationMs) ? Math.max(0, e.durationMs) : 0;

    const requestObj = {
      method: (e.method || 'GET').toUpperCase(),
      url: e.url || '',
      httpVersion: e.protocol || 'HTTP/1.1',
      cookies: [],
      headers: (e.requestHeaders || []).map((h) => ({ name: h.name, value: h.value ?? '' })),
      queryString: parsed.queryParams,
      headersSize: -1,
      bodySize: e.requestBody ? new TextEncoder().encode(e.requestBody).byteLength : 0
    };

    if (e.requestBody) {
      requestObj.postData = {
        mimeType: reqMime,
        text: e.requestBody
      };
    }

    const responseObj = {
      status: e.statusCode || 0,
      statusText: e.statusText || '',
      httpVersion: e.protocol || 'HTTP/1.1',
      cookies: [],
      headers: (e.responseHeaders || []).map((h) => ({ name: h.name, value: h.value ?? '' })),
      content: {
        size: e.responseSize ?? (e.responseBody ? new TextEncoder().encode(e.responseBody).byteLength : 0),
        mimeType: normalizeMime(resMime) || 'application/octet-stream',
        text: e.responseBody ?? ''
      },
      redirectURL: findHeaderValue(e.responseHeaders, 'location'),
      headersSize: -1,
      bodySize: e.responseSize ?? -1
    };

    return {
      pageref: pageId,
      startedDateTime: new Date(e.startTime || Date.now()).toISOString(),
      time: duration,
      request: requestObj,
      response: responseObj,
      cache: {},
      timings: {
        blocked: -1,
        dns: -1,
        connect: -1,
        ssl: -1,
        send: 0,
        wait: duration,
        receive: 0
      },
      serverIPAddress: e.ip || undefined
    };
  });

  return {
    log: {
      version: '1.2',
      creator: {
        name: 'NetPulse Always-On Network Monitor',
        version: '1.0.0'
      },
      pages: [
        {
          startedDateTime,
          id: pageId,
          title: pageInfo.title || pageInfo.url || 'Captured Session',
          pageTimings: {
            onContentLoad: -1,
            onLoad: -1
          }
        }
      ],
      entries: harEntries
    }
  };
}
