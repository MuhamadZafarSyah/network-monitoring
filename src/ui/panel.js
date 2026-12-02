import { DEFAULT_SETTINGS, UI_PORT_NAME, RESOURCE_GROUPS } from '../shared/constants.js';
import {
  parseUrlParts,
  formatBytes,
  formatDuration,
  getResourceGroup,
  buildHarArchive
} from '../shared/formatters.js';
import { escapeHtml } from './json-viewer.js';
import { DetailPaneController } from './detail-pane.js';
import { SettingsModalController } from './settings-modal.js';

const params = new URLSearchParams(window.location.search);
const lockedTabId = params.has('tabId') ? Number(params.get('tabId')) : null;
const isFullTabMode = lockedTabId != null && Number.isFinite(lockedTabId);

const state = {
  currentTabId: lockedTabId,
  currentTabInfo: null,
  tabs: [],
  entries: [],
  entryMap: new Map(),
  selectedId: null,
  deepMode: false,
  settings: { ...DEFAULT_SETTINGS },
  filters: {
    search: '',
    quick: 'all' // 'all' | 'api' | 'doc' | 'err'
  }
};

const els = {
  tabSelect: document.getElementById('tabSelect'),
  captureStatusDot: document.getElementById('captureStatusDot'),
  deepBadge: document.getElementById('deepBadge'),
  btnPause: document.getElementById('btnPause'),
  btnClear: document.getElementById('btnClear'),
  btnMenu: document.getElementById('btnMenu'),
  moreMenu: document.getElementById('moreMenu'),
  menuDeepMode: document.getElementById('menuDeepMode'),
  menuDeepState: document.getElementById('menuDeepState'),
  menuPreserve: document.getElementById('menuPreserve'),
  menuPreserveState: document.getElementById('menuPreserveState'),
  menuExportHar: document.getElementById('menuExportHar'),
  menuOpenFullTab: document.getElementById('menuOpenFullTab'),
  menuSettings: document.getElementById('menuSettings'),
  searchInput: document.getElementById('searchInput'),
  btnClearSearch: document.getElementById('btnClearSearch'),
  quickFilters: document.getElementById('quickFilters'),
  statsSummary: document.getElementById('statsSummary'),
  requestList: document.getElementById('requestList'),
  emptyState: document.getElementById('emptyState'),
  detailPane: document.getElementById('detailPane'),
  settingsModal: document.getElementById('settingsModal'),
  toast: document.getElementById('toast')
};

if (isFullTabMode) {
  els.menuOpenFullTab.classList.add('hidden');
  document.title = 'NetPulse — Inspector';
}

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 1800);
}

const detailController = new DetailPaneController(els.detailPane, {
  onClose: () => {
    state.selectedId = null;
    detailController.setEntry(null);
    renderRequestList();
  },
  onNotify: showToast
});

const settingsModal = new SettingsModalController(els.settingsModal, {
  onSave: async (patch) => {
    const res = await chrome.runtime.sendMessage({ type: 'UPDATE_SETTINGS', patch });
    if (res?.ok) {
      state.settings = res.settings;
      renderToolbarState();
      showToast('Settings saved');
    }
  },
  onClearAll: async () => {
    await chrome.runtime.sendMessage({ type: 'CLEAR_ALL' });
    state.entries = [];
    state.entryMap.clear();
    state.selectedId = null;
    detailController.setEntry(null);
    renderRequestList();
    showToast('Cleared all history');
  }
});

