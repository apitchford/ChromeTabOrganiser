/**
 * @fileoverview All tuneable constants for TabMemory. No magic numbers elsewhere.
 */

export const CONFIG = {
  STALE_TAB_THRESHOLD_MS: 2 * 60 * 60 * 1000,
  EXTRACT_MAX_CHARS: 500,
  SUMMARY_MAX_TOKENS: 300,
  CLUSTER_MAX_TOKENS: 800,
  EVAL_MAX_TOKENS: 4096,
  EVAL_TIMEOUT_MS: 60000,
  EVAL_EXTRACT_CHARS: 150,
  EVAL_MAX_TABS: 30,
  ALARM_INTERVAL_MINUTES: 30,
  CLAUDE_MODEL: 'claude-sonnet-4-20250514',
  CLAUDE_MODEL_FAST: 'claude-haiku-4-5-20251001',
  CLAUDE_API_URL: 'https://api.anthropic.com/v1/messages',
  API_TIMEOUT_MS: 10000,
  TAB_PILL_MAX: 4,
  TAB_PILL_TRUNCATE: 32,
  SNOOZE_TONIGHT_HOUR: 20,
  SNOOZE_TOMORROW_HOUR: 9,
  SNOOZE_WEEKEND_HOUR: 9,
  HEATMAP_AMBER_MS: 30 * 60 * 1000,
  HEATMAP_RED_MS: 2 * 60 * 60 * 1000,
  BADGE_COLOR_STALE: '#f5a623',
  SKIPPED_URL_PREFIXES: ['chrome://', 'about:', 'chrome-extension://'],
  ARCHIVE_RETENTION_DAYS: 90,
  SENSITIVE_DOMAINS: [
    // Auth / login subdomains (prefix patterns — trailing dot is intentional)
    'login.', 'signin.', 'auth.', 'sso.', 'oauth.',
    'account.', 'accounts.', 'secure.', 'id.', 'identity.',
    // Email
    'mail.google.com', 'mail.yahoo.com', 'mail.aol.com',
    'outlook.live.com', 'outlook.office.com', 'outlook.office365.com',
    'webmail.', 'proton.me', 'protonmail.com', 'tutanota.com',
    'fastmail.com', 'icloud.com',
    // Google account management
    'myaccount.google.com',
    // Banking & finance
    'bankofamerica.com', 'chase.com', 'paypal.com', 'wellsfargo.com',
    'citibank.com', 'capitalone.com', 'americanexpress.com',
    'schwab.com', 'fidelity.com', 'vanguard.com', 'etrade.com',
    'robinhood.com', 'coinbase.com', 'venmo.com',
    // Healthcare
    'mychart.', 'myhealth.', 'patient.', 'healthcare.gov',
    'medicare.gov', 'medicaid.gov',
    // Password managers
    '1password.com', 'lastpass.com', 'bitwarden.com', 'dashlane.com',
    // US Government
    'irs.gov', 'ssa.gov',

    // ── Australia ────────────────────────────────────────────────────────────
    // Banking & finance
    'commbank.com.au', 'netbank.com.au',
    'nab.com.au', 'anz.com.au', 'westpac.com.au',
    'stgeorge.com.au', 'bankofmelbourne.com.au', 'banksa.com.au',
    'suncorp.com.au', 'bendigobank.com.au', 'boq.com.au',
    'macquarie.com.au', 'ing.com.au', 'ubank.com.au', 'up.com.au',
    'hsbc.com.au', 'citibank.com.au', 'rabobank.com.au',
    // Superannuation
    'australiansuper.com.au', 'sunsuper.com.au', 'aware.com.au',
    'hostplus.com.au', 'hesta.com.au', 'cbus.com.au',
    'rest.com.au', 'caresuper.com.au', 'legalsuper.com.au',
    // Federal government
    'my.gov.au', 'mygov.au', 'ato.gov.au',
    'servicesaustralia.gov.au', 'humanservices.gov.au',
    'medicare.gov.au', 'centrelink.gov.au',
    'homeaffairs.gov.au', 'immi.homeaffairs.gov.au',
    'passportsonline.dfat.gov.au', 'dfat.gov.au',
    'dva.gov.au', 'health.gov.au', 'ag.gov.au',
    'apra.gov.au', 'asic.gov.au', 'austrac.gov.au',
    'aec.gov.au',
    // State / territory government portals
    'service.nsw.gov.au', 'services.vic.gov.au',
    'qld.gov.au', 'wa.gov.au', 'sa.gov.au',
    'tas.gov.au', 'act.gov.au', 'nt.gov.au',
    // Healthcare
    'myhealthrecord.gov.au', 'myhealth.gov.au',
    'bupa.com.au', 'medibank.com.au', 'hcf.com.au',
    'nib.com.au', 'ahm.com.au',
  ],
  STORAGE_KEYS: {
    TABS: 'tabrecords',
    CLUSTERS: 'clusters',
    ARCHIVE: 'archive',
    API_KEY: 'claudeApiKey',
    SESSION_ID: 'currentSessionId',
    LAST_SESSION_TABS: 'lastSessionTabs',
    ACTIVE_TAB_START: 'activeTabStart',
    SNOOZE_QUEUE: 'snoozeQueue',
    EVAL_STATE: 'evalState',
    TAB_SUMMARY_CACHE: 'tabSummaryCache',
    TOOLTIPS_ENABLED: 'tooltipsEnabled',
  },
  ALARM_NAMES: {
    EXTRACT: 'extractAlarm',
    SNOOZE_PREFIX: 'snooze_',
    LIVE_SNOOZE_PREFIX: 'live_snooze_',
  },
};
