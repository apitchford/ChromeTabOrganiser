/**
 * @fileoverview UI logic for the TabMemory welcome-back panel.
 */

import { CONFIG } from './lib/config.js';
import {
  getLastSessionTabs,
  getClusters,
  setClusters,
  getApiKey,
  setApiKey,
  getArchive,
  appendToArchive,
  setLastSessionTabs,
  appendToSnoozeQueue,
  getSnoozeQueue,
  removeFromSnoozeQueue,
  getTabs,
  getEvalState,
  setEvalState,
  getTabSummaryCache,
  setTabSummaryCache,
  getTooltipsEnabled,
  setTooltipsEnabled,
} from './lib/storage.js';
import { clusterTabs } from './lib/clustering.js';
import { summariseTab } from './lib/summariser.js';
import { evaluateOpenTabs } from './lib/evaluator.js';
import { truncate, timeAgo, generateId, letterAvatar, domainOf, isSkippedUrl, isSensitive } from './lib/utils.js';

const { TAB_PILL_MAX, TAB_PILL_TRUNCATE, SNOOZE_TONIGHT_HOUR, SNOOZE_TOMORROW_HOUR, SNOOZE_WEEKEND_HOUR, ALARM_NAMES } = CONFIG;

// Warm notebook marker palette — muted, considered, like coloured bookmarks
const CLUSTER_COLORS = ['#6b88c7', '#6fa882', '#c4882c', '#c46450', '#7298a8', '#b07898', '#4e9e97'];

// Maps our hex cluster colours to the nearest Chrome tab group colour token.
const CHROME_GROUP_COLORS = ['blue', 'green', 'orange', 'red', 'cyan', 'pink', 'teal'];

// ─── Tab change detection ─────────────────────────────────────────────────────

/**
 * Returns a deterministic string representing the set of open analysable tabs.
 * Identical output means nothing has changed; skip all API calls.
 * @param {chrome.tabs.Tab[]} chromeTabs
 * @returns {string}
 */
const computeTabsHash = (chromeTabs) =>
  chromeTabs
    .filter((t) => { const u = t.url ?? ''; return u && !isSkippedUrl(u) && !isSensitive(u); })
    .map((t) => `${t.id}:${t.url ?? ''}`)
    .sort()
    .join('|');

// ─── Snooze time calculation ──────────────────────────────────────────────────

/** @returns {number} ms timestamp for tonight at 8pm */
const snoozeTonight = () => {
  const d = new Date();
  d.setSeconds(0, 0);
  d.setHours(SNOOZE_TONIGHT_HOUR, 0, 0, 0);
  if (Date.now() >= d.getTime()) d.setDate(d.getDate() + 1);
  return d.getTime();
};

/** @returns {number} ms timestamp for tomorrow at 9am */
const snoozeTomorrow = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(SNOOZE_TOMORROW_HOUR, 0, 0, 0);
  return d.getTime();
};

/** @returns {number} ms timestamp for next Saturday at 9am */
const snoozeWeekend = () => {
  const d = new Date();
  const daysUntilSat = (6 - d.getDay() + 7) % 7 || 7;
  d.setDate(d.getDate() + daysUntilSat);
  d.setHours(SNOOZE_WEEKEND_HOUR, 0, 0, 0);
  return d.getTime();
};

// ─── DOM helpers ──────────────────────────────────────────────────────────────

