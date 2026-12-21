# ServTek

Staff-only floor-service app: bussers/runners send requests, bartender iPads clear them, host dispatches, manager reviews. No guest screens, no guest data. Payment stays in Toast.

## Stack

| Piece | Choice | Why |
|---|---|---|
| Server | Node.js 20+ and Express | One process, no build step, widely known |
| Database | SQLite (better-sqlite3), one file in `data/` | Nothing to run or administer; back up by copying one file |
| Live updates | Server-Sent Events | Built into browsers (incl. iOS Safari). The heartbeat also detects a dropped connection |
| Frontend | Plain HTML/CSS/JS, no framework, no build | Anyone can edit it; nothing to compile |
| Voice | Browser Web Speech API | On-device where the browser allows it (`processLocally`); iOS picks it automatically |
| PWA | Manifest + iOS home-screen meta tags | Installable full-screen; no service worker because offline sync is out of scope |

**Hosting:** the mic needs **HTTPS** on iPhone/iPad. Two options:
1. **Small cloud host** (Fly.io, Render, Railway, with a persistent disk for `data/`). HTTPS is automatic. Depends on the restaurant's internet uplink, not just the Wi-Fi.
2. **Box on the restaurant LAN** (mini PC / Raspberry Pi) behind Caddy for HTTPS. Keeps working if the internet drops but the Wi-Fi stays up. Needs a real domain (DNS challenge) or a local CA installed on each iPad.

## Run

```
npm install
npm run seed-demo        # demo logins: busser1/1111 runner1/2222 host1/3333 bar1/4444 bar2/5555 manager1/9999
npm start                # http://localhost:3000
npm test
```
Real staff logins: `node scripts/user.js add <name> <busser|runner|host|bartender|manager> <pin> "Display Name"` (also `pin`, `disable`, `enable`, `list`).

## Editable config (no code change)

- `config/servtek.config.json`: side names, the **section → side mapping**, overdue minutes, timezone, hour blocks. The server re-reads it when the file changes, and open screens pick it up live. If an edit breaks the JSON, the last good version stays in use and the error is logged.
- `config/drinks.json`: drink menu. `quick: true` drinks get one-tap buttons. `aliases` help voice matching.

## Data model (`src/db.js`)

`requests`: the spec fields (id, created_at, section, side, item_type, item_text, transcript_raw, created_by, dispatched_at/by, completed_at/by, status), plus these supporting fields:
- `side_overridden`: 1 if the busser changed the auto side
- `escalated_at`: when the request passed 3 minutes with no DISPATCH or DONE
- `cancelled_at/by`: for UNDO (status `cancelled` is in the spec)
- `client_key`: makes a retried send idempotent, so a request is never duplicated or lost

Also: `users`, `visit_checks` ("Server visited in 5 min?"), `toast_counts` (reconciliation). All timestamps are server-generated. No guest data.

## Layout

```
server.js               routes, escalation sweep
src/config.js           config loader (hot reload, validation)
src/db.js               schema
src/auth.js             PIN login, signed session cookie, roles
src/requests.js         request lifecycle
src/live.js             SSE hub, bartender presence → COVERING
src/fallback-sheet.js   printable paper sheet at /fallback-sheet
src/time.js             night / hour-block rules (timezone-aware)
src/reports.js          report stats, CSV, reconciliation, visit checks
public/                 login, entry (busser/runner), bar (bartender iPad), host (dispatch), manager, js/css
scripts/                user management, demo seed
test/                   API + drink-matching tests
```

## Status
Built: login, busser/runner entry (with "My open requests" live timers), bartender queue, host dispatch, manager screen (live escalations, report with median/p90 by section, side, hour block and busser/runner, CSV export, Toast reconciliation, request review with "server visited in 5 min?"), escalation, COVERING, connection-lost handling, paper fallback sheet.
Next: the full simulated party on the real iPads and Wi-Fi before beta sign-off.

A "night" runs from 5 a.m. to 5 a.m. local time (`night_rollover_hour`, `timezone` in the config), so requests after midnight count toward the night they belong to. p90 is nearest-rank.

## Open questions for the owner (before beta)
- Real name of the non-window bar side (placeholder: LEFT SIDE).
- Which side OUTDOOR belongs to (placeholder: LEFT SIDE).
- The real drink menu (`config/drinks.json` is a placeholder).
