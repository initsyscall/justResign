(() => {
  'use strict';

  const api = globalThis.browser || globalThis.chrome;
  const Core = globalThis.JustResignCore;
  const $ = id => document.getElementById(id);

  function setBar(barEl, used, limit) {
    const wrap = barEl.parentElement;
    wrap.classList.toggle('off', !(limit > 0));
    if (limit > 0) {
      const pct = Math.min(100, Math.max(0, (used / limit) * 100));
      barEl.style.width = pct + '%';
      wrap.classList.toggle('warn', used >= limit * 0.9);
    } else {
      barEl.style.width = '0%';
      wrap.classList.remove('warn');
    }
  }

  function render(s) {
    const now = Date.now();
    const status = $('status');
    status.classList.toggle('locked', s.locked);
    status.classList.toggle('free', !s.locked);
    $('status-pill').textContent = s.locked ? 'Locked' : 'Open';

    if (s.locked) {
      $('status-time').textContent = 'Unlocks in ' + Core.formatCountdown(s.unlockAt - now);
      $('status-reason').textContent = Core.reasonLabel(s.reason);
      const others = s.reasons.slice(1).map(r => Core.reasonLabel(r.type));
      $('status-note').textContent =
        'Unlocks at ' + Core.formatClock(s.unlockAt) + (others.length ? ' · Also: ' + others.join(', ') : '');
    } else {
      $('status-time').textContent = 'Time resets in ' + Core.formatCountdown(s.nextMidnight - now);
      $('status-reason').textContent = 'Lichess is available';
      $('status-note').textContent = 'Time resets at local midnight · games use a rolling 24h window.';
    }

    const st = s.settings;
    const u = s.usage;

    $('time-value').textContent =
      Core.formatUsed(u.timeMs) + ' / ' + (st.maxDailyMinutes > 0 ? Core.formatLimitMinutes(st.maxDailyMinutes) : 'off');
    setBar($('time-bar'), u.timeMs / 60000, st.maxDailyMinutes);

    $('games-value').textContent = u.games + ' / ' + (st.maxDailyGames > 0 ? st.maxDailyGames : 'off');
    setBar($('games-bar'), u.games, st.maxDailyGames);

    $('streak-value').textContent = 'W ' + s.streaks.wins + ' · L ' + s.streaks.losses;
    const winOn = st.maxWinStreak > 0;
    const lossOn = st.maxLossStreak > 0;
    let streakNote;
    if (winOn && lossOn) {
      streakNote = 'Cooldown after ' + st.maxWinStreak + ' wins / ' + st.maxLossStreak + ' losses in a row';
    } else if (winOn) {
      streakNote = 'Cooldown after ' + st.maxWinStreak + ' wins in a row';
    } else if (lossOn) {
      streakNote = 'Cooldown after ' + st.maxLossStreak + ' losses in a row';
    } else {
      streakNote = 'Streak cooldowns are off';
    }
    if (s.cooldown.until > now) {
      streakNote = Core.reasonLabel(s.cooldown.reason) + ' until ' + Core.formatClock(s.cooldown.until);
    }
    $('streak-note').textContent = streakNote;

    $('user').textContent = s.username ? '@' + s.username : 'Username not detected yet';
    $('foot-note').textContent = 'Cooldown ' + st.cooldownHours + 'h';
  }

  function renderError() {
    $('status-pill').textContent = 'Error';
    $('status-reason').textContent = 'Extension background unavailable';
    $('status-time').textContent = '';
    $('status-note').textContent = 'Reload the extension or reopen this popup.';
  }

  let inFlight = false;
  async function refresh() {
    if (inFlight) return;
    inFlight = true;
    try {
      const s = await api.runtime.sendMessage({ type: 'GET_STATE' });
      if (s && s.ok) render(s);
      else renderError();
    } catch (_) {
      renderError();
    } finally {
      inFlight = false;
    }
  }

  $('open-settings').addEventListener('click', () => {
    Promise.resolve(api.runtime.openOptionsPage()).catch(() => undefined);
  });

  refresh();
  setInterval(refresh, 1000);
})();
