(() => {
  if (window.__NETPULSE_HOOK_INSTALLED__) return;
  window.__NETPULSE_HOOK_INSTALLED__ = true;

  const HOOK_SOURCE = '__NETPULSE_HOOK__';
  const CONFIG_SOURCE = '__NETPULSE_CONFIG__';

  const config = {
    maxBodyBytes: 1024 * 1024,
    capturePaused: false,
    ignored: false
  };

  let hookSeq = 0;
  const nextHookId = () => `h_${Date.now().toString(36)}_${++hookSeq}`;

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== CONFIG_SOURCE) return;
    if (typeof event.data.maxBodyBytes === 'number') {
      config.maxBodyBytes = event.data.maxBodyBytes;
    }
    if (typeof event.data.capturePaused === 'boolean') {
      config.capturePaused = event.data.capturePaused;
    }
    if (typeof event.data.ignored === 'boolean') {
      config.ignored = event.data.ignored;
    }
  });

  function resolveUrl(raw) {
    try {
      return new URL(String(raw), window.location.href).href;
    } catch {
      return String(raw || '');
    }
  }

  function isTrackableUrl(url) {
    return url.startsWith('http://') || url.startsWith('https://');
  }

  function normalizeMime(mime) {
    return String(mime || '').split(';')[0].trim().toLowerCase();
  }

  function isStreamingMime(mime) {
    return normalizeMime(mime).startsWith('text/event-stream');
  }

  function shouldSkipBody(mime, url) {
    const clean = normalizeMime(mime);
    if (clean) {
      if (
        clean.startsWith('image/') ||
        clean.startsWith('video/') ||
        clean.startsWith('audio/') ||
        clean.startsWith('font/') ||
        clean === 'application/octet-stream' ||
        clean === 'application/pdf' ||
        clean === 'application/zip' ||
        clean === 'application/gzip' ||
        clean === 'application/x-gzip' ||
        clean === 'application/wasm' ||
        clean === 'application/x-protobuf' ||
        clean === 'application/grpc-web+proto'
      ) {
        return true;
      }
    }
    try {
      const path = new URL(url).pathname.toLowerCase();
      return /\.(png|jpe?g|gif|webp|avif|ico|bmp|svg|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|m4a|zip|gz|tar|pdf|wasm)$/i.test(
        path
      );
    } catch {
      return false;
    }
  }

  function truncateStringByBytes(str, maxBytes) {
    if (typeof str !== 'string') return { text: '', truncated: false, byteLength: 0 };
    const encoder = new TextEncoder();
    const encoded = encoder.encode(str);
    if (encoded.byteLength <= maxBytes) {
      return { text: str, truncated: false, byteLength: encoded.byteLength };
    }
    const decoder = new TextDecoder('utf-8', { fatal: false });
    return {
      text: decoder.decode(encoded.slice(0, maxBytes)),
      truncated: true,
      byteLength: encoded.byteLength
    };
  }

  function headersToArray(headersInit) {
    const out = [];
    if (!headersInit) return out;
    try {
      const h = headersInit instanceof Headers ? headersInit : new Headers(headersInit);
      h.forEach((value, name) => {
        out.push({ name, value });
      });
    } catch {
      if (Array.isArray(headersInit)) {
        for (const pair of headersInit) {
          if (Array.isArray(pair) && pair.length >= 2) {
            out.push({ name: String(pair[0]), value: String(pair[1]) });
          }
        }
      } else if (typeof headersInit === 'object') {
        for (const [k, v] of Object.entries(headersInit)) {
          out.push({ name: k, value: String(v) });
        }
      }
    }
    return out;
  }

  function parseRawHeadersString(raw) {
    const out = [];
    if (!raw) return out;
    for (const line of raw.trim().split(/[\r\n]+/)) {
      const idx = line.indexOf(':');
      if (idx > 0) {
        out.push({
          name: line.slice(0, idx).trim(),
          value: line.slice(idx + 1).trim()
        });
      }
    }
    return out;
  }

  function serializeRequestBody(body, maxBytes) {
    if (body == null) return { text: null, truncated: false, bodyKind: null, formData: null };
    try {
      if (typeof body === 'string') {
        const res = truncateStringByBytes(body, maxBytes);
        return { text: res.text, truncated: res.truncated, bodyKind: 'text', formData: null };
      }
      if (body instanceof URLSearchParams) {
        const formData = [];
        body.forEach((val, key) => {
          if (formData.length < 500) {
            formData.push({ name: String(key), isFile: false, value: String(val) });
          }
        });
        const res = truncateStringByBytes(body.toString(), maxBytes);
        return { text: res.text, truncated: res.truncated, bodyKind: 'urlencoded', formData };
      }
      if (body instanceof FormData) {
        const obj = {};
        const formData = [];
        body.forEach((val, key) => {
          const isFile = typeof File !== 'undefined' && val instanceof File;
          const formatted = isFile
            ? `[File: ${val.name} (${val.size} bytes, ${val.type || 'application/octet-stream'})]`
            : truncateStringByBytes(String(val), 8192).text;

          if (formData.length < 500) {
            formData.push(
              isFile
                ? {
                    name: String(key),
                    isFile: true,
                    fileName: val.name,
                    fileSize: val.size,
                    fileType: val.type || 'application/octet-stream',
                    value: formatted
                  }
                : {
                    name: String(key),
                    isFile: false,
                    value: formatted
                  }
            );
          }

          if (key in obj) {
            obj[key] = Array.isArray(obj[key]) ? [...obj[key], formatted] : [obj[key], formatted];
          } else {
            obj[key] = formatted;
          }
        });
        const res = truncateStringByBytes(JSON.stringify(obj, null, 2), maxBytes);
        return { text: res.text, truncated: res.truncated, bodyKind: 'formdata', formData };
      }
      if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
        const view =
          body instanceof ArrayBuffer
            ? new Uint8Array(body)
            : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
        const slice = view.slice(0, maxBytes);
        const text = new TextDecoder('utf-8', { fatal: false }).decode(slice);
        return { text, truncated: view.byteLength > maxBytes, bodyKind: 'binary', formData: null };
      }
      if (typeof Blob !== 'undefined' && body instanceof Blob) {
        return {
          text: `[Blob: ${body.type || 'application/octet-stream'}, ${body.size} bytes]`,
          truncated: false,
          bodyKind: 'binary',
          formData: null
        };
      }
      return { text: String(body), truncated: false, bodyKind: 'text', formData: null };
    } catch {
      return { text: '[Unreadable request body]', truncated: false, bodyKind: 'text', formData: null };
    }
  }

  async function readResponseStreamWithLimit(response, maxBytes) {
    if (!response.body || !response.body.getReader) {
      const text = await response.text();
      const res = truncateStringByBytes(text, maxBytes);
      return { text: res.text, truncated: res.truncated, totalBytes: res.byteLength };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const chunks = [];
    let receivedBytes = 0;
    let totalBytes = 0;
    let truncated = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;

        if (!truncated) {
          if (receivedBytes + value.byteLength <= maxBytes) {
            chunks.push(decoder.decode(value, { stream: true }));
            receivedBytes += value.byteLength;
          } else {
            const remaining = Math.max(0, maxBytes - receivedBytes);
            if (remaining > 0) {
              chunks.push(decoder.decode(value.slice(0, remaining), { stream: true }));
              receivedBytes += remaining;
            }
            truncated = true;
            reader.cancel().catch(() => {});
            break;
          }
        }
      }
    } catch {
      // Partial read is still useful
    }

    chunks.push(decoder.decode());
    return {
      text: chunks.join(''),
      truncated,
      totalBytes: totalBytes || receivedBytes
    };
  }

  function postHook(payload) {
    try {
      window.postMessage({ source: HOOK_SOURCE, payload }, '*');
    } catch {
      // Ignore postMessage failures
    }
  }

  // --- Patch window.fetch ---
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    const wrappedFetch = function netpulseFetch(input, init) {
      if (config.capturePaused || config.ignored) {
        return origFetch.apply(this, arguments);
      }

      const rawUrl = input instanceof Request ? input.url : String(input);
      const requestUrl = resolveUrl(rawUrl);
      if (!isTrackableUrl(requestUrl)) {
        return origFetch.apply(this, arguments);
      }

      const method = (
        (init && init.method) ||
        (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();

      const reqHeaders = [
        ...(input instanceof Request ? headersToArray(input.headers) : []),
        ...(init && init.headers ? headersToArray(init.headers) : [])
      ];

      const maxBytes = config.maxBodyBytes;
      let reqBodyInfo = { text: null, truncated: false, bodyKind: null, formData: null };
      let clonedRequestForBody = null;

      if (init && init.body !== undefined) {
        reqBodyInfo = serializeRequestBody(init.body, maxBytes);
      } else if (input instanceof Request && input.body != null && method !== 'GET' && method !== 'HEAD') {
        try {
          clonedRequestForBody = input.clone();
        } catch {
          // Request body already used
        }
      }

      const hookId = nextHookId();
      const startTime = Date.now();
      const perfStart = performance.now();

      const readReqBodyPromise = clonedRequestForBody
        ? clonedRequestForBody
            .text()
            .then((t) => ({ ...truncateStringByBytes(t, maxBytes), bodyKind: 'text', formData: null }))
            .catch(() => ({ text: null, truncated: false, bodyKind: null, formData: null }))
        : Promise.resolve(reqBodyInfo);

      if (!clonedRequestForBody) {
        postHook({
          phase: 'start',
          kind: 'fetch',
          hookId,
          requestUrl,
          method,
          requestHeaders: reqHeaders,
          requestBody: reqBodyInfo.text,
          requestBodyTruncated: reqBodyInfo.truncated,
          requestBodyKind: reqBodyInfo.bodyKind,
          requestFormData: reqBodyInfo.formData,
          startTime
        });
      }

      let fetchPromise;
      try {
        fetchPromise = origFetch.apply(this, arguments);
      } catch (syncErr) {
        readReqBodyPromise.then((rb) => {
          postHook({
            phase: 'error',
            kind: 'fetch',
            hookId,
            requestUrl,
            method,
            requestHeaders: reqHeaders,
            requestBody: rb.text,
            requestBodyTruncated: rb.truncated,
            startTime,
            endTime: Date.now(),
            durationMs: Math.max(0, performance.now() - perfStart),
            error: syncErr?.message || String(syncErr)
          });
        });
        throw syncErr;
      }

      fetchPromise.then(
        (response) => {
          const durationMs = Math.max(0, performance.now() - perfStart);
          const endTime = Date.now();
          const mimeType = response.headers ? response.headers.get('content-type') || '' : '';
          const responseHeaders = response.headers ? headersToArray(response.headers) : [];
          const contentLenHeader = response.headers ? response.headers.get('content-length') : null;
          const declaredLen = contentLenHeader ? Number(contentLenHeader) : null;

          let clone = null;
          let skippedReason = null;

          if (response.type === 'opaque') {
            skippedReason = 'Opaque cross-origin response (no-cors)';
          } else if (isStreamingMime(mimeType)) {
            skippedReason = 'Streaming response (SSE) — metadata only';
          } else if (shouldSkipBody(mimeType, response.url || requestUrl)) {
            skippedReason = `Skipped binary/media body (${normalizeMime(mimeType) || 'asset'})`;
          } else {
            try {
              clone = response.clone();
            } catch {
              skippedReason = 'Response stream already locked';
            }
          }

          Promise.all([
            readReqBodyPromise,
            clone
              ? readResponseStreamWithLimit(clone, maxBytes).catch(() => null)
              : Promise.resolve(null)
          ]).then(([rb, bodyRes]) => {
            postHook({
              phase: 'complete',
              kind: 'fetch',
              hookId,
              requestUrl,
              responseUrl: response.url || requestUrl,
              method,
              statusCode: response.status,
              statusText: response.statusText || '',
              mimeType,
              requestHeaders: reqHeaders,
              responseHeaders,
              requestBody: rb?.text ?? null,
              requestBodyTruncated: Boolean(rb?.truncated),
              requestBodyKind: rb?.bodyKind ?? null,
              requestFormData: rb?.formData ?? null,
              responseBody: bodyRes ? bodyRes.text : null,
              responseBodyTruncated: Boolean(bodyRes?.truncated),
              responseBodySkippedReason: skippedReason,
              responseSize: Number.isFinite(declaredLen) ? declaredLen : bodyRes?.totalBytes ?? null,
              startTime,
              endTime,
              durationMs
            });
          });
        },
        (err) => {
          const durationMs = Math.max(0, performance.now() - perfStart);
          const endTime = Date.now();
          readReqBodyPromise.then((rb) => {
            postHook({
              phase: 'error',
              kind: 'fetch',
              hookId,
              requestUrl,
              method,
              requestHeaders: reqHeaders,
              requestBody: rb?.text ?? null,
              requestBodyTruncated: Boolean(rb?.truncated),
              startTime,
              endTime,
              durationMs,
              error: err?.message || String(err)
            });
          });
        }
      );

      return fetchPromise;
    };

    try {
      Object.defineProperty(wrappedFetch, 'name', { value: 'fetch' });
      window.fetch = wrappedFetch;
    } catch {
      window.fetch = wrappedFetch;
    }
  }

  // --- Patch XMLHttpRequest ---
  const xhrMeta = new WeakMap();
  const XHRProto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;

  if (XHRProto) {
    const origOpen = XHRProto.open;
    const origSetHeader = XHRProto.setRequestHeader;
    const origSend = XHRProto.send;

    XHRProto.open = function netpulseXhrOpen(method, url) {
      xhrMeta.set(this, {
        method: String(method || 'GET').toUpperCase(),
        requestUrl: resolveUrl(url),
        requestHeaders: []
      });
      return origOpen.apply(this, arguments);
    };

    XHRProto.setRequestHeader = function netpulseXhrSetHeader(name, value) {
      const meta = xhrMeta.get(this);
      if (meta) {
        meta.requestHeaders.push({ name: String(name), value: String(value) });
      }
      return origSetHeader.apply(this, arguments);
    };

    XHRProto.send = function netpulseXhrSend(body) {
      const meta = xhrMeta.get(this);
      if (!meta || config.capturePaused || config.ignored || !isTrackableUrl(meta.requestUrl)) {
        return origSend.apply(this, arguments);
      }

      const hookId = nextHookId();
      const startTime = Date.now();
      const perfStart = performance.now();
      const maxBytes = config.maxBodyBytes;
      const reqBodyInfo = serializeRequestBody(body, maxBytes);

      postHook({
        phase: 'start',
        kind: 'xhr',
        hookId,
        requestUrl: meta.requestUrl,
        method: meta.method,
        requestHeaders: meta.requestHeaders,
        requestBody: reqBodyInfo.text,
        requestBodyTruncated: reqBodyInfo.truncated,
        requestBodyKind: reqBodyInfo.bodyKind,
        requestFormData: reqBodyInfo.formData,
        startTime
      });

      const onLoadEnd = () => {
        this.removeEventListener('loadend', onLoadEnd);
        const durationMs = Math.max(0, performance.now() - perfStart);
        const endTime = Date.now();
        const rawHeaders = this.getAllResponseHeaders ? this.getAllResponseHeaders() : '';
        const responseHeaders = parseRawHeadersString(rawHeaders);
        const ctHeader = responseHeaders.find((h) => h.name.toLowerCase() === 'content-type');
        const mimeType = ctHeader ? ctHeader.value : '';
        const clHeader = responseHeaders.find((h) => h.name.toLowerCase() === 'content-length');
        const declaredLen = clHeader ? Number(clHeader.value) : null;

        let responseBody = null;
        let responseBodyTruncated = false;
        let responseBodySkippedReason = null;

        const rType = this.responseType || '';
        const finalUrl = this.responseURL || meta.requestUrl;

        if (this.status === 0) {
          postHook({
            phase: 'error',
            kind: 'xhr',
            hookId,
            requestUrl: meta.requestUrl,
            responseUrl: finalUrl,
            method: meta.method,
            requestHeaders: meta.requestHeaders,
            requestBody: reqBodyInfo.text,
            requestBodyTruncated: reqBodyInfo.truncated,
            startTime,
            endTime,
            durationMs,
            error: 'XHR failed or aborted'
          });
          return;
        }

        if (isStreamingMime(mimeType)) {
          responseBodySkippedReason = 'Streaming response (SSE) — metadata only';
        } else if (shouldSkipBody(mimeType, finalUrl)) {
          responseBodySkippedReason = `Skipped binary/media body (${normalizeMime(mimeType) || 'asset'})`;
        } else if (rType === '' || rType === 'text') {
          try {
            const res = truncateStringByBytes(this.responseText || '', maxBytes);
            responseBody = res.text;
            responseBodyTruncated = res.truncated;
          } catch {
            responseBodySkippedReason = 'Unable to read responseText';
          }
        } else if (rType === 'json') {
          try {
            const serialized = this.response != null ? JSON.stringify(this.response, null, 2) : '';
            const res = truncateStringByBytes(serialized, maxBytes);
            responseBody = res.text;
            responseBodyTruncated = res.truncated;
          } catch {
            responseBodySkippedReason = 'Unable to serialize JSON response';
          }
        } else if (rType === 'document') {
          try {
            const xml = this.responseXML?.documentElement?.outerHTML || '';
            const res = truncateStringByBytes(xml, maxBytes);
            responseBody = res.text;
            responseBodyTruncated = res.truncated;
          } catch {
            responseBodySkippedReason = 'Document response';
          }
        } else {
          responseBodySkippedReason = `Binary responseType (${rType})`;
        }

        postHook({
          phase: 'complete',
          kind: 'xhr',
          hookId,
          requestUrl: meta.requestUrl,
          responseUrl: finalUrl,
          method: meta.method,
          statusCode: this.status,
          statusText: this.statusText || '',
          mimeType,
          requestHeaders: meta.requestHeaders,
          responseHeaders,
          requestBody: reqBodyInfo.text,
          requestBodyTruncated: reqBodyInfo.truncated,
          requestBodyKind: reqBodyInfo.bodyKind,
          requestFormData: reqBodyInfo.formData,
          responseBody,
          responseBodyTruncated,
          responseBodySkippedReason,
          responseSize: Number.isFinite(declaredLen)
            ? declaredLen
            : responseBody != null
              ? new TextEncoder().encode(responseBody).byteLength
              : null,
          startTime,
          endTime,
          durationMs
        });
      };

      this.addEventListener('loadend', onLoadEnd);
      return origSend.apply(this, arguments);
    };
  }
})();
