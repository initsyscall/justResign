const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');

function pageModule({ gameId, color = 'white', status = 'started', spectator = false, userId = 'Alice' }) {
  return {
    data: {
      game: { id: gameId, status: { name: status } },
      player: { color, spectator },
    },
    userId,
  };
}

function createContentEnv(options = {}) {
  const env = {
    href: options.href || 'https://lichess.org/abcdefgh',
    userTag: options.userTag === undefined ? 'Alice' : options.userTag,
    result: options.result === undefined ? null : options.result,
    scripts: options.scripts || [],
    visible: options.visible !== false,
    focused: options.focused !== false,
    time: 0,
    sent: [],
  };

  let tickFn = null;
  const document = {
    readyState: 'complete',
    get visibilityState() {
      return env.visible ? 'visible' : 'hidden';
    },
    hasFocus: () => env.focused,
    querySelector(selector) {
      if (selector === '#user_tag') return env.userTag ? { textContent: env.userTag } : null;
      if (selector === '.result-wrap .result') return env.result === null ? null : { textContent: env.result };
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script[type="application/json"]') {
        return env.scripts.map(data => ({ textContent: JSON.stringify(data) }));
      }
      return [];
    },
    getElementById: () => null,
    addEventListener: () => {},
  };

  const api = {
    runtime: {
      sendMessage(message) {
        env.sent.push(JSON.parse(JSON.stringify(message)));
        return Promise.resolve({ ok: true });
      },
    },
  };

  const context = {
    chrome: api,
    browser: undefined,
    document,
    window: { addEventListener: () => {} },
    location: {
      get href() {
        return env.href;
      },
      get pathname() {
        return new URL(env.href).pathname;
      },
    },
    performance: { now: () => env.time },
    setInterval(fn, ms) {
      assert.equal(ms, 2000, 'content script must poll every 2 seconds');
      tickFn = fn;
      return 1;
    },
    console,
  };

  vm.createContext(context);
  vm.runInContext(CONTENT, context);

  env.tick = (advanceMs = 2000) => {
    env.time += advanceMs;
    tickFn();
  };
  env.gameEnds = () => env.sent.filter(m => m.type === 'GAME_END');
  env.ticks = () => env.sent.filter(m => m.type === 'TICK');
  return env;
}

test('polls every 2s, reports active time + username, and detects a win once per game', () => {
  const env = createContentEnv({ scripts: [pageModule({ gameId: 'abcdefgh', color: 'white' })] });

  env.tick();
  assert.deepEqual(env.ticks(), [{ type: 'TICK', ms: 2000, username: 'Alice' }]);
  assert.equal(env.gameEnds().length, 0);

  env.result = '1-0';
  env.tick();
  assert.equal(env.gameEnds().length, 1);
  assert.deepEqual(env.gameEnds()[0], {
    type: 'GAME_END',
    gameId: 'abcdefgh',
    outcome: 'win',
    username: 'Alice',
  });

  // Same finished game stays in the DOM; must not be reported again.
  env.tick();
  env.tick();
  assert.equal(env.gameEnds().length, 1);
  assert.equal(env.ticks().length, 4);

  // One active tick can never claim more than 3 seconds (sleep/background guard).
  env.tick(60000);
  assert.equal(env.ticks().at(-1).ms, 3000);
});

