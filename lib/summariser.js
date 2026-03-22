/**
 * @fileoverview Claude API call for summarising individual tabs.
 */

import { CONFIG } from './config.js';
import { generateId } from './utils.js';

/**
 * @typedef {Object} ArchivedTab
 * @property {string} id
 * @property {string} url
 * @property {string} title
 * @property {string} domain
 * @property {string} summary
 * @property {string[]} keyPoints
 * @property {number} archivedAt
 * @property {string|null} clusterId
 */

// Wrapped in an array so Anthropic can cache it between calls made within 5 minutes.
const SYSTEM_PROMPT = [
  {
    type: 'text',
    text: 'You are a concise web page summariser.',
    cache_control: { type: 'ephemeral' },
  },
];

const USER_PROMPT = (record) =>
  `Summarise this page in 2-3 sentences and extract 3 key points as a JSON array.\n` +
  `Respond ONLY with JSON: { "summary": string, "keyPoints": string[] }\n\n` +
  `Title: ${record.title}\nDomain: ${record.domain}\nContent: ${record.extract}`;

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
 * Parses the Claude response into { summary, keyPoints }.
 * @param {string} text
 * @param {string} fallbackTitle
 * @returns {{summary: string, keyPoints: string[]}}
 */
const parseResponse = (text, fallbackTitle) => {
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed.summary === 'string' && Array.isArray(parsed.keyPoints)) {
      return { summary: parsed.summary, keyPoints: parsed.keyPoints };
    }
  } catch {
    // fall through
  }
  return { summary: fallbackTitle, keyPoints: [] };
};

/**
 * Summarises a tab using Claude and returns an ArchivedTab record.
 * @param {import('./tabTracker.js').TabRecord} tabRecord
 * @param {string} apiKey
 * @param {string|null} clusterId
 * @returns {Promise<ArchivedTab>}
 */
export const summariseTab = async (tabRecord, apiKey, clusterId = null) => {
  const base = {
    id: generateId(),
    url: tabRecord.url,
    title: tabRecord.title,
    domain: tabRecord.domain,
    archivedAt: Date.now(),
    clusterId,
  };

  try {
    const response = await fetchWithTimeout(
      {
        model: CONFIG.CLAUDE_MODEL,
        max_tokens: CONFIG.SUMMARY_MAX_TOKENS,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: USER_PROMPT(tabRecord) }],
      },
      apiKey
    );

    if (!response.ok) throw new Error(`API error: ${response.status}`);

    const data = await response.json();
    const text = data?.content?.[0]?.text ?? '';
    const { summary, keyPoints } = parseResponse(text, tabRecord.title);

    return { ...base, summary, keyPoints };
  } catch (err) {
    console.error('[TabMemory] summariseTab failed:', err);
    return { ...base, summary: tabRecord.title, keyPoints: [] };
  }
};
