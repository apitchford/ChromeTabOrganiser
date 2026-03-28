/**
 * @fileoverview All chrome.storage read/write operations.
 * This is the ONLY file that may call chrome.storage directly.
 */

import { CONFIG } from './config.js';

const { STORAGE_KEYS } = CONFIG;

// ─── Generic helpers ────────────────────────────────────────────────────────

/**
 * Reads one or more keys from chrome.storage.local.
 * @param {string|string[]} keys
 * @returns {Promise<Object>}
 */
const get = (keys) =>
  new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (result) => {
      if (chrome.runtime.lastError) return reject(chrome.runtime.lastError);
      resolve(result);
    });
  });

/**
 * Writes an object to chrome.storage.local.
 * @param {Object} items
 * @returns {Promise<void>}
 */
const set = (items) =>
  new Promise((resolve, reject) => {
    chrome.storage.local.set(items, () => {
      if (chrome.runtime.lastError) return reject(chrome.runtime.lastError);
      resolve();
    });
  });

// ─── Tab records ────────────────────────────────────────────────────────────

/**
 * @returns {Promise<Object.<string, import('./tabTracker.js').TabRecord>>}
 */
export const getTabs = async () => {
  const result = await get(STORAGE_KEYS.TABS);
  return result[STORAGE_KEYS.TABS] ?? {};
};

/**
 * @param {Object.<string, import('./tabTracker.js').TabRecord>} tabs
 * @returns {Promise<void>}
 */
export const setTabs = (tabs) => set({ [STORAGE_KEYS.TABS]: tabs });

// ─── Clusters ────────────────────────────────────────────────────────────────

/**
 * @returns {Promise<import('./clustering.js').Cluster[]>}
 */
export const getClusters = async () => {
  const result = await get(STORAGE_KEYS.CLUSTERS);
  return result[STORAGE_KEYS.CLUSTERS] ?? [];
};

/**
 * @param {import('./clustering.js').Cluster[]} clusters
 * @returns {Promise<void>}
 */
export const setClusters = (clusters) =>
  set({ [STORAGE_KEYS.CLUSTERS]: clusters });

// ─── Archive ─────────────────────────────────────────────────────────────────

/**
 * @returns {Promise<import('./summariser.js').ArchivedTab[]>}
 */
export const getArchive = async () => {
  const result = await get(STORAGE_KEYS.ARCHIVE);
  return result[STORAGE_KEYS.ARCHIVE] ?? [];
};

/**
 * @param {import('./summariser.js').ArchivedTab[]} archive
 * @returns {Promise<void>}
 */
export const setArchive = (archive) =>
  set({ [STORAGE_KEYS.ARCHIVE]: archive });

/**
 * Appends new ArchivedTab records to the archive.
 * @param {import('./summariser.js').ArchivedTab[]} newTabs
 * @returns {Promise<void>}
 */
export const appendToArchive = async (newTabs) => {
  const existing = await getArchive();
  await setArchive([...existing, ...newTabs]);
};

// ─── API key ──────────────────────────────────────────────────────────────────

/**
 * @returns {Promise<string|null>}
 */
export const getApiKey = async () => {
  const result = await get(STORAGE_KEYS.API_KEY);
  return result[STORAGE_KEYS.API_KEY] ?? null;
};

/**
 * @param {string} key
 * @returns {Promise<void>}
 */
export const setApiKey = (key) => set({ [STORAGE_KEYS.API_KEY]: key });

// ─── Last session ─────────────────────────────────────────────────────────────

/**
 * @returns {Promise<import('./tabTracker.js').TabRecord[]>}
 */
export const getLastSessionTabs = async () => {
  const result = await get(STORAGE_KEYS.LAST_SESSION_TABS);
  return result[STORAGE_KEYS.LAST_SESSION_TABS] ?? [];
};

/**
 * @param {import('./tabTracker.js').TabRecord[]} tabs
 * @returns {Promise<void>}
 */
export const setLastSessionTabs = (tabs) =>
  set({ [STORAGE_KEYS.LAST_SESSION_TABS]: tabs });

// ─── Active tab timing ────────────────────────────────────────────────────────

/**
 * @returns {Promise<{tabId: string, startedAt: number}|null>}
 */
export const getActiveTabStart = async () => {
  const result = await get(STORAGE_KEYS.ACTIVE_TAB_START);
  return result[STORAGE_KEYS.ACTIVE_TAB_START] ?? null;
};

/**
 * @param {{tabId: string, startedAt: number}|null} data
 * @returns {Promise<void>}
 */
export const setActiveTabStart = (data) =>
  set({ [STORAGE_KEYS.ACTIVE_TAB_START]: data });

// ─── Live snooze queue ────────────────────────────────────────────────────────