const el = (tag, cls, html = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

const $ = (id) => document.getElementById(id);

// ─── Tooltip system ───────────────────────────────────────────────────────────

let tooltipsEnabled = true;

const tooltipEl = (() => {
  const t = document.createElement('div');
  t.id = 'tm-tooltip';
  t.setAttribute('role', 'tooltip');
  document.body.appendChild(t);
  return t;
})();

const showTooltip = (anchor) => {
  const text = anchor.dataset.tooltip;
  if (!text || !tooltipsEnabled) return;
  tooltipEl.textContent = text;
  tooltipEl.classList.add('visible');
  const rect = anchor.getBoundingClientRect();
  // Position above; flip below if not enough room
  const tipH = tooltipEl.offsetHeight;
  const top = rect.top >= tipH + 10
    ? rect.top - tipH - 8
    : rect.bottom + 8;
  const left = Math.max(8, Math.min(
    rect.left + rect.width / 2 - tooltipEl.offsetWidth / 2,
    window.innerWidth - tooltipEl.offsetWidth - 8
  ));
  tooltipEl.style.top = `${top + window.scrollY}px`;
  tooltipEl.style.left = `${left}px`;
};

const hideTooltip = () => tooltipEl.classList.remove('visible');

document.addEventListener('mouseover', (e) => {
  const anchor = e.target.closest('[data-tooltip]');
  if (anchor) showTooltip(anchor); else hideTooltip();
});
document.addEventListener('mouseout', (e) => {
  if (e.target.closest('[data-tooltip]')) hideTooltip();
});
document.addEventListener('click', hideTooltip, { capture: true });

/**
 * Stamps a tooltip onto an element and returns it.
 * @param {HTMLElement} element
 * @param {string} text
 * @returns {HTMLElement}
 */
const tip = (element, text) => { element.dataset.tooltip = text; return element; };

// ─── Skeleton UI ──────────────────────────────────────────────────────────────

const renderSkeletons = (count = 3) => {
  const grid = el('div', 'cluster-grid');
  for (let i = 0; i < count; i++) {
    const card = el('div', 'skeleton-card');
    card.innerHTML = `
      <div class="skeleton skeleton-title"></div>
      <div class="skeleton skeleton-desc"></div>
      <div class="skeleton-pills">
        <div class="skeleton skeleton-pill" style="width:80px"></div>
        <div class="skeleton skeleton-pill" style="width:110px"></div>
        <div class="skeleton skeleton-pill" style="width:70px"></div>
      </div>
      <div class="skeleton-actions">
        <div class="skeleton skeleton-btn" style="width:90px"></div>
        <div class="skeleton skeleton-btn" style="width:120px"></div>
      </div>
    `;
    grid.appendChild(card);
  }
  return grid;
};

// ─── Empty state ──────────────────────────────────────────────────────────────

const renderEmptyState = () => {
  const div = el('div', 'empty-state');
  div.innerHTML = `
    <div class="empty-icon">✦</div>
    <div class="empty-title">You're all caught up</div>
    <p class="empty-desc">No tabs from your previous session to restore.</p>
  `;
  return div;
};

// ─── API key setup ────────────────────────────────────────────────────────────

const renderSetup = (onSave) => {
  const panel = el('div', 'setup-panel');
  panel.innerHTML = `
    <h2>Welcome to TabMemory</h2>
    <p>Enter your Claude API key to enable AI-powered tab clustering and summaries.
       Your key is stored locally and never leaves your browser.</p>
    <div class="input-row">
      <input class="input-field" id="api-key-input" type="password" placeholder="sk-ant-…" autocomplete="off" />
      <button class="btn btn-primary" id="api-key-save">Save</button>
    </div>
    <p style="font-size:11px;color:var(--color-text-muted)">
      Get a key at console.anthropic.com → API Keys
    </p>
  `;
  panel.querySelector('#api-key-save').addEventListener('click', async () => {
    const key = panel.querySelector('#api-key-input').value.trim();
    if (!key) return;
    await setApiKey(key);
    onSave(key);
  });
  return panel;
};

// ─── Cluster card ─────────────────────────────────────────────────────────────

/**
 * @param {import('./lib/clustering.js').Cluster} cluster
 * @param {import('./lib/tabTracker.js').TabRecord[]} sessionTabs
 * @param {number} colorIndex
 * @param {Object} callbacks
 */
const renderClusterCard = (cluster, sessionTabs, colorIndex, callbacks) => {
  const color = CLUSTER_COLORS[colorIndex % CLUSTER_COLORS.length];
  const tabsInCluster = sessionTabs.filter((t) => cluster.tabIds.includes(t.id));
  const lastActive = tabsInCluster.reduce((max, t) => Math.max(max, t.lastActiveAt ?? 0), 0);

  const card = el('div', 'cluster-card');
  card.dataset.clusterId = cluster.id;

  // Header
  const header = el('div', 'cluster-header');
  const dot = el('div', 'cluster-dot');
  dot.style.background = color;
  const titleWrap = el('div', '');
  titleWrap.innerHTML = `
    <div class="cluster-title">${truncate(cluster.label, 48)}</div>
    <div class="cluster-meta">
      <span class="cluster-meta-text">${tabsInCluster.length} tab${tabsInCluster.length !== 1 ? 's' : ''}</span>
      ${lastActive ? `<span class="cluster-meta-text">· ${timeAgo(lastActive)}</span>` : ''}
      ${cluster.timeSensitive ? `<span class="cluster-meta-text">· ⚡ Time-sensitive</span>` : ''}
    </div>
  `;
  header.appendChild(dot);
  header.appendChild(titleWrap);
  card.appendChild(header);

  // Description
  const desc = el('p', 'cluster-description');
  desc.textContent = cluster.description;
  card.appendChild(desc);

  // Tab pills
  const pills = el('div', 'tab-pills');
  const visible = tabsInCluster.slice(0, TAB_PILL_MAX);
  const overflow = tabsInCluster.length - TAB_PILL_MAX;
  visible.forEach((t) => {
    const pill = el('span', 'tab-pill');
    pill.textContent = truncate(t.title || t.domain, TAB_PILL_TRUNCATE);
    pill.title = t.title;
    pills.appendChild(pill);
  });
  if (overflow > 0) {
    const more = el('span', 'tab-pill tab-pill-more');
    more.textContent = `+${overflow} more`;
    pills.appendChild(more);
  }
  card.appendChild(pills);

  // Actions
  const actions = el('div', 'cluster-actions');

  const reopenBtn = el('button', 'btn btn-primary btn-sm');
  reopenBtn.textContent = 'Reopen all';
  reopenBtn.addEventListener('click', () => callbacks.onReopen(cluster, card));

  const archiveBtn = el('button', 'btn btn-secondary btn-sm');
  archiveBtn.textContent = 'Archive with summary';
  archiveBtn.addEventListener('click', () => callbacks.onArchive(cluster, card, archiveBtn));

  const snoozeLabel = el('span', 'snooze-label');
  snoozeLabel.textContent = 'Snooze:';
  const snoozeGroup = el('div', 'snooze-group');

  const saveBtn = el('button', 'btn btn-ghost btn-sm btn-save-cluster');
  saveBtn.textContent = '📌 Save';
  tip(saveBtn, 'Close these tabs and save — reopen whenever you\'re ready');
  saveBtn.addEventListener('click', () => callbacks.onSave(cluster, card));

  [
    { label: 'Tonight', fn: snoozeTonight },
    { label: 'Tomorrow', fn: snoozeTomorrow },
    { label: 'Weekend', fn: snoozeWeekend },
  ].forEach(({ label, fn }) => {
    const btn = el('button', 'btn btn-ghost btn-sm');
    btn.textContent = label;
    btn.addEventListener('click', () => callbacks.onSnooze(cluster, card, fn()));
    snoozeGroup.appendChild(btn);
  });

  actions.appendChild(reopenBtn);
  actions.appendChild(archiveBtn);
  actions.appendChild(saveBtn);
  actions.appendChild(snoozeLabel);
  actions.appendChild(snoozeGroup);
  card.appendChild(actions);

  return card;
};

// ─── Card fade-out ────────────────────────────────────────────────────────────

const fadeOutCard = (card) =>
  new Promise((resolve) => {
    card.classList.add('fading');
    card.addEventListener('transitionend', () => {
      card.remove();
      resolve();
    }, { once: true });
  });

// ─── Global toolbar ───────────────────────────────────────────────────────────

const renderGlobalActions = (clusters, sessionTabs, apiKey, onAllDone) => {
  const bar = el('div', 'header-actions');

  const reopenAll = el('button', 'btn btn-primary');
  reopenAll.textContent = 'Reopen everything';
  reopenAll.addEventListener('click', async () => {
    for (const cluster of clusters.filter((c) => c.status === 'pending')) {
      const tabs = sessionTabs.filter((t) => cluster.tabIds.includes(t.id));
      for (const t of tabs) {
        try { await chrome.tabs.create({ url: t.url }); } catch { /* skip */ }
      }
      cluster.status = 'reopened';
    }
    await setClusters(clusters);
    onAllDone();
  });

  const archiveAll = el('button', 'btn btn-secondary');
  archiveAll.textContent = 'Archive all';
  archiveAll.addEventListener('click', async () => {
    archiveAll.disabled = true;
    archiveAll.textContent = 'Archiving…';
    const pending = clusters.filter((c) => c.status === 'pending');
    const archived = [];
    for (const cluster of pending) {
      const tabs = sessionTabs.filter((t) => cluster.tabIds.includes(t.id));
      for (const t of tabs) {
        const archTab = await summariseTab(t, apiKey, cluster.id);
        archived.push({ ...archTab, clusterLabel: cluster.label, clusterDescription: cluster.description });
      }
      cluster.status = 'archived';
    }
    await appendToArchive(archived);
    await setClusters(clusters);
    onAllDone();
    loadAndRenderArchive();
  });

  const dismiss = el('button', 'btn btn-ghost');
  dismiss.textContent = 'Dismiss';
  dismiss.addEventListener('click', async () => {
    await setClusters([]);
    await setLastSessionTabs([]);
    onAllDone();
  });

  bar.appendChild(reopenAll);
  bar.appendChild(archiveAll);
  bar.appendChild(dismiss);
  return bar;
};

// ─── Main render ──────────────────────────────────────────────────────────────

const renderClusters = (clusters, sessionTabs, apiKey) => {
  const content = $('content');
  content.innerHTML = '';

  if (clusters.length === 0) {
    content.appendChild(renderEmptyState());
    $('subtitle').textContent = 'Nothing to restore.';
    return;
  }

  const pending = clusters.filter((c) => c.status === 'pending');
  $('subtitle').textContent =
    `${pending.length} task group${pending.length !== 1 ? 's' : ''} from your last session`;

  // Replace header actions
  const headerActions = $('header-actions');
  const newActions = renderGlobalActions(clusters, sessionTabs, apiKey, () =>
    renderClusters(clusters.filter((c) => c.status === 'pending'), sessionTabs, apiKey)
  );
  newActions.id = 'header-actions';
  headerActions.replaceWith(newActions);

  const grid = el('div', 'cluster-grid');

  const callbacks = {
    onReopen: async (cluster, card) => {
      const tabs = sessionTabs.filter((t) => cluster.tabIds.includes(t.id));
      for (const t of tabs) {
        try { await chrome.tabs.create({ url: t.url }); } catch { /* skip */ }
      }
      cluster.status = 'reopened';
      await setClusters(clusters);
      await fadeOutCard(card);
    },

    onArchive: async (cluster, card, btn) => {
      btn.disabled = true;
      btn.textContent = 'Summarising…';
      const tabs = sessionTabs.filter((t) => cluster.tabIds.includes(t.id));
      const archived = await Promise.all(
        tabs.map(async (t) => {
          const archTab = await summariseTab(t, apiKey, cluster.id);
          return { ...archTab, clusterLabel: cluster.label, clusterDescription: cluster.description };
        })
      );
      await appendToArchive(archived);
      cluster.status = 'archived';
      await setClusters(clusters);
      await fadeOutCard(card);
      loadAndRenderArchive();
    },

    onSave: async (cluster, card) => {
      // Collect URLs from sessionTabs that belong to this cluster
      const tabUrls = cluster.tabIds
        .map((id) => sessionTabs.find((t) => t.id === id)?.url)
        .filter(Boolean);
      const id = generateId();
      await appendToSnoozeQueue({
        id,
        label: cluster.label,
        description: cluster.description ?? '',
        tabUrls,
        snoozeUntil: null,
      });
      cluster.status = 'saved';
      await setClusters(clusters);
      await fadeOutCard(card);
      loadAndRenderSaved();
    },

    onSnooze: async (cluster, card, until) => {
      cluster.status = 'snoozed';
      cluster.snoozeUntil = until;
      await setClusters(clusters);
      const delayMinutes = Math.max(1, Math.round((until - Date.now()) / 60000));
      await chrome.alarms.create(`${ALARM_NAMES.SNOOZE_PREFIX}${cluster.id}`, {
        delayInMinutes: delayMinutes,
      });
      await fadeOutCard(card);
    },
  };

  clusters
    .filter((c) => c.status === 'pending')
    .forEach((cluster, i) => {
      grid.appendChild(renderClusterCard(cluster, sessionTabs, i, callbacks));
    });

  content.appendChild(grid);
};

// ─── Idle heatmap ─────────────────────────────────────────────────────────────

/**
 * Returns a CSS class name for the tab age heatmap based on idle duration.
 * @param {number} idleMs — milliseconds since last active
 * @returns {'idle-green'|'idle-amber'|'idle-red'}
 */
const idleHeatmapClass = (idleMs) => {
  if (idleMs >= CONFIG.HEATMAP_RED_MS) return 'idle-red';
  if (idleMs >= CONFIG.HEATMAP_AMBER_MS) return 'idle-amber';
  return 'idle-green';
};

/**
 * Returns a human-readable idle label, e.g. "2h idle".
 * @param {number} idleMs
 * @returns {string}
 */
const idleLabel = (idleMs) => {
  const mins = Math.floor(idleMs / 60000);
  if (mins < 1) return 'just active';
  if (mins < 60) return `${mins}m idle`;
  return `${Math.floor(mins / 60)}h idle`;
};

// ─── Eval state reconciliation ────────────────────────────────────────────────

/**
 * Reconciles a cached EvalState against the current set of open tabs.
 * Removes entries for tabs that have closed or navigated to a new URL.
 * Returns the cleaned result plus the tabs that still need analysis.
 *
 * @param {import('./lib/storage.js').EvalState} cachedState
 * @param {chrome.tabs.Tab[]} chromeTabs
 * @returns {{ result: import('./lib/evaluator.js').EvalResult, analyzedUrls: Object.<string,string>, newTabs: chrome.tabs.Tab[] }}
 */
const reconcileEvalState = (cachedState, chromeTabs) => {
  const currentIds = new Set(chromeTabs.map((t) => String(t.id)));
  const currentUrls = Object.fromEntries(chromeTabs.map((t) => [String(t.id), t.url ?? '']));
  const analyzedUrls = cachedState.analyzedUrls ?? {};

  // Tabs that navigated to a new URL since last analysis
  const changedIds = new Set(
    chromeTabs
      .filter((t) => {
        const id = String(t.id);
        const prev = analyzedUrls[id];
        return prev !== undefined && prev !== (t.url ?? '');
      })
      .map((t) => String(t.id))
  );

  // A suggestion entry is still valid if the tab is open and URL unchanged
  const isValid = (s) => currentIds.has(s.tabId) && !changedIds.has(s.tabId);

  const clusters = cachedState.result.clusters
    .map((c) => ({ ...c, tabs: c.tabs.filter(isValid) }))
    .filter((c) => c.tabs.length > 0);
  const unclustered = cachedState.result.unclustered.filter(isValid);

  const analyzedTabIds = new Set([
    ...clusters.flatMap((c) => c.tabs.map((s) => s.tabId)),
    ...unclustered.map((s) => s.tabId),
  ]);

  // Tabs open now but not in the analysis result (new + navigated tabs)
  const newTabs = chromeTabs.filter((t) => {
    const url = t.url ?? '';
    return url && !isSkippedUrl(url) && !isSensitive(url) && !analyzedTabIds.has(String(t.id));
  });

  return {
    result: { clusters, unclustered },
    analyzedUrls: Object.fromEntries([...analyzedTabIds].map((id) => [id, currentUrls[id] ?? ''])),
    newTabs,
  };
};

/**
 * Builds the analyzedUrls map from a final merged result and the current tab list.
 * @param {import('./lib/evaluator.js').EvalResult} result
 * @param {chrome.tabs.Tab[]} chromeTabs
 * @returns {Object.<string, string>}
 */
const buildAnalyzedUrls = (result, chromeTabs) => {
  const urlMap = Object.fromEntries(chromeTabs.map((t) => [String(t.id), t.url ?? '']));
  const allIds = [
    ...result.clusters.flatMap((c) => c.tabs.map((s) => s.tabId)),
    ...result.unclustered.map((s) => s.tabId),
  ];
  return Object.fromEntries(allIds.map((id) => [id, urlMap[id] ?? '']));
};

// ─── Evaluate open tabs panel ─────────────────────────────────────────────────

/**
 * Renders the loading state inside the eval panel.
 * @param {HTMLElement} panel
 * @param {string} [msg]
 */
const showEvalLoading = (panel, msg = 'Summarising tabs…') => {
  panel.innerHTML = `
    <div class="eval-loading">
      <div class="eval-spinner"></div>
      <span class="eval-loading-text">${msg}</span>
    </div>
  `;
};

/**
 * Updates the loading message in place (during streaming progress).
 * @param {HTMLElement} panel
 * @param {string} msg
 */
const updateEvalLoadingText = (panel, msg) => {
  const span = panel.querySelector('.eval-loading-text');
  if (span) span.textContent = msg;
};

/**
 * Formats a token count compactly: "1,240" or "1.2K".
 * @param {number} n
 * @returns {string}
 */
const fmtTokens = (n) => n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);

