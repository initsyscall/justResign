/* JustResign shared state logic. Classic script: works in Chrome SW, Firefox event page, popup, options, blocked page, Node tests. */
(function (root) {
  'use strict';

  const MINUTE_MS = 60 * 1000;
  const HOUR_MS = 60 * MINUTE_MS;
  const DAY_MS = 24 * HOUR_MS;
  const MAX_TICK_MS = 3000;
  const MAX_PROCESSED = 500;
  const MAX_GAME_TIMES = 1000;

  const DEFAULTS = Object.freeze({
    maxDailyMinutes: 60,
    maxDailyGames: 10,
    maxWinStreak: 3,
    maxLossStreak: 2,
    cooldownHours: 4,
    blockWindowStart: 0,
    blockWindowEnd: 5 * 60,
  });

  const REASON_ORDER = ['dailyTime', 'dailyGames', 'winStreak', 'lossStreak', 'blockWindow'];
  const REASON_LABELS = Object.freeze({
    dailyTime: 'Daily time limit reached',
    dailyGames: '24-hour game limit reached',
    winStreak: 'Winning streak cooldown',
    lossStreak: 'Losing streak cooldown',
    blockWindow: 'Blocked time window',
  });

  function toInt(value, fallback, min, max) {
    if (value === '' || value === null || value === undefined) return fallback;
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function nonNegNumber(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  function nonNegInt(value, fallback) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  function normalizeSite(raw) {
    if (typeof raw !== 'string') return '';
    let value = raw.trim().toLowerCase();
    if (!value) return '';
    if (!/^[a-z][a-z0-9+.-]*:\/\//.test(value)) value = 'https://' + value;
    try {
      const u = new URL(value);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
      let host = u.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
      if (!host || host.length > 253 || host === 'localhost' || !host.includes('.')) return '';
      if (!host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return '';
      return host;
    } catch (_) {
      return '';
    }
  }

  function normalizeBlockedSites(raw) {
    const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
    const sites = [];
    for (const item of items) {
      const host = normalizeSite(item);
      if (!host || host === 'lichess.org' || host.endsWith('.lichess.org')) continue;
      if (!sites.includes(host) && sites.length < 50) sites.push(host);
    }
    return sites;
  }

  function normalizeSettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
      maxDailyMinutes: toInt(r.maxDailyMinutes, DEFAULTS.maxDailyMinutes, 0, 1440),
      maxDailyGames: toInt(r.maxDailyGames, DEFAULTS.maxDailyGames, 0, 500),
      maxWinStreak: toInt(r.maxWinStreak, DEFAULTS.maxWinStreak, 0, 100),
      maxLossStreak: toInt(r.maxLossStreak, DEFAULTS.maxLossStreak, 0, 100),
      cooldownHours: toInt(r.cooldownHours, DEFAULTS.cooldownHours, 3, 6),
      blockWindowStart: toInt(r.blockWindowStart, DEFAULTS.blockWindowStart, 0, 1439),
      blockWindowEnd: toInt(r.blockWindowEnd, DEFAULTS.blockWindowEnd, 0, 1439),
      blockedSites: normalizeBlockedSites(r.blockedSites),
    };
  }

  function dateKey(now) {
    const d = new Date(now);
    return (
      d.getFullYear() +
      '-' +
      String(d.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(d.getDate()).padStart(2, '0')
    );
  }

  function nextMidnight(now) {
    const d = new Date(now);
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }

  function dayStart(now) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function localAtMinutes(now, minutes, dayOffset) {
    const d = new Date(now);
    d.setDate(d.getDate() + dayOffset);
    d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
    return d.getTime();
  }

  function minuteOfDay(now) {
    const d = new Date(now);
    return d.getHours() * 60 + d.getMinutes();
  }

  // Returns the end of the active blocked window, or 0 when the window is off or inactive.
  // A window whose start equals its end is disabled. Windows may wrap past midnight.
  function blockWindowUntil(settings, now) {
    const start = settings.blockWindowStart;
    const end = settings.blockWindowEnd;
    if (start === end) return 0;
    const m = minuteOfDay(now);
    if (start < end) {
      return m >= start && m < end ? localAtMinutes(now, end, 0) : 0;
    }
    if (m >= start) return localAtMinutes(now, end, 1);
    if (m < end) return localAtMinutes(now, end, 0);
    return 0;
  }

  function nextBlockWindowStart(settings, now) {
    const start = settings.blockWindowStart;
    const end = settings.blockWindowEnd;
    if (start === end || blockWindowUntil(settings, now)) return 0;
    return localAtMinutes(now, start, minuteOfDay(now) < start ? 0 : 1);
  }

  function gameTimesInWindow(times, now) {
    const cutoff = now - DAY_MS;
    return times.filter(t => t > cutoff);
  }

  function sanitizeState(raw, now) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const usage = r.usage && typeof r.usage === 'object' ? r.usage : {};
    const streaks = r.streaks && typeof r.streaks === 'object' ? r.streaks : {};
    const cooldown = r.cooldown && typeof r.cooldown === 'object' ? r.cooldown : {};

    const processed = {};
    if (r.processed && typeof r.processed === 'object') {
      for (const [id, ts] of Object.entries(r.processed)) {
        const t = Number(ts);
        if (/^[A-Za-z0-9_-]{1,32}$/.test(id) && Number.isFinite(t) && t > 0) processed[id] = t;
      }
    }

    const until = nonNegNumber(cooldown.until, 0);
    const reason = cooldown.reason === 'winStreak' || cooldown.reason === 'lossStreak' ? cooldown.reason : null;
    const apiState = r.api && typeof r.api === 'object' ? r.api : {};

    let gameTimes = [];
    let games = 0;
    if (Array.isArray(usage.gameTimes)) {
      gameTimes = usage.gameTimes
        .map(Number)
        .filter(t => Number.isFinite(t) && t > 0)
        .sort((a, b) => a - b)
        .slice(-MAX_GAME_TIMES);
      games = gameTimesInWindow(gameTimes, now).length;
    } else if (Number(usage.games) > 0 && usage.date === dateKey(now)) {
      // Legacy state only had a per-day counter; place those games at local midnight so they age out at the next midnight.
      const legacy = Math.min(MAX_GAME_TIMES, Math.floor(nonNegNumber(usage.games, 0)));
      gameTimes = new Array(legacy).fill(dayStart(now));
      games = 0; // rollover recomputes and persists the migrated state
    }

    return {
      settings: normalizeSettings(r.settings),
      usage: {
        date: typeof usage.date === 'string' ? usage.date : dateKey(now),
        timeMs: nonNegNumber(usage.timeMs, 0),
        games,
        gameTimes,
      },
      streaks: {
        wins: nonNegInt(streaks.wins, 0),
        losses: nonNegInt(streaks.losses, 0),
      },
      cooldown: {
        until: reason ? until : 0,
        reason: reason && until > 0 ? reason : null,
      },
      processed,
      api: {
        at: nonNegNumber(apiState.at, 0),
        retryAt: nonNegNumber(apiState.retryAt, 0),
        error: typeof apiState.error === 'string' ? apiState.error.slice(0, 120) : '',
      },
      username: typeof r.username === 'string' ? r.username.slice(0, 64) : '',
    };
  }

  // Time and streaks reset at local midnight. Game count is a rolling 24-hour window; cooldowns are absolute.
  function rollover(state, now) {
    let changed = false;
    const key = dateKey(now);
    if (!state.usage || state.usage.date !== key) {
      state.usage = state.usage || { gameTimes: [], games: 0 };
      state.usage.date = key;
      state.usage.timeMs = 0;
      state.streaks = { wins: 0, losses: 0 };
      changed = true;
    }
    const times = Array.isArray(state.usage.gameTimes) ? state.usage.gameTimes : [];
    const kept = gameTimesInWindow(times, now);
    if (kept.length !== times.length) {
      state.usage.gameTimes = kept;
      changed = true;
    } else if (!Array.isArray(state.usage.gameTimes)) {
      state.usage.gameTimes = kept;
    }
    if (state.usage.games !== kept.length) {
      state.usage.games = kept.length;
      changed = true;
    }
    if (state.cooldown && state.cooldown.until && state.cooldown.until <= now) {
      state.cooldown = { until: 0, reason: null };
      changed = true;
    }
    return changed;
  }

  function computeLock(state, now) {
    const s = state.settings;
    const reasons = [];
    const midnight = nextMidnight(now);

    if (s.maxDailyMinutes > 0 && state.usage.timeMs >= s.maxDailyMinutes * MINUTE_MS) {
      reasons.push({ type: 'dailyTime', until: midnight });
    }
    if (s.maxDailyGames > 0 && state.usage.games >= s.maxDailyGames) {
      const times = gameTimesInWindow(state.usage.gameTimes || [], now);
      const idx = Math.max(0, times.length - s.maxDailyGames);
      const until = (times[idx] !== undefined ? times[idx] : now) + DAY_MS;
      reasons.push({ type: 'dailyGames', until });
    }
    if (state.cooldown.until > now) {
      const type = state.cooldown.reason === 'winStreak' ? 'winStreak' : 'lossStreak';
      reasons.push({ type, until: state.cooldown.until });
    }
    const windowUntil = blockWindowUntil(s, now);
    if (windowUntil) reasons.push({ type: 'blockWindow', until: windowUntil });

    reasons.sort((a, b) => REASON_ORDER.indexOf(a.type) - REASON_ORDER.indexOf(b.type));
    const locked = reasons.length > 0;

    return {
      locked,
      reason: locked ? reasons[0].type : null,
      unlockAt: locked ? Math.max.apply(null, reasons.map(r => r.until)) : 0,
      reasons,
      nextMidnight: midnight,
      nextWindowAt: nextBlockWindowStart(s, now),
    };
  }

  function addTime(state, ms) {
    const n = Number(ms);
    const add = Number.isFinite(n) && n > 0 ? Math.min(n, MAX_TICK_MS) : 0;
    if (add > 0) state.usage.timeMs += add;
    return add;
  }

  function pruneProcessed(processed) {
    const entries = Object.entries(processed);
    if (entries.length <= MAX_PROCESSED) return;
    entries.sort((a, b) => b[1] - a[1]);
    for (const [id] of entries.slice(MAX_PROCESSED)) delete processed[id];
  }

  // Normalizes Lichess /api/games/user/{username} NDJSON objects into finished games in the last 24h.
  // Counts all rated and unrated games; aborted/no-start games are ignored.
  function parseApiGames(rawGames, username, now) {
    const uname = String(username || '').toLowerCase();
    const cutoff = now - DAY_MS;
    const seen = new Set();
    const games = [];
    if (!uname || !Array.isArray(rawGames)) return games;

    for (const g of rawGames) {
      if (!g || typeof g.id !== 'string' || seen.has(g.id)) continue;
      if (g.status === 'aborted' || g.status === 'noStart') continue;
      const players = g.players && typeof g.players === 'object' ? g.players : {};
      let color = null;
      for (const c of ['white', 'black']) {
        const u = players[c] && players[c].user;
        if (!u) continue;
        const id = typeof u.id === 'string' ? u.id.toLowerCase() : '';
        const name = typeof u.name === 'string' ? u.name.toLowerCase() : '';
        if (id === uname || name === uname) {
          color = c;
          break;
        }
      }
      if (!color) continue;

      const endedAt = Number(g.lastMoveAt) || Number(g.createdAt) || 0;
      if (!Number.isFinite(endedAt) || endedAt <= cutoff) continue;
      seen.add(g.id);

      let outcome = 'draw';
      if (g.winner === 'white' || g.winner === 'black') outcome = g.winner === color ? 'win' : 'loss';
      games.push({ id: g.id, endedAt: Math.min(endedAt, now), outcome });
    }
    games.sort((a, b) => a.endedAt - b.endedAt || a.id.localeCompare(b.id));
    return games;
  }

  function applyOutcome(state, outcome, at, now) {
    const s = state.settings;
    let triggered = null;
    if (outcome === 'win') {
      state.streaks.wins += 1;
      state.streaks.losses = 0;
      if (s.maxWinStreak > 0 && state.streaks.wins >= s.maxWinStreak) triggered = 'winStreak';
    } else if (outcome === 'loss') {
      state.streaks.losses += 1;
      state.streaks.wins = 0;
      if (s.maxLossStreak > 0 && state.streaks.losses >= s.maxLossStreak) triggered = 'lossStreak';
    } else {
      state.streaks.wins = 0;
      state.streaks.losses = 0;
    }
    if (triggered) {
      const until = at + s.cooldownHours * HOUR_MS;
      if (until > now && until > state.cooldown.until) state.cooldown = { until, reason: triggered };
    }
  }

  // Replaces the rolling 24h game timeline from the API response and applies newly seen outcomes once.
  function applyApiGames(state, rawGames, username, now) {
    const games = parseApiGames(rawGames, username, now);
    const times = games.map(g => g.endedAt);
    const oldTimes = Array.isArray(state.usage.gameTimes) ? state.usage.gameTimes : [];
    let changed = false;
    if (times.length !== oldTimes.length || times.some((t, i) => t !== oldTimes[i])) {
      state.usage.gameTimes = times;
      changed = true;
    }
    if (state.usage.games !== games.length) {
      state.usage.games = games.length;
      changed = true;
    }

    const todayStart = dayStart(now);
    for (const g of games) {
      if (Object.prototype.hasOwnProperty.call(state.processed, g.id)) continue;
      state.processed[g.id] = g.endedAt;
      changed = true;
      // Streaks reset at local midnight; only today's games update the current streak/cooldown.
      if (g.endedAt >= todayStart) applyOutcome(state, g.outcome, g.endedAt, now);
    }
    if (changed) pruneProcessed(state.processed);
    return { changed, count: games.length, games };
  }

  const CONSCIOUSNESS_SENTENCES = Object.freeze([
    'I am a conscious human, not a chess engine with a caffeine problem.',
    'I am awake, aware, and allowed to close the chess tab.',
    'I am a conscious adult choosing rest over one more blunder.',
    'I am a thinking person and my evening is worth more than rating points.',
  ]);

  function randomIndex(length, rng) {
    const n = Math.floor((typeof rng === 'function' ? rng() : Math.random()) * length);
    return Math.min(length - 1, Math.max(0, n));
  }

  function pickConsciousnessSentence(rng) {
    return CONSCIOUSNESS_SENTENCES[randomIndex(CONSCIOUSNESS_SENTENCES.length, rng)];
  }

  // Three-digit operands with a three-digit result, for either addition or subtraction.
  function makeMathProblem(rng) {
    const random = typeof rng === 'function' ? rng : Math.random;
    if (random() < 0.5) {
      const a = 100 + randomIndex(800, random);
      const b = 100 + randomIndex(1000 - a - 100, random);
      return { a, b, op: '+', question: a + ' + ' + b, answer: a + b };
    }
    const b = 100 + randomIndex(800, random);
    const a = b + 100 + randomIndex(1000 - (b + 100), random);
    return { a, b, op: '-', question: a + ' - ' + b, answer: a - b };
  }

  function checkSentence(input, expected) {
    const normalize = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
    return normalize(input) === normalize(expected);
  }

  function checkMathAnswer(input, answer) {
    const value = String(input || '').trim();
    return /^\d+$/.test(value) && Number(value) === answer;
  }

  function reasonLabel(type) {
    return REASON_LABELS[type] || 'Locked';
  }

  function formatUsed(ms) {
    const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    if (totalSec < 60) return totalSec + 's';
    const totalMin = Math.floor(totalSec / 60);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? h + 'h ' + m + 'm' : m + 'm';
  }

  function formatLimitMinutes(minutes) {
    const m = Math.max(0, Math.round(Number(minutes) || 0));
    if (m < 60) return m + 'm';
    const h = Math.floor(m / 60);
    const rest = m % 60;
    return rest ? h + 'h ' + rest + 'm' : h + 'h';
  }

  function formatCountdown(ms) {
    const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return h + 'h ' + String(m).padStart(2, '0') + 'm ' + String(s).padStart(2, '0') + 's';
    if (m > 0) return m + 'm ' + String(s).padStart(2, '0') + 's';
    return s + 's';
  }

  function formatClock(ts) {
    const d = new Date(ts);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  const Core = {
    MINUTE_MS,
    HOUR_MS,
    DAY_MS,
    MAX_TICK_MS,
    DEFAULTS,
    REASON_ORDER,
    normalizeSite,
    normalizeBlockedSites,
    normalizeSettings,
    CONSCIOUSNESS_SENTENCES,
    pickConsciousnessSentence,
    makeMathProblem,
    checkSentence,
    checkMathAnswer,
    dateKey,
    nextMidnight,
    sanitizeState,
    rollover,
    computeLock,
    addTime,
    parseApiGames,
    applyApiGames,
    reasonLabel,
    formatUsed,
    formatLimitMinutes,
    formatCountdown,
    formatClock,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else root.JustResignCore = Core;
})(typeof globalThis !== 'undefined' ? globalThis : this);
