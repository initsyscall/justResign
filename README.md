# JustResign

Stop Lichess tilt binges. Daily time and game limits plus win/loss streak cooldowns, enforced with network-level blocking.

## Screenshots

![Streak blocked (dark)](./screenshots/blocked-streak-dark.png)

![Blocked page (light)](./screenshots/blocked-daily-time-light.png)


| Open | Locked |
| :---:| :---: |
| ![Popup (dark)](./screenshots/popup-open-dark.png) | ![Popup locked (light)](./screenshots/popup-locked-light.png) |

## Triggers (defaults)

| Trigger | Default | Off | Lock duration |
|---|---|---|---|
| Max daily time | 60 min | `0` | Until local midnight |
| Max games in 24h | 10 games | `0` | Rolling 24 h window |
| Win streak | 3 wins | `0` | Cooldown 3–6 h |
| Loss streak | 2 losses | `0` | Cooldown 3–6 h |

## How it works

- Public Lichess API: `GET /api/games/user/{username}?Accept=application/x-ndjson`
- Game count is a rolling 24 h window (all rated + unrated); deduped by game id.
- Cooldowns use absolute timestamps; survive midnight. Draws break both streaks.
- Dynamic `declarativeNetRequest` rules redirect `main_frame`/`sub_frame` to `blocked.html` and block other resources.
- State saved in `storage.local`; re-synced on install, startup, alarm, and tab navigation.

## Install

- **Chrome/Edge**: `chrome://extensions` → Developer mode → Load unpacked.
- **Firefox 115+**: `about:debugging` → Load Temporary Add-on → select `manifest.json`.

Both browsers use the same `manifest.json`.

## Permissions

- `storage`, `alarms`, `declarativeNetRequest`
- `https://lichess.org/*`, `https://*.lichess.org/*`

## Files

- `manifest.json` — MV3 config
- `core.js` — shared state + formatting
- `background.js` — DNR, alarms, API sync
- `content.js` — 2 s poller
- `popup.html` / `popup.js` — popup UI
- `options.html` / `options.js` — settings
- `blocked.html` / `blocked.js` — blocked page
- `style.css` — themeInit palettes
- `quotes.json` — streak quotes
- `icons/` — 16/32/48/128 PNGs

## Test

```
node --test tests/
```