// ─── Drag-and-drop state ──────────────────────────────────────────────────────

/** The .eval-entry element currently being dragged, or null. */
let draggedEntry = null;

/**
 * Re-syncs the "▸ N tabs" toggle button text in the given tabs container
 * after an entry has been moved in or out.
 * @param {HTMLElement} container — .eval-cluster-tabs-container
 */
const syncTabCountBtn = (container) => {
  const section = container.closest('.eval-cluster-section');
  if (!section) return;
  const btn = section.querySelector('.btn-tabs-toggle');
  if (!btn) return;
  const count = container.querySelectorAll('.eval-entry').length;
  const collapsed = container.classList.contains('hidden');
  btn.textContent = `${collapsed ? '▸' : '▾'} ${count} tab${count !== 1 ? 's' : ''}`;
};

/**
 * Wires drag-over / dragleave / drop onto a tabs container so it acts as a
 * drop zone for .eval-entry elements from other clusters.
 * @param {HTMLElement} container — .eval-cluster-tabs-container
 */
const makeDropZone = (container) => {
  container.addEventListener('dragover', (e) => {
    if (!draggedEntry || container.contains(draggedEntry)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    container.classList.add('drag-over');
  });

  container.addEventListener('dragleave', (e) => {
    if (!container.contains(e.relatedTarget)) {
      container.classList.remove('drag-over');
    }
  });

  container.addEventListener('drop', (e) => {
    e.preventDefault();
    container.classList.remove('drag-over');
    if (!draggedEntry || container.contains(draggedEntry)) return;

    const sourceContainer = draggedEntry.closest('.eval-cluster-tabs-container');
    container.appendChild(draggedEntry);
    syncTabCountBtn(container);
    if (sourceContainer) syncTabCountBtn(sourceContainer);
  });
};

/**
 * Builds a compact token usage line for display.
 * e.g. "Haiku 1.2K↓ 380↑  ·  Sonnet 440↓ 120↑  ·  892 cached"
 * @param {{ haiku: import('./lib/evaluator.js').TokenUsage, sonnet: import('./lib/evaluator.js').TokenUsage }} usage
 * @returns {string}
 */
const formatUsageLine = (usage) => {
  const parts = [];
  const { haiku, sonnet } = usage;

  if (haiku.inputTokens > 0 || haiku.outputTokens > 0) {
    parts.push(`Haiku ${fmtTokens(haiku.inputTokens)}↓ ${fmtTokens(haiku.outputTokens)}↑`);
  }
  if (sonnet.inputTokens > 0 || sonnet.outputTokens > 0) {
    parts.push(`Sonnet ${fmtTokens(sonnet.inputTokens)}↓ ${fmtTokens(sonnet.outputTokens)}↑`);
  }

  const totalCached = (haiku.cacheReadTokens ?? 0) + (sonnet.cacheReadTokens ?? 0);
  if (totalCached > 0) {
    parts.push(`${fmtTokens(totalCached)} cached`);
  }

  return parts.join('  ·  ');
};

/**
 * Renders a single tab row inside the eval panel.
 * @param {chrome.tabs.Tab} tab
 * @param {import('./lib/evaluator.js').TabSuggestion} suggestion
 * @param {number} idleMs — milliseconds since this tab was last active
 * @param {boolean} isDuplicate — true if another open tab shares the same domain
 * @returns {HTMLElement}
 */
const renderEvalEntry = (tab, suggestion, idleMs = 0, isDuplicate = false) => {
  const domain = tab.url ? new URL(tab.url).hostname : '';
  const row = el('div', `eval-entry ${idleHeatmapClass(idleMs)}`);
  row.dataset.tabId = suggestion.tabId;
  row.draggable = true;
  row.addEventListener('dragstart', (e) => {
    draggedEntry = row;
    e.dataTransfer.setData('text/plain', String(suggestion.tabId));
    e.dataTransfer.effectAllowed = 'move';
    requestAnimationFrame(() => {
      row.classList.add('dragging');
      $('eval-panel')?.setAttribute('data-dragging', '1');
    });
  });
  row.addEventListener('dragend', () => {
    row.classList.remove('dragging');
    draggedEntry = null;
    $('eval-panel')?.removeAttribute('data-dragging');
    document.querySelectorAll('.eval-cluster-tabs-container.drag-over')
      .forEach((c) => c.classList.remove('drag-over'));
  });

  const favicon = el('img', 'eval-favicon');
  favicon.src = letterAvatar(domain);
  favicon.alt = '';

  const body = el('div', 'eval-entry-body');
  const title = el('div', 'eval-entry-title');
  title.textContent = truncate(tab.title || domain, 60);
  title.title = tab.title ?? '';

  const domainRow = el('div', 'eval-entry-domain-row');
  const domainEl = el('span', 'eval-entry-domain');
  domainEl.textContent = domain;
  const idleEl = el('span', `eval-idle-label ${idleHeatmapClass(idleMs)}`);
  idleEl.textContent = idleLabel(idleMs);
  domainRow.appendChild(domainEl);
  if (isDuplicate) {
    const dupBadge = el('span', 'eval-dup-badge');
    dupBadge.textContent = 'duplicate';
    domainRow.appendChild(dupBadge);
  }
  domainRow.appendChild(idleEl);

  const summary = el('div', 'eval-entry-summary');
  summary.textContent = suggestion.summary;

  const reason = el('div', 'eval-entry-reason');
  reason.textContent = `💡 ${suggestion.reason}`;

  body.appendChild(title);
  body.appendChild(domainRow);
  body.appendChild(summary);
  body.appendChild(reason);

  const actions = el('div', 'eval-entry-actions');

  const gotoBtn = el('button', 'btn btn-sm btn-ghost');
  gotoBtn.textContent = '↗ Go to tab';
  tip(gotoBtn, 'Switch focus to this tab');
  gotoBtn.addEventListener('click', async () => {
    try {
      await chrome.tabs.update(Number(suggestion.tabId), { active: true });
      await chrome.windows.focus(tab.windowId);
    } catch { /* tab may have closed */ }
  });

  const closeBtn = el('button', 'btn btn-sm btn-close-tab');
  closeBtn.textContent = 'Close';
  tip(closeBtn, 'Close this tab');
  closeBtn.addEventListener('click', async () => {
    try {
      await chrome.tabs.remove(Number(suggestion.tabId));
      row.classList.add('dismissed');
      row.addEventListener('transitionend', () => row.remove(), { once: true });
    } catch {
      row.remove();
    }
  });

  const keepBtn = el('button', 'btn btn-sm btn-keep-tab');
  keepBtn.textContent = 'Keep';
  tip(keepBtn, 'Keep this tab and dismiss the suggestion');
  keepBtn.addEventListener('click', () => {
    row.classList.add('dismissed');
    row.addEventListener('transitionend', () => row.remove(), { once: true });
  });

  const copyBtn = el('button', 'btn btn-sm btn-ghost');
  copyBtn.textContent = '⎘ Copy URL';
  tip(copyBtn, 'Copy tab URL to clipboard');
  copyBtn.addEventListener('click', async () => {
    if (!tab.url) return;
    try {
      await navigator.clipboard.writeText(tab.url);
      copyBtn.textContent = '✓ Copied';
      copyBtn.classList.add('btn-copied');
      setTimeout(() => {
        copyBtn.textContent = '⎘ Copy URL';
        copyBtn.classList.remove('btn-copied');
      }, 1500);
    } catch {
      /* clipboard access denied */
    }
  });

  actions.appendChild(gotoBtn);
  actions.appendChild(copyBtn);
  actions.appendChild(closeBtn);
  actions.appendChild(keepBtn);

  row.appendChild(favicon);
  row.appendChild(body);
  row.appendChild(actions);

  return row;
};

/**
 * Renders a snooze action bar that appears when "Save for later" is clicked.
 * @param {string[]} tabUrls
 * @param {string} label
 * @param {string} description
 * @param {HTMLElement} section
 * @returns {HTMLElement}
 */
/** Closes the tabs in a section and fades it out after saving to queue. */
const saveAndCloseSectionTabs = async (id, label, description, tabUrls, section) => {
  try {
    await chrome.tabs.remove(
      Array.from(section.querySelectorAll('.eval-entry'))
        .map((r) => Number(r.dataset.tabId))
        .filter(Boolean)
    );
  } catch { /* partial ok */ }
  section.classList.add('fading');
  section.addEventListener('transitionend', () => section.remove(), { once: true });
};

const renderSnoozeBar = (tabUrls, label, description, section) => {
  const bar = el('div', 'eval-snooze-bar');

  // ── Save indefinitely ──────────────────────────────────────────────────────
  const saveBtn = el('button', 'btn btn-sm btn-save');
  saveBtn.textContent = '📌 Save for later';
  tip(saveBtn, 'Close these tabs and save the task — reopen whenever you\'re ready');
  saveBtn.addEventListener('click', async () => {
    const id = generateId();
    await appendToSnoozeQueue({ id, label, description, tabUrls, snoozeUntil: null });
    await saveAndCloseSectionTabs(id, label, description, tabUrls, section);
    loadAndRenderSaved();
  });
  bar.appendChild(saveBtn);

  // ── Divider ────────────────────────────────────────────────────────────────
  const divider = el('span', 'snooze-divider');
  divider.textContent = 'or remind me:';
  bar.appendChild(divider);

  // ── Timed options ──────────────────────────────────────────────────────────
  const options = [
    { label: 'Tonight', fn: snoozeTonight, tooltip: 'Reopen this task tonight at 8 pm' },
    { label: 'Tomorrow', fn: snoozeTomorrow, tooltip: 'Reopen this task tomorrow morning' },
    { label: 'Weekend', fn: snoozeWeekend, tooltip: 'Reopen this task on the weekend' },
  ];

  options.forEach(({ label: optLabel, fn, tooltip }) => {
    const btn = el('button', 'btn btn-sm btn-secondary');
    btn.textContent = optLabel;
    tip(btn, tooltip);
    btn.addEventListener('click', async () => {
      const until = fn();
      const id = generateId();
      await appendToSnoozeQueue({ id, label, description, tabUrls, snoozeUntil: until });
      try {
        await chrome.tabs.remove(
          Array.from(section.querySelectorAll('.eval-entry'))
            .map((r) => Number(r.dataset.tabId))
            .filter(Boolean)
        );
      } catch { /* partial ok */ }
      const delayMinutes = Math.max(1, Math.round((until - Date.now()) / 60000));
      await chrome.alarms.create(
        `${ALARM_NAMES.LIVE_SNOOZE_PREFIX}${id}`,
        { delayInMinutes: delayMinutes }
      );
      section.classList.add('fading');
      section.addEventListener('transitionend', () => section.remove(), { once: true });
    });
    bar.appendChild(btn);
  });

  const cancelBtn = el('button', 'btn btn-sm btn-ghost');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => bar.remove());
  bar.appendChild(cancelBtn);

  return bar;
};

