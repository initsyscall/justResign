const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const Core = require('../core.js');
const BACKGROUND = path.join(__dirname, '..', 'background.js');
const BLOCKED_URL = 'chrome-extension://justresign-test/blocked.html';
const realDateNow = Date.now;
const realFetch = globalThis.fetch;
const API_INTERVAL = 11 * 1000;

function matchesPattern(url, pattern) {
  const m = /^(\*|https?):\/\/([^/]+)\/\*$/.exec(pattern);
  if (!m) return false;
  try {
    const u = new URL(url);
    if (m[1] !== '*' && u.protocol !== m[1] + ':') return false;
    const host = m[2];
    if (host.startsWith('*.')) {
      const base = host.slice(2);
      return u.hostname === base || u.hostname.endsWith('.' + base);
    }
    return u.hostname === host;
  } catch (_) {
    return false;
  }
}

function apiGame(username, id, outcome, endedAt, overrides = {}) {
  const uname = username.toLowerCase();
  const color = outcome === 'win' ? 'white' : outcome === 'loss' ? 'black' : 'white';
  const other = color === 'white' ? 'black' : 'white';
  const players = {
    [color]: { user: { id: uname, name: username } },
    [other]: { user: { id: 'opponent', name: 'Opponent' } },
  };
  const game = {
    id,
    rated: true,
    variant: 'standard',
    speed: 'blitz',
    perf: 'blitz',
    createdAt: endedAt - 60000,
    lastMoveAt: endedAt,
    status: outcome === 'draw' ? 'draw' : 'resign',
    players,
  };
  if (outcome === 'win') game.winner = color;
  if (outcome === 'loss') game.winner = other;
  return { ...game, ...overrides };
}

function createEnv(startNow) {
  const store = {};
  const env = {
    now: startNow,
    rules: [],
    alarms: new Map(),
    tabs: [
      { id: 1, url: 'https://lichess.org/' },
      { id: 2, url: 'https://lichess.org/puzzles' },
      { id: 3, url: 'https://example.com/' },
    ],
    listeners: { message: [], installed: [], startup: [], alarm: [], tabUpdated: [] },
    openedOptions: 0,
    apiGames: [],
    fetchCalls: [],
    fetchMode: 'ok',
  };

  const api = {
    runtime: {
      getURL: p => (p.startsWith('/') ? 'chrome-extension://justresign-test' + p : 'chrome-extension://justresign-test/' + p),
      onMessage: { addListener: fn => env.listeners.message.push(fn) },
      onInstalled: { addListener: fn => env.listeners.installed.push(fn) },
      onStartup: { addListener: fn => env.listeners.startup.push(fn) },
      openOptionsPage: async () => {
        env.openedOptions += 1;
      },
    },
    storage: {
      local: {
        get: async key => ({ [key]: store[key] }),
        set: async obj => Object.assign(store, obj),
      },
    },
    alarms: {
      create: async (name, info) => {
        env.alarms.set(name, info.when);
      },
      clear: async name => {
        env.alarms.delete(name);
      },
      onAlarm: { addListener: fn => env.listeners.alarm.push(fn) },
    },
    declarativeNetRequest: {
      updateDynamicRules: async ({ removeRuleIds, addRules }) => {
        env.rules = env.rules.filter(r => !removeRuleIds.includes(r.id)).concat(addRules);
      },
    },
    tabs: {
      query: async ({ url }) => env.tabs.filter(t => url.some(pattern => matchesPattern(t.url, pattern))),
      update: async (id, { url }) => {
        const tab = env.tabs.find(t => t.id === id);
        if (tab) tab.url = url;
        return tab;
      },
      onUpdated: { addListener: fn => env.listeners.tabUpdated.push(fn) },
    },
  };

  delete require.cache[require.resolve(BACKGROUND)];
  globalThis.chrome = api;
  globalThis.browser = undefined;
  globalThis.JustResignCore = Core;
  Date.now = () => env.now;

  env.flush = async () => {
    for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
  };

  globalThis.fetch = async (url, opts = {}) => {
    env.fetchCalls.push({ url: String(url), opts });
    if (env.fetchMode === 'throw') throw new Error('network down');
    if (env.fetchMode === '429') return { ok: false, status: 429, text: async () => '' };
    if (env.fetchMode === '500') return { ok: false, status: 500, text: async () => '' };
    return {
      ok: true,
      status: 200,
      text: async () => env.apiGames.map(g => JSON.stringify(g)).join('\n'),
    };
  };

  require(BACKGROUND);

  env.store = store;
  env.send = async msg => {
    let result;
    await new Promise(resolve => {
      env.listeners.message[0](msg, {}, r => {
        result = r;
        resolve();
      });
    });
    await env.flush();
    return result;
  };
  env.fireAlarm = (name = 'justresign-unlock') => {
    env.alarms.delete(name); // one-shot alarm removes itself when it fires
    env.listeners.alarm[0]({ name });
  };
  env.fireTabUpdated = (tabId, url) => {
    const tab = env.tabs.find(t => t.id === tabId) || { id: tabId, url };
    env.listeners.tabUpdated[0](tabId, { url }, tab);
  };
  env.advance = ms => {
    env.now += ms;
  };
  env.addGame = (username, id, outcome, endedAt, overrides) => {
    env.apiGames.push(apiGame(username, id, outcome, endedAt, overrides));
  };
  // Adds a finished game to the mock API response, then sends a TICK (which triggers an API sync).
  env.play = async (username, id, outcome, endedAt) => {
    const at = endedAt === undefined ? env.now : endedAt;
    if (env.now < at) env.now = at;
    env.addGame(username, id, outcome, at);
    env.now += API_INTERVAL;
    await env.send({ type: 'TICK', ms: 0, username });
    await env.flush();
    return env.send({ type: 'GET_STATE' });
  };
  return env;
}