function connectPort() {
  const port = chrome.runtime.connect({ name: UI_PORT_NAME });
  port.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ACTIVE_TAB_CHANGED' && !isFullTabMode) {
      if (msg.tabId !== state.currentTabId) {
        switchToTab(msg.tabId);
      }
      return;
    }

    if (msg.type === 'TAB_INFO_UPDATED') {
      refreshTabList();
      return;
    }

    if (msg.type === 'SETTINGS_CHANGED') {
      state.settings = msg.settings;
      renderToolbarState();
      return;
    }

    if (msg.type === 'DEEP_MODE_CHANGED' && msg.tabId === state.currentTabId) {
      state.deepMode = Boolean(msg.enabled);
      renderToolbarState();
      return;
    }

    if (msg.type === 'ALL_CLEARED') {
      state.entries = [];
      state.entryMap.clear();
      state.selectedId = null;
      detailController.setEntry(null);
      renderRequestList();
      return;
    }

    if (msg.tabId !== state.currentTabId) return;

    if (msg.type === 'TAB_CLEARED') {
      state.entries = [];
      state.entryMap.clear();
      state.selectedId = null;
      detailController.setEntry(null);
      renderRequestList();
    } else if (msg.type === 'TAB_PRUNED') {
      loadTabState(state.currentTabId);
    } else if (msg.type === 'ENTRY_ADDED') {
      upsertLocalEntry(msg.entry);
      renderRequestList();
    } else if (msg.type === 'ENTRY_UPDATED') {
      upsertLocalEntry(msg.entry);
      renderRequestList();
      detailController.updateIfMatches(msg.entry);
    }
  });

  port.onDisconnect.addListener(() => {
    setTimeout(connectPort, 500);
  });
}

function upsertLocalEntry(entry) {
  if (!entry?.id) return;
  const existing = state.entryMap.get(entry.id);
  if (existing) {
    Object.assign(existing, entry);
  } else {
    state.entryMap.set(entry.id, entry);
    state.entries.push(entry);
    if (state.entries.length > state.settings.maxRequestsPerTab + 20) {
      const removed = state.entries.shift();
      if (removed) state.entryMap.delete(removed.id);
    }
  }
}

async function refreshTabList() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_ALL_TABS' });
  if (!res?.ok) return;
  state.tabs = res.tabs.filter((t) => !t.url.startsWith('chrome-extension://'));

  els.tabSelect.innerHTML = '';
  for (const tab of state.tabs) {
    const opt = document.createElement('option');
    opt.value = String(tab.id);
    const label = tab.title || tab.url || `Tab ${tab.id}`;
    opt.textContent = label.length > 48 ? label.slice(0, 45) + '…' : label;
    if (tab.id === state.currentTabId) opt.selected = true;
    els.tabSelect.appendChild(opt);
  }
}

async function loadTabState(tabId) {
  if (tabId == null) return;
  const res = await chrome.runtime.sendMessage({ type: 'GET_TAB_STATE', tabId });
  if (!res?.ok) return;

  state.settings = res.settings || state.settings;
  state.deepMode = Boolean(res.deepMode);
  state.currentTabInfo = res.tab;
  state.entries = res.entries || [];
  state.entryMap = new Map(state.entries.map((e) => [e.id, e]));

  if (state.selectedId && state.entryMap.has(state.selectedId)) {
    detailController.setEntry(state.entryMap.get(state.selectedId));
  } else {
    state.selectedId = null;
    detailController.setEntry(null);
  }

  renderToolbarState();
  renderRequestList();
}

async function switchToTab(tabId) {
  state.currentTabId = tabId;
  state.selectedId = null;
  detailController.setEntry(null);
  await Promise.all([refreshTabList(), loadTabState(tabId)]);
}

function renderToolbarState() {
  const paused = Boolean(state.settings.capturePaused);
  const preserve = Boolean(state.settings.preserveLog);
  const deep = Boolean(state.deepMode);

  els.captureStatusDot.className = 'status-dot' + (paused ? ' paused' : deep ? ' deep' : '');
  els.deepBadge.classList.toggle('hidden', !deep);

  els.btnPause.textContent = paused ? '▶' : '⏸';
  els.btnPause.title = paused ? 'Resume capture' : 'Pause capture';
  els.btnPause.classList.toggle('active', paused);

  els.menuDeepState.textContent = deep ? 'On' : 'Off';
  els.menuDeepState.classList.toggle('on', deep);

  els.menuPreserveState.textContent = preserve ? 'On' : 'Off';
  els.menuPreserveState.classList.toggle('on', preserve);
}