/**
 * @typedef {Object} SnoozeQueueEntry
 * @property {string} id
 * @property {string} label
 * @property {string} description
 * @property {string[]} tabUrls
 * @property {number} snoozeUntil
 */

/**
 * @returns {Promise<SnoozeQueueEntry[]>}
 */
export const getSnoozeQueue = async () => {
  const result = await get(STORAGE_KEYS.SNOOZE_QUEUE);
  return result[STORAGE_KEYS.SNOOZE_QUEUE] ?? [];
};

/**
 * @param {SnoozeQueueEntry} entry
 * @returns {Promise<void>}
 */
export const appendToSnoozeQueue = async (entry) => {
  const existing = await getSnoozeQueue();
  await set({ [STORAGE_KEYS.SNOOZE_QUEUE]: [...existing, entry] });
};

/**
 * @param {string} id
 * @returns {Promise<void>}
 */
export const removeFromSnoozeQueue = async (id) => {
  const existing = await getSnoozeQueue();
  await set({ [STORAGE_KEYS.SNOOZE_QUEUE]: existing.filter((e) => e.id !== id) });
};

// ─── Tab summary cache ────────────────────────────────────────────────────────

/**
 * @typedef {Object} TabSummaryEntry
 * @property {string} url     — URL at time of analysis
 * @property {string} summary
 * @property {'close'|'keep'} action
 * @property {string} reason
 */

/**
 * @typedef {Object.<string, TabSummaryEntry>} TabSummaryCache — tabId → entry
 */

/** @returns {Promise<TabSummaryCache>} */
export const getTabSummaryCache = async () => {
  const result = await get(STORAGE_KEYS.TAB_SUMMARY_CACHE);
  return result[STORAGE_KEYS.TAB_SUMMARY_CACHE] ?? {};
};

/** @param {TabSummaryCache} cache */
export const setTabSummaryCache = (cache) =>
  set({ [STORAGE_KEYS.TAB_SUMMARY_CACHE]: cache });

// ─── Eval state ───────────────────────────────────────────────────────────────

/**
 * @typedef {Object} EvalState
 * @property {import('./evaluator.js').EvalResult} result
 * @property {Object.<string, string>} analyzedUrls  — tabId → URL at time of analysis
 */

/**
 * @returns {Promise<EvalState|null>}
 */
export const getEvalState = async () => {
  const result = await get(STORAGE_KEYS.EVAL_STATE);
  return result[STORAGE_KEYS.EVAL_STATE] ?? null;
};

/**
 * @param {EvalState} state
 * @returns {Promise<void>}
 */
export const setEvalState = (state) => set({ [STORAGE_KEYS.EVAL_STATE]: state });

// ─── Tooltip preference ───────────────────────────────────────────────────────

/** @returns {Promise<boolean>} */
export const getTooltipsEnabled = async () => {
  const result = await get(STORAGE_KEYS.TOOLTIPS_ENABLED);
  return result[STORAGE_KEYS.TOOLTIPS_ENABLED] ?? true;
};

/** @param {boolean} enabled */
export const setTooltipsEnabled = (enabled) =>
  set({ [STORAGE_KEYS.TOOLTIPS_ENABLED]: enabled });

// ─── Data retention ───────────────────────────────────────────────────────────

/**
 * Removes archived tabs older than ARCHIVE_RETENTION_DAYS.
 * Called on install and periodically to limit stored browsing history.
 * @returns {Promise<number>} number of entries removed
 */
export const pruneArchive = async () => {
  const cutoff = Date.now() - CONFIG.ARCHIVE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const all = await getArchive();
  const kept = all.filter((e) => e.archivedAt > cutoff);
  if (kept.length < all.length) await setArchive(kept);
  return all.length - kept.length;
};

// ─── Init ─────────────────────────────────────────────────────────────────────

/**
 * Initialises all storage keys to their defaults if not already set.
 * @returns {Promise<void>}
 */
export const initStorage = async () => {
  const result = await get(Object.values(STORAGE_KEYS));
  const defaults = {};
  if (result[STORAGE_KEYS.TABS] === undefined) defaults[STORAGE_KEYS.TABS] = {};
  if (result[STORAGE_KEYS.CLUSTERS] === undefined) defaults[STORAGE_KEYS.CLUSTERS] = [];
  if (result[STORAGE_KEYS.ARCHIVE] === undefined) defaults[STORAGE_KEYS.ARCHIVE] = [];
  if (result[STORAGE_KEYS.LAST_SESSION_TABS] === undefined) defaults[STORAGE_KEYS.LAST_SESSION_TABS] = [];
  if (result[STORAGE_KEYS.ACTIVE_TAB_START] === undefined) defaults[STORAGE_KEYS.ACTIVE_TAB_START] = null;
  if (Object.keys(defaults).length > 0) await set(defaults);
};