function restore() {
  Date.now = realDateNow;
  globalThis.fetch = realFetch;
  delete globalThis.chrome;
  delete globalThis.browser;
  delete globalThis.JustResignCore;
  delete require.cache[require.resolve(BACKGROUND)];
}

const SETTINGS = {
  maxDailyMinutes: 60,
  maxDailyGames: 10,
  maxWinStreak: 3,
  maxLossStreak: 2,
  cooldownHours: 4,
  blockWindowStart: 0,
  blockWindowEnd: 0,
  blockedSites: [],
};

const DEFAULT_SETTINGS = { ...SETTINGS, blockWindowEnd: 5 * 60 };

async function setSettings(env, overrides) {
  const res = await env.send({ type: 'SAVE_SETTINGS', settings: { ...SETTINGS, ...overrides } });
  assert.equal(res.ok, true);
  return res;
}

function assertLocked(env, res, reason) {
  assert.equal(res.locked, true, 'expected locked');
  assert.equal(res.reason, reason);
  assert.equal(env.rules.length, 2, 'expected 2 DNR rules');
  assert.equal(env.rules[0].action.redirect.extensionPath, '/blocked.html');
  assert.deepEqual(env.rules[0].condition.requestDomains, ['lichess.org']);
  assert.ok(env.rules[0].condition.resourceTypes.includes('main_frame'));
  assert.equal(env.rules[1].action.type, 'block');
}

function assertUnlocked(env, res) {
  assert.equal(res.locked, false, 'expected unlocked');
  assert.equal(res.reason, null);
  assert.equal(res.unlockAt, 0);
  assert.equal(env.rules.length, 0, 'expected no DNR rules');
  if (res.settings && res.settings.blockWindowStart === res.settings.blockWindowEnd) {
    assert.equal(env.alarms.size, 0, 'expected no alarm');
  }
}

