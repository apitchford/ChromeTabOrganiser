/**
 * @fileoverview Tab lifecycle logic — pure functions where possible.
 */

import { domainOf, isSensitive, isSkippedUrl } from './utils.js';
import { generateId } from './utils.js';

/**
 * @typedef {Object} TabRecord
 * @property {string} id
 * @property {string} url
 * @property {string} title
 * @property {string} domain
 * @property {number} openedAt
 * @property {number} lastActiveAt
 * @property {number} totalActiveMs
 * @property {string} extract
 * @property {boolean} sensitive
 * @property {number} windowId          — Chrome window the tab belongs to
 * @property {string|null} openerTabId  — tab that opened this one, if known
 */

/**
 * Creates a new TabRecord from a chrome.tabs.Tab object.
 * @param {chrome.tabs.Tab} tab
 * @returns {TabRecord|null} null if the URL should be skipped
 */
export const createTabRecord = (tab) => {
  const url = tab.url ?? tab.pendingUrl ?? '';
  if (!url || isSkippedUrl(url)) return null;
  const now = Date.now();
  return {
    id: String(tab.id),
    url,
    title: tab.title ?? '',
    domain: domainOf(url),
    openedAt: now,
    lastActiveAt: now,
    totalActiveMs: 0,
    extract: '',
    sensitive: isSensitive(url),
    windowId: tab.windowId ?? 0,
    openerTabId: tab.openerTabId != null ? String(tab.openerTabId) : null,
  };
};

/**
 * Returns a copy of the record updated with new url/title/domain.
 * @param {TabRecord} record
 * @param {string} url
 * @param {string} title
 * @returns {TabRecord}
 */
export const updateTabNavigation = (record, url, title) => ({
  ...record,
  url,
  title,
  domain: domainOf(url),
  sensitive: isSensitive(url),
});

/**
 * Returns the accumulated active ms given a start time.
 * @param {TabRecord} record
 * @param {number} startedAt
 * @returns {number}
 */
export const computeActiveMs = (record, startedAt) =>
  (record.totalActiveMs ?? 0) + (Date.now() - startedAt);

/**
 * Returns the record with totalActiveMs updated.
 * @param {TabRecord} record
 * @param {number} startedAt
 * @returns {TabRecord}
 */
export const finaliseActiveTime = (record, startedAt) => ({
  ...record,
  totalActiveMs: computeActiveMs(record, startedAt),
  lastActiveAt: Date.now(),
});

/**
 * Returns the record with lastActiveAt updated to now.
 * @param {TabRecord} record
 * @returns {TabRecord}
 */
export const touchLastActive = (record) => ({
  ...record,
  lastActiveAt: Date.now(),
});

/**
 * Returns a copy of the record with an extract stored.
 * @param {TabRecord} record
 * @param {string} extract
 * @returns {TabRecord}
 */
export const setExtract = (record, extract) => ({ ...record, extract });

/**
 * Converts a tab records map to an array, filtering out records without URLs.
 * @param {Object.<string, TabRecord>} tabs
 * @returns {TabRecord[]}
 */
export const tabsToArray = (tabs) =>
  Object.values(tabs).filter((t) => t && t.url);
