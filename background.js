/* JustResign background: state mutations, Lichess API game sync, DNR locking, alarms, tab redirects. */
if (typeof importScripts === 'function') importScripts('core.js');

const api = globalThis.browser || globalThis.chrome;
const Core = globalThis.JustResignCore;

const STATE_KEY = 'justresign_state';
const ALARM = 'justresign-unlock';
const RULE_IDS = [1, 2];
const BLOCKED_URL = api.runtime.getURL('blocked.html');
const API_BASE = 'https://lichess.org/api/games/user/';
const API_MIN_INTERVAL_MS = 10 * 1000;
const API_RATE_LIMIT_MS = 60 * 1000;
const API_ERROR_RETRY_MS = 20 * 1000;
const API_TIMEOUT_MS = 15 * 1000;
const API_MAX_GAMES = 100;
// API `since` filters by createdAt; pad so games started before the 24h window but finished inside it are included.
const API_LOOKBACK_PAD_MS = 6 * 60 * 60 * 1000;

function buildRules(domains) {
  return [
    {
      id: 1,
      priority: 2,
      action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } },
      condition: { requestDomains: domains, resourceTypes: ['main_frame', 'sub_frame'] },
    },
    {
      id: 2,
      priority: 1,
      action: { type: 'block' },
      condition: {
        requestDomains: domains,
        resourceTypes: [
          'stylesheet',
          'script',
          'image',
          'font',
          'object',
          'xmlhttprequest',
          'ping',
          'csp_report',
          'media',
          'websocket',
          'other',
        ],
      },
    },
  ];
}

function blockedDomains(settings) {
  return ['lichess.org'].concat(Array.isArray(settings.blockedSites) ? settings.blockedSites : []);
}

// In-memory mirrors of DNR/alarm/lock state. Lost on worker restart, then rebuilt by the next sync.
let ruleKey = null;
let lockState = null;
let alarmAt = null;
let apiInFlight = false;
let apiNextAt = 0;

let chain = Promise.resolve();
function enqueue(task) {
  const result = chain.then(task, task);
  chain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function loadState() {
  const data = await api.storage.local.get(STATE_KEY);
  return Core.sanitizeState(data[STATE_KEY], Date.now());
}

async function saveState(state) {
  await api.storage.local.set({ [STATE_KEY]: state });
}

function snapshot(state, lock, now) {
  return {
    ok: true,
    username: state.username,
    settings: state.settings,
    usage: { date: state.usage.date, timeMs: state.usage.timeMs, games: state.usage.games },
    streaks: state.streaks,
    cooldown: state.cooldown,
    locked: lock.locked,
    reason: lock.reason,
    reasons: lock.reasons,
    unlockAt: lock.unlockAt,
    nextMidnight: lock.nextMidnight,
    nextWindowAt: lock.nextWindowAt,
    now,
  };
}

function isBlockedUrl(url, sites) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    const domains = ['lichess.org'].concat(Array.isArray(sites) ? sites : []);
    return domains.some(domain => host === domain || host.endsWith('.' + domain));
  } catch (_) {
    return false;
  }
}

async function applyRules(locked, domains) {
  const key = locked ? domains.join(',') : '';
  if (ruleKey === key) return;
  await api.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: RULE_IDS,
    addRules: locked ? buildRules(domains) : [],
  });
  ruleKey = key;
}

async function redirectBlockedTabs(domains) {
  const patterns = [];
  for (const domain of domains) {
    patterns.push('*://' + domain + '/*', '*://*.' + domain + '/*');
  }
  try {
    const tabs = await api.tabs.query({ url: patterns });
    await Promise.all(
      tabs.map(tab =>
        Promise.resolve(api.tabs.update(tab.id, { url: BLOCKED_URL })).catch(() => undefined),
      ),
    );
  } catch (error) {
    console.error('JustResign: failed to redirect blocked tabs', error);
  }
}

async function syncLock(state, now, forceRedirect) {
  const lock = Core.computeLock(state, now);
  const domains = blockedDomains(state.settings);

  try {
    await applyRules(lock.locked, domains);
  } catch (error) {
    console.error('JustResign: failed to update blocking rules', error);
  }

  const nextAlarm = lock.locked ? lock.unlockAt : lock.nextWindowAt;
  if (nextAlarm) {
    if (alarmAt !== nextAlarm) {
      alarmAt = nextAlarm;
      await api.alarms.create(ALARM, { when: nextAlarm });
    }
  } else if (alarmAt !== null) {
    alarmAt = null;
    await api.alarms.clear(ALARM);
  }
  if (lock.locked && (lockState !== true || forceRedirect)) await redirectBlockedTabs(domains);

  lockState = lock.locked;
  return lock;
}

function parseNdjson(text) {
  const games = [];
  const lines = String(text || '').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && typeof parsed.id === 'string') games.push(parsed);
  }
  return games;
}

