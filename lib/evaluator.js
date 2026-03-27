/**
 * @fileoverview Two-phase tab evaluation pipeline.
 *
 * Phase 1 — Haiku (streaming, per-tab, domain-deduplicated):
 *   Generates a summary, close/keep recommendation, and reason for each new tab.
 *   Cached per tabId+URL so unchanged tabs are never re-sent.
 *
 * Phase 2 — Sonnet (cached system prompt):
 *   Clusters all tabs (using compact summaries, no raw page extracts) into tasks.
 *
 * Both phases use `cache_control: ephemeral` on their system prompts to reduce
 * repeated input-token costs across calls within the same 5-minute window.
 */

import { CONFIG } from './config.js';
import { domainOf, isSensitive, isSkippedUrl } from './utils.js';

/**
 * @typedef {Object} TabSuggestion
 * @property {string} tabId
 * @property {string} summary
 * @property {'close'|'keep'} action
 * @property {string} reason
 */

/**
 * @typedef {Object} EvalCluster
 * @property {string} label
 * @property {string} description
 * @property {TabSuggestion[]} tabs
 */

/**
 * @typedef {Object} EvalResult
 * @property {EvalCluster[]} clusters
 * @property {TabSuggestion[]} unclustered
 */

// ─── System prompts (cached) ──────────────────────────────────────────────────

/**
 * Phase 1 system prompt — sent to Haiku. Format spec is included here so it
 * stays constant and gets cache hits on repeated calls.
 */
const SUMMARISE_SYSTEM = [
  {
    type: 'text',
    text:
      'You are a browser productivity assistant. Analyze the given browser tabs. ' +
      'For each tab write a 1-2 sentence summary of what the user is doing on that page, ' +
      'and decide whether to recommend closing it (not actively needed) or keeping it, ' +
      'with a one-sentence reason. ' +
      'Respond ONLY with a JSON array — no markdown, no preamble, no extra keys.\n' +
      'Format: [{"tabId":string,"summary":string,"action":"close"|"keep","reason":string}]',
    cache_control: { type: 'ephemeral' },
  },
];

/**
 * Phase 2 system prompt — sent to Sonnet. Format spec is included here.
 */
