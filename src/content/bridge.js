(() => {
  const HOOK_SOURCE = '__NETPULSE_HOOK__';
  const CONFIG_SOURCE = '__NETPULSE_CONFIG__';
  const SETTINGS_KEY = 'netpulse_settings';

  function isHostIgnored(url, blacklist = []) {
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) return true;
    if (!Array.isArray(blacklist) || blacklist.length === 0) return false;
    let host = '';
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return true;
    }
    return blacklist.some((raw) => {
      const p = String(raw || '').trim().toLowerCase();
      if (!p) return false;
      if (p.startsWith('*.')) {
        const suffix = p.slice(2);
        return host === suffix || host.endsWith('.' + suffix);
      }
      return host === p || host.endsWith('.' + p);
    });
  }

  function pushConfig(settings) {
    const maxBodyBytes = Number(settings?.maxBodyBytes) || 1024 * 1024;
    const capturePaused = Boolean(settings?.capturePaused);
    const ignored = isHostIgnored(window.location.href, settings?.blacklistDomains || []);
    window.postMessage(
      {
        source: CONFIG_SOURCE,
        maxBodyBytes,
        capturePaused,
        ignored
      },
      '*'
    );
  }

  // Forward intercepted fetch/XHR events from MAIN world to extension background
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== HOOK_SOURCE) return;
    try {
      chrome.runtime.sendMessage({
        type: 'PAGE_HOOK_EVENT',
        payload: event.data.payload
      });
    } catch {
      // Extension context may be invalidated after extension reload
    }
  });

  // Sync initial settings and watch for updates
  try {
    chrome.storage.local.get(SETTINGS_KEY, (res) => {
      if (chrome.runtime.lastError) return;
      pushConfig(res[SETTINGS_KEY] || {});
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes[SETTINGS_KEY]) return;
      pushConfig(changes[SETTINGS_KEY].newValue || {});
    });
  } catch {
    // Ignore if storage unavailable
  }
})();
