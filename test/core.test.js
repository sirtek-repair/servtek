const test = require('node:test');
const assert = require('node:assert');
const { boot, send } = require('./helpers');

let env, busser, runner, host, barW, barL;
test.before(async () => {
  env = await boot();
  busser = await env.login('busser1', '1234'); runner = await env.login('runner1', '1234'); host = await env.login('host1', '1234');
  barW = await env.login('barw', '1234', 'window'); barL = await env.login('barl', '1234', 'left');
});
test.after(() => env.close());
const queue = who => who.call('st_queue').then(r => r.body);
const unstaff = side => env.db.query(`update st_sessions set last_seen = now() - interval '1 minute' where side = $1`, [side]);

test('busser sends a drink to WINDOW SIDE; timestamps come from the database; devices cannot send times', async () => {
  const before = Date.now();
  const r = await send(busser, 'window_tables', 'window', 'drink', 'Margarita');
  assert.equal(r.status, 200);
  const q = r.body.request;
  assert.equal(q.side, 'window'); assert.equal(q.status, 'open'); assert.equal(q.completed_at, null);
  assert.ok(Math.abs(Date.parse(q.created_at) - before) < 3000);
  const forged = await busser.call('st_create_request', { p_section: 'bar', p_side: 'left', p_auto_side: 'left', p_item_type: 'drink',
    p_item_text: 'x', p_created_at: '1999-01-01T00:00:00Z' });
  assert.equal(forged.status, 404, 'there is no way to pass a time');
});

test('WINDOW SIDE iPad sees only WINDOW SIDE requests, oldest first; DONE removes the row and records completed_at', async () => {
  await queue(barL); // left iPad checks in → left is staffed
  const w = (await send(busser, 'window_bar', 'window', 'drink', 'Negroni')).body.request;
  const l = (await send(busser, 'tables', 'left', 'napkins', 'Napkins')).body.request;
  const snap = await queue(barW);
  assert.equal(snap.side, 'window');
  assert.ok(snap.requests.every(r => r.side === 'window'));
  assert.ok(snap.requests.some(r => r.id === w.id) && !snap.requests.some(r => r.id === l.id));
  assert.deepEqual(snap.covering_sides, []);
  const t = snap.requests.map(r => r.created_at); assert.deepEqual(t, [...t].sort());
  assert.equal((await barW.call('st_complete', { p_id: l.id })).code, 'ST403', 'other side is staffed');
  const d = await barW.call('st_complete', { p_id: w.id });
  assert.equal(d.body.request.status, 'done'); assert.ok(d.body.request.completed_at); assert.ok(d.body.request.completed_by);
  assert.ok(!(await queue(barW)).requests.some(r => r.id === w.id));
  assert.equal((await barW.call('st_complete', { p_id: w.id })).code, 'ST409');
});

test('a side with no bartender checked in shows on the other iPad flagged COVERING', async () => {
  await unstaff('left');
  const r = (await send(busser, 'outdoor', 'left', 'check', 'Check')).body.request;
  const snap = await queue(barW);
  const row = snap.requests.find(x => x.id === r.id);
  assert.equal(row.covering, true);
  assert.ok(snap.covering_sides.includes('left'));
  assert.ok(!snap.staffed_sides.includes('left'));
  assert.equal((await barW.call('st_complete', { p_id: r.id })).status, 200, 'covering iPad can clear it');
});

test('over 3 minutes without DISPATCH escalates; host and manager see it; DISPATCH records database time once', async () => {
  const r = (await send(busser, 'bar', 'left', 'food', 'Fries')).body.request;
  await env.db.query(`update st_requests set created_at = now() - interval '3 minutes 5 seconds' where id = $1`, [r.id]);
  const hs = await queue(host);
  const row = hs.requests.find(x => x.id === r.id);
  assert.equal(row.status, 'escalated'); assert.equal(row.overdue, true); assert.ok(row.escalated_at);
  assert.ok((await queue(env.mgr)).requests.some(x => x.id === r.id && x.status === 'escalated'));
  const d1 = await host.call('st_dispatch', { p_id: r.id });
  assert.equal(d1.body.request.status, 'dispatched');
  const d2 = await host.call('st_dispatch', { p_id: r.id });
  assert.equal(d2.body.request.dispatched_at, d1.body.request.dispatched_at, 'second tap keeps the first time');
  assert.equal((await busser.call('st_dispatch', { p_id: r.id })).code, 'ST403');
  assert.equal((await barW.call('st_dispatch', { p_id: r.id })).code, 'ST403');
});

