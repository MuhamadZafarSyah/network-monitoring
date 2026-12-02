import {
  parseUrlParts,
  formatBytes,
  formatDuration,
  tryPrettyJson,
  toCurlCommand,
  toFetchSnippet,
  findHeaderValue
} from '../shared/formatters.js';
import { escapeHtml, highlightJsonHtml, highlightPlainHtml } from './json-viewer.js';

export class DetailPaneController {
  /**
   * @param {HTMLElement} container
   * @param {{ onClose: () => void, onNotify: (msg: string) => void }} callbacks
   */
  constructor(container, callbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.entry = null;
    this.activeTab = 'response';
    this.rawMode = false;
    this.formRawMode = false;
    this.bodySearch = '';
    this.matchIndex = 0;
    this.matchCount = 0;
    this.expanded = false;
    this.customHeight = null;
    this.customWidth = null;
  }

  get workspaceEl() {
    return this.container.closest('.workspace');
  }

  setExpanded(nextExpanded) {
    this.expanded = Boolean(nextExpanded);
    this.container.classList.toggle('expanded', this.expanded);
    this.workspaceEl?.classList.toggle('detail-expanded', this.expanded);
    if (!this.expanded) {
      this.applyCustomSize();
    }
    const btn = this.container.querySelector('#btnExpandDetail');
    if (btn) {
      btn.textContent = this.expanded ? '⤡' : '⤢';
      btn.title = this.expanded ? 'Restore size' : 'Expand view';
      btn.classList.toggle('active', this.expanded);
    }
  }

  applyCustomSize() {
    if (this.expanded) return;
    const isWide = window.innerWidth >= 780;
    if (isWide) {
      this.container.style.height = '';
      this.container.style.width = this.customWidth ? `${this.customWidth}px` : '';
    } else {
      this.container.style.width = '';
      this.container.style.height = this.customHeight ? `${this.customHeight}px` : '';
    }
  }

  setEntry(entry) {
    const isSame = this.entry && entry && this.entry.id === entry.id;
    this.entry = entry;
    if (!entry) {
      this.expanded = false;
      this.container.classList.remove('expanded');
      this.workspaceEl?.classList.remove('detail-expanded');
      this.container.style.height = '';
      this.container.style.width = '';
      this.container.classList.add('hidden');
      this.container.innerHTML = '';
      return;
    }
    if (!isSame) {
      this.matchIndex = 0;
    }
    this.container.classList.remove('hidden');
    this.applyCustomSize();
    this.render();
  }

  updateIfMatches(entry) {
    if (this.entry && entry && this.entry.id === entry.id) {
      const codeEl = this.container.querySelector('#codeBlockView');
      const bodyEl = this.container.querySelector('.detail-body');
      const prevScrollTop = codeEl ? codeEl.scrollTop : bodyEl ? bodyEl.scrollTop : 0;
      const activeId = document.activeElement?.id;
      this.entry = entry;
      if (activeId === 'respSearchInput') return;
      this.render();
      const nextCodeEl = this.container.querySelector('#codeBlockView');
      const nextBodyEl = this.container.querySelector('.detail-body');
      if (nextCodeEl) nextCodeEl.scrollTop = prevScrollTop;
      else if (nextBodyEl) nextBodyEl.scrollTop = prevScrollTop;
    }
  }

