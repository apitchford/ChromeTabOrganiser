/**
 * @fileoverview TabMemory service worker — Manifest V3.
 * CRITICAL: No module-level state. All state lives in chrome.storage.local.
 */

import { CONFIG } from './lib/config.js';
import {
  initStorage,
  pruneArchive,
  getTabs,
  setTabs,
  getActiveTabStart,
  setActiveTabStart,
  setLastSessionTabs,
} from './lib/storage.js';
import {
  createTabRecord,
  updateTabNavigation,
  finaliseActiveTime,
  touchLastActive,
  setExtract,
  tabsToArray,
} from './lib/tabTracker.js';
import { isSkippedUrl } from './lib/utils.js';

const { ALARM_NAMES, ALARM_INTERVAL_MINUTES, STORAGE_KEYS } = CONFIG;

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Wraps an async handler so uncaught rejections never crash the worker.
 * @param {() => Promise<void>} fn
 */
const safe = (fn) => {
  fn().catch((err) => console.error('[TabMemory]', err));
};

/**
 * Stops the active tab timer and flushes elapsed time to the record.
 * @param {Object.<string, import('./lib/tabTracker.js').TabRecord>} tabs
 * @returns {Promise<Object.<string, import('./lib/tabTracker.js').TabRecord>>}
 */
const flushActiveTimer = async (tabs) => {
  const active = await getActiveTabStart();
  if (!active) return tabs;

  const record = tabs[active.tabId];
  if (!record) {
    await setActiveTabStart(null);
    return tabs;
  }

  const updated = finaliseActiveTime(record, active.startedAt);
  await setActiveTabStart(null);
  return { ...tabs, [active.tabId]: updated };
};

/**
 * Extracts a concise, high-signal content snippet from the current page.
 * Priority: meta description → Open Graph description → h1/h2 headings → innerText fallback.
 * Runs inside the tab via executeScript — must be a self-contained function.
 * @returns {string}
 */
const extractPageContent = () => {
  const metaDesc =
    document.querySelector('meta[name="description"]')?.content?.trim() ?? '';
  const ogDesc =
    document.querySelector('meta[property="og:description"]')?.content?.trim() ?? '';
  const headings = Array.from(document.querySelectorAll('h1, h2'))
    .slice(0, 5)
    .map((h) => h.textContent?.trim())
    .filter(Boolean)
    .join(' · ');
  const structured = [metaDesc || ogDesc, headings].filter(Boolean).join(' | ');
  // Use structured metadata when it provides meaningful content; otherwise fall back to body text
  if (structured.length > 50) return structured.slice(0, 500);
  return document.body?.innerText?.slice(0, 500) ?? '';
};

/**
 * Injects extract script into a single tab.
 * @param {string} tabId
 * @param {Object.<string, import('./lib/tabTracker.js').TabRecord>} tabs
 * @returns {Promise<Object.<string, import('./lib/tabTracker.js').TabRecord>>}
 */
const captureExtract = async (tabId, tabs) => {
  const record = tabs[tabId];
  if (!record || record.sensitive || isSkippedUrl(record.url)) return tabs;

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: Number(tabId) },
      func: extractPageContent,
    });
    const extract = results?.[0]?.result ?? '';
    return { ...tabs, [tabId]: setExtract(record, extract) };
  } catch {
    // chrome:// pages, PDFs, etc — silently skip
    return tabs;
  }
};

// ─── onInstalled ──────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(() => {
  safe(async () => {
    await initStorage();
    await pruneArchive();
    await chrome.alarms.create(ALARM_NAMES.EXTRACT, {
      periodInMinutes: ALARM_INTERVAL_MINUTES,
    });
  });
});

// ─── onStartup ────────────────────────────────────────────────────────────────

chrome.runtime.onStartup.addListener(() => {
  safe(async () => {
    await chrome.alarms.create(ALARM_NAMES.EXTRACT, {
      periodInMinutes: ALARM_INTERVAL_MINUTES,
    });
  });
});

// ─── tabs.onCreated ───────────────────────────────────────────────────────────

chrome.tabs.onCreated.addListener((tab) => {
  safe(async () => {
    const record = createTabRecord(tab);
    if (!record) return;
    const tabs = await getTabs();
    await setTabs({ ...tabs, [record.id]: record });
  });
});

// ─── tabs.onActivated ────────────────────────────────────────────────────────

chrome.tabs.onActivated.addListener(({ tabId }) => {
  safe(async () => {
    let tabs = await getTabs();

    // Flush previous active timer
    tabs = await flushActiveTimer(tabs);

    const id = String(tabId);
    if (!tabs[id]) return;

    tabs[id] = touchLastActive(tabs[id]);
    await setTabs(tabs);
    await setActiveTabStart({ tabId: id, startedAt: Date.now() });
  });
});

// ─── tabs.onUpdated ───────────────────────────────────────────────────────────

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete') return;
  safe(async () => {
    const url = tab.url ?? '';
    if (!url || isSkippedUrl(url)) return;

    const tabs = await getTabs();
    const id = String(tabId);
    const record = tabs[id];

    if (!record) {
      // Tab was opened before the extension — create it now
      const newRecord = createTabRecord(tab);
      if (newRecord) await setTabs({ ...tabs, [id]: newRecord });
      return;
    }

    const updated = updateTabNavigation(record, url, tab.title ?? '');
    await setTabs({ ...tabs, [id]: updated });
  });
});