async function fetchApiGames(username, now) {
  const since = Math.max(1356998400070, now - Core.DAY_MS - API_LOOKBACK_PAD_MS);
  const url =
    API_BASE +
    encodeURIComponent(username) +
    '?since=' +
    since +
    '&max=' +
    API_MAX_GAMES +
    '&finished=true&moves=false&tags=false&sort=dateDesc';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/x-ndjson' },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (res.status === 429) {
      const err = new Error('Lichess API rate limited');
      err.rateLimited = true;
      throw err;
    }
    if (!res.ok) throw new Error('Lichess API HTTP ' + res.status);
    const text = await res.text();
    try {
      return parseNdjson(text);
    } catch (_) {
      throw new Error('Lichess API returned invalid JSON');
    }
  } finally {
    clearTimeout(timer);
  }
}

// Fetches the last 24h of finished games for the logged-in user from the public Lichess API.
// Network work happens outside the state queue; results are applied inside it.
function syncGames(username, now) {
  const name = typeof username === 'string' ? username.trim().slice(0, 64) : '';
  if (!name || apiInFlight) return;
  if (now < apiNextAt) return;

  apiInFlight = true;
  apiNextAt = now + API_MIN_INTERVAL_MS;
  const startedAt = now;

  fetchApiGames(name, now)
    .then(rawGames =>
      enqueue(async () => {
        const t = Date.now();
        const state = await loadState();
        let dirty = Core.rollover(state, t);
        if (state.username !== name) {
          state.username = name;
          dirty = true;
        }
        const result = Core.applyApiGames(state, rawGames, name, t);
        if (result.changed) dirty = true;
        state.api = { at: t, retryAt: 0, error: '' };
        dirty = true;
        const lock = await syncLock(state, t, result.changed);
        if (dirty) await saveState(state);
        return lock;
      }),
    )
    .catch(error =>
      enqueue(async () => {
        const t = Date.now();
        const state = await loadState();
        Core.rollover(state, t);
        const rateLimited = !!(error && error.rateLimited);
        apiNextAt = startedAt + (rateLimited ? API_RATE_LIMIT_MS : API_ERROR_RETRY_MS);
        state.api = {
          at: state.api.at,
          retryAt: apiNextAt,
          error: String((error && error.message) || error).slice(0, 120),
        };
        await syncLock(state, t, false);
        await saveState(state);
      }).catch(inner => console.error('JustResign:', inner)),
    )
    .finally(() => {
      apiInFlight = false;
    });
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return { ok: false };
  const type = msg.type;
  if (type !== 'TICK' && type !== 'SAVE_SETTINGS' && type !== 'GET_STATE') {
    return { ok: false };
  }

  return enqueue(async () => {
    const now = Date.now();
    const state = await loadState();
    let dirty = Core.rollover(state, now);

    const name = typeof msg.username === 'string' ? msg.username.trim().slice(0, 64) : '';
    if (name && state.username !== name) {
      state.username = name;
      dirty = true;
    }

    if (type === 'TICK') {
      if (Core.addTime(state, msg.ms) > 0) dirty = true;
    } else if (type === 'SAVE_SETTINGS') {
      const next = Core.normalizeSettings(msg.settings);
      if (JSON.stringify(next) !== JSON.stringify(state.settings)) {
        state.settings = next;
        dirty = true;
      }
    }

    const lock = await syncLock(state, now, false);
    if (dirty) await saveState(state);
    if ((type === 'TICK' || type === 'GET_STATE') && state.username) syncGames(state.username, now);
    return snapshot(state, lock, now);
  });
}

async function reconcile() {
  const result = await enqueue(async () => {
    const now = Date.now();
    const state = await loadState();
    const dirty = Core.rollover(state, now);
    const lock = await syncLock(state, now, false);
    if (dirty) await saveState(state);
    if (state.username) syncGames(state.username, now);
    return lock;
  });
  return result;
}

api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handleMessage(msg).then(
    result => sendResponse(result),
    error => {
      console.error('JustResign:', error);
      sendResponse({ ok: false, error: String(error) });
    },
  );
  return true;
});

api.runtime.onInstalled.addListener(details => {
  reconcile().catch(error => console.error('JustResign:', error));
  if (details && details.reason === 'install' && api.runtime.openOptionsPage) {
    Promise.resolve(api.runtime.openOptionsPage()).catch(() => undefined);
  }
});

api.runtime.onStartup.addListener(() => {
  reconcile().catch(error => console.error('JustResign:', error));
});

api.alarms.onAlarm.addListener(alarm => {
  if (!alarm || alarm.name !== ALARM) return;
  alarmAt = null;
  reconcile().catch(error => console.error('JustResign:', error));
});

api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = (changeInfo && changeInfo.url) || (tab && tab.url);
  if (!url || (!url.startsWith('https://') && !url.startsWith('http://'))) return;

  enqueue(async () => {
    const now = Date.now();
    const state = await loadState();
    if (!isBlockedUrl(url, state.settings.blockedSites)) return;
    const dirty = Core.rollover(state, now);
    const lock = Core.computeLock(state, now);
    if (dirty) await saveState(state);
    if (lock.locked) await syncLock(state, now, true);
    else await syncLock(state, now, false);
    if (state.username) syncGames(state.username, now);
  }).catch(error => console.error('JustResign:', error));
});