test('defaults, username, active time accumulation and daily time lock', async t => {
  t.after(restore);
  const env = createEnv(new Date(2026, 5, 15, 10, 0, 0).getTime());

  let state = await env.send({ type: 'GET_STATE' });
  assertUnlocked(env, state);
  assert.deepEqual(state.settings, DEFAULT_SETTINGS);
  assert.equal(env.alarms.get('justresign-unlock'), new Date(2026, 5, 16, 0, 0, 0).getTime());
  assert.equal(state.username, '');
  assert.equal(state.usage.timeMs, 0);
  assert.equal(state.usage.date, '2026-06-15');
  assert.equal(env.fetchCalls.length, 0);

  state = await env.send({ type: 'TICK', ms: 2000, username: 'Alice' });
  assert.equal(state.username, 'Alice');
  assert.equal(state.usage.timeMs, 2000);
  assert.equal(state.usage.date, '2026-06-15');

  // One TICK can never add more than MAX_TICK_MS (guards against sleep/background gaps).
  state = await env.send({ type: 'TICK', ms: 999999, username: 'Alice' });
  assert.equal(state.usage.timeMs, 2000 + Core.MAX_TICK_MS);
  assert.equal(state.usage.timeMs, 5000);

  await setSettings(env, { maxDailyMinutes: 1 });
  const midnight = new Date(2026, 5, 16, 0, 0, 0).getTime();

  // 28 * 2s = 56s, total 61s > 60s.
  for (let i = 0; i < 28; i++) {
    state = await env.send({ type: 'TICK', ms: 2000, username: 'Alice' });
    if (i < 27) assert.equal(state.locked, false);
  }

  assertLocked(env, state, 'dailyTime');
  assert.equal(state.unlockAt, midnight);
  assert.equal(env.alarms.get('justresign-unlock'), midnight);
  assert.equal(env.tabs[0].url, BLOCKED_URL);
  assert.equal(env.tabs[1].url, BLOCKED_URL);
  assert.equal(env.tabs[2].url, 'https://example.com/');

  // Daily counters roll over at local midnight; rule and alarm clear via reconcile.
  env.now = new Date(2026, 5, 16, 0, 0, 1).getTime();
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertUnlocked(env, state);
  assert.equal(state.usage.timeMs, 0);
  assert.equal(state.usage.games, 0);
  assert.equal(state.usage.date, '2026-06-16');
  assert.equal(state.username, 'Alice');
});

test('two losses trigger cooldown that survives midnight and unlocks at its absolute end', async t => {
  t.after(restore);
  const start = new Date(2026, 5, 15, 23, 50, 0).getTime();
  const env = createEnv(start);
  await setSettings(env, {});

  let state = await env.send({ type: 'TICK', ms: 2000, username: 'Bob' });
  assert.equal(state.usage.timeMs, 2000);

  state = await env.play('Bob', 'aaaaaaaa', 'loss', start);
  assert.equal(state.locked, false);
  assert.equal(state.usage.games, 1);
  assert.deepEqual(state.streaks, { wins: 0, losses: 1 });

  // Same game returned again by a later API sync is deduped by game id.
  env.now += API_INTERVAL;
  state = await env.send({ type: 'TICK', ms: 0, username: 'Bob' });
  assert.equal(state.usage.games, 1);
  assert.deepEqual(state.streaks, { wins: 0, losses: 1 });

  state = await env.play('Bob', 'bbbbbbbb', 'loss', start);
  const cooldownUntil = start + 4 * 60 * 60 * 1000;
  assertLocked(env, state, 'lossStreak');
  assert.equal(state.usage.games, 2);
  assert.deepEqual(state.streaks, { wins: 0, losses: 2 });
  assert.deepEqual(state.reasons, [{ type: 'lossStreak', until: cooldownUntil }]);
  assert.equal(state.unlockAt, cooldownUntil);
  assert.equal(env.tabs[0].url, BLOCKED_URL);
  assert.equal(env.tabs[1].url, BLOCKED_URL);
  assert.equal(env.alarms.get('justresign-unlock'), cooldownUntil);

  // 00:01 next day: daily counters/streaks reset, cooldown persists.
  env.now = new Date(2026, 5, 16, 0, 1, 0).getTime();
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assert.equal(state.usage.date, '2026-06-16');
  assert.equal(state.usage.games, 2); // 23:50 games are still inside the rolling 24h window
  assert.equal(state.usage.timeMs, 0);
  assert.deepEqual(state.streaks, { wins: 0, losses: 0 });
  assertLocked(env, state, 'lossStreak');
  assert.equal(state.unlockAt, cooldownUntil);
  assert.equal(env.alarms.get('justresign-unlock'), cooldownUntil);

  // Early alarm: still locked, alarm rescheduled for the real end.
  env.now = cooldownUntil - 5000;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertLocked(env, state, 'lossStreak');
  assert.equal(env.alarms.get('justresign-unlock'), cooldownUntil);

  // Cooldown ends at 03:50, not midnight.
  env.now = cooldownUntil;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertUnlocked(env, state);
  assert.deepEqual(state.cooldown, { until: 0, reason: null });
  assert.equal(state.usage.date, '2026-06-16');
});

