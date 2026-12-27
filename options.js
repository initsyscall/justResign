(() => {
  'use strict';

  const api = globalThis.browser || globalThis.chrome;
  const Core = globalThis.JustResignCore;
  const form = document.getElementById('form');
  const msg = document.getElementById('save-msg');
  const loadMsg = document.getElementById('load-msg');
  const challenge = document.getElementById('challenge');
  const challengeForm = document.getElementById('challenge-form');
  const challengeMsg = document.getElementById('challenge-msg');
  const sentenceInput = document.getElementById('challenge-sentence');
  const mathInput = document.getElementById('challenge-math');
  const sentenceEl = document.getElementById('conscious-sentence');
  const mathEl = document.getElementById('math-question');
  const fields = [
    'maxDailyMinutes',
    'maxDailyGames',
    'blockWindowStart',
    'blockWindowEnd',
    'maxWinStreak',
    'maxLossStreak',
    'cooldownHours',
  ];

  function show(text, isError) {
    msg.textContent = text;
    msg.classList.toggle('error', !!isError);
  }

  function formatWindow(minutes) {
    const m = Number(minutes) || 0;
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  }

  function updateWindowLabels() {
    for (const field of ['blockWindowStart', 'blockWindowEnd']) {
      document.getElementById(field + '-label').textContent = formatWindow(form.elements[field].value);
    }
  }

  const challengeState = { sentence: '', problem: null };

  function showChallengeMessage(text, isError) {
    challengeMsg.textContent = text;
    challengeMsg.classList.toggle('error', !!isError);
  }

  function resetMath(message, isError) {
    challengeState.problem = Core.makeMathProblem();
    mathEl.textContent = challengeState.problem.question + ' = ?';
    mathInput.value = '';
    if (message) showChallengeMessage(message, isError);
  }

  function startChallenge() {
    challengeState.sentence = Core.pickConsciousnessSentence();
    sentenceEl.textContent = challengeState.sentence;
    sentenceInput.value = '';
    resetMath('', false);
    challenge.classList.remove('hidden');
    form.classList.add('hidden');
  }

  function openSettings() {
    challenge.classList.add('hidden');
    form.classList.remove('hidden');
  }

  function populateSettings(state) {
    for (const field of fields) form.elements[field].value = state.settings[field];
    form.elements.blockedSites.value = state.settings.blockedSites.join('\n');
    updateWindowLabels();
  }

  async function load() {
    try {
      const state = await api.runtime.sendMessage({ type: 'GET_STATE' });
      if (!state || !state.ok) throw new Error('No state');
      populateSettings(state);
      if (state.locked) startChallenge();
      else openSettings();
    } catch (_) {
      loadMsg.textContent = 'Could not load settings. Reload the extension and try again.';
      loadMsg.classList.remove('hidden');
    }
  }

  for (const input of [sentenceInput, mathInput]) {
    input.addEventListener('paste', event => event.preventDefault());
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden || challenge.classList.contains('hidden') || !challengeState.problem) return;
    resetMath('Tab switch detected — new math question.', false);
  });

  challengeForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!challengeForm.reportValidity()) return;

    const sentenceOk = Core.checkSentence(sentenceInput.value, challengeState.sentence);
    const mathOk = Core.checkMathAnswer(mathInput.value, challengeState.problem.answer);
    if (!sentenceOk || !mathOk) {
      let text = '';
      if (!sentenceOk) text = 'Type the sentence exactly as shown.';
      if (!mathOk) text = (text ? text + ' ' : '') + 'Wrong math answer — new question.';
      resetMath(text, true);
      if (!sentenceOk) sentenceInput.focus();
      else mathInput.focus();
      return;
    }

    showChallengeMessage('', false);
    openSettings();
    const first = form.querySelector('input');
    if (first) first.focus();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;

    const rawSites = form.elements.blockedSites.value
      .split(/\n+/)
      .map(line => line.trim())
      .filter(Boolean);
    const invalid = rawSites.find(line => !Core.normalizeSite(line));
    if (invalid) {
      show('Invalid site: ' + invalid, true);
      return;
    }
    const blockedSites = Core.normalizeBlockedSites(rawSites);

    const settings = {};
    for (const field of fields) settings[field] = Number(form.elements[field].value);
    settings.blockedSites = blockedSites;

    try {
      if (blockedSites.length && api.permissions && api.permissions.request) {
        const origins = blockedSites.map(site => '*://*.' + site + '/*');
        const granted = await api.permissions.request({ origins });
        if (!granted) {
          show('Site access is required to block those sites.', true);
          return;
        }
      }
      const state = await api.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings });
      if (!state || !state.ok) throw new Error('Save failed');
      populateSettings(state);
      show(state.locked ? 'Saved. Limits apply immediately — blocking is active right now.' : 'Saved. Limits apply immediately.', false);
    } catch (_) {
      show('Could not save settings. Reload the extension and try again.', true);
    }
  });

  form.addEventListener('input', () => {
    updateWindowLabels();
    if (msg.textContent) show('', false);
  });

  load();
})();
