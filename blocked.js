(() => {
  'use strict';

  const api = globalThis.browser || globalThis.chrome;
  const Core = globalThis.JustResignCore;
  const $ = id => document.getElementById(id);

  const QUOTE_INTERVAL_MS = 10000;
  const QUOTE_FADE_MS = 180;
  const QUOTE_KINDS = { losing: 'Losing streak', winning: 'Winning streak' };

  let state = null;
  let checking = false;
  let lastCheck = 0;
  let lastStatusKey = '';

  let quotesPromise = null;
  let quoteCategory = null;
  let quoteTimer = null;
  let quoteFadeTimer = null;

  function loadQuotes() {
    if (!quotesPromise) {
      quotesPromise = fetch(api.runtime.getURL('quotes.json'), { cache: 'no-store' })
        .then(res => (res.ok ? res.json() : null))
        .catch(() => null);
    }
    return quotesPromise;
  }

  function stopQuoteRotation() {
    if (quoteTimer !== null) {
      clearInterval(quoteTimer);
      quoteTimer = null;
    }
    if (quoteFadeTimer !== null) {
      clearTimeout(quoteFadeTimer);
      quoteFadeTimer = null;
    }
  }

  function showQuote(category, text, animate) {
    const quote = $('quote');
    const textEl = $('quote-text');
    $('quote-kind').textContent = QUOTE_KINDS[category] || '';
    quote.classList.remove('loss', 'win');
    quote.classList.add(category === 'winning' ? 'win' : 'loss');
    quote.classList.remove('hidden');

    if (!animate) {
      textEl.textContent = text;
      textEl.classList.remove('switching');
      return;
    }
    textEl.classList.add('switching');
    quoteFadeTimer = setTimeout(() => {
      textEl.textContent = text;
      textEl.classList.remove('switching');
      quoteFadeTimer = null;
    }, QUOTE_FADE_MS);
  }

  function syncQuote(category) {
    if (category === quoteCategory) return;
    quoteCategory = category;
    stopQuoteRotation();
    if (!category) {
      $('quote').classList.add('hidden');
      $('quote-text').textContent = '';
      return;
    }

    loadQuotes().then(data => {
      if (quoteCategory !== category) return;
      const list = data && Array.isArray(data[category]) ? data[category].filter(q => typeof q === 'string' && q.trim()) : [];
      if (!list.length) {
        $('quote').classList.add('hidden');
        return;
      }
      let index = 0;
      showQuote(category, list[index], false);
      quoteTimer = setInterval(() => {
        index = (index + 1) % list.length;
        quoteFadeTimer = setTimeout(() => {
          showQuote(category, list[index], false);
          quoteFadeTimer = null;
        }, QUOTE_FADE_MS);
        $('quote-text').classList.add('switching');
      }, QUOTE_INTERVAL_MS);
    });
  }

  function quoteCategoryFor(s) {
    if (!s.locked) return null;
    const types = Array.isArray(s.reasons) ? s.reasons.map(r => r.type) : [];
    if (types.includes('winStreak')) return 'winning';
    if (types.includes('lossStreak')) return 'losing';
    return null;
  }

  function render() {
    if (!state) return;
    const card = $('card');
    const now = Date.now();
    const locked = !!state.locked;
    const winTone = locked && state.reason === 'winStreak';

    card.classList.toggle('unlocked', !locked);
    card.classList.toggle('tone-win', winTone);
    card.classList.toggle('tone-loss', locked && !winTone);

    if (locked) {
      const extra = state.reasons.slice(1).map(r => Core.reasonLabel(r.type));
      $('headline').textContent = 'Time to resign.';
      $('reason').textContent = Core.reasonLabel(state.reason);
      $('countdown-label').textContent = 'Unlocks in';
      $('countdown').textContent = Core.formatCountdown(Math.max(0, state.unlockAt - now));
      $('note').textContent =
        'Unlocks at ' +
        Core.formatClock(state.unlockAt) +
        (extra.length ? ' · Also: ' + extra.join(', ') : '') +
        (state.username ? ' · @' + state.username : '');
      $('unlocked').classList.add('hidden');
      $('locked-actions').classList.remove('hidden');
    } else {
      $('headline').textContent = 'You are free to play.';
      $('reason').textContent = 'Limits are still active.';
      $('countdown-label').textContent = 'Status';
      $('countdown').textContent = 'Unlocked';
      $('note').textContent = state.username ? '@' + state.username : '';
      $('unlocked').classList.remove('hidden');
      $('locked-actions').classList.add('hidden');
    }

    const statusKey = locked + '|' + state.reason + '|' + state.unlockAt;
    if (statusKey !== lastStatusKey) {
      lastStatusKey = statusKey;
      $('sr-status').textContent = locked
        ? Core.reasonLabel(state.reason) + '. Unlocks at ' + Core.formatClock(state.unlockAt) + '.'
        : 'Unlocked. You are free to play again.';
    }

    syncQuote(quoteCategoryFor(state));
  }

  async function refresh() {
    if (checking) return;
    checking = true;
    try {
      const res = await api.runtime.sendMessage({ type: 'GET_STATE' });
      if (res && res.ok) state = res;
    } catch (_) {
      // Keep the last known lock state if the background is restarting.
    } finally {
      checking = false;
    }
    render();
  }

  function loop() {
    if (state && state.locked && Date.now() >= state.unlockAt && Date.now() - lastCheck >= 1000) {
      lastCheck = Date.now();
      refresh();
      return;
    }
    render();
  }

  $('open-settings').addEventListener('click', () => {
    Promise.resolve(api.runtime.openOptionsPage()).catch(() => undefined);
  });

  refresh();
  setInterval(loop, 250);
})();
