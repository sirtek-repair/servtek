# ServTek

**ServTek.** Staff-only floor-service app. No guest screens and no guest data. Request flows:

- **Busser → bartender:** the busser picks WINDOW SIDE or BATHROOM SIDE and types or speaks the drink; it shows on that side's bar iPad.
- **Bartender → busser:** the bartender taps supplies (ice, oranges, Prosecco, …) with **+ / −** counts, or types/speaks something else; it shows on the busser's screen, labeled by side.
- **Food runner → host:** the runner picks the section and the exact table / bar seat and types or speaks the request; the host taps **DISPATCH**, then **DONE**. Or the runner taps **log it** (I’ll handle it): nothing is sent, the request is just logged (where, what, who, how long) and the runner taps **DONE** when it’s handled.

- **Host → runner:** when a server needs large side plates (the small ones are out by the bar), boxes, ketchup, salt, pepper, hot sauce, mayo, aioli or anything else, they tell the host. The host taps a quick hit, types or speaks it and taps **send to runner**. It shows at the top of every runner screen (**bring to host**); a runner taps **on my way** (the host sees who), brings it to the host stand and taps **DONE**. The host takes it to the table or hands it to the server.

Every screen can mark what it sent or received as DONE. The manager sees every flow live, can check anything off, nudge it, **edit** it (fix the item, how many, or the section and seat; every screen shows it marked edited) or delete it, and can send to the bartender, busser or host from the **send** tab without switching dashboards. Managers can still open any individual dashboard from Settings.

**How it runs:** the screens are a web app on **GitHub Pages**; data, logins and live updates are in **Supabase**. Staff open their restaurant's link in Safari and use **Share → Add to Home Screen**.

## Restaurants

One Supabase project runs every restaurant. Each person, request, floor setup and wi-fi network belongs to one restaurant, and every database function only reads and changes the logged-in person's restaurant, so a restaurant never sees another's staff, requests or reports.

- Restaurants now: **Milly's** (code `millys`, the pilot), **Ray's** (code `rays`, no staff yet) and the **demo** (code `demo`).
- **Staying logged in:** a staff login ends 12 hours after it starts, and the device goes back to the PIN pad. Pop-up cards close with a tap outside them (or Esc on a computer); on a computer, type the PIN and press Enter.
- **Logging in:** everyone uses `https://sirtek-repair.github.io/servtek/` (add it to the home screen) and taps their PIN on the number pad (dots, no text box). Each device remembers its restaurant after its first login. PINs only need to be different **within a restaurant**; if a new device gets a PIN that's used at more than one restaurant, it asks for the restaurant code once. A device can also be set up with `index.html?r=millys`. **try the demo**, **new restaurant** and **admin** are small links at the bottom. To test the demo on several devices, log in to the demo on each and open a different screen on each.
- **Staff belong to the manager's restaurant:** people a manager adds always go to that manager's restaurant; the owner adds people to the restaurant they have open.
- **Adding a restaurant:** on the owner screen, add it (name, address, time zone). It gets a random, unique 6-character code (like `k7qm2x`, no look-alike letters). If a restaurant asks, give it a new random code or the code it wants on its name & on-off tab; devices set up with an old code keep working, and old codes are never reused. The address tells restaurants with the same name apart; the manager confirms it in the sign-up guide, and the owner can change it on the restaurant's name & on-off tab. It gets a one-time **setup code** (like `K7QM-29XD`), shown on its card. Enter the manager's **name and email** on the card and tap **send invite**: your email app opens with the invitation (setup link and code) ready to send. (A designed email template, sent automatically, comes later.) Or send the code yourself: the manager opens `https://sirtek-repair.github.io/servtek/signup.html` (or "new restaurant? set it up" on the login page) and follow 5 steps: setup code → restaurant name and time zone → their name and PIN → table numbers and bar seats → other areas (patio, rooftop bar…, with how many tables or bar seats) → review. The code then stops working. "new code" on the card replaces a lost one while nobody works there yet. Without a setup code, people can only try the demo.
- **Floor setup:** each restaurant's manager sets bar sides, sections and their tables / seats, bartender supplies, time zone and when a night ends in **admin → floor**. The sign-up steps fill this in from what the manager enters.

## One-time setup