  async copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      this.callbacks.onNotify(`${label} copied`);
    } catch {
      this.callbacks.onNotify(`Failed to copy ${label}`);
    }
  }

  getActiveRawText() {
    if (!this.entry) return '';
    return this.activeTab === 'payload'
      ? this.entry.requestBody || ''
      : this.entry.responseBody || '';
  }

  buildHighlightedCode(rawText) {
    const jsonCheck = tryPrettyJson(rawText);
    const bodyHtml =
      jsonCheck.isJson && !this.rawMode
        ? highlightJsonHtml(jsonCheck.formatted, this.bodySearch)
        : highlightPlainHtml(rawText, this.bodySearch);
    return { jsonCheck, bodyHtml };
  }

  highlightActiveMatch(shouldScroll) {
    const codeEl = this.container.querySelector('#codeBlockView');
    const countEl = this.container.querySelector('#respSearchCount');
    if (!codeEl) return;

    const prevActive = codeEl.querySelector('.search-hl.active');
    if (prevActive) prevActive.classList.remove('active');

    const marks = codeEl.querySelectorAll('.search-hl');
    this.matchCount = marks.length;

    if (!this.bodySearch) {
      if (countEl) countEl.textContent = '';
      return;
    }

    if (marks.length === 0) {
      if (countEl) countEl.textContent = '0/0';
      return;
    }

    this.matchIndex = ((this.matchIndex % marks.length) + marks.length) % marks.length;
    const target = marks[this.matchIndex];
    target.classList.add('active');
    if (countEl) {
      countEl.textContent = `${this.matchIndex + 1}/${marks.length}`;
    }

    if (shouldScroll) {
      target.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
  }

  updateSearchInPlace(shouldScroll) {
    const codeEl = this.container.querySelector('#codeBlockView');
    if (!codeEl) return;
    if (this.activeTab === 'payload') {
      const formFields = this.extractFormFields(this.entry);
      if (formFields.length > 0 && !this.formRawMode) {
        codeEl.innerHTML = this.buildFormRowsHtml(formFields);
        this.highlightActiveMatch(shouldScroll);
        return;
      }
    }
    const rawText = this.getActiveRawText();
    const { bodyHtml } = this.buildHighlightedCode(rawText);
    codeEl.innerHTML = bodyHtml;
    this.highlightActiveMatch(shouldScroll);
  }

  /**
   * Extract structured FormData / urlencoded fields from entry or raw fallback.
   * @param {object} e
   * @returns {Array<{name: string, value: string, isFile?: boolean, fileName?: string, fileSize?: number, fileType?: string}>}
   */
  extractFormFields(e) {
    if (!e) return [];
    if (Array.isArray(e.requestFormData) && e.requestFormData.length > 0) {
      return e.requestFormData;
    }

    const ct = findHeaderValue(e.requestHeaders, 'content-type').toLowerCase();
    const body = e.requestBody;
    if (!body) return [];

    if (ct.includes('application/x-www-form-urlencoded')) {
      try {
        const params = new URLSearchParams(body);
        const out = [];
        for (const [name, value] of params.entries()) {
          out.push({ name, isFile: false, value });
        }
        return out;
      } catch {
        return [];
      }
    }

    if (ct.includes('multipart/form-data') || e.requestBodyKind === 'formdata') {
      const trimmed = body.trim();
      if (trimmed.startsWith('{')) {
        try {
          const obj = JSON.parse(trimmed);
          const out = [];
          for (const [name, val] of Object.entries(obj)) {
            const arr = Array.isArray(val) ? val : [val];
            for (const item of arr) {
              out.push({ name, isFile: false, value: String(item) });
            }
          }
          return out;
        } catch {
          // fall through
        }
      }

      // Parse raw multipart boundary payload (e.g. from CDP Deep Mode)
      const boundaryMatch = ct.match(/boundary=([^;\s"]+)/i);
      if (boundaryMatch) {
        const boundary = '--' + boundaryMatch[1];
        const parts = body.split(boundary).slice(1, -1);
        const out = [];
        for (const part of parts) {
          const sepIdx = part.search(/\r?\n\r?\n/);
          if (sepIdx === -1) continue;
          const headerBlock = part.slice(0, sepIdx);
          const partVal = part.slice(sepIdx).replace(/^\r?\n\r?\n/, '').replace(/\r?\n$/, '');
          const nameMatch = headerBlock.match(/name="([^"]+)"/i);
          if (!nameMatch) continue;
          const fileMatch = headerBlock.match(/filename="([^"]*)"/i);
          const typeMatch = headerBlock.match(/content-type:\s*([^\r\n]+)/i);
          if (fileMatch) {
            out.push({
              name: nameMatch[1],
              isFile: true,
              fileName: fileMatch[1] || '(binary)',
              fileType: typeMatch ? typeMatch[1].trim() : 'application/octet-stream',
              value: `[File: ${fileMatch[1]}]`
            });
          } else {
            out.push({ name: nameMatch[1], isFile: false, value: partVal });
          }
        }
        if (out.length > 0) return out;
      }
    }

    return [];
  }

  buildFormRowsHtml(fields) {
    return fields
      .map((f) => {
        const keyHtml = highlightPlainHtml(f.name, this.bodySearch);
        let valHtml = '';
        if (f.isFile) {
          const metaParts = [];
          if (f.fileSize != null) metaParts.push(formatBytes(f.fileSize));
          if (f.fileType) metaParts.push(f.fileType);
          const metaStr = metaParts.length ? ` · ${metaParts.join(' · ')}` : '';
          valHtml = `
            <span class="file-chip">
              <span>📎 ${highlightPlainHtml(f.fileName || 'file', this.bodySearch)}</span>
              ${metaStr ? `<span class="file-chip-meta">${escapeHtml(metaStr)}</span>` : ''}
            </span>
          `;
        } else {
          valHtml = highlightPlainHtml(f.value ?? '', this.bodySearch);
        }
        return `
          <div class="form-row">
            <div class="form-key">${keyHtml}</div>
            <div class="form-val">${valHtml || '<span style="color:var(--text-dim);">(empty)</span>'}</div>
          </div>
        `;
      })
      .join('');
  }

  renderKvTable(title, rows) {
    if (!rows || rows.length === 0) return '';
    const items = rows
      .map(
        ([k, v]) =>
          `<div class="kv-key">${escapeHtml(k)}</div><div class="kv-val">${escapeHtml(v)}</div>`
      )
      .join('');
    return `
      <div class="kv-section">
        <div class="kv-section-title">${escapeHtml(title)}</div>
        <div class="kv-grid">${items}</div>
      </div>
    `;
  }

  renderDetailsTab(e) {
    const parsed = parseUrlParts(e.url);
    const start = e.timings?.startedAt || e.startTime;
    const respStart = e.timings?.responseStartedAt;
    const ttfb = respStart && start ? formatDuration(Math.max(0, respStart - start)) : '—';

    const generalRows = [
      ['URL', e.url],
      ['Status', e.error ? `Error: ${e.error}` : `${e.statusCode || 'Pending'} ${e.statusText || ''}`.trim()],
      ['Method', e.method],
      ['Duration', `${formatDuration(e.durationMs)} (TTFB: ${ttfb})`],
      ['Size', formatBytes(e.responseSize)],
      ['Mode', `${e.captureMode === 'cdp' ? 'Deep (CDP)' : 'Passive'} · ${e.resourceType || 'other'}`]
    ];

    if (e.ip) generalRows.push(['Remote IP', e.ip]);
    if (e.fromCache) generalRows.push(['Cache', 'Served from cache']);
    if (e.redirectChain?.length) {
      generalRows.push([
        'Redirects',
        e.redirectChain.map((r) => `${r.statusCode} → ${r.url}`).join(' | ')
      ]);
    }

    const queryRows = parsed.queryParams.map((q) => [q.name, q.value]);
    const resHeaders = (e.responseHeaders || []).map((h) => [h.name, h.value ?? '']);
    const reqHeaders = (e.requestHeaders || []).map((h) => [h.name, h.value ?? '']);

    return [
      this.renderKvTable('Summary', generalRows),
      this.renderKvTable('Query Params', queryRows),
      this.renderKvTable('Response Headers', resHeaders),
      this.renderKvTable('Request Headers', reqHeaders)
    ].join('');
  }

  renderCodeView(rawText, noticesHtml, copyLabel, extraButtonsHtml = '') {
    const { jsonCheck, bodyHtml } = this.buildHighlightedCode(rawText);
    return `
      ${noticesHtml}
      <div class="code-toolbar">
        <div class="resp-search-wrap">
          <input type="text" id="respSearchInput" placeholder="Find (Enter for next)…" value="${escapeHtml(this.bodySearch)}" />
          <span class="search-match-count" id="respSearchCount"></span>
          <button class="search-nav-btn" id="btnPrevMatch" title="Previous match (Shift+Enter)">‹</button>
          <button class="search-nav-btn" id="btnNextMatch" title="Next match (Enter)">›</button>
        </div>
        ${extraButtonsHtml}
        ${jsonCheck.isJson ? `<button class="btn" id="btnToggleRawCode">${this.rawMode ? 'Pretty' : 'Raw'}</button>` : ''}
        <button class="btn" id="btnCopyCodeBody" data-label="${escapeHtml(copyLabel)}">Copy</button>
      </div>
      <pre class="code-block" id="codeBlockView">${bodyHtml}</pre>
    `;
  }

  renderPayloadTab(e) {
    const formFields = this.extractFormFields(e);
    if (!e.requestBody && formFields.length === 0) {
      return {
        isCodeLayout: false,
        html: '<div style="color: var(--text-dim);">No request payload.</div>'
      };
    }
    const notice = e.requestBodyTruncated
      ? '<div class="notice-banner">Payload truncated at configured limit.</div>'
      : '';

    if (formFields.length > 0 && !this.formRawMode) {
      return {
        isCodeLayout: true,
        html: `
          ${notice}
          <div class="code-toolbar">
            <div class="resp-search-wrap">
              <input type="text" id="respSearchInput" placeholder="Find field or value…" value="${escapeHtml(this.bodySearch)}" />
              <span class="search-match-count" id="respSearchCount"></span>
              <button class="search-nav-btn" id="btnPrevMatch" title="Previous match (Shift+Enter)">‹</button>
              <button class="search-nav-btn" id="btnNextMatch" title="Next match (Enter)">›</button>
            </div>
            <button class="btn" id="btnToggleFormRaw" title="View raw source">Source</button>
            <button class="btn" id="btnCopyCodeBody" data-label="Payload">Copy</button>
          </div>
          <div class="form-payload-wrap" id="codeBlockView">${this.buildFormRowsHtml(formFields)}</div>
        `
      };
    }

    const extraBtn =
      formFields.length > 0
        ? '<button class="btn" id="btnToggleFormRaw" title="View parsed Form Data table">Form</button>'
        : '';

    return {
      isCodeLayout: true,
      html: this.renderCodeView(e.requestBody || '', notice, 'Payload', extraBtn)
    };
  }

  renderResponseTab(e) {
    if (e.wsFrames) {
      if (e.wsFrames.length === 0) {
        return {
          isCodeLayout: false,
          html: '<div style="color: var(--text-dim);">WebSocket open — no frames yet.</div>'
        };
      }
      const framesHtml = e.wsFrames
        .map((f) => {
          const time = new Date(f.time).toLocaleTimeString();
          const dirCls = f.direction === 'out' ? 'ws-dir-out' : 'ws-dir-in';
          return `
            <div class="ws-frame">
              <span class="${dirCls}">${f.direction === 'out' ? 'OUT' : 'IN'}</span>
              <span style="color: var(--text-dim);">${escapeHtml(time)}</span>
              <span>${escapeHtml(f.data)}</span>
            </div>
          `;
        })
        .join('');
      return { isCodeLayout: false, html: framesHtml };
    }

    const notices = [];
    if (e.error) {
      notices.push(`<div class="notice-banner">Failed: ${escapeHtml(e.error)}</div>`);
    }
    if (e.responseBodySkippedReason) {
      notices.push(`<div class="notice-banner">${escapeHtml(e.responseBodySkippedReason)}</div>`);
    }
    if (e.responseBodyTruncated) {
      notices.push('<div class="notice-banner">Response truncated at max body limit.</div>');
    }

    if (e.responseBody == null || e.responseBody === '') {
      return {
        isCodeLayout: false,
        html:
          notices.join('') +
          `<div style="color: var(--text-dim);">
            No response body.${
              e.captureMode !== 'cdp' && !e.responseBodySkippedReason
                ? ' Passive mode captures fetch/XHR bodies; enable Deep Mode in ⋯ for static files.'
                : ''
            }
          </div>`
      };
    }

    return {
      isCodeLayout: true,
      html: this.renderCodeView(e.responseBody, notices.join(''), 'Response')
    };
  }

  render() {
    const e = this.entry;
    if (!e) return;

    const parsed = parseUrlParts(e.url);
    const statusDisplay = e.error ? 'ERR' : e.statusCode || '…';

    let bodyContent = '';
    let isCodeLayout = false;
    if (this.activeTab === 'details') {
      bodyContent = this.renderDetailsTab(e);
    } else if (this.activeTab === 'payload') {
      const res = this.renderPayloadTab(e);
      bodyContent = res.html;
      isCodeLayout = res.isCodeLayout;
    } else {
      const res = this.renderResponseTab(e);
      bodyContent = res.html;
      isCodeLayout = res.isCodeLayout;
    }

    this.container.innerHTML = `
      <div class="detail-resizer" id="detailResizer" title="Drag to resize"></div>
      <div class="detail-topbar">
        <div class="detail-title" title="${escapeHtml(e.url)}">
          ${escapeHtml(e.method)} · ${escapeHtml(String(statusDisplay))} · ${escapeHtml(parsed.filename)}
        </div>
        <div class="detail-actions">
          <button class="btn" id="btnCopyCurl" title="Copy as cURL">cURL</button>
          <button class="btn" id="btnCopyFetch" title="Copy as fetch()">Fetch</button>
          <button class="icon-btn ${this.expanded ? 'active' : ''}" id="btnExpandDetail" title="${this.expanded ? 'Restore size' : 'Expand view'}">${this.expanded ? '⤡' : '⤢'}</button>
          <button class="icon-btn" id="btnCloseDetail" title="Close">✕</button>
        </div>
      </div>
      <div class="detail-tabs">
        <button class="detail-tab ${this.activeTab === 'response' ? 'active' : ''}" data-dtab="response">Response</button>
        <button class="detail-tab ${this.activeTab === 'payload' ? 'active' : ''}" data-dtab="payload">Payload</button>
        <button class="detail-tab ${this.activeTab === 'details' ? 'active' : ''}" data-dtab="details">Headers</button>
      </div>
      <div class="detail-body ${isCodeLayout ? 'code-layout' : ''}">${bodyContent}</div>
    `;

    this.bindEvents(e);
    if (isCodeLayout && this.bodySearch) {
      this.highlightActiveMatch(true);
    }
  }

  bindResizer() {
    const resizer = this.container.querySelector('#detailResizer');
    if (!resizer) return;

    resizer.addEventListener('pointerdown', (ev) => {
      const workspace = this.workspaceEl;
      if (!workspace || this.expanded) return;
      ev.preventDefault();
      resizer.classList.add('dragging');
      resizer.setPointerCapture(ev.pointerId);

      const rect = workspace.getBoundingClientRect();
      const isWide = window.innerWidth >= 780;

      const onMove = (moveEv) => {
        if (isWide) {
          const nextW = Math.max(280, Math.min(rect.width - 200, rect.right - moveEv.clientX));
          this.customWidth = Math.round(nextW);
          this.container.style.width = `${this.customWidth}px`;
        } else {
          const nextH = Math.max(160, Math.min(rect.height - 60, rect.bottom - moveEv.clientY));
          this.customHeight = Math.round(nextH);
          this.container.style.height = `${this.customHeight}px`;
        }
      };

      const onUp = (upEv) => {
        resizer.classList.remove('dragging');
        resizer.releasePointerCapture(upEv.pointerId);
        resizer.removeEventListener('pointermove', onMove);
        resizer.removeEventListener('pointerup', onUp);
        resizer.removeEventListener('pointercancel', onUp);
      };

      resizer.addEventListener('pointermove', onMove);
      resizer.addEventListener('pointerup', onUp);
      resizer.addEventListener('pointercancel', onUp);
    });
  }

  bindEvents(e) {
    this.bindResizer();

    this.container.querySelector('#btnExpandDetail')?.addEventListener('click', () => {
      this.setExpanded(!this.expanded);
    });

    this.container.querySelector('#btnCloseDetail')?.addEventListener('click', () => {
      this.callbacks.onClose();
    });

    this.container.querySelector('#btnCopyCurl')?.addEventListener('click', () => {
      this.copyText(toCurlCommand(e), 'cURL');
    });

    this.container.querySelector('#btnCopyFetch')?.addEventListener('click', () => {
      this.copyText(toFetchSnippet(e), 'fetch()');
    });

    this.container.querySelectorAll('.detail-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.dtab;
        this.matchIndex = 0;
        this.render();
      });
    });

    this.container.querySelector('#btnToggleRawCode')?.addEventListener('click', () => {
      this.rawMode = !this.rawMode;
      this.matchIndex = 0;
      this.render();
    });

    this.container.querySelector('#btnToggleFormRaw')?.addEventListener('click', () => {
      this.formRawMode = !this.formRawMode;
      this.matchIndex = 0;
      this.render();
    });

    this.container.querySelector('#btnCopyCodeBody')?.addEventListener('click', (ev) => {
      const label = ev.currentTarget.dataset.label || 'Body';
      const rawText = this.getActiveRawText();
      const jsonCheck = tryPrettyJson(rawText);
      this.copyText(jsonCheck.isJson ? jsonCheck.formatted : rawText, label);
    });

    this.container.querySelector('#btnPrevMatch')?.addEventListener('click', () => {
      if (this.matchCount > 0) {
        this.matchIndex -= 1;
        this.highlightActiveMatch(true);
      }
    });

    this.container.querySelector('#btnNextMatch')?.addEventListener('click', () => {
      if (this.matchCount > 0) {
        this.matchIndex += 1;
        this.highlightActiveMatch(true);
      }
    });

    const respSearch = this.container.querySelector('#respSearchInput');
    if (respSearch) {
      respSearch.addEventListener('input', (ev) => {
        this.bodySearch = ev.target.value;
        this.matchIndex = 0;
        this.updateSearchInPlace(true);
      });

      respSearch.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          if (this.matchCount > 0) {
            this.matchIndex += ev.shiftKey ? -1 : 1;
            this.highlightActiveMatch(true);
          }
        }
      });
    }
  }
}
