import { UI_PORT_NAME } from '../shared/constants.js';
import { loadSettings, getSettings, updateSettings } from './settings.js';
import {
  registerUiPort,
  broadcastToUi,
  upsertFromPageHook,
  getTabHistory,
  clearTabHistory,
  clearAllHistory,
  pruneClosedTabs
} from './store.js';
import { initWebRequestCapture } from './webrequest.js';
import {
  initCdpListeners,
  restoreDeepTabs,
  isDeepModeActive,
  toggleDeepMode,
  disableDeepMode
} from './cdp.js';

/** @type {Map<number, ReturnType<typeof setTimeout>>} */
const closedTabTimers = new Map();

// Initialize side panel behavior on icon click
if (chrome.sidePanel?.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

const startupPromise = (async () => {
  await loadSettings();
  await restoreDeepTabs();
  cleanupOrphanedTabs().catch(() => {});
})();

/**
 * Remove stored requests belonging to tabs that are no longer open.
 */
async function cleanupOrphanedTabs() {
  try {
    const tabs = await chrome.tabs.query({});
    const openIds = new Set(tabs.map((t) => t.id).filter((id) => id != null));
    await pruneClosedTabs(openIds);
  } catch {
    // ignore
  }
}

initWebRequestCapture(isDeepModeActive);
initCdpListeners();

chrome.tabs.onRemoved.addListener((tabId) => {
  if (isDeepModeActive(tabId)) {
    disableDeepMode(tabId).catch(() => {});
  }
  const { tabCleanupGraceMs } = getSettings();
  if (closedTabTimers.has(tabId)) {
    clearTimeout(closedTabTimers.get(tabId));
  }
  const timer = setTimeout(async () => {
    closedTabTimers.delete(tabId);
    // Double-check tab is not recreated/still open
    try {
      await chrome.tabs.get(tabId);
      return;
    } catch {
      await clearTabHistory(tabId).catch(() => {});
    }
  }, tabCleanupGraceMs);
  closedTabTimers.set(tabId, timer);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.title || changeInfo.url || changeInfo.status === 'complete') {
    broadcastToUi({
      type: 'TAB_INFO_UPDATED',
      tabId,
      title: tab?.title || '',
      url: tab?.url || ''
    });
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  broadcastToUi({ type: 'ACTIVE_TAB_CHANGED', tabId });
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === UI_PORT_NAME) {
    registerUiPort(port);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'PAGE_HOOK_EVENT') {
    (async () => {
      await startupPromise;
      const tabId = sender.tab?.id;
      const frameId = sender.frameId ?? 0;
      if (tabId == null || isDeepModeActive(tabId) || getSettings().capturePaused) {
        return;
      }
      await upsertFromPageHook(tabId, frameId, msg.payload);
    })().catch(() => {});
    return false;
  }

  if (msg.type === 'GET_TAB_STATE') {
    (async () => {
      await startupPromise;
      const tabId = msg.tabId;
      const [entries, tab] = await Promise.all([
        tabId != null ? getTabHistory(tabId) : Promise.resolve([]),
        tabId != null ? chrome.tabs.get(tabId).catch(() => null) : Promise.resolve(null)
      ]);
      sendResponse({
        ok: true,
        entries,
        settings: getSettings(),
        deepMode: tabId != null ? isDeepModeActive(tabId) : false,
        tab: tab ? { id: tab.id, title: tab.title, url: tab.url } : null
      });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'GET_ALL_TABS') {
    (async () => {
      const tabs = await chrome.tabs.query({});
      sendResponse({
        ok: true,
        tabs: tabs.map((t) => ({
          id: t.id,
          title: t.title || t.url || `Tab ${t.id}`,
          url: t.url || '',
          active: Boolean(t.active)
        }))
      });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'CLEAR_TAB') {
    (async () => {
      await startupPromise;
      await clearTabHistory(msg.tabId);
      sendResponse({ ok: true });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'CLEAR_ALL') {
    (async () => {
      await startupPromise;
      await clearAllHistory();
      sendResponse({ ok: true });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'TOGGLE_DEEP_MODE') {
    (async () => {
      await startupPromise;
      const result = await toggleDeepMode(msg.tabId);
      sendResponse({ ok: true, ...result });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'UPDATE_SETTINGS') {
    (async () => {
      await startupPromise;
      const next = await updateSettings(msg.patch || {});
      broadcastToUi({ type: 'SETTINGS_CHANGED', settings: next });
      sendResponse({ ok: true, settings: next });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  return false;
});