function matchesFilters(entry) {
  const { search, quick } = state.filters;

  if (quick === 'api') {
    if (getResourceGroup(entry.resourceType) !== RESOURCE_GROUPS.FETCH_XHR) return false;
  } else if (quick === 'ws') {
    if (getResourceGroup(entry.resourceType) !== RESOURCE_GROUPS.WS) return false;
  } else if (quick === 'doc') {
    if (getResourceGroup(entry.resourceType) !== RESOURCE_GROUPS.DOC) return false;
  } else if (quick === 'err') {
    const code = entry.statusCode || 0;
    if (!entry.error && code < 400) return false;
  }

  if (search) {
    const q = search.toLowerCase();
    const match =
      (entry.url || '').toLowerCase().includes(q) ||
      (entry.method || '').toLowerCase().includes(q) ||
      String(entry.statusCode || '').includes(q) ||
      (entry.responseBody || '').toLowerCase().includes(q) ||
      (entry.requestBody || '').toLowerCase().includes(q);
    if (!match) return false;
  }

  return true;
}

function getStatusClass(entry) {
  if (entry.error) return 'status-err';
  const code = entry.statusCode || 0;
  if (!code) return 'status-pending';
  if (code >= 500) return 'status-5xx';
  if (code >= 400) return 'status-4xx';
  if (code >= 300) return 'status-3xx';
  return 'status-2xx';
}

function renderRequestList() {
  const filtered = state.entries.filter(matchesFilters);
  els.statsSummary.textContent =
    filtered.length === state.entries.length
      ? `${state.entries.length} reqs`
      : `${filtered.length} / ${state.entries.length}`;

  if (filtered.length === 0) {
    els.requestList.innerHTML = '';
    els.emptyState.classList.remove('hidden');
    return;
  }

  els.emptyState.classList.add('hidden');

  const html = filtered
    .map((e) => {
      const parts = parseUrlParts(e.url);
      const statusText = e.error ? 'ERR' : e.statusCode || '…';
      const statusCls = getStatusClass(e);
      const methodUpper = (e.method || 'GET').toUpperCase();
      const selectedCls = e.id === state.selectedId ? ' selected' : '';
      const errCls = e.error || (e.statusCode && e.statusCode >= 400) ? ' has-error' : '';
      const sizeStr = e.fromCache ? 'cache' : formatBytes(e.responseSize);

      return `
        <div class="req-row${selectedCls}${errCls}" data-id="${escapeHtml(e.id)}">
          <div class="req-left">
            <span class="status-pill ${statusCls}">${escapeHtml(String(statusText))}</span>
            <span class="method-label">${escapeHtml(methodUpper)}</span>
          </div>
          <div class="req-main">
            <div class="req-path" title="${escapeHtml(e.url)}">${escapeHtml(parts.filename)}</div>
            <div class="req-meta">${escapeHtml(parts.host)}</div>
          </div>
          <div class="req-right">
            <span class="req-time">${escapeHtml(formatDuration(e.durationMs))}</span>
            <span class="req-size">${escapeHtml(sizeStr)}</span>
          </div>
        </div>
      `;
    })
    .join('');

  const listEl = els.requestList;
  const prevScrollTop = listEl.scrollTop;
  const wasAtBottom = listEl.scrollHeight - listEl.clientHeight - prevScrollTop < 24;

  listEl.innerHTML = html;

  if (wasAtBottom && prevScrollTop > 0) {
    listEl.scrollTop = listEl.scrollHeight;
  } else {
    listEl.scrollTop = prevScrollTop;
  }
}

// Menu toggle & outside click
function closeMenu() {
  els.moreMenu.classList.add('hidden');
}