test('winning streak cooldown, draw breaks streak, cooldown re-triggers on next win', async t => {
  t.after(restore);
  const start = new Date(2026, 5, 15, 10, 0, 0).getTime();
  const env = createEnv(start);
  await setSettings(env, { maxWinStreak: 3, maxDailyGames: 0, maxDailyMinutes: 0, cooldownHours: 3 });

  let id = 0;
  const game = outcome => {
    id += 1;
    return env.play('Carol', 'win' + String(id).padStart(5, '0'), outcome, start);
  };

  let state = await game('win');
  assert.deepEqual(state.streaks, { wins: 1, losses: 0 });
  state = await game('win');
  assert.deepEqual(state.streaks, { wins: 2, losses: 0 });
  state = await game('draw');
  assert.equal(state.locked, false);
  assert.deepEqual(state.streaks, { wins: 0, losses: 0 });
  state = await game('win');
  assert.deepEqual(state.streaks, { wins: 1, losses: 0 });
  state = await game('win');
  assert.equal(state.locked, false);
  assert.deepEqual(state.streaks, { wins: 2, losses: 0 });
  state = await game('win');

  const until = start + 3 * 60 * 60 * 1000;
  assertLocked(env, state, 'winStreak');
  assert.deepEqual(state.streaks, { wins: 3, losses: 0 });
  assert.equal(state.unlockAt, until);
  assert.equal(state.usage.games, 6);

  env.now = until;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertUnlocked(env, state);
  assert.deepEqual(state.streaks, { wins: 3, losses: 0 });

  state = await env.play('Carol', 'win00007', 'win', until);
  assertLocked(env, state, 'winStreak');
  assert.equal(state.unlockAt, until + 3 * 60 * 60 * 1000);
  assert.deepEqual(state.streaks, { wins: 4, losses: 0 });
});

test('daily games lock + cooldown together use max unlock time; daily time overrides all', async t => {
  t.after(restore);
  const start = new Date(2026, 5, 15, 22, 0, 0).getTime();
  const env = createEnv(start);
  await setSettings(env, { maxDailyGames: 2, maxLossStreak: 2, cooldownHours: 4 });

  await env.play('Dan', 'cccccccc', 'loss', start);
  let state = await env.play('Dan', 'dddddddd', 'loss', start);

  const midnight = new Date(2026, 5, 16, 0, 0, 0).getTime();
  const cooldownUntil = start + 4 * 60 * 60 * 1000; // 02:00 next day
  const gameUntil = start + Core.DAY_MS; // 22:00 next day, 24h after the games
  assertLocked(env, state, 'dailyGames');
  assert.deepEqual(state.reasons, [
    { type: 'dailyGames', until: gameUntil },
    { type: 'lossStreak', until: cooldownUntil },
  ]);
  assert.equal(state.unlockAt, gameUntil);
  assert.equal(env.alarms.get('justresign-unlock'), gameUntil);

  // At midnight the 24h game window and the cooldown both still hold; daily time/streaks reset only.
  env.now = midnight;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertLocked(env, state, 'dailyGames');
  assert.deepEqual(state.reasons, [
    { type: 'dailyGames', until: gameUntil },
    { type: 'lossStreak', until: cooldownUntil },
  ]);
  assert.equal(state.unlockAt, gameUntil);
  assert.equal(env.alarms.get('justresign-unlock'), gameUntil);

  // Cooldown ends at 02:00; game limit still holds until the games age out at 22:00.
  env.now = cooldownUntil;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertLocked(env, state, 'dailyGames');
  assert.deepEqual(state.reasons, [{ type: 'dailyGames', until: gameUntil }]);
  assert.equal(state.unlockAt, gameUntil);
  assert.equal(env.alarms.get('justresign-unlock'), gameUntil);

  env.now = gameUntil;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertUnlocked(env, state);
  assert.equal(state.usage.games, 0);

  // Separate day: daily time lock has priority over a cooldown, unlock is the later of the two.
  const env2Start = new Date(2026, 5, 17, 10, 0, 0).getTime();
  const env2 = createEnv(env2Start);
  t.after(restore);
  await setSettings(env2, { maxDailyMinutes: 1, maxDailyGames: 10, maxWinStreak: 1, cooldownHours: 4 });
  for (let i = 0; i < 30; i++) state = await env2.send({ type: 'TICK', ms: 2000, username: 'Dan' });
  assertLocked(env2, state, 'dailyTime');
  state = await env2.play('Dan', 'eeeeeeee', 'win');
  assertLocked(env2, state, 'dailyTime');
  assert.equal(state.reasons[0].type, 'dailyTime');
  assert.equal(state.reasons[1].type, 'winStreak');
  const nextMidnight2 = new Date(2026, 5, 18, 0, 0, 0).getTime();
  assert.equal(state.unlockAt, nextMidnight2);
  assert.equal(env2.alarms.get('justresign-unlock'), nextMidnight2);

  env2.now = nextMidnight2;
  env2.fireAlarm();
  state = await env2.send({ type: 'GET_STATE' });
  assertUnlocked(env2, state);
});