1. **Create a Supabase project** for ServTek (separate from other apps).
2. **Load the database:** Supabase → SQL Editor → New query → paste all of [`supabase/schema.sql`](supabase/schema.sql) → Run. **Run it again after every ServTek update that changes this file**; it upgrades the database in place and keeps all data.
3. **Create the owner account** in the same SQL Editor, then add each restaurant's first manager on the owner screen (`admin.html`):
   ```sql
   select st_owner_setup('Your Name', 'a long password with letters and numbers, 12+ characters');
   ```
4. **Connect the app to Supabase:** edit [`public/supabase-config.js`](public/supabase-config.js) and fill in the project **URL** and **anon (public) key** from Supabase → Project Settings → API. Never put the `service_role` key there.
5. **Turn on GitHub Pages:** repo → Settings → Pages → Source: **GitHub Actions**. Every push to `main` publishes the app to `https://<owner>.github.io/servtek/`.
6. Log in with the manager PIN and add staff in **Manager → Staff**.
7. **Phone alerts (push notifications):** Supabase → Edge Functions → **Deploy a new function** → **Via Editor** → name it `push` → paste all of [`supabase/functions/push/index.ts`](supabase/functions/push/index.ts) → Deploy. If Supabase gives it another name (it may pick a random one, like `super-responder`), put that name in `pushFunction` in `public/supabase-config.js` and in the database: `update st_settings set value = to_jsonb('https://<project>.supabase.co/functions/v1/<name>'::text) where key = 'push_url';`. Then open the function's settings and turn **off** "Verify JWT" (the database calls it without a login; all it can do is send alerts already waiting). Nothing secret to copy: Supabase gives the function its own keys, and it makes the signing keys itself the first time a phone turns alerts on.

## Owner screen (SiR Tek)

`https://sirtek-repair.github.io/servtek/admin.html`: the owner account, which belongs to no restaurant and has no dashboards. It logs in with a **name and password** (12+ characters with letters and numbers, not mostly your name; 10 wrong tries in 15 minutes pause it; logins last 12 hours).

- **restaurants:** every restaurant at a glance (who's on now, staff, requests, average time to done and % late over 7 days), add a restaurant, and open one to manage its **staff** (including its first manager), **floor**, **wi-fi**, a **night report** with CSV, and its **name / on-off** (off logs everyone there out; nothing is deleted).
- **trends:** by week or by night: average time to done, % late and number of requests, plus how much faster it has become (first 2 vs last 2 finished weeks). **All restaurants** adds every location together into one line; **compare** shows any combination of restaurants side by side (up to 4 at once; pick one to see that location alone).
- **change log:** everything changed from the owner screen.

Create the owner (or reset its password) in the SQL Editor:
```sql
select st_owner_setup('Your Name', 'a long password with letters and numbers, 12+ characters');
```

## Logins and dashboards

- Everyone logs in with **just a PIN** on their restaurant's devices, so every PIN must be different within a restaurant (the Staff tab refuses a PIN that's taken). PINs are 4–8 digits.
- Each person has **dashboard toggles**: busser, runner, host, bartender, manager. Manager access opens every dashboard. Someone with more than one dashboard picks one after logging in and can switch from the **dashboards** button in the header. A bar iPad asks which side it is.
- 20 wrong PINs within 5 minutes pause logins from that network for 5 minutes.

## Changing things without code

| What | Where |
|---|---|
| Bar sides, sections, **tables / seats**, bartender supplies, time zone, when a night ends | Manager → admin → **floor** (per restaurant; every screen updates within 2 minutes) |
| Drink names used to fix misheard/misspelled drinks (not shown on screen) | [`public/config/drinks.json`](public/config/drinks.json) |
| Overdue time (3 min) | Supabase → Table Editor → `st_settings` → `overdue_minutes` |
| Staff, PINs, dashboard access | Manager → Staff tab |

Milly's floor: WINDOW TABLES, WINDOW BAR and OUTDOOR → WINDOW SIDE; TABLES and BAR → BATHROOM SIDE. Seats: T1–T10, B1–B12, window tables 1–4, WB1–WB2, outdoor tables 1–4.

## How it works

