# NetPulse — Always-On Network Monitor

Always-on Chrome Extension (Manifest V3) that passively records network traffic in the background so you never lose requests when you forget to open DevTools first.

## Features
- **Always-On Passive Capture:** Automatically records HTTP/HTTPS requests, headers, status codes, timings, payloads, and `fetch`/`XHR` response bodies without showing a debugging banner.
- **Side Panel & Full Tab Inspector:** Open the NetPulse Side Panel anytime without refreshing the page, or pop it out into a Full Tab view.
- **Optional Deep Mode (CDP):** Toggle `chrome.debugger` per tab to capture static asset bodies, WebSocket frames, and complete network details.
- **Developer Tools:**
  - Filter by **All / API / WS / Doc / Errors** and search across URLs, methods, statuses, and bodies.
  - In-response search with **Enter / Shift+Enter** navigation and auto-scroll.
  - Structured **FormData & File upload** table in the `Payload` tab.
  - **Copy as cURL**, **Copy as fetch()**, and **Export HAR 1.2**.
  - **IndexedDB Ring Buffer** per tab (default 300 requests/tab, 1 MB max body, domain blacklist).

---

## Installation (Load Unpacked from GitHub Releases)

1. Download **`netpulse-v1.0.0.zip`** from the [Releases](../../releases/latest) page.
2. Extract the `.zip` file to a permanent folder on your computer (for example `C:\Tools\netpulse` or `~/Applications/netpulse`).
3. Open Google Chrome and navigate to `chrome://extensions`.
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the extracted folder (the folder containing `manifest.json`).
6. Pin **NetPulse** to your toolbar and click its icon anytime to open the Side Panel.

---

## Privacy & Local Storage
All captured network logs, headers, payloads, and responses are stored **strictly locally** inside your browser's IndexedDB and Chrome Extension storage. Nothing is transmitted to external servers.