test('game limit is a rolling 24h window: staggered games age out oldest-first across midnight', async t => {
  t.after(restore);
  const start = new Date(2026, 5, 15, 10, 0, 0).getTime();
  const env = createEnv(start);
  await setSettings(env, { maxDailyMinutes: 0, maxDailyGames: 0, maxWinStreak: 0, maxLossStreak: 0 });

  await env.play('Hal', 'm1111111', 'win', start);
  env.now = start + Core.HOUR_MS;
  await env.play('Hal', 'm2222222', 'loss', start + Core.HOUR_MS);
  env.now = start + 2 * Core.HOUR_MS;
  let state = await env.play('Hal', 'm3333333', 'draw', start + 2 * Core.HOUR_MS);
  assert.equal(state.usage.games, 3);
  assert.equal(state.locked, false);

  // Lower limit to 2: 3 games in window; unlock when the second-oldest ages out, leaving 1 < 2.
  state = await setSettings(env, { maxDailyGames: 2 });
  const until = start + Core.HOUR_MS + Core.DAY_MS;
  assertLocked(env, state, 'dailyGames');
  assert.deepEqual(state.reasons, [{ type: 'dailyGames', until }]);
  assert.equal(state.unlockAt, until);

  // Oldest game ages out after 24h, but 2 games still remain at the limit.
  env.now = start + Core.DAY_MS + 30 * 60 * 1000;
  state = await env.send({ type: 'GET_STATE' });
  assertLocked(env, state, 'dailyGames');
  assert.equal(state.usage.games, 2);

  env.now = until - 1;
  state = await env.send({ type: 'GET_STATE' });
  assertLocked(env, state, 'dailyGames');
  assert.equal(state.usage.games, 2);

  env.now = until;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertUnlocked(env, state);
  assert.equal(state.usage.games, 1);
  assert.equal(state.usage.date, '2026-06-16');
  assert.deepEqual(state.streaks, { wins: 0, losses: 0 });
});

test('legacy per-day game counter migrates to rolling 24h timestamps', () => {
  const now = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const dayStart = new Date(2026, 5, 15, 0, 0, 0).getTime();
  const state = Core.sanitizeState(
    { usage: { date: '2026-06-15', timeMs: 5000, games: 4 }, settings: SETTINGS },
    now,
  );
  assert.deepEqual(state.usage.gameTimes, [dayStart, dayStart, dayStart, dayStart]);
  assert.equal(state.usage.games, 0);
  assert.equal(Core.rollover(state, now), true);
  assert.equal(state.usage.games, 4);
  assert.equal(state.usage.timeMs, 5000);
  assert.equal(Core.rollover(state, now), false);
});