- **Security:** every Supabase table has row-level security on with no policies, so the public key can't read or write tables. Devices only call the `st_*` database functions, which check the staff session and the dashboard it is using. PINs are stored hashed.
- **Timestamps** come from the Supabase database clock (`now()`), never a device.
- **Live updates:** each screen checks in with Supabase every few seconds (that's also how the app knows a bar iPad is logged in, so a side with nobody logged in has its drinks shown on the other bar iPad, tagged "other side"). After any change, a Supabase Realtime ping makes other screens refresh immediately.
- **Connection lost:** if check-ins fail, a red banner shows, sending/DONE/DISPATCH are disabled, and the last loaded list stays on screen. Sends carry a unique key, so a retry never creates a duplicate.
- **Phone alerts:** runners, host, busser and managers can tap **Turn On Alerts** (a bar at the top of their screen, or settings). Then their phone shows a notification, even with ServTek closed or locked: runners when the host needs something, the host when a runner needs a server, the busser when the bar needs supplies, whoever a nudge is for, and managers when a request goes late (3 minutes). Alerts go to phones logged in on that dashboard; logging out (or the 12-hour logout) stops them. On iPhone they need iOS 16.4+ and ServTek added to the home screen (Share → Add to Home Screen) and opened from there. Bar supplies can be grouped in categories (admin → floor → bartender supplies: + add category, + add item); each category is one button on the bar that opens to show its items. Fruit starts as a category with Oranges, Limes and Lemons. Bar iPads have a **Change Side** button next to the side name, so an iPad on the wrong side is fixed with one tap. Bartenders don't get alerts: the bar iPad keeps its screen on while ServTek is open (also set the iPad's **Settings → Display & Brightness → Auto-Lock → Never**).
- **Drink orders:** when the busser (or a manager) types or says several drinks, the order is tidied into one line with a dot between drinks: "two margaritas and a beer" becomes "two margaritas · a beer". It stays one request with one DONE. Drink names with "and" (Gin and Tonic) and modifiers ("with a salt rim", "and a splash of cranberry") stay with their drink. Tap-to-fix suggestions show for each drink as you type.
- **Reports** (average, nearest-rank p90, by flow/section/side/hour block/person), and CSV export are computed in the manager's browser from the night's rows. A "night" runs 5 a.m. to 5 a.m. local time.

## Logo and look

- **Inside the app** (header, login screen): the white line logo on a see-through background (`public/icons/line-logo.png`). No gold or slate logo backgrounds inside the app.
- **App icon, favicon, phone alerts, splash screen:** dark lines on gold (`public/icons/app-icon-*.png`, `favicon-*.png`, `public/icons/splash/`). The small sizes use slightly thicker lines so the logo reads at 60px. The splash screen (when opened from the home screen) is drawn by the app; the phone's own launch screen (icons/launch) is plain dark so only one logo ever shows: the gold icon centred on the app background with the faint logo pattern, no text, a smooth fade in and out, about 1.3 seconds on phones and 1.5 on iPads, once per launch. It fits any phone or iPad.
- **Texture:** a fine film grain on the base background only, behind everything; cards and lists keep solid colours. The login screen also shows a faint repeat of the line logo. Adjust in `public/css/app.css`: `--grain-opacity` (default 3%) and `--motif-opacity` (default 4%), both capped at 5%.

## Layout