els.btnMenu.addEventListener('click', (ev) => {
  ev.stopPropagation();
  els.moreMenu.classList.toggle('hidden');
});

document.addEventListener('click', (ev) => {
  if (!els.moreMenu.classList.contains('hidden') && !ev.target.closest('.menu-wrap')) {
    closeMenu();
  }
});

// Event Wiring
els.requestList.addEventListener('click', (ev) => {
  const row = ev.target.closest('.req-row');
  if (!row) return;
  const id = row.dataset.id;
  const entry = state.entryMap.get(id);
  if (!entry) return;
  state.selectedId = id;
  renderRequestList();
  detailController.setEntry(entry);
});

els.tabSelect.addEventListener('change', (ev) => {
  const nextId = Number(ev.target.value);
  if (Number.isFinite(nextId)) {
    switchToTab(nextId);
  }
});

els.btnPause.addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    patch: { capturePaused: !state.settings.capturePaused }
  });
  if (res?.ok) {
    state.settings = res.settings;
    renderToolbarState();
  }
});

els.btnClear.addEventListener('click', async () => {
  if (state.currentTabId == null) return;
  await chrome.runtime.sendMessage({ type: 'CLEAR_TAB', tabId: state.currentTabId });
  state.entries = [];
  state.entryMap.clear();
  state.selectedId = null;
  detailController.setEntry(null);
  renderRequestList();
  showToast('Cleared');
});

els.menuDeepMode.addEventListener('click', async () => {
  closeMenu();
  if (state.currentTabId == null) return;
  const res = await chrome.runtime.sendMessage({
    type: 'TOGGLE_DEEP_MODE',
    tabId: state.currentTabId
  });
  if (res?.error) {
    showToast(`Deep Mode failed: ${res.error}`);
  } else {
    state.deepMode = Boolean(res?.enabled);
    renderToolbarState();
    showToast(state.deepMode ? 'Deep Mode On' : 'Deep Mode Off');
  }
});

els.menuPreserve.addEventListener('click', async () => {
  closeMenu();
  const res = await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    patch: { preserveLog: !state.settings.preserveLog }
  });
  if (res?.ok) {
    state.settings = res.settings;
    renderToolbarState();
  }
});

els.menuExportHar.addEventListener('click', () => {
  closeMenu();
  const filtered = state.entries.filter(matchesFilters);
  if (filtered.length === 0) {
    showToast('No requests to export');
    return;
  }
  const har = buildHarArchive(filtered, state.currentTabInfo || {});
  const blob = new Blob([JSON.stringify(har, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `netpulse-${Date.now()}.har`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Exported ${filtered.length} entries`);
});

els.menuOpenFullTab.addEventListener('click', () => {
  closeMenu();
  const targetUrl = chrome.runtime.getURL(
    `src/ui/panel.html${state.currentTabId != null ? `?tabId=${state.currentTabId}` : ''}`
  );
  chrome.tabs.create({ url: targetUrl });
});

els.menuSettings.addEventListener('click', () => {
  closeMenu();
  settingsModal.open(state.settings);
});

els.searchInput.addEventListener('input', (ev) => {
  state.filters.search = ev.target.value;
  els.btnClearSearch.classList.toggle('hidden', !state.filters.search);
  renderRequestList();
});

els.btnClearSearch.addEventListener('click', () => {
  state.filters.search = '';
  els.searchInput.value = '';
  els.btnClearSearch.classList.add('hidden');
  renderRequestList();
});

els.quickFilters.addEventListener('click', (ev) => {
  const btn = ev.target.closest('.seg-btn');
  if (!btn) return;
  state.filters.quick = btn.dataset.filter;
  els.quickFilters.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  renderRequestList();
});

(async function init() {
  connectPort();
  if (state.currentTabId == null) {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id != null) {
      state.currentTabId = activeTab.id;
    }
  }
  await Promise.all([refreshTabList(), loadTabState(state.currentTabId)]);
})();