/**
 * Renders a full cluster section: heading + actions + tab entries.
 * @param {{label:string, description:string, tabs:import('./lib/evaluator.js').TabSuggestion[]}} cluster
 * @param {Object.<string, chrome.tabs.Tab>} tabMap
 * @param {Object.<string, import('./lib/tabTracker.js').TabRecord>} recordMap
 * @param {Object.<string, number>} domainCounts — domain → open tab count
 * @param {string[]} allTabIds — all tab IDs across every cluster, for focus mode
 * @param {string} color
 * @returns {HTMLElement}
 */
const renderEvalClusterSection = (cluster, tabMap, recordMap, domainCounts, allTabIds, color, collapsed = false) => {
  const section = el('div', 'eval-cluster-section');
  const now = Date.now();

  // Cluster-level idle time = longest idle among its tabs
  const clusterIdleMs = Math.max(
    0,
    ...cluster.tabs.map((s) => now - (recordMap[s.tabId]?.lastActiveAt ?? now))
  );
  const isStale = clusterIdleMs >= CONFIG.STALE_TAB_THRESHOLD_MS;

  // ── Heading ──
  const heading = el('div', 'eval-cluster-heading');
  const dot = el('div', 'cluster-dot');
  dot.style.background = color;

  const info = el('div', 'eval-cluster-info');
  const nameRow = el('div', 'eval-cluster-name-row');
  const name = el('span', 'eval-cluster-name');
  name.textContent = cluster.label;
  nameRow.appendChild(name);
  if (isStale) {
    const staleBadge = el('span', 'eval-stale-badge');
    staleBadge.textContent = `Idle ${Math.floor(clusterIdleMs / 3600000)}h`;
    nameRow.appendChild(staleBadge);
  }

  const tabCount = cluster.tabs.filter((s) => tabMap[s.tabId]).length;
  const toggleBtn = el('button', 'btn-tabs-toggle');
  tip(toggleBtn, 'Expand or collapse the tabs in this task');
  const updateToggleLabel = (isCollapsed) => {
    toggleBtn.textContent = isCollapsed ? `▸ ${tabCount} tab${tabCount !== 1 ? 's' : ''}` : `▾ ${tabCount} tab${tabCount !== 1 ? 's' : ''}`;
  };
  updateToggleLabel(collapsed);
  nameRow.appendChild(toggleBtn);

  const desc = el('div', 'eval-cluster-desc');
  desc.textContent = cluster.description;
  info.appendChild(nameRow);
  info.appendChild(desc);

  // ── Cluster actions ──
  const clusterActions = el('div', 'eval-cluster-actions');

  const newWindowBtn = el('button', 'btn btn-sm btn-ghost');
  newWindowBtn.textContent = '⊞ New window';
  tip(newWindowBtn, 'Move all tabs in this task to a new window');
  newWindowBtn.addEventListener('click', async () => {
    const tabIds = cluster.tabs.map((s) => Number(s.tabId)).filter((id) => tabMap[String(id)]);
    if (tabIds.length === 0) return;
    try {
      // Create window with the first tab moved into it, then move the rest
      const win = await chrome.windows.create({ tabId: tabIds[0] });
      if (tabIds.length > 1) {
        await chrome.tabs.move(tabIds.slice(1), { windowId: win.id, index: -1 });
      }
      await chrome.windows.focus(win.id);
    } catch { /* ignore */ }
  });

  const chromeColor = CHROME_GROUP_COLORS[CLUSTER_COLORS.indexOf(color)] ?? 'grey';
  const groupBtn = el('button', 'btn btn-sm btn-ghost');
  groupBtn.textContent = '⬡ Group tabs';
  tip(groupBtn, 'Create a Chrome tab group for all tabs in this task');
  groupBtn.addEventListener('click', async () => {
    const tabIds = cluster.tabs.map((s) => Number(s.tabId)).filter((id) => tabMap[String(id)]);
    if (tabIds.length === 0) return;
    try {
      // chrome.tabs.group requires all tabs to be in the same window,
      // so split by windowId and create one group per window.
      const byWindow = {};
      tabIds.forEach((id) => {
        const wId = tabMap[String(id)].windowId;
        (byWindow[wId] ??= []).push(id);
      });
      await Promise.all(
        Object.values(byWindow).map(async (ids) => {
          const groupId = await chrome.tabs.group({ tabIds: ids });
          await chrome.tabGroups.update(groupId, { title: cluster.label, color: chromeColor });
        })
      );
      groupBtn.textContent = '✓ Grouped';
      groupBtn.disabled = true;
    } catch { /* ignore */ }
  });

  const focusBtn = el('button', 'btn btn-sm btn-ghost');
  focusBtn.textContent = '◎ Focus';
  tip(focusBtn, 'Close all tabs not belonging to this task');
  focusBtn.addEventListener('click', async () => {
    const clusterIds = new Set(cluster.tabs.map((s) => s.tabId));
    const otherIds = allTabIds.filter((id) => !clusterIds.has(id)).map(Number);
    if (otherIds.length === 0) return;
    const confirmed = window.confirm(
      `Focus on "${cluster.label}"?\n\nThis will close ${otherIds.length} other tab${otherIds.length !== 1 ? 's' : ''}.`
    );
    if (!confirmed) return;
    try { await chrome.tabs.remove(otherIds); } catch { /* partial ok */ }
    section.parentElement?.querySelectorAll('.eval-cluster-section').forEach((s) => {
      if (s !== section) s.remove();
    });
  });

  const closeAllBtn = el('button', 'btn btn-sm btn-close-tab');
  closeAllBtn.textContent = 'Close all';
  tip(closeAllBtn, 'Close every tab in this task');
  closeAllBtn.addEventListener('click', async () => {
    const ids = cluster.tabs.map((s) => Number(s.tabId));
    try { await chrome.tabs.remove(ids); } catch { /* partial ok */ }
    section.classList.add('fading');
    section.addEventListener('transitionend', () => section.remove(), { once: true });
  });

  const saveBtn = el('button', `btn btn-sm ${isStale ? 'btn-primary' : 'btn-secondary'}`);
  saveBtn.textContent = isStale ? 'Suspend task' : 'Save for later';
  tip(saveBtn, 'Snooze this task — close its tabs and reopen them later');

  // ── Tab entries container (collapsible + drop zone for expanded state) ──
  const tabsContainer = el('div', 'eval-cluster-tabs-container');
  if (collapsed) {
    tabsContainer.classList.add('hidden');
    section.classList.add('is-collapsed');
  }
  makeDropZone(tabsContainer);

  const toggleCollapse = () => {
    const isNowCollapsed = tabsContainer.classList.toggle('hidden');
    section.classList.toggle('is-collapsed', isNowCollapsed);
    updateToggleLabel(isNowCollapsed);
  };

  toggleBtn.addEventListener('click', toggleCollapse);
  info.addEventListener('click', toggleCollapse);
  info.style.cursor = 'pointer';

  // ── Collapsed-state drop zone: the whole section tile acts as a target ──
  section.addEventListener('dragover', (e) => {
    if (!draggedEntry || !section.classList.contains('is-collapsed')) return;
    if (tabsContainer.contains(draggedEntry)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    section.classList.add('drop-target');
  });
  section.addEventListener('dragleave', (e) => {
    if (!section.contains(e.relatedTarget)) section.classList.remove('drop-target');
  });
  section.addEventListener('drop', (e) => {
    section.classList.remove('drop-target');
    if (!draggedEntry || !section.classList.contains('is-collapsed')) return;
    if (tabsContainer.contains(draggedEntry)) return;
    e.preventDefault();
    e.stopPropagation();
    const sourceContainer = draggedEntry.closest('.eval-cluster-tabs-container');
    tabsContainer.appendChild(draggedEntry);
    syncTabCountBtn(tabsContainer);
    if (sourceContainer) syncTabCountBtn(sourceContainer);
  });

  const showSnoozeBar = () => {
    if (tabsContainer.querySelector('.eval-snooze-bar')) return;
    const tabUrls = cluster.tabs.map((s) => tabMap[s.tabId]?.url).filter(Boolean);
    const firstEntry = tabsContainer.querySelector('.eval-entry');
    tabsContainer.insertBefore(
      renderSnoozeBar(tabUrls, cluster.label, cluster.description, section),
      firstEntry
    );
    // Ensure the container is visible when snooze bar is shown
    if (tabsContainer.classList.contains('hidden')) {
      tabsContainer.classList.remove('hidden');
      section.classList.remove('is-collapsed');
      updateToggleLabel(false);
    }
  };
  saveBtn.addEventListener('click', showSnoozeBar);

  clusterActions.appendChild(groupBtn);
  clusterActions.appendChild(newWindowBtn);
  clusterActions.appendChild(focusBtn);
  clusterActions.appendChild(closeAllBtn);
  clusterActions.appendChild(saveBtn);

  heading.appendChild(dot);
  heading.appendChild(info);
  heading.appendChild(clusterActions);
  section.appendChild(heading);

  cluster.tabs.forEach((s) => {
    const tab = tabMap[s.tabId];
    if (!tab) return;
    const idleMs = now - (recordMap[s.tabId]?.lastActiveAt ?? now);
    const isDuplicate = (domainCounts[domainOf(tab.url ?? '')] ?? 0) > 1;
    tabsContainer.appendChild(renderEvalEntry(tab, s, idleMs, isDuplicate));
  });

  section.appendChild(tabsContainer);

  // Auto-reveal snooze bar for stale tasks after entries are in the DOM
  if (isStale) showSnoozeBar();

  return section;
};

/**
 * Renders the "Unanalysed tabs" section — tabs open but not yet evaluated by Claude.
 * @param {chrome.tabs.Tab[]} newTabs
 * @param {Object.<string, import('./lib/tabTracker.js').TabRecord>} tabRecords
 * @returns {HTMLElement}
 */
const renderUnanalysedSection = (newTabs, tabRecords) => {
  const section = el('div', 'eval-cluster-section');
  const now = Date.now();

  const heading = el('div', 'eval-cluster-heading');
  const dot = el('div', 'cluster-dot');
  dot.style.background = '#4a5280';

  const info = el('div', 'eval-cluster-info');
  const nameRow = el('div', 'eval-cluster-name-row');
  const name = el('span', 'eval-cluster-name');
  name.textContent = `${newTabs.length} unanalysed tab${newTabs.length !== 1 ? 's' : ''}`;
  nameRow.appendChild(name);
  const desc = el('div', 'eval-cluster-desc');
  desc.textContent = 'Opened or navigated since last analysis. Click Summarise to evaluate.';
  info.appendChild(nameRow);
  info.appendChild(desc);

  const analyseBtn = el('button', 'btn btn-sm btn-primary');
  analyseBtn.textContent = `Analyse ${newTabs.length} tab${newTabs.length !== 1 ? 's' : ''}`;
  analyseBtn.addEventListener('click', () => $('eval-btn').click());

  const clusterActions = el('div', 'eval-cluster-actions');
  clusterActions.appendChild(analyseBtn);

  heading.appendChild(dot);
  heading.appendChild(info);
  heading.appendChild(clusterActions);
  section.appendChild(heading);

  const tabsContainer = el('div', 'eval-cluster-tabs-container');
  makeDropZone(tabsContainer);

  newTabs.forEach((tab) => {
    const domain = domainOf(tab.url ?? '');
    const record = tabRecords[String(tab.id)];
    const idleMs = record?.lastActiveAt ? now - record.lastActiveAt : 0;

    const row = el('div', `eval-entry eval-entry-unanalysed ${idleHeatmapClass(idleMs)}`);
    row.dataset.tabId = String(tab.id);
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      draggedEntry = row;
      e.dataTransfer.setData('text/plain', String(tab.id));
      e.dataTransfer.effectAllowed = 'move';
      requestAnimationFrame(() => {
        row.classList.add('dragging');
        $('eval-panel')?.setAttribute('data-dragging', '1');
      });
    });
    row.addEventListener('dragend', () => {
      row.classList.remove('dragging');
      draggedEntry = null;
      $('eval-panel')?.removeAttribute('data-dragging');
      document.querySelectorAll('.eval-cluster-tabs-container.drag-over')
        .forEach((c) => c.classList.remove('drag-over'));
    });

    const favicon = el('img', 'eval-favicon');
    favicon.src = letterAvatar(domain);
    favicon.alt = '';

    const body = el('div', 'eval-entry-body');
    const title = el('div', 'eval-entry-title');
    title.textContent = truncate(tab.title || domain, 60);
    title.title = tab.title ?? '';

    const domainRow = el('div', 'eval-entry-domain-row');
    const domainEl = el('span', 'eval-entry-domain');
    domainEl.textContent = domain;
    const idleEl = el('span', `eval-idle-label ${idleHeatmapClass(idleMs)}`);
    idleEl.textContent = idleLabel(idleMs);
    domainRow.appendChild(domainEl);
    domainRow.appendChild(idleEl);

    body.appendChild(title);
    body.appendChild(domainRow);

    row.appendChild(favicon);
    row.appendChild(body);
    tabsContainer.appendChild(row);
  });

  section.appendChild(tabsContainer);
  return section;
};