```
public/                 the web app (published to GitHub Pages)
  index.html            PIN login (device remembers its restaurant) + dashboard picker + admin link
  signup.html           new restaurant setup guide (needs the owner's one-time setup code)
  admin.html            owner screen: restaurants, staff, floor, wi-fi, night reports, trends, change log
  busser.html           bar supply requests (both sides) + send drinks to a bar side
  runner.html           section + table/seat + request → host, or log it (I’ll handle it)
  bar.html              bartender iPad: drink queue (one per side) + supplies to the busser
  host.html             runner requests (DISPATCH, DONE) + ask a runner to bring something
  manager.html          live (all flows, nudge, edit, delete), send, admin (report + CSV, requests, staff, floor, wi-fi, restaurants), settings
  entry.html            old address; forwards to the right screen
  config/               editable config files
  js/                   screen code; compose.js = type-or-speak box; reports.js = report math; match.js = drink matching; speech.js = MIC
  supabase-config.js    Supabase URL + anon key
  sw.js                 background script: shows phone alerts, opens the right screen when one is tapped
  vendor/supabase.js    Supabase browser library (copied from npm)
supabase/schema.sql     database tables, security and functions
supabase/functions/push  Edge Function that sends phone alerts (Web Push)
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

Tap **try the demo** at the bottom of the login screen, then **start a demo room**. Each room is a private copy of the demo restaurant (Milly's floor) with every dashboard, shown with a 4-digit room number. To test on several devices, tap **try the demo** on each one, enter that room number under **join**, and open a different screen on each (a runner on one phone, the bar on an iPad, the host on another). People in other rooms never see your requests, and no room ever sees a real restaurant's requests, staff, reports or wi-fi. Rooms delete themselves, with their requests, a day after they start. The owner screen shows how many rooms are open. Typing the PIN **demo** still opens the shared demo restaurant. To turn that login off, run in the SQL Editor: `update st_staff set active = false where is_demo;`

## Guest wi-fi

Each restaurant's manager saves its guest network in **admin → wi-fi** (only managers can change it). Every screen then has a **wi-fi** button that shows guests a QR code; scanning it with the phone camera joins the network (iPhone and Android).

## Name menu, profile and versions

- Tapping your name (every screen, managers included) opens a menu: **Admin** (managers only), **Team**, **Settings** and **Log Out**.
- **Team** lists everyone at the restaurant with the phone and email they added: tap Call, Text, Email or Copy.
- Settings → **my profile**: change your name, and add a phone number and email (both optional). Change My PIN is in Settings too.
- The bottom of every page shows the version and the month and day it was published (e.g. `ServTek v1.131 · Dec 24`). Only the owner, signed in on the owner screen, can tap it to see the update history (what changed in each version); staff and managers just see the version.

## Request buttons (managers)

Admin → floor → **request buttons**: the quick-request buttons on the host screen ("need from a runner") and the runner screen. Add, rename, reorder (↑) or remove them, then save floor; screens pick them up on their next load. Only the manager dashboard shows this.

## Where the app opens

Logging in or opening ServTek while logged in: managers always land on the manager home; staff with more than one dashboard get the position picker; everyone else goes straight to their dashboard.

## Coaching and Share with AI (admin → report)

- **Coaching** table: every timed job per person for the night: drinks made (bartender), bar supplies brought (busser), runner → host requests (host), errands (runner), plus host dispatching and runner pick-up times. Count, average, p90, % done within 5 minutes, late (went red) and nudged; rows that need attention are marked.
- **Share with AI**: the last 7 nights (or 30) plus the same number of nights before, then **Copy**, **Share…** or **Download**. The prompt has Claude check the data, then write a full report: headline, week over week, staff speed ranking per job, a scorecard for every person (status, strengths, problems with evidence, root cause, coaching action, goal, who to learn from), what needs fixing ranked by minutes lost, watch list, recognition, a chart dashboard, a 7-day plan and questions back to the manager. Data: a JSON summary (incl. peer comparison per job and hour block, workload, previous period) and every request as CSV (up to 3,000 rows). Staff names, no guest information.
- **Graphs** (top of the report, last 7 nights up to the picked night): average time and % on time by night, speed and on-time per person per job, busiest hour blocks and slowest items. Red marks anything slower than 5:00 or under 80% on time; the gold dashed line is the target. Drawn by the app (js/charts.js), no outside library.
- **Team recommendations** (under the graphs, same 7 nights): each person is marked needs coaching, watch, doing great, on track or too few to judge (under 5 timed jobs), with why (exact numbers, rush-hour and trend patterns, slow items, nudges, dispatch / pick-up speed), what to try, a goal for next week, a strong teammate to pair with, and a kind note to copy and send. On the whole-team card, **Copy for team** copies just that card's text to send to staff, and **Copy for Claude** copies a detailed team-analysis prompt (headline, night by night, where the time goes, root causes, fixes with owners, staffing by time of night, prep list, watch list, dashboard, 7-day targets, a pre-shift huddle, questions back) with the week's team numbers and no per-person data. Plain rules over the numbers (reports.js `recommendations`), nothing sent anywhere.

## Get set up (alerts + microphone)

When a floor screen opens and alerts or the microphone aren't on, a **get set up for your team** card covers the screen with a gold **Turn On** for alerts (not for bartenders) and for the microphone (voice requests; also asks for speech recognition). It has no close button and doesn't close from outside taps or Esc; it disappears once both are on and comes back on every open until they are. A blocked permission shows how to allow it in the device's settings plus **Check Again**. On iPhone in Safari, ServTek must be added to the home screen first. On a desktop or laptop computer the card also has **Skip on this computer** (remembered on that computer; alerts can be turned on later in Settings). Devices that can't do alerts or voice at all aren't held up, and the demo isn't asked.
