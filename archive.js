/**
 * @fileoverview Archive viewer UI logic.
 */

import { getArchive, setArchive } from './lib/storage.js';
import { truncate, letterAvatar } from './lib/utils.js';

// ─── DOM refs ─────────────────────────────────────────────────────────────────

const $ = (id) => document.getElementById(id);

// ─── Formatting ───────────────────────────────────────────────────────────────

/**
 * Formats a timestamp as a readable date string.
 * @param {number} ts
 * @returns {string}
 */
const formatDate = (ts) =>
  new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

// ─── Render ───────────────────────────────────────────────────────────────────

/**
 * Renders a single archive entry element.
 * @param {import('./lib/summariser.js').ArchivedTab} entry
 * @returns {HTMLElement}
 */
const renderEntry = (entry) => {
  const div = document.createElement('div');
  div.className = 'archive-entry';
  div.dataset.id = entry.id;

  const favicon = document.createElement('img');
  favicon.className = 'entry-favicon';
  favicon.src = letterAvatar(entry.domain);
  favicon.alt = '';

  const body = document.createElement('div');
  body.className = 'entry-body';

  const titleRow = document.createElement('div');
  titleRow.className = 'entry-title-row';

  const title = document.createElement('span');
  title.className = 'entry-title';
  title.textContent = truncate(entry.title || entry.domain, 60);
  title.title = entry.title;

  const domain = document.createElement('span');
  domain.className = 'entry-domain';
  domain.textContent = entry.domain;

  const date = document.createElement('span');
  date.className = 'entry-date';
  date.textContent = formatDate(entry.archivedAt);

  titleRow.appendChild(title);
  titleRow.appendChild(domain);
  titleRow.appendChild(date);

  const summary = document.createElement('p');
  summary.className = 'entry-summary';
  summary.textContent = entry.summary;

  body.appendChild(titleRow);
  body.appendChild(summary);

  if (entry.keyPoints?.length > 0) {
    const toggle = document.createElement('button');
    toggle.className = 'key-points-toggle';
    toggle.textContent = '▸ Key points';

    const list = document.createElement('ul');
    list.className = 'key-points';
    entry.keyPoints.forEach((point) => {
      const li = document.createElement('li');
      li.textContent = point;
      list.appendChild(li);
    });

    toggle.addEventListener('click', () => {
      const open = list.classList.toggle('visible');
      toggle.textContent = open ? '▾ Key points' : '▸ Key points';
    });

    body.appendChild(toggle);
    body.appendChild(list);
  }

  const actions = document.createElement('div');
  actions.className = 'entry-actions';

  const revisit = document.createElement('a');
  revisit.className = 'revisit-link';
  revisit.textContent = 'Revisit →';
  revisit.href = entry.url;
  revisit.target = '_blank';
  revisit.rel = 'noopener noreferrer';

  actions.appendChild(revisit);
  body.appendChild(actions);

  div.appendChild(favicon);
  div.appendChild(body);

  return div;
};

/**
 * Renders all matching entries into the list container.
 * @param {import('./lib/summariser.js').ArchivedTab[]} entries
 */
const renderList = (entries) => {
  const list = $('archive-list');
  list.innerHTML = '';
  $('result-count').textContent = `${entries.length} result${entries.length !== 1 ? 's' : ''}`;

  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `
      <div class="empty-icon">📭</div>
      <div class="empty-title">Nothing here yet</div>
      <p class="empty-desc">Tabs you archive from the new tab page will appear here.</p>
    `;
    list.appendChild(empty);
    return;
  }

  entries.forEach((entry) => list.appendChild(renderEntry(entry)));
};

// ─── Search ───────────────────────────────────────────────────────────────────

/**
 * Filters archive entries by search query against title, domain, and summary.
 * @param {import('./lib/summariser.js').ArchivedTab[]} all
 * @param {string} query
 * @returns {import('./lib/summariser.js').ArchivedTab[]}
 */
const filterEntries = (all, query) => {
  if (!query) return all;
  const q = query.toLowerCase();
  return all.filter(
    (e) =>
      e.title?.toLowerCase().includes(q) ||
      e.domain?.toLowerCase().includes(q) ||
      e.summary?.toLowerCase().includes(q)
  );
};

// ─── Clear archive ────────────────────────────────────────────────────────────

const initClear = () => {
  const clearBtn = $('clear-btn');
  const confirm = $('clear-confirm');
  const input = $('clear-input');

  clearBtn.addEventListener('click', () => {
    confirm.classList.toggle('visible');
    if (confirm.classList.contains('visible')) input.focus();
  });

  input.addEventListener('input', async () => {
    if (input.value.trim().toLowerCase() === 'clear') {
      await setArchive([]);
      input.value = '';
      confirm.classList.remove('visible');
      init();
    }
  });
};

// ─── Bootstrap ────────────────────────────────────────────────────────────────

const init = async () => {
  const all = (await getArchive()).slice().reverse(); // newest first
  $('archive-count').textContent = `${all.length} archived tab${all.length !== 1 ? 's' : ''}`;

  renderList(all);

  $('search').addEventListener('input', (e) => {
    renderList(filterEntries(all, e.target.value.trim()));
  });
};

initClear();
init().catch(console.error);
