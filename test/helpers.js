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
  await db.query(`select st_bootstrap_manager('mgr', 'Manager One', '9999')`);

  const { app, pool } = createApp(dbUrl(name));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function rpc(fn, args = {}) {
    const res = await fetch(`${base}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: 'x' }, body: JSON.stringify(args) });
    const body = await res.json().catch(() => null);
    return { status: res.status, body, code: body && (body.hint || body.error) };
  }
  async function login(username, pin, side) {
    const r = await rpc('st_login', { p_username: username, p_pin: pin, p_side: side || null });
    if (r.status !== 200 || r.body.error) throw new Error(`login ${username}: ${JSON.stringify(r.body)}`);
    const token = r.body.token;
    return { token, user: r.body.user, call: (fn, args = {}) => rpc(fn, { p_token: token, ...args }) };
  }
  const mgr = await login('mgr', '9999');
  for (const [u, role] of [['busser1', 'busser'], ['runner1', 'runner'], ['host1', 'host'], ['barw', 'bartender'], ['barl', 'bartender']]) {
    const r = await mgr.call('st_staff_save', { p_id: null, p_username: u, p_display_name: u, p_role: role, p_pin: '1234', p_active: true });
    if (r.status !== 200 || r.body.error) throw new Error(JSON.stringify(r.body));
  }

  async function close() {
    await new Promise(r => server.close(r));
    await pool.end(); await db.end();
    const a = new Client({ connectionString: ADMIN_URL }); await a.connect();
    await a.query(`drop database if exists ${name} with (force)`); await a.end();
  }
  return { base, db, rpc, login, mgr, close };
}

const send = (who, section, side, item_type, item_text, extra = {}) =>
  who.call('st_create_request', { p_section: section, p_side: side, p_auto_side: extra.auto_side ?? side, p_item_type: item_type,
    p_item_text: item_text, p_transcript_raw: extra.transcript_raw ?? null, p_client_key: extra.client_key ?? null });

module.exports = { boot, send };