/**
 * Renders the full evaluation panel grouped by task cluster.
 * @param {import('./lib/evaluator.js').EvalResult} result
 * @param {chrome.tabs.Tab[]} chromeTabs
 * @param {Object.<string, import('./lib/tabTracker.js').TabRecord>} tabRecords
 * @param {HTMLElement} panel
 * @param {chrome.tabs.Tab[]} [newTabs] — tabs not yet analysed, shown at the bottom
 * @param {{ haiku: import('./lib/evaluator.js').TokenUsage, sonnet: import('./lib/evaluator.js').TokenUsage }|null} [usage]
 */
const renderEvalPanel = (result, chromeTabs, tabRecords, panel, newTabs = [], usage = null, collapsed = false) => {
  const { clusters, unclustered } = result;
  const tabMap = Object.fromEntries(chromeTabs.map((t) => [String(t.id), t]));

  const allSuggestions = [...clusters.flatMap((c) => c.tabs), ...unclustered];
  const toCloseCount = allSuggestions.filter((s) => s.action === 'close').length;
  const totalTabs = allSuggestions.length;
  const allTabIds = allSuggestions.map((s) => s.tabId);

  // Domain counts for duplicate detection
  const domainCounts = {};
  allSuggestions.forEach((s) => {
    const d = domainOf(tabMap[s.tabId]?.url ?? '');
    if (d) domainCounts[d] = (domainCounts[d] ?? 0) + 1;
  });
  const dupDomains = Object.values(domainCounts).filter((c) => c > 1).length;

  const now = Date.now();
  const staleCount = clusters.filter((c) =>
    c.tabs.some((s) => now - (tabRecords[s.tabId]?.lastActiveAt ?? now) >= CONFIG.STALE_TAB_THRESHOLD_MS)
  ).length;

  panel.innerHTML = '';

  // ── Panel header ──
  const header = el('div', 'eval-panel-header');
  const headLeft = el('div', '');
  const headTitle = el('div', 'eval-panel-title');
  headTitle.textContent = 'What you\'re working on';
  const headMeta = el('div', 'eval-panel-meta');
  const metaParts = [
    `${clusters.length} task${clusters.length !== 1 ? 's' : ''}`,
    `${totalTabs} tab${totalTabs !== 1 ? 's' : ''}`,
    toCloseCount > 0 ? `${toCloseCount} to close` : null,
    dupDomains > 0 ? `${dupDomains} duplicate domain${dupDomains !== 1 ? 's' : ''}` : null,
    staleCount > 0 ? `${staleCount} idle task${staleCount !== 1 ? 's' : ''}` : null,
  ].filter(Boolean);
  headMeta.textContent = metaParts.join(' · ');
  headLeft.appendChild(headTitle);
  headLeft.appendChild(headMeta);

  if (usage) {
    const usageLine = el('div', 'eval-token-usage');
    usageLine.textContent = formatUsageLine(usage);
    headLeft.appendChild(usageLine);
  }

  const headActions = el('div', 'eval-panel-actions');

  if (toCloseCount > 0) {
    const closeAllBtn = el('button', 'btn btn-sm btn-close-tab');
    closeAllBtn.textContent = `Close all ${toCloseCount} suggested`;
    tip(closeAllBtn, 'Close every tab Claude recommends closing across all tasks');
    closeAllBtn.addEventListener('click', async () => {
      const ids = allSuggestions.filter((s) => s.action === 'close').map((s) => Number(s.tabId));
      try { await chrome.tabs.remove(ids); } catch { /* partial ok */ }
      panel.innerHTML = '';
    });
    headActions.appendChild(closeAllBtn);
  }

  const dismissBtn = el('button', 'btn btn-sm btn-ghost');
  dismissBtn.textContent = 'Dismiss';
  tip(dismissBtn, 'Hide this panel');
  dismissBtn.addEventListener('click', () => {
    panel.innerHTML = '';
    try { chrome.action.setBadgeText({ text: '' }); } catch { /* ignore */ }
  });
  headActions.appendChild(dismissBtn);

  header.appendChild(headLeft);
  header.appendChild(headActions);
  panel.appendChild(header);

  if (totalTabs === 0) {
    const empty = el('div', 'eval-empty');
    empty.textContent = 'No tabs to evaluate.';
    panel.appendChild(empty);
    return;
  }

  // ── Cluster sections ──
  clusters.forEach((cluster, i) => {
    const color = CLUSTER_COLORS[i % CLUSTER_COLORS.length];
    panel.appendChild(renderEvalClusterSection(cluster, tabMap, tabRecords, domainCounts, allTabIds, color, collapsed));
  });

  // ── Unclustered ──
  if (unclustered.length > 0) {
    panel.appendChild(renderEvalClusterSection(
      { label: 'Other tabs', description: 'Tabs that didn\'t fit a clear task.', tabs: unclustered },
      tabMap, tabRecords, domainCounts, allTabIds, '#4a5280', collapsed
    ));
  }

  // ── Unanalysed tabs (new since last run) ──
  if (newTabs.length > 0) {
    panel.appendChild(renderUnanalysedSection(newTabs, tabRecords));
  }
};

