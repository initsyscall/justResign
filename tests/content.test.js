const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');

function createContentEnv(options = {}) {
  const env = {
    href: options.href || 'https://lichess.org/',
    userTag: options.userTag === undefined ? 'Alice' : options.userTag,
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
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'script[type="application/json"]') {
        return env.scripts.map(data => ({ textContent: JSON.stringify(data) }));
      }
      return [];
    },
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
  env.ticks = () => env.sent.filter(m => m.type === 'TICK');
  return env;
}

test('polls every 2s, reports active time and username', () => {
  const env = createContentEnv();

  env.tick();
  assert.deepEqual(env.ticks(), [{ type: 'TICK', ms: 2000, username: 'Alice' }]);
  assert.equal(env.sent.length, 1);

  // One active tick can never claim more than 3 seconds (sleep/background guard).
  env.tick(60000);
  assert.equal(env.ticks().at(-1).ms, 3000);
});

test('time only accumulates while tab is visible and focused', () => {
  const env = createContentEnv();

  env.visible = false;
  env.tick();
  assert.equal(env.ticks().length, 0);

  env.visible = true;
  env.focused = false;
  env.tick();
  assert.equal(env.ticks().length, 0);

  env.focused = true;
  env.tick();
  assert.equal(env.ticks().length, 1);
  assert.equal(env.ticks()[0].ms, 2000);
});

test('username falls back to embedded page userId across multiple JSON blocks', () => {
  const env = createContentEnv({
    userTag: '',
    scripts: [{ unrelated: true }, { data: { page: 'home' }, userId: 'Bob' }],
  });
  env.tick();
  assert.deepEqual(env.ticks()[0], { type: 'TICK', ms: 2000, username: 'Bob' });

  const loggedOut = createContentEnv({ userTag: '', scripts: [] });
  loggedOut.tick();
  assert.deepEqual(loggedOut.ticks()[0], { type: 'TICK', ms: 2000, username: '' });
});