test('blocked time window locks across midnight, wraps past midnight, and schedules start/end alarms', async t => {
  t.after(restore);
  const start = new Date(2026, 5, 15, 23, 58, 0).getTime();
  const env = createEnv(start);

  // Default 00:00-05:00: before midnight unlocked, alarm set for midnight window start.
  let state = await env.send({ type: 'GET_STATE' });
  assertUnlocked(env, state);
  const midnight = new Date(2026, 5, 16, 0, 0, 0).getTime();
  const five = new Date(2026, 5, 16, 5, 0, 0).getTime();
  assert.equal(env.alarms.get('justresign-unlock'), midnight);

  env.now = midnight;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertLocked(env, state, 'blockWindow');
  assert.deepEqual(state.reasons, [{ type: 'blockWindow', until: five }]);
  assert.equal(state.unlockAt, five);
  assert.equal(env.alarms.get('justresign-unlock'), five);

  env.now = five;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertUnlocked(env, state);
  const nextMidnight = new Date(2026, 5, 17, 0, 0, 0).getTime();
  assert.equal(env.alarms.get('justresign-unlock'), nextMidnight);

  // Wrap-around window 23:00-01:30: locks at 23:00 and unlocks at 01:30 next day.
  env.now = new Date(2026, 5, 16, 12, 0, 0).getTime();
  state = await setSettings(env, { blockWindowStart: 23 * 60, blockWindowEnd: 90 });
  assert.equal(state.locked, false);
  const wrapStart = new Date(2026, 5, 16, 23, 0, 0).getTime();
  const wrapEnd = new Date(2026, 5, 17, 1, 30, 0).getTime();
  assert.equal(env.alarms.get('justresign-unlock'), wrapStart);

  env.now = wrapStart;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertLocked(env, state, 'blockWindow');
  assert.equal(state.unlockAt, wrapEnd);
  assert.equal(env.alarms.get('justresign-unlock'), wrapEnd);

  // Still inside after midnight; window end is the same absolute time.
  env.now = new Date(2026, 5, 17, 0, 30, 0).getTime();
  state = await env.send({ type: 'GET_STATE' });
  assertLocked(env, state, 'blockWindow');
  assert.equal(state.unlockAt, wrapEnd);

  env.now = wrapEnd;
  env.fireAlarm();
  state = await env.send({ type: 'GET_STATE' });
  assertUnlocked(env, state);

  // Start equal to end disables the window and clears any pending start alarm.
  state = await setSettings(env, { blockWindowStart: 0, blockWindowEnd: 0 });
  assertUnlocked(env, state);
});

test('custom blocked sites normalize, extend DNR rules and redirects, and update while locked', async t => {
  t.after(restore);
  const start = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const env = createEnv(start);
  let state = await setSettings(env, {
    maxDailyGames: 1,
    blockedSites: ['https://www.Example.com/path?x=1', 'lichess.org', 'not a site', 'example.com', 'news.ycombinator.com'],
  });
  assert.deepEqual(state.settings.blockedSites, ['example.com', 'news.ycombinator.com']);
  assert.equal(state.locked, false);
  assert.equal(env.rules.length, 0);

  state = await env.play('Sit', 'site00001', 'win', start);
  assert.equal(state.locked, true);
  assert.equal(state.reason, 'dailyGames');
  assert.equal(env.rules.length, 2);
  assert.deepEqual(env.rules[0].condition.requestDomains, ['lichess.org', 'example.com', 'news.ycombinator.com']);
  assert.deepEqual(env.rules[1].condition.requestDomains, ['lichess.org', 'example.com', 'news.ycombinator.com']);
  // Bulk redirect includes extra sites, including tabs opened before the lock.
  assert.equal(env.tabs.find(t => t.id === 1).url, BLOCKED_URL);
  assert.equal(env.tabs.find(t => t.id === 2).url, BLOCKED_URL);
  assert.equal(env.tabs.find(t => t.id === 3).url, BLOCKED_URL);

  // Navigation guard redirects a listed site while locked, including subdomains.
  env.tabs.push({ id: 4, url: 'https://news.ycombinator.com/item?id=1' });
  env.fireTabUpdated(4, 'https://news.ycombinator.com/item?id=1');
  // A domain ending in the same suffix is not matched.
  env.tabs.push({ id: 5, url: 'https://evil-example.com/' });
  env.fireTabUpdated(5, 'https://evil-example.com/');
  state = await env.send({ type: 'GET_STATE' });
  assert.equal(env.tabs.find(t => t.id === 4).url, BLOCKED_URL);
  assert.equal(env.tabs.find(t => t.id === 5).url, 'https://evil-example.com/');

  // Editing the list while locked updates the active DNR rules immediately.
  state = await setSettings(env, { maxDailyGames: 1, blockedSites: ['example.com'] });
  assert.equal(state.locked, true);
  assert.deepEqual(env.rules[0].condition.requestDomains, ['lichess.org', 'example.com']);

  env.tabs.push({ id: 6, url: 'https://news.ycombinator.com/' });
  env.fireTabUpdated(6, 'https://news.ycombinator.com/');
  state = await env.send({ type: 'GET_STATE' });
  assert.equal(env.tabs.find(t => t.id === 6).url, 'https://news.ycombinator.com/');

  // Turning the trigger off clears rules; extra sites are no longer redirected.
  state = await setSettings(env, { maxDailyGames: 0, blockedSites: ['example.com'] });
  assertUnlocked(env, state);
  assert.equal(state.settings.blockedSites.length, 1);
});

