/* JustResign content script: polls Lichess DOM every 2s for active time, username, and finished games. No Lichess API calls. */
(() => {
  'use strict';

  const api = globalThis.browser || globalThis.chrome;
  const TICK_MS = 2000;
  const MAX_TICK_MS = 3000;
  const GAME_ID_RE = /^\/(?:game\/)?[A-Za-z0-9]{8}(?:\/|$)/;

  const reportedGames = new Set();
  let lastTick = performance.now();
  let usernameCache = '';
  let cachedHref = '';
  let initData;
  let initRead = false;

  function send(message) {
    try {
      const pending = api.runtime.sendMessage(message);
      if (pending && typeof pending.catch === 'function') pending.catch(() => undefined);
    } catch (_) {
      // Extension was reloaded; this content script is orphaned.
    }
  }

  // Lichess embeds its page module JSON in <script type="application/json">; the script id is dynamic, so scan for the payload.
  function readPageInit() {
    if (location.href !== cachedHref) {
      cachedHref = location.href;
      initData = undefined;
      initRead = false;
    }
    if (!initRead) {
      const scripts = document.querySelectorAll('script[type="application/json"]');
      if (scripts.length) {
        initRead = true;
        initData = null;
        for (const el of scripts) {
          try {
            const parsed = JSON.parse(el.textContent || 'null');
            if (parsed && typeof parsed === 'object' && (parsed.data || typeof parsed.userId === 'string')) {
              initData = parsed;
              break;
            }
          } catch (_) {
            // Ignore non-JSON or unrelated data blocks.
          }
        }
      } else if (document.readyState === 'complete') {
        initRead = true;
        initData = null;
      }
    }
    return initData || null;
  }

  // Username comes from the logged-in Lichess page header, with page-init JSON as fallback.
  function getUsername() {
    const tag = document.querySelector('#user_tag');
    const fromHeader = tag && tag.textContent ? tag.textContent.trim() : '';
    if (fromHeader) return fromHeader;
    const init = readPageInit();
    return init && typeof init.userId === 'string' ? init.userId : '';
  }

  function getGameInfo() {
    if (!GAME_ID_RE.test(location.pathname)) return null;
    const init = readPageInit();
    const data = init && init.data;
    const game = data && data.game;
    const player = data && data.player;
    if (!game || !player || typeof game.id !== 'string') return null;
    if (player.spectator) return null;
    if (player.color !== 'white' && player.color !== 'black') return null;
    if (location.pathname.indexOf(game.id) === -1) return null;
    const statusName = game.status && game.status.name;
    // Only games that were in progress when this page loaded count; visiting old finished games does not.
    if (statusName !== 'created' && statusName !== 'started') return null;
    return { gameId: game.id, color: player.color };
  }

  function checkResult() {
    const resultEl = document.querySelector('.result-wrap .result');
    if (!resultEl) return;
    const info = getGameInfo();
    if (!info || reportedGames.has(info.gameId)) return;

    // Both rated and unrated (casual) games render the same result element and are counted.
    const text = (resultEl.textContent || '').replace(/\s+/g, '');
    let outcome;
    if (text === '1-0' || text === '0-1') {
      const winner = text === '1-0' ? 'white' : 'black';
      outcome = winner === info.color ? 'win' : 'loss';
    } else if (text === '½-½' || text === '1/2-1/2') {
      outcome = 'draw';
    } else {
      return; // Aborted games render an empty .result.
    }

    reportedGames.add(info.gameId);
    send({
      type: 'GAME_END',
      gameId: info.gameId,
      outcome,
      username: getUsername() || usernameCache,
    });
  }

  function resetClock() {
    lastTick = performance.now();
  }

  function tick() {
    const now = performance.now();
    const delta = now - lastTick;
    lastTick = now;

    const name = getUsername();
    if (name) usernameCache = name;

    if (document.visibilityState === 'visible' && document.hasFocus()) {
      send({
        type: 'TICK',
        ms: Math.min(Math.max(delta, 0), MAX_TICK_MS),
        username: usernameCache,
      });
    }

    checkResult();
  }

  document.addEventListener('visibilitychange', resetClock);
  window.addEventListener('focus', resetClock);
  window.addEventListener('blur', resetClock);
  window.addEventListener('pageshow', resetClock);

  setInterval(tick, TICK_MS);
})();
