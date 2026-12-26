/* JustResign background: state mutations, DNR locking, alarms, tab redirects. */
if (typeof importScripts === 'function') importScripts('core.js');

const api = globalThis.browser || globalThis.chrome;
const Core = globalThis.JustResignCore;

const STATE_KEY = 'justresign_state';
const ALARM = 'justresign-unlock';
const RULE_IDS = [1, 2];
const BLOCKED_URL = api.runtime.getURL('blocked.html');
const LICHESS_TAB_PATTERNS = ['https://lichess.org/*', 'https://*.lichess.org/*'];

const RULES = [
  {
    id: 1,
    priority: 2,
    action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } },
    condition: { requestDomains: ['lichess.org'], resourceTypes: ['main_frame', 'sub_frame'] },
  },
  {
    id: 2,
    priority: 1,
    action: { type: 'block' },
    condition: {
      requestDomains: ['lichess.org'],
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

// In-memory mirrors of DNR/alarm/lock state. Lost on worker restart, then rebuilt by the next sync.
let ruleState = null;
let lockState = null;
let alarmAt = null;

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
    now,
  };
}

function isLichessUrl(url) {
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:') && (u.hostname === 'lichess.org' || u.hostname.endsWith('.lichess.org'));
  } catch (_) {
    return false;
  }
}

async function applyRules(locked) {
  if (ruleState === locked) return;
  await api.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: RULE_IDS,
    addRules: locked ? RULES : [],
  });
  ruleState = locked;
}

async function redirectLichessTabs() {
  try {
    const tabs = await api.tabs.query({ url: LICHESS_TAB_PATTERNS });
    await Promise.all(
      tabs.map(tab =>
        Promise.resolve(api.tabs.update(tab.id, { url: BLOCKED_URL })).catch(() => undefined),
      ),
    );
  } catch (error) {
    console.error('JustResign: failed to redirect Lichess tabs', error);
  }
}

async function syncLock(state, now, forceRedirect) {
  const lock = Core.computeLock(state, now);

  try {
    await applyRules(lock.locked);
  } catch (error) {
    console.error('JustResign: failed to update blocking rules', error);
  }

  if (lock.locked) {
    if (alarmAt !== lock.unlockAt) {
      alarmAt = lock.unlockAt;
      await api.alarms.create(ALARM, { when: lock.unlockAt });
    }
    if (lockState !== true || forceRedirect) await redirectLichessTabs();
  } else if (alarmAt !== null) {
    alarmAt = null;
    await api.alarms.clear(ALARM);
  }

  lockState = lock.locked;
  return lock;
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return { ok: false };
  const type = msg.type;
  if (type !== 'TICK' && type !== 'GAME_END' && type !== 'SAVE_SETTINGS' && type !== 'GET_STATE') {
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
    } else if (type === 'GAME_END') {
      const result = Core.applyGameEnd(state, msg, now);
      if (result.counted) dirty = true;
    } else if (type === 'SAVE_SETTINGS') {
      const next = Core.normalizeSettings(msg.settings);
      if (JSON.stringify(next) !== JSON.stringify(state.settings)) {
        state.settings = next;
        dirty = true;
      }
    }

    const lock = await syncLock(state, now, false);
    if (dirty) await saveState(state);
    return snapshot(state, lock, now);
  });
}

async function reconcile() {
  return enqueue(async () => {
    const now = Date.now();
    const state = await loadState();
    const dirty = Core.rollover(state, now);
    const lock = await syncLock(state, now, false);
    if (dirty) await saveState(state);
    return lock;
  });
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
  if (!url || !isLichessUrl(url)) return;

  enqueue(async () => {
    const now = Date.now();
    const state = await loadState();
    const dirty = Core.rollover(state, now);
    const lock = Core.computeLock(state, now);
    if (dirty) await saveState(state);
    if (lock.locked) await syncLock(state, now, true);
    else await syncLock(state, now, false);
  }).catch(error => console.error('JustResign:', error));
});
