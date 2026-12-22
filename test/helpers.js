// Test harness: fresh local Postgres database + schema + the dev API stand-in, on a random port.
// Needs a local Postgres; set PGTEST_URL (default: the socket used in development here).
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { createApp } = require('../dev/server');

const ADMIN_URL = process.env.PGTEST_URL || 'postgres://postgres@%2Ftmp%2Fpgtest-servtek:54329/postgres';
const dbUrl = name => ADMIN_URL.replace(/\/[^/?]+(\?|$)/, `/${name}$1`);

async function boot() {
  const name = `servtek_t_${process.pid}_${Date.now()}`;
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin; create role authenticated nologin; end if; end $$`);
  await admin.end();

  const db = new Client({ connectionString: dbUrl(name) });
  await db.connect();
  await db.query('grant usage on schema public to anon, authenticated');
  await db.query(fs.readFileSync(path.join(__dirname, '..', 'supabase', 'schema.sql'), 'utf8'));
  // Supabase grants table privileges to anon by default; row-level security must still block them.
  await db.query('grant all on all tables in schema public to anon, authenticated');
  await db.query(`select st_bootstrap_manager('millys', 'Manager One', '999999')`);

  const { app, pool } = createApp(dbUrl(name));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function rpc(fn, args = {}) {
    const res = await fetch(`${base}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: 'x' }, body: JSON.stringify(args) });
    const body = await res.json().catch(() => null);
    return { status: res.status, body, code: body && (body.hint || body.error) };
  }
  // PIN-only login. Test staff PINs: manager 999999, busser1 1111, runner1 2222, host1 3333, barw 4444, barl 5555.
  // Logins are at Milly's unless another restaurant code is given.
  async function login(pin, side, restaurant = 'millys') {
    const r = await rpc('st_login', { p_restaurant: restaurant, p_pin: pin, p_side: side || null });
    if (r.status !== 200 || r.body.error) throw new Error(`login ${pin}: ${JSON.stringify(r.body)}`);
    const token = r.body.token;
    const who = { token, user: r.body.user, call: (fn, args = {}) => rpc(fn, { p_token: token, ...args }) };
    return who;
  }
  // The owner account (admin.html): name + password, no restaurant.
  await db.query(`select st_owner_setup('Owner One', 'owner-password-123')`);
  const ol = await rpc('st_owner_login', { p_name: 'owner one', p_password: 'owner-password-123' });
  const owner = { token: ol.body.token, call: (fn, args = {}) => rpc(fn, { p_token: ol.body.token, ...args }) };
  const mgr = await login('999999');
  await mgr.call('st_switch', { p_role: 'manager', p_side: null }); // managers pick a dashboard after login
  for (const [u, role, pin] of [['busser1', 'busser', '1111'], ['runner1', 'runner', '2222'], ['host1', 'host', '3333'], ['barw', 'bartender', '4444'], ['barl', 'bartender', '5555']]) {
    const r = await mgr.call('st_staff_save', { p_id: null, p_display_name: u, p_dashboards: [role], p_pin: pin, p_active: true });
    if (r.status !== 200 || r.body.error) throw new Error(JSON.stringify(r.body));
  }

  async function close() {
    await new Promise(r => server.close(r));
    await pool.end(); await db.end();
    const a = new Client({ connectionString: ADMIN_URL }); await a.connect();
    await a.query(`drop database if exists ${name} with (force)`); await a.end();
  }
  return { base, db, rpc, login, mgr, owner, close };
}

// Busser → bar drink for one side.
const drink = (who, side, text, extra = {}) =>
  who.call('st_create_request', { p_target: 'bartender', p_section: null, p_seat: null, p_side: side, p_item_type: 'drink',
    p_item_text: text, p_quantity: 1, p_transcript_raw: extra.transcript_raw ?? null, p_client_key: extra.client_key ?? null });
// Runner → host for a section (+ seat). side = the section's side.
const toHost = (who, section, seat, side, text, extra = {}) =>
  who.call('st_create_request', { p_target: 'host', p_section: section, p_seat: seat, p_side: side, p_item_type: extra.item_type ?? 'other',
    p_item_text: text, p_quantity: 1, p_transcript_raw: extra.transcript_raw ?? null, p_client_key: extra.client_key ?? null });
// Bartender → busser supplies: items = [['Ice', 2], ...]
const supplies = (who, items, extra = {}) =>
  who.call('st_create_supplies', { p_items: items.map(([item_text, quantity]) => ({ item_text, quantity })),
    p_client_key: extra.client_key ?? null, p_side: extra.side ?? null, p_transcript_raw: null });

module.exports = { boot, drink, toHost, supplies };
