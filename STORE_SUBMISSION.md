# Chrome Web Store Submission Guide — NetPulse

## 1. Build Package
Production archive: `dist/netpulse-v1.0.0.zip`

Only runtime extension files (`manifest.json`, `assets/`, `src/`) are included in the archive.

---

## 2. Store Listing Copy (Ready to Paste)

- **Name:** `NetPulse — Always-On Network Monitor`
- **Category:** `Developer Tools`
- **Summary (≤ 132 chars):**
  `Always-on background network monitor with Side Panel inspector. View API payloads & responses without opening DevTools first.`

### Description
NetPulse records network traffic passively in the background so you never lose requests when you forget to open Chrome DevTools before loading a page or triggering an action.

**Key Features:**
- **Always-On Passive Capture:** Records request URLs, headers, status codes, timings, payloads, and API responses automatically without a debugging banner.
- **Side Panel & Full Tab Inspector:** Open the NetPulse Side Panel anytime without refreshing the page, or expand into a Full Tab view.
- **Optional Deep Mode (CDP):** Attach `chrome.debugger` on demand per tab to capture static asset bodies, WebSocket frames, and full HAR exports.
- **Developer Tools:** Filter by All / API / WS / Doc / Errors, search inside JSON responses with Enter navigation, view FormData/file upload fields cleanly, Copy as cURL / fetch(), and Export HAR 1.2.
- **Local-Only Storage:** All captured logs stay locally in your browser's IndexedDB with an automatic per-tab ring buffer and domain blacklist.

---

## 3. Permission Justifications (Required by Chrome Web Store Review)

- **`<all_urls>` (host_permissions) & `webRequest`:**
  Required because the extension's core purpose is an always-on developer network monitor that passively records HTTP/HTTPS request metadata, headers, status codes, and timings across whichever web application or localhost environment the developer visits before opening DevTools.
- **`debugger`:**
  Used solely for the optional user-initiated "Deep Mode" toggle per tab, allowing developers to capture full static response bodies and WebSocket frames via the Chrome DevTools Protocol when Passive Mode metadata is insufficient. Never attached automatically without user action.
- **`sidePanel`:**
  Displays the NetPulse network inspector UI docked beside the active webpage without requiring DevTools to be open.
- **`tabs`:**
  Identifies the active tab, updates tab titles/URLs in the tab selector, and automatically cleans up stored logs when tabs are closed.
- **`storage`:**
  Stores user preferences (ring buffer size, max body size, preserve log toggle, paused state, and domain blacklist) locally in `chrome.storage.local` and active Deep Mode tab state in `chrome.storage.session`.

---

## 4. Privacy Policy Disclosure
All network logs, headers, payloads, and response bodies captured by NetPulse are stored **exclusively locally** on the user's device (IndexedDB and Chrome Extension Storage). NetPulse does **not** transmit, sell, or send any captured data to external servers or third parties. Users can exclude domains via the blacklist, clear logs at any time, and closed-tab history is automatically purged after the configured grace period.

---

## 5. Steps to Publish Manually on Chrome Web Store
1. Open the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) and sign in with a registered developer account (\$5 one-time registration fee if not registered yet).
2. Click **New Item** and upload `dist/netpulse-v1.0.0.zip`.
3. Fill out the **Store Listing** tab (title, description, category `Developer Tools`, extension icon `assets/icon-128.png`, and at least 1 screenshot sized `1280x800` or `640x400`).
4. Fill out the **Privacy Practices** tab using the permission justifications and privacy disclosure above, and provide a public Privacy Policy URL (e.g. a GitHub Gist / repo `PRIVACY.md` page).
5. Click **Submit for Review**.