/**
 * Captures page extracts on demand for tabs that don't have one yet.
 * Called just before evaluation so inactive/background tabs are included.
 * Discarded tabs (Chrome has unloaded them) are silently skipped.
 *
 * @param {chrome.tabs.Tab[]} chromeTabs
 * @param {Object.<string, import('./lib/tabTracker.js').TabRecord>} tabRecords
 * @returns {Promise<Object.<string, import('./lib/tabTracker.js').TabRecord>>}
 */
const captureExtractsOnDemand = async (chromeTabs, tabRecords) => {
  // Only attempt on fully loaded, non-discarded tabs with no stored extract
  const missing = chromeTabs.filter((t) => {
    const u = t.url ?? '';
    if (!u || isSkippedUrl(u) || isSensitive(u)) return false;
    if (t.discarded || t.status !== 'complete') return false;
    return !tabRecords[String(t.id)]?.extract;
  });
  if (missing.length === 0) return tabRecords;

  const updated = { ...tabRecords };
  await Promise.allSettled(
    missing.map((tab) =>
      Promise.race([
        (async () => {
          try {
            const results = await chrome.scripting.executeScript({
              target: { tabId: tab.id },
              func: () => {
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
                if (structured.length > 50) return structured.slice(0, 500);
                return document.body?.innerText?.slice(0, 500) ?? '';
              },
            });
            const extract = results?.[0]?.result ?? '';
            if (extract) {
              const id = String(tab.id);
              updated[id] = { ...updated[id], extract };
            }
          } catch { /* restricted tab — skip */ }
        })(),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ])
    )
  );
  return updated;
};

/**
 * Handles the "Summarise open tabs" button click.
 *
 * Efficiency stack applied in order:
 *  1. Hash check    — skip all API calls if no tab has opened/closed/navigated.
 *  2. On-demand extract capture — fills gaps for inactive/background tabs.
 *  3. Summary cache — Haiku is skipped for tabs whose URL hasn't changed.
 *  4. Two-phase     — Haiku (fast/cheap) for summaries, Sonnet for clustering only.
 *  5. Streaming     — Haiku response streams live, updating the progress indicator.
 *  6. Prompt cache  — both system prompts carry cache_control for repeat calls.
 *  7. Domain dedup  — only the primary tab per domain sends a full page extract.
 *
 * @param {string} apiKey
 */