test('maps results by player colour, handles losses, draws, aborted games, and old games', () => {
  const env = createContentEnv({
    href: 'https://lichess.org/bbbbbbbb',
    scripts: [pageModule({ gameId: 'bbbbbbbb', color: 'white' })],
  });
  env.tick();
  env.result = '0-1';
  env.tick();
  assert.equal(env.gameEnds()[0].outcome, 'loss');

  // New live game: draw.
  env.href = 'https://lichess.org/game/cccccccc/black';
  env.scripts = [pageModule({ gameId: 'cccccccc', color: 'black' })];
  env.result = null;
  env.tick();
  env.result = '½-½';
  env.tick();
  assert.equal(env.gameEnds()[1].outcome, 'draw');
  assert.equal(env.gameEnds()[1].gameId, 'cccccccc');

  // Black wins 0-1 -> win for black.
  env.href = 'https://lichess.org/dddddddd/black';
  env.scripts = [pageModule({ gameId: 'dddddddd', color: 'black' })];
  env.result = null;
  env.tick();
  env.result = '0-1';
  env.tick();
  assert.deepEqual(env.gameEnds()[2], {
    type: 'GAME_END',
    gameId: 'dddddddd',
    outcome: 'win',
    username: 'Alice',
  });

  // Aborted games render an empty .result and must not count.
  env.href = 'https://lichess.org/eeeeeeee/white';
  env.scripts = [pageModule({ gameId: 'eeeeeeee', color: 'white' })];
  env.result = null;
  env.tick();
  env.result = '';
  env.tick();
  assert.equal(env.gameEnds().length, 3);

  // Visiting an already-finished old game must not count as today's game.
  env.href = 'https://lichess.org/ffffffff/white';
  env.scripts = [pageModule({ gameId: 'ffffffff', color: 'white', status: 'mate' })];
  env.result = '1-0';
  env.tick();
  assert.equal(env.gameEnds().length, 3);
});

test('spectators and non-game pages never report games; dynamic JSON script ids work', () => {
  const env = createContentEnv({
    href: 'https://lichess.org/gggggggg/white',
    scripts: [{ unrelated: true }, pageModule({ gameId: 'gggggggg', spectator: true })],
    result: '1-0',
  });
  env.tick();
  env.tick();
  assert.equal(env.gameEnds().length, 0);

  // Game id mismatch (stale page data after SPA navigation) is ignored.
  env.href = 'https://lichess.org/puzzles';
  env.tick();
  assert.equal(env.gameEnds().length, 0);

  // Non-game page: only time is sent.
  env.sent.length = 0;
  env.tick();
  assert.deepEqual(env.sent, [{ type: 'TICK', ms: 2000, username: 'Alice' }]);
});

test('time only accumulates while tab is visible and focused; results still detected in background', () => {
  const env = createContentEnv({
    href: 'https://lichess.org/hhhhhhhh/white',
    scripts: [pageModule({ gameId: 'hhhhhhhh', color: 'white' })],
  });

  env.visible = false;
  env.tick();
  assert.equal(env.ticks().length, 0);

  env.visible = true;
  env.focused = false;
  env.tick();
  assert.equal(env.ticks().length, 0);

  env.result = '1-0';
  env.tick();
  assert.equal(env.ticks().length, 0);
  assert.equal(env.gameEnds().length, 1);

  env.focused = true;
  env.tick();
  assert.equal(env.ticks().length, 1);
  assert.equal(env.ticks()[0].ms, 2000);
});

test('counts unrated (casual) games the same as rated games', () => {
  const payload = pageModule({ gameId: 'qqqqqqqq', color: 'white' });
  payload.data.game.rated = false;
  const env = createContentEnv({
    href: 'https://lichess.org/qqqqqqqq/white',
    scripts: [payload],
  });
  env.tick();
  env.result = '1-0';
  env.tick();
  assert.equal(env.gameEnds().length, 1);
  assert.equal(env.gameEnds()[0].outcome, 'win');
  assert.equal(env.gameEnds()[0].gameId, 'qqqqqqqq');
});

test('username falls back to embedded page userId when the header user tag is absent', () => {
  const env = createContentEnv({
    href: 'https://lichess.org/',
    userTag: '',
    scripts: [{ data: { page: 'home' }, userId: 'Bob' }],
  });
  env.tick();
  assert.deepEqual(env.ticks()[0], { type: 'TICK', ms: 2000, username: 'Bob' });

  const loggedOut = createContentEnv({ href: 'https://lichess.org/', userTag: '', scripts: [] });
  loggedOut.tick();
  assert.deepEqual(loggedOut.ticks()[0], { type: 'TICK', ms: 2000, username: '' });
});
