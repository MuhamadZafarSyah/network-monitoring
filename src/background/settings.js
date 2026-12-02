import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../shared/constants.js';

let cachedSettings = { ...DEFAULT_SETTINGS };
let settingsLoaded = false;

/**
 * Load settings from chrome.storage.local merged with defaults.
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function loadSettings() {
  try {
    const res = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
    cachedSettings = {
      ...DEFAULT_SETTINGS,
      ...(res[STORAGE_KEYS.SETTINGS] || {})
    };
    settingsLoaded = true;
  } catch (err) {
    console.warn('[NetPulse] Failed to load settings:', err);
  }
  return cachedSettings;
}

/**
 * Return cached settings synchronously (call loadSettings() on SW startup).
 * @returns {typeof DEFAULT_SETTINGS}
 */
export function getSettings() {
  return cachedSettings;
}

/**
 * Persist partial settings update to chrome.storage.local.
 * @param {Partial<typeof DEFAULT_SETTINGS>} patch
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function updateSettings(patch) {
  if (!settingsLoaded) {
    await loadSettings();
  }
  const next = {
    ...cachedSettings,
    ...patch
  };
  // Normalize numeric bounds
  next.maxRequestsPerTab = Math.max(20, Math.min(2000, Number(next.maxRequestsPerTab) || DEFAULT_SETTINGS.maxRequestsPerTab));
  next.maxBodyBytes = Math.max(16 * 1024, Math.min(10 * 1024 * 1024, Number(next.maxBodyBytes) || DEFAULT_SETTINGS.maxBodyBytes));
  next.tabCleanupGraceMs = Math.max(0, Math.min(300000, Number(next.tabCleanupGraceMs) ?? DEFAULT_SETTINGS.tabCleanupGraceMs));

  if (Array.isArray(next.blacklistDomains)) {
    next.blacklistDomains = next.blacklistDomains
      .map((d) => String(d).trim().toLowerCase())
      .filter(Boolean);
  } else {
    next.blacklistDomains = [];
  }

  cachedSettings = next;
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}
