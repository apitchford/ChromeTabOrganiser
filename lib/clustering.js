/**
 * @fileoverview Claude API call for clustering tabs into task groups.
 */

import { CONFIG } from './config.js';
import { generateId } from './utils.js';

/**
 * @typedef {Object} Cluster
 * @property {string} id
 * @property {string} label
 * @property {string} description
 * @property {string[]} tabIds
 * @property {boolean} timeSensitive
 * @property {'pending'|'reopened'|'archived'|'snoozed'} status
 * @property {number|null} snoozeUntil
 */

// Wrapped in an array so Anthropic can cache it between calls made within 5 minutes.
const SYSTEM_PROMPT = [
  {
    type: 'text',
    text:
      'You are a tab clustering assistant. Given a list of browser tabs, ' +
      'group them into distinct tasks or topics the user was probably working on. ' +
      'Respond ONLY with valid JSON — no markdown, no preamble.',
    cache_control: { type: 'ephemeral' },
  },
];

/**
 * Builds the minimal payload sent to Claude (no URLs, no sensitive data).
 * @param {import('./tabTracker.js').TabRecord[]} records
 * @returns {{id:string, title:string, domain:string, extract:string}[]}
 */
const buildPayload = (records) =>
  records
    .filter((r) => !r.sensitive)
    .map(({ id, title, domain, extract }) => ({ id, title, domain, extract }));

/**
 * Calls the Claude API with a timeout.
 * @param {Object} body
 * @param {string} apiKey
 * @returns {Promise<Response>}
 */
const fetchWithTimeout = (body, apiKey) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.API_TIMEOUT_MS);
  return fetch(CONFIG.CLAUDE_API_URL, {
    method: 'POST',
    signal: controller.signal,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify(body),
  }).finally(() => clearTimeout(timer));
};

/**
 * Validates that the parsed response has the expected shape.
 * @param {unknown} parsed
 * @returns {boolean}
 */
const isValidResponse = (parsed) =>
  parsed &&
  typeof parsed === 'object' &&
  Array.isArray(parsed.clusters) &&
  parsed.clusters.every(
    (c) =>
      typeof c.label === 'string' &&
      typeof c.description === 'string' &&
      Array.isArray(c.tabIds)
  );

/**
 * Builds a fallback cluster containing all tab IDs.
 * @param {import('./tabTracker.js').TabRecord[]} records
 * @returns {Cluster[]}
 */
const fallbackCluster = (records) => [
  {
    id: generateId(),
    label: 'Previous session',
    description: 'Your tabs from the last session.',
    tabIds: records.map((r) => r.id),
    timeSensitive: false,
    status: 'pending',
    snoozeUntil: null,
  },
];

/**
 * Parses and enriches raw Claude clusters into full Cluster objects.
 * @param {{label:string, description:string, tabIds:string[], timeSensitive:boolean}[]} raw
 * @returns {Cluster[]}
 */
const enrichClusters = (raw) =>
  raw.map((c) => ({
    id: generateId(),
    label: c.label,
    description: c.description,
    tabIds: c.tabIds,
    timeSensitive: Boolean(c.timeSensitive),
    status: 'pending',
    snoozeUntil: null,
  }));

/**
 * Calls Claude to cluster tab records into task groups.
 * @param {import('./tabTracker.js').TabRecord[]} tabRecords
 * @param {string} apiKey
 * @returns {Promise<Cluster[]>}
 */
export const clusterTabs = async (tabRecords, apiKey) => {
  const payload = buildPayload(tabRecords);
  if (payload.length === 0) return fallbackCluster(tabRecords);

  try {
    const response = await fetchWithTimeout(
      {
        model: CONFIG.CLAUDE_MODEL,
        max_tokens: CONFIG.CLUSTER_MAX_TOKENS,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: JSON.stringify(payload) }],
      },
      apiKey
    );

    if (!response.ok) throw new Error(`API error: ${response.status}`);

    const data = await response.json();
    const text = data?.content?.[0]?.text ?? '';
    const parsed = JSON.parse(text);

    if (!isValidResponse(parsed)) throw new Error('Invalid response shape');

    return enrichClusters(parsed.clusters);
  } catch (err) {
    console.error('[TabMemory] clusterTabs failed:', err);
    return fallbackCluster(tabRecords);
  }
};