const CLUSTER_SYSTEM = [
  {
    type: 'text',
    text:
      'You are a browser productivity assistant. Group the given browser tabs into distinct ' +
      'task clusters that represent what the user is working on. ' +
      'Each cluster should be one coherent task or topic. ' +
      'Use structural signals as strong clustering hints: tabs sharing the same windowId are ' +
      'likely related; tabs whose openerTabId matches another tab\'s id are directly related. ' +
      'Respond ONLY with valid JSON — no markdown, no preamble.\n' +
      'Format: {"clusters":[{"label":"3-5 word task name","description":"one sentence","tabIds":[string]}],"unclustered":[string]}',
    cache_control: { type: 'ephemeral' },
  },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Strips markdown code fences Claude sometimes wraps JSON in. */
const stripFences = (text) =>
  text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();

/**
 * @typedef {Object} TokenUsage
 * @property {number} inputTokens
 * @property {number} outputTokens
 * @property {number} cacheCreationTokens  — tokens written to the prompt cache
 * @property {number} cacheReadTokens      — tokens served from the prompt cache
 */

/** @returns {TokenUsage} */
const zeroUsage = () => ({ inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 });

/**
 * Streams a Claude API request via SSE, calling onChunk with accumulated text.
 * Token usage is captured from `message_start` and `message_delta` events.
 * @param {Object} body
 * @param {string} apiKey
 * @param {(accumulated: string) => void} [onChunk]
 * @returns {Promise<{ text: string, usage: TokenUsage }>}
 */
const streamText = async (body, apiKey, onChunk) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.EVAL_TIMEOUT_MS);

  const response = await fetch(CONFIG.CLAUDE_API_URL, {
    method: 'POST',
    signal: controller.signal,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({ ...body, stream: true }),
  });

  clearTimeout(timer);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(`API ${response.status}: ${err?.error?.message ?? 'unknown error'}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let accumulated = '';
  let buffer = '';
  const usage = zeroUsage();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6).trim();
        if (data === '[DONE]') break;
        try {
          const event = JSON.parse(data);
          if (event.type === 'message_start' && event.message?.usage) {
            const u = event.message.usage;
            usage.inputTokens = u.input_tokens ?? 0;
            usage.cacheCreationTokens = u.cache_creation_input_tokens ?? 0;
            usage.cacheReadTokens = u.cache_read_input_tokens ?? 0;
          } else if (event.type === 'message_delta' && event.usage) {
            usage.outputTokens = event.usage.output_tokens ?? 0;
          } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
            accumulated += event.delta.text;
            onChunk?.(accumulated);
          }
        } catch { /* skip malformed SSE events */ }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return { text: accumulated, usage };
};

/**
 * Non-streaming fetch for Phase 2 (Sonnet clustering).
 * @param {Object} body
 * @param {string} apiKey
 * @returns {Promise<{ text: string, usage: TokenUsage }>}
 */
const fetchText = async (body, apiKey) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.EVAL_TIMEOUT_MS);

  try {
    const response = await fetch(CONFIG.CLAUDE_API_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(`API ${response.status}: ${err?.error?.message ?? 'unknown error'}`);
    }

    const data = await response.json();
    const text = data?.content?.[0]?.text ?? '';
    const u = data?.usage ?? {};
    const usage = {
      inputTokens: u.input_tokens ?? 0,
      outputTokens: u.output_tokens ?? 0,
      cacheCreationTokens: u.cache_creation_input_tokens ?? 0,
      cacheReadTokens: u.cache_read_input_tokens ?? 0,
    };
    return { text, usage };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Extracts complete JSON objects `{...}` from a partial JSON text stream.
 * Uses bracket depth tracking with string-literal awareness.
 * @param {string} text
 * @returns {Object[]}
 */
const extractCompleteObjects = (text) => {
  const results = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && inString) { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;

    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0 && start !== -1) {
        try { results.push(JSON.parse(text.slice(start, i + 1))); } catch { /* partial */ }
        start = -1;
      }
    }
  }
  return results;
};

// ─── Phase 1: Haiku per-tab summarisation ────────────────────────────────────

/**
 * Builds the payload for the Haiku summarisation call.
 * Domain deduplication: only the most-recently-active tab per domain gets its
 * full extract included; others send an empty extract to save input tokens.
 *
 * @param {chrome.tabs.Tab[]} chromeTabs
 * @param {Object.<string, import('./tabTracker.js').TabRecord>} tabRecords
 * @returns {{id:string,title:string,domain:string,extract:string,idleMinutes:number|null,domainGroup?:number}[]}
 */
const buildSummaryPayload = (chromeTabs, tabRecords) => {
  // Group tabs by domain, then sort each group most-recently-active first
  /** @type {Object.<string, chrome.tabs.Tab[]>} */
  const byDomain = {};
  for (const t of chromeTabs) {
    const d = domainOf(t.url ?? '');
    if (!byDomain[d]) byDomain[d] = [];
    byDomain[d].push(t);
  }
  for (const group of Object.values(byDomain)) {
    group.sort((a, b) => {
      const ra = tabRecords[String(a.id)]?.lastActiveAt ?? 0;
      const rb = tabRecords[String(b.id)]?.lastActiveAt ?? 0;
      return rb - ra;
    });
  }

  const now = Date.now();
  return chromeTabs.map((t) => {
    const id = String(t.id);
    const domain = domainOf(t.url ?? '');
    const record = tabRecords[id];
    const group = byDomain[domain] ?? [];
    const isPrimary = group[0]?.id === t.id;
    const idleMinutes = record?.lastActiveAt
      ? Math.round((now - record.lastActiveAt) / 60000)
      : null;
    const extract = isPrimary
      ? (record?.extract ?? '').slice(0, CONFIG.EVAL_EXTRACT_CHARS)
      : '';

    return {
      id,
      title: t.title ?? '',
      domain,
      extract,
      idleMinutes,
      ...(group.length > 1 ? { domainGroup: group.length } : {}),
    };
  });
};

/**
 * Calls Haiku (streaming) to summarise a set of tabs.
 * Returns a flat array of TabSuggestion-like objects (without cluster info).
 *
 * @param {chrome.tabs.Tab[]} chromeTabs — only the tabs that need new summaries
 * @param {Object.<string, import('./tabTracker.js').TabRecord>} tabRecords
 * @param {string} apiKey
 * @param {(msg: string) => void} [onProgress]
 * @returns {Promise<{tabId:string,summary:string,action:'close'|'keep',reason:string}[]>}
 */
const summariseTabs = async (chromeTabs, tabRecords, apiKey, onProgress) => {
  const payload = buildSummaryPayload(chromeTabs, tabRecords);
  if (payload.length === 0) return { summaries: [], usage: zeroUsage() };

  const seenIds = new Set();
  let count = 0;
  const total = payload.length;

  const { text: accumulated, usage } = await streamText(
    {
      model: CONFIG.CLAUDE_MODEL_FAST,
      max_tokens: CONFIG.EVAL_MAX_TOKENS,
      system: SUMMARISE_SYSTEM,
      messages: [{ role: 'user', content: JSON.stringify(payload) }],
    },
    apiKey,
    (text) => {
      // Fire progress as each complete JSON object appears in the stream
      const objs = extractCompleteObjects(text);
      let newFound = 0;
      for (const o of objs) {
        if (o.tabId && !seenIds.has(o.tabId)) {
          seenIds.add(o.tabId);
          newFound++;
        }
      }
      if (newFound > 0) {
        count += newFound;
        onProgress?.(`Summarised ${count} of ${total} tab${total !== 1 ? 's' : ''}…`);
      }
    }
  );

  const parsed = JSON.parse(stripFences(accumulated));
  if (!Array.isArray(parsed)) throw new Error('Expected array from Haiku summarise call');
  const summaries = parsed.filter(
    (s) => typeof s.tabId === 'string' && typeof s.summary === 'string' &&
           (s.action === 'close' || s.action === 'keep') && typeof s.reason === 'string'
  );
  return { summaries, usage };
};

// ─── Phase 2: Sonnet clustering ───────────────────────────────────────────────

/**
 * Calls Sonnet to cluster tabs using their pre-computed summaries.
 * Input is compact (no page extracts), so this call is much cheaper than
 * a full summarise+cluster call.
 *
 * @param {{tabId:string,title:string,domain:string,summary:string,action:string,idleMinutes:number|null}[]} tabData
 * @param {string} apiKey
 * @returns {Promise<{clusters:{label:string,description:string,tabIds:string[]}[], unclustered:string[]}>}
 */
const clusterSummaries = async (tabData, apiKey) => {
  if (tabData.length === 0) return { clustering: { clusters: [], unclustered: [] }, usage: zeroUsage() };

  const { text, usage } = await fetchText(
    {
      model: CONFIG.CLAUDE_MODEL,
      max_tokens: CONFIG.EVAL_MAX_TOKENS,
      system: CLUSTER_SYSTEM,
      messages: [{ role: 'user', content: JSON.stringify(tabData) }],
    },
    apiKey
  );

  const parsed = JSON.parse(stripFences(text));
  if (!Array.isArray(parsed?.clusters) || !Array.isArray(parsed?.unclustered)) {
    throw new Error(`Unexpected clustering response shape: ${JSON.stringify(parsed).slice(0, 200)}`);
  }
  return { clustering: parsed, usage };
};

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Evaluates all currently open tabs using a two-phase pipeline.
 *
 * The `summaryCache` allows skipping Haiku for tabs whose URL hasn't changed.
 * Pass `{}` on first run; persist and pass the returned `summaryCache` on subsequent calls.
 *
 * @param {chrome.tabs.Tab[]} chromeTabs
 * @param {Object.<string, import('./tabTracker.js').TabRecord>} tabRecords
 * @param {string} apiKey
 * @param {import('../lib/storage.js').TabSummaryCache} [summaryCache]
 * @param {{ onProgress?: (msg: string) => void }} [opts]
 * @returns {Promise<{ result: EvalResult, summaryCache: import('../lib/storage.js').TabSummaryCache }>}
 */
export const evaluateOpenTabs = async (chromeTabs, tabRecords, apiKey, summaryCache = {}, opts = {}) => {
  const { onProgress } = opts;

  // Filter to analysable tabs (not sensitive, not browser-internal, within cap)
  const analysable = chromeTabs
    .filter((t) => { const u = t.url ?? ''; return u && !isSkippedUrl(u) && !isSensitive(u); })
    .slice(0, CONFIG.EVAL_MAX_TABS);

  if (analysable.length === 0) {
    return { result: { clusters: [], unclustered: [] }, summaryCache, usage: { haiku: zeroUsage(), sonnet: zeroUsage() } };
  }

  // ── Phase 1: Haiku summaries for tabs not already cached ──────────────────
  const needsSummary = analysable.filter((t) => {
    const cached = summaryCache[String(t.id)];
    return !cached || cached.url !== (t.url ?? '');
  });

  let updatedCache = { ...summaryCache };
  let haikuUsage = zeroUsage();

  if (needsSummary.length > 0) {
    onProgress?.(`Summarising ${needsSummary.length} tab${needsSummary.length !== 1 ? 's' : ''}…`);
    const urlMap = Object.fromEntries(chromeTabs.map((t) => [String(t.id), t.url ?? '']));
    const { summaries: newSummaries, usage } = await summariseTabs(needsSummary, tabRecords, apiKey, onProgress);
    haikuUsage = usage;

    for (const s of newSummaries) {
      updatedCache[s.tabId] = {
        url: urlMap[s.tabId] ?? '',
        summary: s.summary,
        action: s.action,
        reason: s.reason,
      };
    }

    // Show Haiku token count before moving to Phase 2
    onProgress?.('Grouping into tasks…', haikuUsage);
  } else {
    onProgress?.('Grouping into tasks…', null);
  }

  // ── Phase 2: Sonnet clustering using compact summary data ─────────────────
  const now = Date.now();

  const allTabData = analysable.map((t) => {
    const s = updatedCache[String(t.id)];
    if (!s) return null;
    const record = tabRecords[String(t.id)];
    return {
      tabId: String(t.id),
      title: t.title ?? '',
      domain: domainOf(t.url ?? ''),
      summary: s.summary,
      action: s.action,
      idleMinutes: record?.lastActiveAt ? Math.round((now - record.lastActiveAt) / 60000) : null,
      // Structural signals: help Claude group tabs that are architecturally related
      windowId: t.windowId ?? null,
      openerTabId: record?.openerTabId ?? null,
    };
  }).filter(Boolean);

  const { clustering, usage: sonnetUsage } = await clusterSummaries(allTabData, apiKey);

  // Reconstruct full EvalResult: cluster assignments + summary cache lookup
  const result = {
    clusters: clustering.clusters.map((c) => ({
      label: c.label,
      description: c.description,
      tabs: (c.tabIds ?? []).map((id) => {
        const s = updatedCache[id];
        return s ? { tabId: id, summary: s.summary, action: s.action, reason: s.reason } : null;
      }).filter(Boolean),
    })).filter((c) => c.tabs.length > 0),
    unclustered: (clustering.unclustered ?? []).map((id) => {
      const s = updatedCache[id];
      return s ? { tabId: id, summary: s.summary, action: s.action, reason: s.reason } : null;
    }).filter(Boolean),
  };

  return { result, summaryCache: updatedCache, usage: { haiku: haikuUsage, sonnet: sonnetUsage } };
};