const handleEvaluate = async (apiKey) => {
  const panel = $('eval-panel');
  const btn = $('eval-btn');

  btn.disabled = true;
  showEvalLoading(panel);

  try {
    const [chromeTabs, tabRecords, cachedState, summaryCache] = await Promise.all([
      chrome.tabs.query({}),
      getTabs(),
      getEvalState(),
      getTabSummaryCache(),
    ]);

    // ── Hash-based skip ───────────────────────────────────────────────────────
    const tabsHash = computeTabsHash(chromeTabs);
    if (cachedState?.tabsHash === tabsHash && cachedState.result) {
      renderEvalPanel(cachedState.result, chromeTabs, tabRecords, panel, [], null, true);
      return;
    }

    // ── On-demand extract capture for inactive / background tabs ──────────────
    updateEvalLoadingText(panel, 'Reading inactive tabs…');
    const enrichedRecords = await captureExtractsOnDemand(chromeTabs, tabRecords);

    // ── Two-phase evaluation (Haiku + Sonnet) with summary cache ─────────────
    // onProgress receives (msg, haikuUsageSoFar|null) — show token count mid-stream
    let liveHaikuUsage = null;
    const { result, summaryCache: updatedCache, usage } = await evaluateOpenTabs(
      chromeTabs,
      enrichedRecords,
      apiKey,
      summaryCache,
      {
        onProgress: (msg, haikuUsage) => {
          if (haikuUsage) liveHaikuUsage = haikuUsage;
          const tokenHint = liveHaikuUsage
            ? ` (${fmtTokens(liveHaikuUsage.inputTokens + liveHaikuUsage.outputTokens)} tokens so far)`
            : '';
          updateEvalLoadingText(panel, msg + tokenHint);
        },
      }
    );

    // Persist updated cache and eval state in parallel
    await Promise.all([
      setTabSummaryCache(updatedCache),
      setEvalState({ result, analyzedUrls: buildAnalyzedUrls(result, chromeTabs), tabsHash }),
    ]);

    renderEvalPanel(result, chromeTabs, tabRecords, panel, [], usage);
  } catch (err) {
    console.error('[TabMemory] handleEvaluate failed:', err);
    panel.innerHTML = '';
    const errDiv = el('div', 'eval-empty');
    const msg = el('p', '');
    msg.textContent = `Evaluation failed: ${err.message}`;
    const hint = el('small', '');
    hint.textContent = 'Check the DevTools console (Extensions → TabMemory → Inspect) for details.';
    errDiv.appendChild(msg);
    errDiv.appendChild(hint);
    panel.appendChild(errDiv);
  } finally {
    btn.disabled = false;
  }
};

// ─── Archive section ──────────────────────────────────────────────────────────

/**
 * Groups archived tabs by clusterId, resolving labels from the tab itself
 * (stamped at archive time) then from the clusters array as a fallback.
 * @param {import('./lib/summariser.js').ArchivedTab[]} archivedTabs
 * @param {import('./lib/clustering.js').Cluster[]} clusters
 * @returns {{ clusterId:string, label:string, description:string, tabs:object[], archivedAt:number }[]}
 */
const groupArchiveTabs = (archivedTabs, clusters) => {
  const clusterMeta = Object.fromEntries(
    clusters.map((c) => [c.id, { label: c.label, description: c.description }])
  );
  const groups = {};
  for (const tab of archivedTabs) {
    const key = tab.clusterId ?? '_none';
    if (!groups[key]) {
      const fromStorage = tab.clusterId ? clusterMeta[tab.clusterId] : null;
      groups[key] = {
        clusterId: key,
        label: tab.clusterLabel ?? fromStorage?.label ?? 'Past tabs',
        description: tab.clusterDescription ?? fromStorage?.description ?? '',
        tabs: [],
        archivedAt: 0,
      };
    }
    groups[key].tabs.push(tab);
    if (tab.archivedAt > groups[key].archivedAt) groups[key].archivedAt = tab.archivedAt;
  }
  return Object.values(groups).sort((a, b) => b.archivedAt - a.archivedAt);
};

/**
 * Renders a single archived tab row.
 * @param {import('./lib/summariser.js').ArchivedTab} tab
 * @returns {HTMLElement}
 */
const renderArchiveTab = (tab) => {
  const row = el('div', 'archive-tab');

  const favicon = el('img', 'eval-favicon');
  favicon.src = letterAvatar(tab.domain);
  favicon.alt = '';

  const body = el('div', 'archive-tab-body');

  const title = el('div', 'archive-tab-title');
  title.textContent = truncate(tab.title || tab.domain, 64);
  title.title = tab.title ?? '';

  const domainEl = el('div', 'archive-tab-domain');
  domainEl.textContent = tab.domain;

  body.appendChild(title);
  body.appendChild(domainEl);

  if (tab.summary && tab.summary !== tab.title) {
    const summary = el('div', 'archive-tab-summary');
    summary.textContent = tab.summary;
    body.appendChild(summary);
  }

  const openBtn = el('a', 'btn btn-sm btn-ghost archive-tab-open');
  openBtn.textContent = '↗';
  openBtn.title = 'Open tab';
  openBtn.href = tab.url;
  openBtn.target = '_blank';
  openBtn.rel = 'noopener noreferrer';

  row.appendChild(favicon);
  row.appendChild(body);
  row.appendChild(openBtn);
  return row;
};

/**
 * Renders one collapsible task group inside the archive section.
 * @param {{ label:string, description:string, tabs:object[], archivedAt:number }} group
 * @param {number} colorIndex
 * @returns {HTMLDetailsElement}
 */
const renderArchiveGroup = (group, colorIndex) => {
  const color = CLUSTER_COLORS[colorIndex % CLUSTER_COLORS.length];

  const item = document.createElement('details');
  item.className = 'archive-group';

  const summary = document.createElement('summary');
  summary.className = 'archive-group-summary';

  const chevron = el('span', 'archive-chevron');
  const dot = el('div', 'cluster-dot');
  dot.style.background = color;
  const labelEl = el('span', 'archive-group-label');
  labelEl.textContent = group.label;
  const metaEl = el('span', 'archive-group-meta');
  metaEl.textContent = `${group.tabs.length} tab${group.tabs.length !== 1 ? 's' : ''} · ${timeAgo(group.archivedAt)}`;

  summary.appendChild(chevron);
  summary.appendChild(dot);
  summary.appendChild(labelEl);
  summary.appendChild(metaEl);
  item.appendChild(summary);

  const tabsList = el('div', 'archive-group-tabs');
  group.tabs.forEach((tab) => tabsList.appendChild(renderArchiveTab(tab)));
  item.appendChild(tabsList);

  return item;
};

/**
 * Renders the full collapsed "Past tasks" section.
 * @param {import('./lib/summariser.js').ArchivedTab[]} archivedTabs
 * @param {import('./lib/clustering.js').Cluster[]} clusters
 * @returns {HTMLDetailsElement|null}
 */
const renderArchiveSection = (archivedTabs, clusters) => {
  if (archivedTabs.length === 0) return null;

  const groups = groupArchiveTabs(archivedTabs, clusters);

  const section = document.createElement('details');
  section.className = 'archive-section';

  const summary = document.createElement('summary');
  summary.className = 'archive-section-summary';

  const chevron = el('span', 'archive-section-chevron');
  const titleEl = el('span', 'archive-section-title');
  titleEl.textContent = 'Past tasks';
  const metaEl = el('span', 'archive-section-meta');
  metaEl.textContent =
    `${groups.length} task group${groups.length !== 1 ? 's' : ''} · ${archivedTabs.length} tab${archivedTabs.length !== 1 ? 's' : ''}`;

  summary.appendChild(chevron);
  summary.appendChild(titleEl);
  summary.appendChild(metaEl);
  section.appendChild(summary);

  const body = el('div', 'archive-section-body');
  groups.forEach((group, i) => body.appendChild(renderArchiveGroup(group, i)));

  const footer = el('div', 'archive-section-footer');
  const fullLink = el('button', 'btn btn-ghost btn-sm');
  fullLink.textContent = 'Search full archive →';
  fullLink.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'GET_ARCHIVE_URL' }, ({ url }) => {
      chrome.tabs.create({ url });
    });
  });
  footer.appendChild(fullLink);
  body.appendChild(footer);

  section.appendChild(body);
  return section;
};

// ─── Saved tasks section ──────────────────────────────────────────────────────