test('saving settings applies immediately, normalizes values, and can lock or unlock', async t => {
  t.after(restore);
  const start = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const env = createEnv(start);

  await env.play('Eve', 'ffffffff', 'draw', start);
  let state = await env.play('Eve', 'gggggggg', 'draw', start);
  assert.equal(state.usage.games, 2);
  assert.equal(state.locked, false);

  // Drop games limit to 2 -> locks immediately.
  state = await setSettings(env, { maxDailyGames: 2 });
  assertLocked(env, state, 'dailyGames');

  // Raising the limit above usage unlocks immediately and removes rules/alarm.
  state = await setSettings(env, { maxDailyGames: 5, cooldownHours: 99, maxDailyMinutes: -5, maxWinStreak: 'abc' });
  assertUnlocked(env, state);
  assert.equal(state.settings.maxDailyGames, 5);
  assert.equal(state.settings.cooldownHours, 6); // clamped to 6
  assert.equal(state.settings.maxDailyMinutes, 0); // clamped to 0 = off
  assert.equal(state.settings.maxWinStreak, 3); // invalid -> default
  assert.equal(state.usage.games, 2);

  // cooldown below 3 clamps to 3; lowering time limit below current usage locks with time priority.
  await env.send({ type: 'TICK', ms: 2000, username: 'Eve' });
  state = await setSettings(env, { cooldownHours: 1, maxDailyMinutes: 1, maxDailyGames: 0 });
  // 2s < 1 min, still unlocked
  assert.equal(state.locked, false);
  assert.equal(state.settings.cooldownHours, 3);
  for (let i = 0; i < 30; i++) state = await env.send({ type: 'TICK', ms: 2000, username: 'Eve' });
  assertLocked(env, state, 'dailyTime');

  // Turning the time limit off unlocks.
  state = await setSettings(env, { maxDailyMinutes: 0, maxDailyGames: 0, maxWinStreak: 0, maxLossStreak: 0 });
  assertUnlocked(env, state);
  assert.equal(state.settings.maxWinStreak, 0);
  assert.equal(state.settings.maxLossStreak, 0);
});

