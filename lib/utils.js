/**
 * @fileoverview Shared utility helpers for TabMemory.
 */

import { CONFIG } from './config.js';

/**
 * Extracts the hostname from a URL.
 * @param {string} url
 * @returns {string} hostname or empty string on failure
 */
export const domainOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/**
 * Returns a human-readable relative time string.
 * @param {number} ms — timestamp (Date.now()-style)
 * @returns {string} e.g. "3h ago", "just now"
 */
export const timeAgo = (ms) => {
  const diff = Date.now() - ms;
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
};

/**
 * Truncates a string to n characters, appending ellipsis if needed.
 * @param {string} str
 * @param {number} n
 * @returns {string}
 */
export const truncate = (str, n) =>
  str.length <= n ? str : `${str.slice(0, n - 1)}…`;

/**
 * Generates a simple unique ID (UUID v4-like).
 * @returns {string}
 */
export const generateId = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });

/**
 * Returns true if the URL's domain matches any SENSITIVE_DOMAINS entry.
 * Patterns ending with '.' match that subdomain prefix (e.g. 'login.' matches
 * 'login.example.com' but not 'mylogin.example.com').
 * Patterns without '.' match the domain exactly or as a parent domain
 * (e.g. 'chase.com' matches 'chase.com' and 'secure.chase.com').
 * @param {string} url
 * @returns {boolean}
 */
export const isSensitive = (url) => {
  const domain = domainOf(url).toLowerCase();
  if (!domain) return false;
  return CONFIG.SENSITIVE_DOMAINS.some((pattern) => {
    const p = pattern.toLowerCase();
    if (p.endsWith('.')) {
      const prefix = p.slice(0, -1);
      return domain === prefix || domain.startsWith(prefix + '.');
    }
    return domain === p || domain.endsWith('.' + p);
  });
};

/**
 * Returns a data-URI SVG letter avatar for a domain — no external requests.
 * @param {string} domain
 * @returns {string} data URI
 */
export const letterAvatar = (domain) => {
  const clean = domain.replace(/^www\./, '');
  const letter = (clean[0] ?? '?').toUpperCase();
  const hue = [...clean].reduce((h, c) => (h + c.charCodeAt(0)) % 360, 0);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">` +
    `<rect width="16" height="16" rx="3" fill="hsl(${hue},40%,35%)"/>` +
    `<text x="8" y="12" text-anchor="middle" font-family="system-ui,sans-serif" ` +
    `font-size="10" font-weight="600" fill="white">${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};

/**
 * Returns true if the URL should be skipped entirely (chrome://, about:, etc.).
 * @param {string} url
 * @returns {boolean}
 */
export const isSkippedUrl = (url) =>
  CONFIG.SKIPPED_URL_PREFIXES.some((prefix) => url.startsWith(prefix));

/**
 * Sanitises a string for safe insertion as text content (not innerHTML).
 * @param {string} str
 * @returns {string}
 */
export const sanitise = (str) =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