/**
 * Renders the "Saved tasks" section from the snooze queue (snoozeUntil === null).
 * @param {import('./lib/storage.js').SnoozeQueueEntry[]} items
 * @returns {HTMLDetailsElement|null}
 */
const renderSavedSection = (items) => {
  if (items.length === 0) return null;

  const section = document.createElement('details');
  section.className = 'archive-section saved-section';

  const summary = document.createElement('summary');
  summary.className = 'archive-section-summary';

  const chevron = el('span', 'archive-section-chevron');
  const titleEl = el('span', 'archive-section-title');
  titleEl.textContent = '📌 Saved tasks';
  const metaEl = el('span', 'archive-section-meta');
  metaEl.textContent = `${items.length} task${items.length !== 1 ? 's' : ''}`;

  summary.appendChild(chevron);
  summary.appendChild(titleEl);
  summary.appendChild(metaEl);
  section.appendChild(summary);

  const body = el('div', 'archive-section-body');

  items.forEach((item) => {
    const row = el('div', 'saved-task-row');

    const info = el('div', 'saved-task-info');
    const name = el('span', 'saved-task-name');
    name.textContent = item.label || 'Saved task';
    const count = el('span', 'saved-task-count');
    count.textContent = `${item.tabUrls.length} tab${item.tabUrls.length !== 1 ? 's' : ''}`;
    if (item.description) {
      const desc = el('p', 'saved-task-desc');
      desc.textContent = item.description;
      info.appendChild(name);
      info.appendChild(count);
      info.appendChild(desc);
    } else {
      info.appendChild(name);
      info.appendChild(count);
    }

    const acts = el('div', 'saved-task-actions');

    const reopenBtn = el('button', 'btn btn-sm btn-primary');
    reopenBtn.textContent = 'Reopen';
    tip(reopenBtn, 'Open all saved tabs');
    reopenBtn.addEventListener('click', async () => {
      for (const url of item.tabUrls) {
        try { await chrome.tabs.create({ url, active: false }); } catch { /* skip */ }
      }
      await removeFromSnoozeQueue(item.id);
      loadAndRenderSaved();
    });

    const discardBtn = el('button', 'btn btn-sm btn-ghost');
    discardBtn.textContent = 'Discard';
    tip(discardBtn, 'Remove this saved task without reopening');
    discardBtn.addEventListener('click', async () => {
      await removeFromSnoozeQueue(item.id);
      row.classList.add('fading');
      row.addEventListener('transitionend', () => {
        row.remove();
        if (!body.querySelector('.saved-task-row')) section.remove();
      }, { once: true });
    });

    acts.appendChild(reopenBtn);
    acts.appendChild(discardBtn);
    row.appendChild(info);
    row.appendChild(acts);
    body.appendChild(row);
  });

  section.appendChild(body);
  return section;
};

/**
 * Loads indefinitely-saved tasks and re-renders the saved container.
 * Safe to call multiple times — always replaces the previous render.
 */
const loadAndRenderSaved = async () => {
  const container = $('saved-container');
  if (!container) return;
  const queue = await getSnoozeQueue();
  const saved = queue.filter((e) => e.snoozeUntil === null);
  const section = renderSavedSection(saved);
  container.replaceChildren(section ?? document.createTextNode(''));
};

/**
 * Loads the archive from storage and re-renders the archive container.
 * Safe to call multiple times — always replaces the previous render.
 */
const loadAndRenderArchive = async () => {
  const container = $('archive-container');
  if (!container) return;
  const [archivedTabs, clusters] = await Promise.all([getArchive(), getClusters()]);
  const section = renderArchiveSection(archivedTabs, clusters);
  container.replaceChildren(section ?? document.createTextNode(''));
};

// ─── Idle nudge banner ────────────────────────────────────────────────────────

/**
 * Shows a banner above the eval panel nudging the user to review stale tasks.
 * Clears the extension badge once shown.
 * @param {number} count — number of stale task groups
 */
const showIdleNudge = (count) => {
  if ($('idle-nudge')) return; // already shown
  const nudge = el('div', 'idle-nudge');
  nudge.id = 'idle-nudge';
  nudge.innerHTML = `
    <span class="idle-nudge-icon">⏱</span>
    <span class="idle-nudge-text">
      <strong>${count} idle task${count !== 1 ? 's' : ''}</strong> — you haven't touched these in a while.
      Run <em>Summarise open tabs</em> to review or suspend them.
    </span>
    <button class="btn btn-sm btn-ghost idle-nudge-dismiss" id="idle-nudge-dismiss">✕</button>
  `;
  nudge.querySelector('#idle-nudge-dismiss').addEventListener('click', () => nudge.remove());

  const evalPanel = $('eval-panel');
  evalPanel.parentElement.insertBefore(nudge, evalPanel);

  // Clear the badge now the user can see the prompt
  try { chrome.action.setBadgeText({ text: '' }); } catch { /* ignore */ }
};

// ─── Bootstrap ────────────────────────────────────────────────────────────────

const init = async () => {
  const apiKey = await getApiKey();

  // ── Tooltip toggle ──────────────────────────────────────────────────────────
  tooltipsEnabled = await getTooltipsEnabled();
  const tooltipLabel = document.createElement('label');
  tooltipLabel.className = 'tooltip-toggle';
  tooltipLabel.title = 'Show or hide button tooltips';
  const tooltipCheckbox = document.createElement('input');
  tooltipCheckbox.type = 'checkbox';
  tooltipCheckbox.checked = tooltipsEnabled;
  tooltipCheckbox.addEventListener('change', async () => {
    tooltipsEnabled = tooltipCheckbox.checked;
    hideTooltip();
    await setTooltipsEnabled(tooltipsEnabled);
  });
  tooltipLabel.appendChild(tooltipCheckbox);
  tooltipLabel.appendChild(document.createTextNode(' Tooltips'));
  $('header-settings').appendChild(tooltipLabel);

  // Wire evaluate button — always available once key is set
  tip($('eval-btn'), 'Analyse all open tabs with Claude and group them into tasks');
  $('eval-btn').addEventListener('click', () => {
    if (apiKey) handleEvaluate(apiKey);
  });

  if (!apiKey) {
    $('subtitle').textContent = 'Setup required';
    $('content').appendChild(
      renderSetup(async (key) => {
        $('content').innerHTML = '';
        await boot(key, null);
        loadAndRenderArchive();
        loadAndRenderSaved();
      })
    );
    return;
  }

  // Restore cached eval panel before the session clusters render
  const [chromeTabs, tabRecords, cachedState] = await Promise.all([
    chrome.tabs.query({}),
    getTabs(),
    getEvalState(),
  ]);

  if (cachedState) {
    const reconciled = reconcileEvalState(cachedState, chromeTabs);
    const hasContent =
      reconciled.result.clusters.length > 0 ||
      reconciled.result.unclustered.length > 0 ||
      reconciled.newTabs.length > 0;

    if (hasContent) {
      renderEvalPanel(reconciled.result, chromeTabs, tabRecords, $('eval-panel'), reconciled.newTabs, null, true);
      // Persist reconciled state (removes closed tabs, preserves tabsHash)
      await setEvalState({
        result: reconciled.result,
        analyzedUrls: reconciled.analyzedUrls,
        tabsHash: cachedState.tabsHash ?? null,
      });
    }
  }

  await boot(apiKey, tabRecords);
  loadAndRenderArchive();
  loadAndRenderSaved();
};

const boot = async (apiKey, liveTabs = null) => {
  const [sessionTabs, existingClusters, fetchedLiveTabs] = await Promise.all([
    getLastSessionTabs(),
    getClusters(),
    liveTabs ? Promise.resolve(null) : getTabs(),
  ]);

  const tabs = liveTabs ?? fetchedLiveTabs;

  // Show idle nudge if stale tasks are open
  const now = Date.now();
  const staleClusterCount = existingClusters.filter((c) =>
    (c.tabIds ?? []).some((id) => {
      const r = tabs[id];
      return r && !r.sensitive && (now - (r.lastActiveAt ?? now)) >= CONFIG.STALE_TAB_THRESHOLD_MS;
    })
  ).length;
  if (staleClusterCount > 0) showIdleNudge(staleClusterCount);

  if (existingClusters.length > 0) {
    renderClusters(existingClusters, sessionTabs, apiKey);
    return;
  }

  if (sessionTabs.length === 0) {
    $('subtitle').textContent = 'Nothing to restore.';
    $('content').appendChild(renderEmptyState());
    return;
  }

  // Show skeleton while clustering
  $('subtitle').textContent = 'Grouping your tabs with AI…';
  $('content').appendChild(renderSkeletons(Math.min(3, sessionTabs.length)));

  const clusters = await clusterTabs(sessionTabs, apiKey);
  await setClusters(clusters);

  renderClusters(clusters, sessionTabs, apiKey);
};

init().catch(console.error);
