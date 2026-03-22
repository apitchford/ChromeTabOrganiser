# TabMemory

A production-quality Manifest V3 Chrome extension that silently tracks your tabs, clusters them into tasks using Claude AI on startup, and lets you restore, archive, or snooze previous sessions.

---

## Architecture Diagram (ASCII)

```
┌─────────────────────────────────────────────────────────────────┐
│                        Chrome Browser                           │
│                                                                 │
│  ┌──────────────┐    events     ┌───────────────────────────┐   │
│  │  Chrome APIs │ ────────────► │     background.js         │   │
│  │  tabs/windows│               │     (Service Worker)      │   │
│  │  alarms      │ ◄──────────── │                           │   │
│  │  scripting   │    calls      │  imports:                 │   │
│  └──────────────┘               │  ├── lib/storage.js       │   │
│                                 │  ├── lib/tabTracker.js    │   │
│  ┌──────────────┐               │  └── lib/utils.js         │   │
│  │chrome.storage│ ◄───────────► │                           │   │
│  │   .local     │  read/write   └───────────────────────────┘   │
│  └──────────────┘                                               │
│         ▲                                                        │
│         │ read/write (via storage.js only)                      │
│         │                                                        │
│  ┌──────┴──────────────────────────────────────────────────┐    │
│  │                    newtab.js                            │    │
│  │              (New Tab Page UI)                          │    │
│  │                                                         │    │
│  │  imports:                                               │    │
│  │  ├── lib/storage.js    (read clusters, tabs, archive)   │    │
│  │  ├── lib/clustering.js (Claude API → task groups)       │    │
│  │  ├── lib/summariser.js (Claude API → tab summaries)     │    │
│  │  └── lib/utils.js      (truncate, timeAgo, etc.)        │    │
│  └─────────────────────────────────────────────────────────┘    │
│                                                                 │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │                    archive.js                            │   │
│  │               (Archive Viewer UI)                        │   │
│  │                                                          │   │
│  │  imports:                                                │   │
│  │  ├── lib/storage.js  (read/write archive)                │   │
│  │  └── lib/utils.js    (truncate)                          │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                 │
│  ┌───────────────────────────────────────────────┐             │
│  │               lib/ (shared modules)            │             │
│  │  config.js     — all constants                 │             │
│  │  storage.js    — ONLY chrome.storage calls     │             │
│  │  tabTracker.js — pure tab record functions     │             │
│  │  clustering.js — Claude clustering API call    │             │
│  │  summariser.js — Claude summarise API call     │             │
│  │  utils.js      — domainOf, timeAgo, etc.       │             │
│  └───────────────────────────────────────────────┘             │
│                                                                 │
│  External: ┌─────────────────────┐                             │
│            │  api.anthropic.com  │ (claude-sonnet-4-20250514)  │
│            └─────────────────────┘                             │
└─────────────────────────────────────────────────────────────────┘
```

---

## MV3 Service Worker State Persistence

**Why it matters:** Manifest V3 service workers are ephemeral. Chrome can terminate them at any time — after a few seconds of inactivity, on memory pressure, or between browser sessions. Any JavaScript variable set at module level is gone the moment the worker sleeps.

**The pattern used in `background.js`:**

1. **Read → mutate → write on every event.** Every event handler starts by calling `getTabs()` (or the relevant storage function) to load fresh state, modifies it in memory, then calls `setTabs()` before returning. There is no shared in-memory cache.

2. **No module-level state.** The service worker file has zero `let`/`const` variables outside of functions that hold runtime state. All persistent values live in `chrome.storage.local`.

3. **`chrome.alarms` instead of `setInterval`.** `setInterval` is cleared when the worker is killed. `chrome.alarms` persists and wakes the worker when it fires.

4. **All async handlers wrapped in `safe()`** — a small helper that calls `.catch(console.error)` so no uncaught rejection can crash the worker.

---

## Loading in Developer Mode

1. Open Chrome and navigate to `chrome://extensions`
2. Toggle **Developer mode** on (top-right switch)
3. Click **Load unpacked**
4. Select the `ChromeTabOrganiser` folder (the one containing `manifest.json`)
5. The extension will appear in the list — open a new tab to see the TabMemory panel

To reload after editing files: click the **↺ refresh** icon on the extension card, or press `Ctrl+R` / `Cmd+R` in `chrome://extensions`.

---

## Obtaining and Configuring a Claude API Key

1. Sign in at [console.anthropic.com](https://console.anthropic.com)
2. Go to **API Keys** in the left sidebar
3. Click **Create Key**, give it a name (e.g. "TabMemory"), copy the key
4. Open a new tab in Chrome — TabMemory will detect no key is set and show the setup prompt
5. Paste your key and click **Save** — it is stored only in `chrome.storage.local` on your device

**Note:** The key is never sent anywhere except directly to `api.anthropic.com` over HTTPS. It is never stored in plaintext in any file.

---

## Known Limitations & Future Ideas

### Current limitations

- **Extract quality:** `innerText` extraction is crude — it captures navbars, footers, and ads alongside content. A smarter extractor (e.g. Readability.js) would improve clustering quality.
- **Pinned/duplicate tabs:** Pinned tabs are tracked but reopened as regular tabs. Duplicate URLs across sessions may create redundant archive entries.
- **API costs:** Every session start triggers a Claude API call. High-frequency restarts (e.g. during development) will accumulate API usage.
- **No sync:** `chrome.storage.local` is device-specific. `chrome.storage.sync` has a 100KB limit that would be quickly exceeded by large archives.
- **Snooze reliability:** If Chrome is not open when a snooze alarm fires, the cluster will reopen the next time Chrome starts and the alarm triggers — but this may be delayed.

### Future ideas

- **Readability.js integration** for better page extract quality
- **Sync across devices** via a user-hosted relay or encrypted `chrome.storage.sync` with compression
- **Undo archiving** — restore a cluster from the archive back to the new tab panel
- **Tag / search clusters** — manually label and search past sessions
- **Export archive** to JSON, Markdown, or Obsidian-compatible notes
- **Per-domain colour coding** in the archive viewer
- **Usage dashboard** — total tabs tracked, most-visited domains, time-per-task estimates
