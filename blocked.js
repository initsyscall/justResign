(() => {
  'use strict';

  const api = globalThis.browser || globalThis.chrome;
  const Core = globalThis.JustResignCore;
  const $ = id => document.getElementById(id);

  let state = null;
  let checking = false;
  let lastCheck = 0;

  function render() {
    if (!state) return;
    const card = $('card');
    const now = Date.now();

    if (state.locked) {
      const extra = state.reasons.slice(1).map(r => Core.reasonLabel(r.type));
      card.classList.remove('unlocked');
      $('reason').textContent = Core.reasonLabel(state.reason);
      $('countdown').textContent = Core.formatCountdown(Math.max(0, state.unlockAt - now));
      $('note').textContent =
        'Unlocks at ' +
        Core.formatClock(state.unlockAt) +
        (extra.length ? ' · Also: ' + extra.join(', ') : '') +
        (state.username ? ' · @' + state.username : '');
      $('unlocked').classList.add('hidden');
      $('locked-actions').classList.remove('hidden');
    } else {
      card.classList.add('unlocked');
      $('reason').textContent = 'You are free to play again.';
      $('countdown').textContent = 'Unlocked';
      $('note').textContent = 'Daily limits are still active for today.';
      $('unlocked').classList.remove('hidden');
      $('locked-actions').classList.add('hidden');
    }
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
