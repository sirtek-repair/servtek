# ServTek

Staff-only floor-service app. No guest screens and no guest data. Three request flows:

- **Busser → bartender:** the busser picks WINDOW SIDE or BATHROOM SIDE and types or speaks the drink; it shows on that side's bar iPad.
- **Bartender → busser:** the bartender taps supplies (ice, oranges, Prosecco, …) with **+ / −** counts, or types/speaks something else; it shows on the busser's screen, labeled by side.
- **Food runner → host:** the runner picks the section and the exact table / bar seat and types or speaks the request; the host taps **DISPATCH**, then **DONE**. Or the runner taps **log it** (I’ll handle it): nothing is sent, the request is just logged (where, what, who, how long) and the runner taps **DONE** when it’s handled.

Every screen can mark what it sent or received as DONE. The manager sees every flow live, can check anything off or nudge it, and can send to the bartender, busser or host from the **send** tab without switching dashboards. Managers can still open any individual dashboard from Settings.

**How it runs:** the screens are a web app on **GitHub Pages**; data, logins and live updates are in **Supabase**. Staff open the GitHub Pages address in Safari and use **Share → Add to Home Screen**.

## One-time setup

1. **Create a Supabase project** for ServTek (separate from other apps).
2. **Load the database:** Supabase → SQL Editor → New query → paste all of [`supabase/schema.sql`](supabase/schema.sql) → Run. **Run it again after every ServTek update that changes this file**; it upgrades the database in place and keeps all data.
3. **Create the first manager** in the same SQL Editor (your name and a 4–8 digit PIN):
   ```sql
   select st_bootstrap_manager('Your Name', '123456');
   ```
4. **Connect the app to Supabase:** edit [`public/supabase-config.js`](public/supabase-config.js) and fill in the project **URL** and **anon (public) key** from Supabase → Project Settings → API. Never put the `service_role` key there.
5. **Turn on GitHub Pages:** repo → Settings → Pages → Source: **GitHub Actions**. Every push to `main` publishes the app to `https://<owner>.github.io/servtek/`.
6. Log in with the manager PIN and add staff in **Manager → Staff**.

## Logins and dashboards

- Everyone logs in with **just a PIN**, so every PIN must be different (the Staff tab refuses a PIN that's taken). PINs are 4–8 digits.
- Each person has **dashboard toggles**: busser, runner, host, bartender, manager. Manager access opens every dashboard. Someone with more than one dashboard picks one after logging in and can switch from the **dashboards** button in the header. A bar iPad asks which side it is.
- 20 wrong PINs within 5 minutes pause logins from that network for 5 minutes.

## Changing things without code

| What | Where |
|---|---|
| Section → side mapping, side names, **table/seat lists** (`seat_list`), hour blocks, timezone | [`public/config/servtek.config.json`](public/config/servtek.config.json) (edit on GitHub, Commit; live within a few minutes) |
| Bartender supply buttons | [`public/config/supplies.json`](public/config/supplies.json) |
| Drink names used to fix misheard/misspelled drinks (not shown on screen) | [`public/config/drinks.json`](public/config/drinks.json) |
| Overdue time (3 min) | Supabase → Table Editor → `st_settings` → `overdue_minutes` |
| Staff, PINs, dashboard access | Manager → Staff tab |

Current mapping: WINDOW TABLES, WINDOW BAR and OUTDOOR → WINDOW SIDE; TABLES and BAR → BATHROOM SIDE. Seats: T1–T10, B1–B12, WB1–WB2, outdoor tables 1–4 (to confirm). Window tables have no seat list yet; add one to `seat_list` in the config.

## How it works

- **Security:** every Supabase table has row-level security on with no policies, so the public key can't read or write tables. Devices only call the `st_*` database functions, which check the staff session and the dashboard it is using. PINs are stored hashed.
- **Timestamps** come from the Supabase database clock (`now()`), never a device.
- **Live updates:** each screen checks in with Supabase every few seconds (that's also how the app knows a bar iPad is logged in, for COVERING). After any change, a Supabase Realtime ping makes other screens refresh immediately.
- **Connection lost:** if check-ins fail, a red banner shows, sending/DONE/DISPATCH are disabled, and the last loaded list stays on screen. Sends carry a unique key, so a retry never creates a duplicate.
- **Reports** (average, nearest-rank p90, by flow/section/side/hour block/person), and CSV export are computed in the manager's browser from the night's rows. A "night" runs 5 a.m. to 5 a.m. local time.

## Layout

```
public/                 the web app (published to GitHub Pages)
  index.html            PIN login + dashboard picker
  busser.html           bar supply requests (both sides) + send drinks to a bar side
  runner.html           section + table/seat + request → host, or log it (I’ll handle it)
  bar.html              bartender iPad: drink queue (one per side) + supplies to the busser
  host.html             runner requests: DISPATCH, DONE
  manager.html          live (all flows, nudge), send, report + CSV, requests, settings (my pin, dashboards, staff)
  entry.html            old address; forwards to the right screen
  config/               editable config files
  js/                   screen code; compose.js = type-or-speak box; reports.js = report math; match.js = drink matching; speech.js = MIC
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

## Demo account

PIN **demo** (or tap **try the demo** on the login screen). It opens every dashboard, but only sees requests sent from the demo account: no real requests, staff, reports or wi-fi. It can't change staff, PINs or the wi-fi. To turn it off, run in the SQL Editor: `update st_staff set active = false where is_demo;`

## Guest wi-fi

A manager saves the guest network in **admin → wi-fi** (only managers can change it). Every screen then has a **wi-fi** button that shows guests a QR code; scanning it with the phone camera joins the network (iPhone and Android).
