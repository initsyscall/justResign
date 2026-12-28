# JustResign

Stop Lichess tilt binges. Daily time and game limits, streak cooldowns, a night block window, and optional extra blocked sites — enforced with network-level blocking.

## Screenshots

![Streak blocked (dark)](./screenshots/blocked-streak-dark.png)

More in [screenshots/screenshots.md](./screenshots/screenshots.md).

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

### Chrome / Chromium
1. Download [justResign-chrome-v1.1.0.crx](https://github.com/initsyscall/justResign/releases/download/v1.1.0/justResign-chrome-v1.1.0.crx).
2. Open your browser's extensions page (`chrome://extensions`, `edge://extensions`, `brave://extensions`, etc.).
3. Enable **Developer mode**.
4. Drag the downloaded `.crx` file onto the page. If your browser blocks off-store installs, rename it to `.zip`, extract it, click **Load unpacked**, and select the extracted folder.

### Firefox
The Firefox listing is under submission and awaiting human review; it will be linked here once accepted. Meanwhile: `about:debugging` → **This Firefox** → **Load Temporary Add-on** → select `manifest.json`.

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