// ─── tabs.onRemoved ───────────────────────────────────────────────────────────

chrome.tabs.onRemoved.addListener((tabId) => {
  safe(async () => {
    let tabs = await getTabs();
    const id = String(tabId);
    if (!tabs[id]) return;

    // If this was the active tab, flush its timer first
    const active = await getActiveTabStart();
    if (active?.tabId === id) {
      tabs[id] = finaliseActiveTime(tabs[id], active.startedAt);
      await setActiveTabStart(null);
    }

    // Remove from live tabs (record is lost — it was already saved to last session on window close)
    const { [id]: _removed, ...remaining } = tabs;
    await setTabs(remaining);
  });
});

// ─── windows.onRemoved ───────────────────────────────────────────────────────

chrome.windows.onRemoved.addListener(() => {
  safe(async () => {
    // Check if any windows remain
    const windows = await chrome.windows.getAll();
    if (windows.length > 0) return;

    let tabs = await flushActiveTimer(await getTabs());
    const tabArray = tabsToArray(tabs);
    await setLastSessionTabs(tabArray);
    await setTabs({});
    await setActiveTabStart(null);
  });
});

// ─── alarms.onAlarm ───────────────────────────────────────────────────────────

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAMES.EXTRACT) {
    safe(handleExtractAlarm);
    return;
  }
  if (alarm.name.startsWith(ALARM_NAMES.LIVE_SNOOZE_PREFIX)) {
    safe(() => handleLiveSnoozeAlarm(alarm.name));
    return;
  }
  if (alarm.name.startsWith(ALARM_NAMES.SNOOZE_PREFIX)) {
    safe(() => handleSnoozeAlarm(alarm.name));
  }
});

/**
 * Captures extracts from all currently open, non-sensitive tabs.
 * @returns {Promise<void>}
 */
const handleExtractAlarm = async () => {
  let tabs = await getTabs();
  const chromeTabs = await chrome.tabs.query({ status: 'complete' });

  for (const tab of chromeTabs) {
    tabs = await captureExtract(String(tab.id), tabs);
  }

  await setTabs(tabs);
  await updateStaleBadge(tabs);
};

/**
 * Sets the extension badge to the count of unique stale task domains.
 * A domain is stale when all its open tabs haven't been active for
 * longer than STALE_TAB_THRESHOLD_MS. Clears the badge when nothing is stale.
 * @param {Object.<string, import('./lib/tabTracker.js').TabRecord>} tabs
 * @returns {Promise<void>}
 */
const updateStaleBadge = async (tabs) => {
  const now = Date.now();
  const staleDomains = new Set(
    Object.values(tabs)
      .filter((r) => r && !r.sensitive && (now - (r.lastActiveAt ?? now)) > CONFIG.STALE_TAB_THRESHOLD_MS)
      .map((r) => r.domain)
      .filter(Boolean)
  );
  const count = staleDomains.size;
  try {
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
    if (count > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: CONFIG.BADGE_COLOR_STALE });
    }
  } catch { /* ignore — badge API may not be available in all contexts */ }
};

/**
 * Reopens a snoozed cluster when its alarm fires.
 * @param {string} alarmName
 * @returns {Promise<void>}
 */
const handleSnoozeAlarm = async (alarmName) => {
  const { getClusters, setClusters } = await import('./lib/storage.js');
  const clusterId = alarmName.slice(ALARM_NAMES.SNOOZE_PREFIX.length);
  const clusters = await getClusters();
  const cluster = clusters.find((c) => c.id === clusterId);
  if (!cluster) return;

  const lastSession = await (await import('./lib/storage.js')).getLastSessionTabs();
  const tabsMap = Object.fromEntries(lastSession.map((t) => [t.id, t]));

  for (const tabId of cluster.tabIds) {
    const record = tabsMap[tabId];
    if (record?.url) {
      try {
        await chrome.tabs.create({ url: record.url });
      } catch {
        // ignore
      }
    }
  }

  const updated = clusters.map((c) =>
    c.id === clusterId ? { ...c, status: 'reopened' } : c
  );
  await setClusters(updated);
};

/**
 * Reopens a live-snoozed cluster of tabs when its alarm fires.
 * @param {string} alarmName
 * @returns {Promise<void>}
 */
const handleLiveSnoozeAlarm = async (alarmName) => {
  const { getSnoozeQueue, removeFromSnoozeQueue } = await import('./lib/storage.js');
  const id = alarmName.slice(ALARM_NAMES.LIVE_SNOOZE_PREFIX.length);
  const queue = await getSnoozeQueue();
  const entry = queue.find((e) => e.id === id);
  if (!entry) return;

  for (const url of entry.tabUrls) {
    try { await chrome.tabs.create({ url }); } catch { /* skip */ }
  }

  await removeFromSnoozeQueue(id);
};

// ─── runtime.onMessage ───────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'GET_ARCHIVE_URL') {
    sendResponse({ url: chrome.runtime.getURL('archive.html') });
    return true;
  }
});