test('tab navigation guard redirects Lichess tabs while locked, ignores other tabs', async t => {
  t.after(restore);
  const env = createEnv(new Date(2026, 5, 15, 12, 0, 0).getTime());
  await setSettings(env, { maxDailyGames: 1 });

  env.tabs.push({ id: 9, url: 'https://lichess.org/tv' });
  env.fireTabUpdated(9, 'https://lichess.org/tv');
  // Flush queue.
  let state = await env.send({ type: 'GET_STATE' });
  assert.equal(state.locked, false);
  assert.equal(env.tabs.find(x => x.id === 9).url, 'https://lichess.org/tv');

  state = await env.play('Fay', 'iiiiiiii', 'win');
  assertLocked(env, state, 'dailyGames');

  // New/reused Lichess tab discovered while locked gets redirected by the onUpdated guard.
  env.tabs.push({ id: 10, url: 'https://lichess.org/analysis' });
  env.fireTabUpdated(10, 'https://lichess.org/analysis');
  state = await env.send({ type: 'GET_STATE' });
  assert.equal(env.tabs.find(x => x.id === 10).url, BLOCKED_URL);
  assert.equal(env.tabs.find(x => x.id === 3).url, 'https://example.com/');

  // Non-Lichess navigations are ignored even while locked.
  env.tabs.find(x => x.id === 3).url = 'https://example.com/other';
  env.fireTabUpdated(3, 'https://example.com/other');
  state = await env.send({ type: 'GET_STATE' });
  assert.equal(env.tabs.find(x => x.id === 3).url, 'https://example.com/other');
});

test('draws break losing streak and unknown messages are rejected', async t => {
  t.after(restore);
  const start = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const env = createEnv(start);
  await setSettings(env, { maxLossStreak: 2 });

  let state = await env.play('Gus', 'jjjjjjjj', 'loss', start);
  state = await env.play('Gus', 'kkkkkkkk', 'draw', start);
  state = await env.play('Gus', 'llllllll', 'loss', start);
  assert.equal(state.locked, false);
  assert.deepEqual(state.streaks, { wins: 0, losses: 1 });
  assert.equal(state.usage.games, 3);

  assert.deepEqual(await env.send({ type: 'GAME_END', gameId: 'mmmmmmmm', outcome: 'win' }), { ok: false });
  assert.deepEqual(await env.send({ type: 'UNLOCK_NOW' }), { ok: false });
  assert.deepEqual(await env.send(null), { ok: false });
});

test('Lichess API polling: request shape, unrated games, 429 backoff and recovery', async t => {
  t.after(restore);
  const start = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const env = createEnv(start);

  let state = await env.send({ type: 'TICK', ms: 2000, username: 'Alice' });
  assert.equal(env.fetchCalls.length, 1);
  const call = env.fetchCalls[0];
  assert.match(call.url, /^https:\/\/lichess\.org\/api\/games\/user\/Alice\?/);
  assert.match(call.url, /[?&]since=\d+/);
  assert.match(call.url, /[?&]max=100/);
  assert.match(call.url, /finished=true/);
  assert.match(call.url, /moves=false/);
  assert.match(call.url, /tags=false/);
  assert.equal(call.opts.headers.Accept, 'application/x-ndjson');
  assert.equal(state.locked, false);
  assert.equal(state.usage.games, 0);

  // Unrated (casual) games are included; aborted games are ignored.
  env.addGame('Alice', 'unrated1', 'win', env.now, { rated: false });
  env.addGame('Alice', 'aborted1', 'loss', env.now, { status: 'aborted' });
  env.now += API_INTERVAL;
  await env.send({ type: 'TICK', ms: 0, username: 'Alice' });
  await env.flush();
  state = await env.send({ type: 'GET_STATE' });
  assert.equal(state.usage.games, 1);
  assert.deepEqual(state.streaks, { wins: 1, losses: 0 });

  // Rate limit: fetch is skipped during backoff, error recorded, retry succeeds later.
  env.fetchMode = '429';
  env.now += API_INTERVAL;
  await env.send({ type: 'TICK', ms: 0, username: 'Alice' });
  let stored = env.store.justresign_state;
  assert.equal(stored.api.error, 'Lichess API rate limited');
  assert.ok(stored.api.retryAt >= env.now + 50 * 1000);

  env.fetchMode = 'ok';
  const callsBefore = env.fetchCalls.length;
  env.now += API_INTERVAL;
  await env.send({ type: 'TICK', ms: 0, username: 'Alice' });
  assert.equal(env.fetchCalls.length, callsBefore, 'no fetch during 429 backoff');

  env.now += 60 * 1000;
  await env.send({ type: 'GET_STATE' });
  assert.equal(env.fetchCalls.length, callsBefore + 1);
  stored = env.store.justresign_state;
  assert.equal(stored.api.error, '');
  assert.equal(stored.api.retryAt, 0);
});