test('a dispatched request does not escalate', async () => {
  const r = (await send(busser, 'bar', 'left', 'drink', 'Water')).body.request;
  await host.call('st_dispatch', { p_id: r.id });
  await env.db.query(`update st_requests set created_at = now() - interval '5 minutes' where id = $1`, [r.id]);
  assert.equal((await queue(host)).requests.find(x => x.id === r.id).status, 'dispatched');
});

test('resending with the same client key never creates a duplicate', async () => {
  const a = await send(busser, 'tables', 'left', 'utensils', 'Utensils', { client_key: 'key-1' });
  const b = await send(busser, 'tables', 'left', 'utensils', 'Utensils', { client_key: 'key-1' });
  assert.equal(a.body.duplicate, false); assert.equal(b.body.duplicate, true);
  assert.equal(a.body.request.id, b.body.request.id);
});

test('side change is recorded; raw transcript is stored next to the final text', async () => {
  const r = (await send(busser, 'tables', 'window', 'drink', 'two Margarita no salt', { auto_side: 'left', transcript_raw: 'two marguerites no salt' })).body.request;
  assert.equal(r.side, 'window'); assert.equal(r.side_overridden, true);
  assert.equal(r.transcript_raw, 'two marguerites no salt'); assert.equal(r.item_text, 'two Margarita no salt');
});

test('undo: sender within 10 s only', async () => {
  const r = (await send(busser, 'bar', 'left', 'drink', 'Soda')).body.request;
  assert.equal((await runner.call('st_cancel', { p_id: r.id })).code, 'ST403');
  assert.equal((await busser.call('st_cancel', { p_id: r.id })).body.request.status, 'cancelled');
  const old = (await send(busser, 'bar', 'left', 'drink', 'Soda')).body.request;
  await env.db.query(`update st_requests set created_at = now() - interval '11 seconds' where id = $1`, [old.id]);
  assert.equal((await busser.call('st_cancel', { p_id: old.id })).code, 'ST409');
});

test('busser/runner see only their own open requests', async () => {
  const mine = (await send(busser, 'window_bar', 'window', 'drink', 'Mine')).body.request;
  const theirs = (await send(runner, 'window_bar', 'window', 'drink', 'Theirs')).body.request;
  const s = await queue(busser);
  assert.ok(s.requests.some(r => r.id === mine.id) && !s.requests.some(r => r.id === theirs.id));
  assert.ok(s.requests.every(r => r.created_by === busser.user.id));
});

test('roles, login rules and table lockdown', async () => {
  assert.equal((await send(barW, 'bar', 'left', 'drink', 'x')).code, 'ST403');
  assert.equal((await busser.call('st_complete', { p_id: 1 })).code, 'ST403');
  assert.equal((await env.rpc('st_queue', { p_token: 'nope' })).code, 'ST401');
  assert.equal((await env.rpc('st_login', { p_username: 'barw', p_pin: '1234', p_side: null })).code, 'ST_SIDE');
  assert.equal((await env.rpc('st_login', { p_username: 'busser1', p_pin: '0000', p_side: null })).code, 'ST401');
  assert.equal((await busser.call('st_requests_between', { p_from: '2026-01-01T00:00:00Z', p_to: '2026-01-02T00:00:00Z' })).code, 'ST403');
  assert.equal((await env.rpc('st_bootstrap_manager', { p_username: 'x', p_display_name: 'x', p_pin: '1234' })).status, 401, 'setup function not callable by devices');
  // Direct table access with the public key: row-level security returns nothing and blocks writes.
  await env.db.query('begin; set local role anon');
  const rows = await env.db.query('select * from st_requests');
  const staff = await env.db.query('select * from st_staff');
  await assert.rejects(env.db.query(`insert into st_requests (section, side, item_type, item_text, created_by) values ('a','b','drink','x',1)`));
  await env.db.query('rollback');
  assert.equal(rows.rowCount, 0); assert.equal(staff.rowCount, 0);
});

test('logout ends the session; 10 wrong PINs lock the name for 10 minutes', async () => {
  const s = await env.login('runner1', '1234');
  await s.call('st_logout');
  assert.equal((await s.call('st_queue')).code, 'ST401');
  for (let i = 0; i < 10; i++) await env.rpc('st_login', { p_username: 'host1', p_pin: '0000', p_side: null });
  assert.equal((await env.rpc('st_login', { p_username: 'host1', p_pin: '1234', p_side: null })).code, 'ST429');
});
