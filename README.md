# JustResign

Stop Lichess tilt binges. Daily time and game limits, streak cooldowns, a night block window, and optional extra blocked sites — enforced with network-level blocking.

## Screenshots

| Blocked (dark) | Blocked (light) |
| :---: | :---: |
| ![Streak blocked (dark)](./screenshots/blocked-streak-dark.png) | ![Daily time blocked (light)](./screenshots/blocked-daily-time-light.png) |

| Settings (dark) | Settings (light) |
| :---: | :---: |
| ![Settings (dark)](./screenshots/options-dark.png) | ![Settings (light)](./screenshots/options-light.png) |

| Locked settings (dark) | Locked settings (light) |
| :---: | :---: |
| ![Settings challenge (dark)](./screenshots/challenge-dark.png) | ![Settings challenge (light)](./screenshots/challenge-light.png) |

| Popup open | Popup locked |
| :---: | :---: |
| ![Popup open (dark)](./screenshots/popup-open-dark.png) | ![Popup locked (light)](./screenshots/popup-locked-light.png) |

## Triggers (defaults)

| Trigger | Default | Off | Lock duration |
|---|---|---|---|
| Max daily time | 60 min | `0` | Until local midnight |
| Max games in 24h | 10 games | `0` | Rolling 24 h window |
| Win streak | 3 wins | `0` | Cooldown 3–6 h |
| Loss streak | 2 losses | `0` | Cooldown 3–6 h |
| Blocked window | 00:00–05:00 | From = To | End of window |

## How it works

- Public Lichess API: `GET /api/games/user/{username}?Accept=application/x-ndjson`
- Game count is a rolling 24 h window (all rated + unrated); deduped by game id.
- Cooldowns use absolute timestamps and survive midnight. Draws break both streaks.
- The blocked window uses local time and may wrap past midnight. Extra blocked sites are blocked whenever any trigger or window locks.
- Dynamic `declarativeNetRequest` rules redirect `main_frame`/`sub_frame` to `blocked.html` and block other resources.
- While locked, opening settings requires typing the displayed sentence and solving a 2-digit add/subtract question. Switching tabs resets the math; paste is disabled.
- State saved in `storage.local`; re-synced on install, startup, alarm, and tab navigation.

## Install

- **Chrome/Edge**: `chrome://extensions` → Developer mode → Load unpacked.
- **Firefox 115+**: `about:debugging` → Load Temporary Add-on → select `manifest.json`.

Both browsers use the same `manifest.json`.

## Permissions

- `storage`, `alarms`, `declarativeNetRequest`
- `https://lichess.org/*`, `https://*.lichess.org/*`
- Optional `<all_urls>`, requested per added site and used only to redirect listed domains while blocked.

## Files

- `manifest.json` — MV3 config
- `core.js` — shared state + formatting
- `background.js` — DNR, alarms, API sync
- `content.js` — 2 s poller
- `popup.html` / `popup.js` — popup UI
- `options.html` / `options.js` — settings + lock challenge
- `blocked.html` / `blocked.js` — blocked page
- `style.css` — themeInit palettes
- `quotes.json` — streak quotes
- `icons/` — 16/32/48/128 PNGs

## Test

```
node --test tests/
```
