(() => {
  'use strict';

  const api = globalThis.browser || globalThis.chrome;
  const form = document.getElementById('form');
  const msg = document.getElementById('save-msg');
  const fields = ['maxDailyMinutes', 'maxDailyGames', 'maxWinStreak', 'maxLossStreak', 'cooldownHours'];

  function show(text, isError) {
    msg.textContent = text;
    msg.classList.toggle('error', !!isError);
  }

  async function load() {
    try {
      const state = await api.runtime.sendMessage({ type: 'GET_STATE' });
      if (!state || !state.ok) throw new Error('No state');
      for (const field of fields) form.elements[field].value = state.settings[field];
    } catch (_) {
      show('Could not load settings. Reload the extension and try again.', true);
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;

    const settings = {};
    for (const field of fields) settings[field] = Number(form.elements[field].value);

    try {
      const state = await api.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings });
      if (!state || !state.ok) throw new Error('Save failed');
      for (const field of fields) form.elements[field].value = state.settings[field];
      show(state.locked ? 'Saved. Limits apply immediately — Lichess is locked right now.' : 'Saved. Limits apply immediately.', false);
    } catch (_) {
      show('Could not save settings. Reload the extension and try again.', true);
    }
  });

  form.addEventListener('input', () => {
    if (msg.textContent) show('', false);
  });

  load();
})();
