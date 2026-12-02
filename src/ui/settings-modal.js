import { escapeHtml } from './json-viewer.js';

export class SettingsModalController {
  /**
   * @param {HTMLElement} modalBackdrop
   * @param {{ onSave: (patch: object) => Promise<void>, onClearAll: () => Promise<void> }} callbacks
   */
  constructor(modalBackdrop, callbacks) {
    this.el = modalBackdrop;
    this.callbacks = callbacks;
  }

  open(settings) {
    const maxKb = Math.round((settings.maxBodyBytes || 1048576) / 1024);
    const graceSec = Math.round((settings.tabCleanupGraceMs ?? 30000) / 1000);
    const blacklistText = (settings.blacklistDomains || []).join('\n');

    this.el.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <div class="modal-title">NetPulse Settings</div>
          <button class="btn btn-icon" id="btnModalClose">✕</button>
        </div>
        <div class="form-group">
          <label for="inpMaxReq">Max requests per tab (Ring Buffer: 20 – 2000)</label>
          <input type="number" id="inpMaxReq" min="20" max="2000" value="${escapeHtml(settings.maxRequestsPerTab)}" />
        </div>
        <div class="form-group">
          <label for="inpMaxBodyKb">Max body size per request in KB (16 – 10240)</label>
          <input type="number" id="inpMaxBodyKb" min="16" max="10240" value="${escapeHtml(maxKb)}" />
        </div>
        <div class="form-group">
          <label for="inpGraceSec">Closed-tab cleanup grace period in seconds (0 – 300)</label>
          <input type="number" id="inpGraceSec" min="0" max="300" value="${escapeHtml(graceSec)}" />
        </div>
        <div class="form-group">
          <label for="inpBlacklist">Domain Blacklist (one domain or *.wildcard per line)</label>
          <textarea id="inpBlacklist" placeholder="google-analytics.com&#10;*.doubleclick.net">${escapeHtml(blacklistText)}</textarea>
        </div>
        <div class="modal-footer">
          <button class="btn btn-danger" id="btnClearAllStorage">Clear All Tabs Data</button>
          <div style="display:flex; gap:6px;">
            <button class="btn" id="btnCancelSettings">Cancel</button>
            <button class="btn btn-primary" id="btnSaveSettings">Save</button>
          </div>
        </div>
      </div>
    `;

    this.el.classList.remove('hidden');

    const close = () => this.close();
    this.el.querySelector('#btnModalClose').addEventListener('click', close);
    this.el.querySelector('#btnCancelSettings').addEventListener('click', close);
    this.el.addEventListener('click', (ev) => {
      if (ev.target === this.el) close();
    });

    this.el.querySelector('#btnSaveSettings').addEventListener('click', async () => {
      const maxRequestsPerTab = Number(this.el.querySelector('#inpMaxReq').value) || 300;
      const maxBodyKb = Number(this.el.querySelector('#inpMaxBodyKb').value) || 1024;
      const graceSeconds = Number(this.el.querySelector('#inpGraceSec').value) ?? 30;
      const rawBlacklist = this.el.querySelector('#inpBlacklist').value || '';
      const blacklistDomains = rawBlacklist
        .split(/\r?\n/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);

      await this.callbacks.onSave({
        maxRequestsPerTab,
        maxBodyBytes: maxBodyKb * 1024,
        tabCleanupGraceMs: graceSeconds * 1000,
        blacklistDomains
      });
      close();
    });

    this.el.querySelector('#btnClearAllStorage').addEventListener('click', async () => {
      await this.callbacks.onClearAll();
      close();
    });
  }

  close() {
    this.el.classList.add('hidden');
    this.el.innerHTML = '';
  }
}
