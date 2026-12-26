/* JustResign content script: polls Lichess page every 2s for active time and logged-in username. */
(() => {
  'use strict';

  const api = globalThis.browser || globalThis.chrome;
  const TICK_MS = 2000;
  const MAX_TICK_MS = 3000;

  let lastTick = performance.now();
  let usernameCache = '';

  function send(message) {
    try {
      const pending = api.runtime.sendMessage(message);
      if (pending && typeof pending.catch === 'function') pending.catch(() => undefined);
    } catch (_) {
      // Extension was reloaded; this content script is orphaned.
    }
  }

  // Username comes from the logged-in page header, with embedded page JSON `userId` as fallback.
  function getUsername() {
    const tag = document.querySelector('#user_tag');
    const fromHeader = tag && tag.textContent ? tag.textContent.trim() : '';
    if (fromHeader) return fromHeader;
    for (const el of document.querySelectorAll('script[type="application/json"]')) {
      try {
        const parsed = JSON.parse(el.textContent || 'null');
        if (parsed && typeof parsed === 'object' && typeof parsed.userId === 'string' && parsed.userId) {
          return parsed.userId;
        }
      } catch (_) {
        // Ignore non-JSON or unrelated data blocks.
      }
    }
    return '';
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
  }

  document.addEventListener('visibilitychange', resetClock);
  window.addEventListener('focus', resetClock);
  window.addEventListener('blur', resetClock);
  window.addEventListener('pageshow', resetClock);

  setInterval(tick, TICK_MS);
})();
