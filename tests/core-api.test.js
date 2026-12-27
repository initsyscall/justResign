const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../core.js');

function game(id, username, outcome, endedAt, overrides = {}) {
  const color = outcome === 'win' ? 'white' : outcome === 'loss' ? 'black' : 'white';
  const other = color === 'white' ? 'black' : 'white';
  const players = {
    [color]: { user: { id: username.toLowerCase(), name: username } },
    [other]: { user: { id: 'opponent', name: 'Opponent' } },
  };
  const g = {
    id,
    rated: true,
    createdAt: endedAt - 1000,
    lastMoveAt: endedAt,
    status: outcome === 'draw' ? 'draw' : 'resign',
    players,
  };
  if (outcome === 'win') g.winner = color;
  if (outcome === 'loss') g.winner = other;
  return { ...g, ...overrides };
}

test('parseApiGames maps finished games in the last 24h by user color and ignores aborted games', () => {
  const now = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const raw = [
    game('g1', 'Alice', 'win', now - 3 * Core.HOUR_MS),
    game('g2', 'Alice', 'loss', now - 2 * Core.HOUR_MS),
    game('g3', 'Alice', 'draw', now - Core.HOUR_MS),
    game('g4', 'Alice', 'win', now - 1000, { rated: false }),
    game('g5', 'Alice', 'win', now - 1000, { status: 'aborted' }),
    game('g6', 'Alice', 'win', now - 1000, { status: 'noStart' }),
    game('g7', 'Alice', 'win', now - Core.DAY_MS), // exactly 24h old -> outside
    game('g8', 'Bob', 'win', now - 1000), // does not involve Alice
    game('g1', 'Alice', 'win', now - 3 * Core.HOUR_MS), // duplicate id
  ];
  const games = Core.parseApiGames(raw, 'alice', now);
  assert.deepEqual(games, [
    { id: 'g1', endedAt: now - 3 * Core.HOUR_MS, outcome: 'win' },
    { id: 'g2', endedAt: now - 2 * Core.HOUR_MS, outcome: 'loss' },
    { id: 'g3', endedAt: now - Core.HOUR_MS, outcome: 'draw' },
    { id: 'g4', endedAt: now - 1000, outcome: 'win' },
  ]);
  assert.deepEqual(Core.parseApiGames(raw, '', now), []);
});

test('blocked site normalization accepts domains/URLs, strips www and paths, dedupes, ignores Lichess/invalid', () => {
  assert.equal(Core.normalizeSite('https://www.Example.com:443/path?q=1'), 'example.com');
  assert.equal(Core.normalizeSite('sub.example.com'), 'sub.example.com');
  assert.equal(Core.normalizeSite('*.example.com'), '');
  assert.equal(Core.normalizeSite('-bad.com'), '');
  assert.equal(Core.normalizeSite('localhost'), '');
  assert.equal(Core.normalizeSite('ftp://example.com'), '');
  assert.deepEqual(
    Core.normalizeBlockedSites([
      'https://www.example.com/foo',
      'example.com',
      'lichess.org',
      'lichess.org/forum',
      'news.ycombinator.com',
      'not a site',
      42,
    ]),
    ['example.com', 'news.ycombinator.com'],
  );
  assert.deepEqual(Core.normalizeBlockedSites('example.com, https://foo.example.org/x'), [
    'example.com',
    'foo.example.org',
  ]);
  assert.deepEqual(Core.normalizeBlockedSites(undefined), []);
});

test('applyApiGames replaces rolling timestamps and applies new outcomes once', () => {
  const now = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const state = Core.sanitizeState({ settings: Core.DEFAULTS }, now);
  state.usage.gameTimes = [now - 10 * Core.HOUR_MS]; // stale entry not in API response
  state.usage.games = 1;

  const yesterday = now - 20 * Core.HOUR_MS;
  const raw = [
    game('oldwin', 'Alice', 'win', yesterday),
    game('w1', 'Alice', 'win', now - 2 * Core.HOUR_MS),
    game('w2', 'Alice', 'win', now - Core.HOUR_MS),
  ];
  const res = Core.applyApiGames(state, raw, 'Alice', now);
  assert.equal(res.changed, true);
  assert.equal(res.count, 3);
  assert.deepEqual(state.usage.gameTimes, [yesterday, now - 2 * Core.HOUR_MS, now - Core.HOUR_MS]);
  assert.equal(state.usage.games, 3);
  // Yesterday's game is counted toward games but does not affect today's streak.
  assert.deepEqual(state.streaks, { wins: 2, losses: 0 });
  assert.equal(state.cooldown.until, 0);

  // Re-applying the same response changes nothing and does not double-count streaks.
  const again = Core.applyApiGames(state, raw, 'Alice', now);
  assert.equal(again.changed, false);
  assert.deepEqual(state.streaks, { wins: 2, losses: 0 });

  // A new third win triggers the default 3-win cooldown from the game end time.
  const w3At = now;
  Core.applyApiGames(state, raw.concat([game('w3', 'Alice', 'win', w3At)]), 'Alice', now);
  assert.deepEqual(state.streaks, { wins: 3, losses: 0 });
  assert.equal(state.cooldown.reason, 'winStreak');
  assert.equal(state.cooldown.until, w3At + Core.DEFAULTS.cooldownHours * Core.HOUR_MS);
});
