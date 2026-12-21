# ServTek

Staff-only floor-service app: bussers/runners send requests, bartender iPads clear them, the host dispatches, the manager reviews. No guest screens and no guest data. Payment stays in Toast.

**How it runs:** the screens are a web app on **GitHub Pages**; data, logins and live updates are in **Supabase**. Staff open the GitHub Pages address in Safari and use **Share → Add to Home Screen**.

## One-time setup

1. **Create a Supabase project** for ServTek (separate from other apps).
2. **Load the database:** Supabase → SQL Editor → New query → paste all of [`supabase/schema.sql`](supabase/schema.sql) → Run.
3. **Create the first manager** in the same SQL Editor (choose your own login name and a 4–8 digit PIN):
   ```sql
   select st_bootstrap_manager('yourname', 'Your Name', '123456');
   ```
4. **Connect the app to Supabase:** edit [`public/supabase-config.js`](public/supabase-config.js) and fill in the project **URL** and **anon (public) key** from Supabase → Project Settings → API. Never put the `service_role` key there.
5. **Turn on GitHub Pages:** repo → Settings → Pages → Source: **GitHub Actions**. Every push to `main` publishes the app to `https://<owner>.github.io/servtek/`. (GitHub Pages on a private repo needs a paid GitHub plan; otherwise make the repo public. No data or secrets live in the repo.)
6. Log in as the manager and add staff in **Manager → Staff**.

## Changing things without code

| What | Where |
|---|---|
| Section → side mapping, side names, hour blocks, timezone | [`public/config/servtek.config.json`](public/config/servtek.config.json) (edit on GitHub, Commit; live within a few minutes) |
| Drink names used to fix misheard/misspelled drinks (not shown on screen) | [`public/config/drinks.json`](public/config/drinks.json) |
| Overdue time (3 min) | Supabase → Table Editor → `st_settings` → `overdue_minutes` |
| Staff, roles, PINs | Manager → Staff tab |

Current mapping: WINDOW TABLES, WINDOW BAR and OUTDOOR → WINDOW SIDE; TABLES and BAR → BATHROOM SIDE.

Requests are typed or spoken (MIC); there are no drink buttons. Typed/spoken requests default to **Drink** (tap Food or Other to change), so reconciliation counts them. Napkins, Utensils and Check are one-tap sends.

## How it works

- **Security:** every Supabase table has row-level security on with no policies, so the public key can't read or write tables. Devices only call the `st_*` database functions, which check the staff session and role. PINs are stored hashed. 10 wrong PINs lock a login name for 10 minutes.
- **Timestamps** come from the Supabase database clock (`now()`), never a device.
- **Live updates:** each screen checks in with Supabase every few seconds (that's also how the app knows a bar iPad is logged in, for COVERING). After any change, a Supabase Realtime ping makes other screens refresh immediately.
- **Connection lost:** if check-ins fail, a red banner shows, sending/DONE/DISPATCH are disabled, and the last loaded list stays on screen. Sends carry a unique key, so a retry never creates a duplicate.
- **Reports** (median, nearest-rank p90, by section/side/hour block/busser-runner), CSV export and Toast reconciliation are computed in the manager's browser from the night's rows. A "night" runs 5 a.m. to 5 a.m. local time.
- **Paper fallback sheet:** `fallback-sheet.html` (link on the manager screen).

## Layout

```
public/                 the web app (published to GitHub Pages)
  index.html            login
  entry.html            busser / runner order entry: type or MIC, one-tap Napkins/Utensils/Check, "My open requests" timers
  bar.html              bartender iPad queue (one per side)
  host.html             host dispatch
  manager.html          live escalations, report + CSV, reconcile, requests, staff
  fallback-sheet.html   printable paper fallback
  config/               editable config files
  js/                   screen code; reports.js = report math; match.js = drink matching; speech.js = MIC
  supabase-config.js    Supabase URL + anon key
  vendor/supabase.js    Supabase browser library (copied from npm)
supabase/schema.sql     database tables, security and functions
dev/server.js           local development / tests only: serves public/ and stands in for Supabase's API
test/                   automated tests (need a local Postgres)
```

## Development

```
npm install
DATABASE_URL=postgres://... npm run dev   # local Postgres with supabase/schema.sql loaded
PGTEST_URL=postgres://.../postgres npm test
```
