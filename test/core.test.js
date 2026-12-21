const test = require('node:test');
const assert = require('node:assert');
const { boot, drink, toHost, supplies } = require('./helpers');

let env, busser, runner, host, barW, barL;
test.before(async () => {
  env = await boot();
  busser = await env.login('1111'); runner = await env.login('2222'); host = await env.login('3333');
  barW = await env.login('4444', 'window'); barL = await env.login('5555', 'left');
});
test.after(() => env.close());
const queue = who => who.call('st_queue').then(r => r.body);
const ids = snap => snap.requests.map(r => r.id);
const unstaff = side => env.db.query(`update st_sessions set last_seen = now() - interval '1 minute' where side = $1`, [side]);
const restaff = () => Promise.all([queue(barW), queue(barL)]);

test('busser sends a drink to WINDOW SIDE: no section, database timestamps, cannot pass a time', async () => {
  const before = Date.now();
  const r = await drink(busser, 'window', 'Margarita');
  assert.equal(r.status, 200);
  const q = r.body.request;
  assert.equal(q.target_role, 'bartender'); assert.equal(q.side, 'window'); assert.equal(q.section, null); assert.equal(q.item_type, 'drink');
  assert.equal(q.status, 'open'); assert.equal(q.quantity, 1);
  assert.ok(Math.abs(Date.parse(q.created_at) - before) < 3000);
  const forged = await busser.call('st_create_request', { p_target: 'bartender', p_section: null, p_seat: null, p_side: 'left', p_item_type: 'drink',
    p_item_text: 'x', p_created_at: '1999-01-01T00:00:00Z' });
  assert.equal(forged.status, 404, 'there is no way to pass a time');
});

test('only drinks go to the bar, only from the busser; a side is required', async () => {
  const food = await busser.call('st_create_request', { p_target: 'bartender', p_section: null, p_seat: null, p_side: 'left', p_item_type: 'food', p_item_text: 'Fries' });
  assert.equal(food.code, 'ST400');
  assert.equal((await drink(runner, 'left', 'Soda')).code, 'ST403');
  assert.equal((await drink(barW, 'left', 'Soda')).code, 'ST403');
  assert.equal((await drink(busser, '', 'Soda')).code, 'ST400');
  assert.equal((await drink(env.mgr, 'left', 'Soda')).status, 200, 'manager can send too');
});

test('WINDOW SIDE iPad: its drinks oldest first, its own supply requests; DONE records completed_at', async () => {
  await restaff();
  const w = (await drink(busser, 'window', 'Negroni')).body.request;
  const l = (await drink(busser, 'left', 'Martini')).body.request;
  const snap = await queue(barW);
  assert.equal(snap.side, 'window');
  assert.ok(ids(snap).includes(w.id) && !ids(snap).includes(l.id));
  assert.ok(snap.requests.every(r => r.side === 'window'));
  assert.deepEqual(snap.covering_sides, []);
  const t = snap.requests.map(r => r.created_at); assert.deepEqual(t, [...t].sort());
  assert.equal((await barW.call('st_complete', { p_id: l.id })).code, 'ST403', 'other side is staffed');
  const d = await barW.call('st_complete', { p_id: w.id });
  assert.equal(d.body.request.status, 'done'); assert.ok(d.body.request.completed_at); assert.ok(d.body.request.completed_by);
  assert.ok(!ids(await queue(barW)).includes(w.id));
  assert.equal((await barW.call('st_complete', { p_id: w.id })).code, 'ST409');
});

test('a side with no bartender checked in shows on the other iPad flagged COVERING', async () => {
  await unstaff('left');
  const r = (await drink(busser, 'left', 'Old Fashioned')).body.request;
  const snap = await queue(barW);
  const row = snap.requests.find(x => x.id === r.id);
  assert.equal(row.covering, true);
  assert.ok(snap.covering_sides.includes('left'));
  assert.ok(!snap.staffed_sides.includes('left'));
  assert.equal((await barW.call('st_complete', { p_id: r.id })).status, 200, 'covering iPad can clear it');
  await restaff();
});

test('bartender asks the busser for supplies with quantities; the side comes from the iPad', async () => {
  const r = await supplies(barW, [['Ice', 2], ['Oranges', 1], ['Ginger Beer', 3]]);
  assert.equal(r.status, 200);
  const rows = r.body.requests;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(x => [x.item_text, x.quantity, x.side, x.target_role, x.item_type]),
    [['Ice', 2, 'window', 'busser', 'supply'], ['Oranges', 1, 'window', 'busser', 'supply'], ['Ginger Beer', 3, 'window', 'busser', 'supply']]);
  // the one busser sees them (all sides); the window bar sees its own; the other bar doesn't
  const bs = await queue(busser);
  assert.ok(rows.every(x => ids(bs).includes(x.id)));
  const ws = ids(await queue(barW)), ls = ids(await queue(barL));
  assert.ok(rows.every(x => ws.includes(x.id)));
  assert.ok(!rows.some(x => ls.includes(x.id)));
  const l = (await supplies(barL, [['Prosecco', 1]])).body.requests[0];
  assert.equal(l.side, 'left');
  assert.ok(ids(await queue(busser)).includes(l.id), 'busser sees both sides');
  // DONE: busser, or the bartender on that side; not the other side's bartender
  assert.equal((await barL.call('st_complete', { p_id: rows[0].id })).code, 'ST403');
  assert.equal((await busser.call('st_complete', { p_id: rows[0].id })).status, 200);
  assert.equal((await barW.call('st_complete', { p_id: rows[1].id })).status, 200);
  assert.equal((await env.mgr.call('st_complete', { p_id: rows[2].id })).status, 200, 'manager checks off anything');
});

test('supplies: guard rails and duplicate-safe resend', async () => {
  assert.equal((await supplies(barW, [['Ice', 0]])).code, 'ST400');
  assert.equal((await supplies(barW, [['Ice', 100]])).code, 'ST400');
  assert.equal((await supplies(barW, [['  ', 1]])).code, 'ST400');
  assert.equal((await supplies(barW, [])).code, 'ST400');
  assert.equal((await supplies(busser, [['Ice', 1]])).code, 'ST403');
  const whole = (await supplies(env.mgr, [['Ice', 1]])).body.requests[0];
  assert.equal(whole.side, null, 'manager supplies are for the bar, no side');
  assert.ok((await queue(busser)).requests.some(r => r.id === whole.id), 'busser sees it');
  assert.ok(!(await queue(barW)).requests.some(r => r.id === whole.id) && !(await queue(barL)).requests.some(r => r.id === whole.id));
  assert.equal((await supplies(env.mgr, [['Ice', 1]], { side: 'left' })).body.requests[0].side, 'left');
  const a = await supplies(barW, [['Coke', 2], ['Tonic Water', 1]], { client_key: 'sup-1' });
  const b = await supplies(barW, [['Coke', 2], ['Tonic Water', 1]], { client_key: 'sup-1' });
  assert.equal(b.body.duplicate, true);
  assert.deepEqual(b.body.requests.map(r => r.id), a.body.requests.map(r => r.id));
});

test('runner → host with the exact seat; host sees only runner requests; DISPATCH then DONE', async () => {
  const r = (await toHost(runner, 'bar', 'B11', 'left', 'Ketchup')).body.request;
  assert.equal(r.target_role, 'host'); assert.equal(r.section, 'bar'); assert.equal(r.seat, 'B11'); assert.equal(r.item_type, 'other');
  const d = (await drink(busser, 'window', 'Spritz')).body.request;
  const sup = (await supplies(barW, [['Ice', 1]])).body.requests[0];
  const hs = await queue(host);
  assert.ok(ids(hs).includes(r.id));
  assert.ok(!ids(hs).includes(d.id) && !ids(hs).includes(sup.id), 'host sees runner requests only');
  assert.ok(hs.requests.every(x => x.target_role === 'host'));
  assert.ok(!ids(await queue(barW)).includes(r.id) && !ids(await queue(busser)).includes(r.id));
  assert.equal((await runner.call('st_dispatch', { p_id: r.id })).code, 'ST403');
  assert.equal((await host.call('st_dispatch', { p_id: d.id })).code, 'ST400', 'drinks are not dispatched');
  const d1 = await host.call('st_dispatch', { p_id: r.id });
  assert.equal(d1.body.request.status, 'dispatched');
  const d2 = await host.call('st_dispatch', { p_id: r.id });
  assert.equal(d2.body.request.dispatched_at, d1.body.request.dispatched_at, 'second tap keeps the first time');
  assert.equal((await barW.call('st_complete', { p_id: r.id })).code, 'ST403');
  assert.equal((await host.call('st_complete', { p_id: r.id })).body.request.status, 'done');
  assert.equal((await toHost(runner, '', null, 'left', 'x')).code, 'ST400', 'section required');
  assert.equal((await toHost(busser, 'bar', 'B1', 'left', 'x')).code, 'ST403');
  assert.equal((await toHost(runner, 'outdoor', null, 'window', 'Check', { item_type: 'check' })).status, 200, 'seat optional');
});

test('over 3 minutes: a runner request escalates (host + manager see it); a dispatched one does not', async () => {
  const r = (await toHost(runner, 'tables', 'T4', 'left', 'Fries')).body.request;
  const k = (await toHost(runner, 'tables', 'T5', 'left', 'Water')).body.request;
  await host.call('st_dispatch', { p_id: k.id });
  await env.db.query(`update st_requests set created_at = now() - interval '3 minutes 5 seconds' where id = any($1)`, [[r.id, k.id]]);
  const hs = await queue(host);
  const row = hs.requests.find(x => x.id === r.id);
  assert.equal(row.status, 'escalated'); assert.equal(row.overdue, true); assert.ok(row.escalated_at);
  assert.equal(hs.requests.find(x => x.id === k.id).status, 'dispatched');
  assert.ok((await queue(env.mgr)).requests.some(x => x.id === r.id && x.status === 'escalated'));
});

test('everyone can complete what was sent to them or by them; the manager sees and completes everything', async () => {
  const d = (await drink(busser, 'left', 'Lager')).body.request;
  const h = (await toHost(runner, 'window_bar', 'WB2', 'window', 'Napkins', { item_type: 'napkins' })).body.request;
  const m = await queue(env.mgr);
  assert.ok(ids(m).includes(d.id) && ids(m).includes(h.id));
  assert.equal((await runner.call('st_complete', { p_id: d.id })).code, 'ST403');
  assert.equal((await busser.call('st_complete', { p_id: d.id })).status, 200, 'sender can mark it done');
  assert.equal((await runner.call('st_complete', { p_id: h.id })).status, 200, 'sender can mark it done');
  const x = (await drink(busser, 'window', 'Cola')).body.request;
  assert.equal((await env.mgr.call('st_complete', { p_id: x.id })).status, 200);
});

test('resending with the same client key never creates a duplicate; raw transcript stored', async () => {
  const a = await drink(busser, 'left', 'two Margarita no salt', { client_key: 'key-1', transcript_raw: 'two marguerites no salt' });
  const b = await drink(busser, 'left', 'two Margarita no salt', { client_key: 'key-1' });
  assert.equal(a.body.duplicate, false); assert.equal(b.body.duplicate, true);
  assert.equal(a.body.request.id, b.body.request.id);
  assert.equal(a.body.request.transcript_raw, 'two marguerites no salt');
});

test('undo: sender within 10 s only', async () => {
  const r = (await drink(busser, 'left', 'Soda')).body.request;
  assert.equal((await runner.call('st_cancel', { p_id: r.id })).code, 'ST403');
  assert.equal((await busser.call('st_cancel', { p_id: r.id })).body.request.status, 'cancelled');
  const s = (await supplies(barW, [['Coke', 1]])).body.requests[0];
  assert.equal((await barW.call('st_cancel', { p_id: s.id })).body.request.status, 'cancelled', 'bartender can undo supplies');
  const old = (await drink(busser, 'left', 'Soda')).body.request;
  await env.db.query(`update st_requests set created_at = now() - interval '11 seconds' where id = $1`, [old.id]);
  assert.equal((await busser.call('st_cancel', { p_id: old.id })).code, 'ST409');
});

test('busser and runner see their own sends, not each other’s', async () => {
  const mine = (await drink(busser, 'window', 'Mine')).body.request;
  const theirs = (await toHost(runner, 'window_bar', 'WB1', 'window', 'Theirs')).body.request;
  const s = await queue(busser), r = await queue(runner);
  assert.ok(ids(s).includes(mine.id) && !ids(s).includes(theirs.id));
  assert.ok(ids(r).includes(theirs.id) && !ids(r).includes(mine.id));
  assert.ok(r.requests.every(x => x.created_by === runner.user.id));
});

test('dashboard access: toggles per person, picker at login, switching, manager opens everything', async () => {
  const add = await env.mgr.call('st_staff_save', { p_id: null, p_display_name: 'Sam', p_dashboards: ['runner', 'busser'], p_pin: '2468', p_active: true });
  assert.equal(add.status, 200);
  const sam = add.body.find(p => p.display_name === 'Sam');
  assert.deepEqual(sam.dashboards, ['runner', 'busser']);
  assert.equal(sam.username, undefined, 'no login names any more');
  const s = await env.login('2468');
  assert.equal(s.user.role, null, 'two dashboards → picker');
  assert.deepEqual(s.user.dashboards, ['busser', 'runner']);
  assert.equal((await s.call('st_queue')).body.requests.length, 0);
  assert.equal((await drink(s, 'left', 'x')).code, 'ST403', 'nothing works until a dashboard is picked');
  assert.equal((await s.call('st_switch', { p_role: 'host', p_side: null })).code, 'ST403', 'host not turned on');
  assert.equal((await s.call('st_switch', { p_role: 'busser', p_side: null })).body.user.role, 'busser');
  assert.equal((await drink(s, 'left', 'Sam drink')).status, 200);
  await s.call('st_switch', { p_role: 'runner', p_side: null });
  assert.equal((await drink(s, 'left', 'x')).code, 'ST403', 'now acting as runner');
  assert.equal((await toHost(s, 'bar', 'B2', 'left', 'Sam ask')).status, 200);
  // turning a dashboard off sends a device using it back to the picker
  await env.mgr.call('st_staff_save', { p_id: sam.id, p_display_name: 'Sam', p_dashboards: ['busser'], p_pin: null, p_active: true });
  assert.equal((await s.call('st_me')).body.role, null);
  const s2 = await env.login('2468');
  assert.equal(s2.user.role, 'busser', 'one dashboard → straight in');
  // manager: every dashboard; switching to bartender needs a side and makes that side staffed
  const m = await env.login('999999');
  assert.deepEqual(m.user.dashboards, ['busser', 'runner', 'host', 'bartender', 'manager']);
  assert.equal(m.user.role, null, 'manager picks a dashboard at login');
  assert.equal((await m.call('st_switch', { p_role: 'bartender', p_side: null })).code, 'ST_SIDE');
  await unstaff('left');
  assert.ok(!(await queue(barW)).staffed_sides.includes('left'));
  assert.equal((await m.call('st_switch', { p_role: 'bartender', p_side: 'left' })).body.user.side, 'left');
  await queue(m);
  assert.ok((await queue(barW)).staffed_sides.includes('left'), 'manager working the bar counts as that side’s bartender');
  assert.equal((await m.call('st_requests_between', { p_from: '2026-01-01T00:00:00Z', p_to: '2026-01-02T00:00:00Z' })).code, 'ST403', 'acting as bartender now');
  await m.call('st_switch', { p_role: 'manager', p_side: null });
  assert.ok(!(await queue(barW)).staffed_sides.includes('left'));
  assert.equal((await m.call('st_requests_between', { p_from: '2026-01-01T00:00:00Z', p_to: '2026-01-02T00:00:00Z' })).status, 200);
  await restaff();
});

test('staff guard rails: dashboards, unique PINs, 4–8 digit PINs, own manager access', async () => {
  const save = f => env.mgr.call('st_staff_save', { p_id: null, p_display_name: 'Zed', p_pin: '1357', p_active: true, ...f });
  assert.equal((await save({ p_dashboards: [] })).code, 'ST400');
  assert.equal((await save({ p_dashboards: ['busser', 'chef'] })).code, 'ST400');
  assert.equal((await save({ p_dashboards: ['busser'], p_display_name: '  ' })).code, 'ST400', 'name required');
  const dup = await save({ p_dashboards: ['busser'], p_pin: '1111' });
  assert.equal(dup.code, 'ST400'); assert.match(dup.body.message, /already used/);
  assert.equal((await save({ p_dashboards: ['busser', 'manager'], p_pin: '135' })).code, 'ST400', 'PIN too short');
  const ok = await save({ p_dashboards: ['busser', 'manager'], p_pin: '135790' });
  assert.equal(ok.status, 200);
  // giving someone manager access keeps their PIN
  const zed2 = (await save({ p_display_name: 'Zed Two', p_dashboards: ['busser'], p_pin: '8642' })).body.find(p => p.display_name === 'Zed Two');
  assert.equal((await env.mgr.call('st_staff_save', { p_id: zed2.id, p_display_name: 'Zed Two', p_dashboards: ['busser', 'manager'], p_pin: null, p_active: true })).status, 200);
  assert.equal((await env.mgr.call('st_staff_save', { p_id: zed2.id, p_display_name: 'Zed Two', p_dashboards: ['busser', 'manager'], p_pin: '864200', p_active: true })).status, 200);
  assert.equal((await env.mgr.call('st_staff_save', { p_id: env.mgr.user.id, p_display_name: 'M', p_dashboards: ['host'], p_pin: null, p_active: true })).code, 'ST400');
  assert.equal((await host.call('st_staff_save', { p_id: null, p_display_name: 'x', p_dashboards: ['busser'], p_pin: '9753', p_active: true })).code, 'ST403');
  // a turned-off person's PIN can be reused; turning them back on then needs a new PIN
  const off = (await save({ p_display_name: 'Off', p_dashboards: ['runner'], p_pin: '7777' })).body.find(p => p.display_name === 'Off');
  await env.mgr.call('st_staff_save', { p_id: off.id, p_display_name: 'Off', p_dashboards: ['runner'], p_pin: null, p_active: false });
  assert.equal((await save({ p_display_name: 'New', p_dashboards: ['runner'], p_pin: '7777' })).status, 200);
  assert.equal((await env.mgr.call('st_staff_save', { p_id: off.id, p_display_name: 'Off', p_dashboards: ['runner'], p_pin: null, p_active: true })).code, 'ST400');
});

test('PIN-only login rules and table lockdown', async () => {
  assert.equal((await env.rpc('st_queue', { p_token: 'nope' })).code, 'ST401');
  assert.equal((await env.rpc('st_login', { p_pin: '4444', p_side: null })).code, 'ST_SIDE');
  assert.equal((await env.rpc('st_login', { p_pin: '4444', p_side: 'window' })).body.user.display_name, 'barw');
  const bad = await env.rpc('st_login', { p_pin: '0000', p_side: null });
  assert.equal(bad.code, 'ST401'); assert.equal(bad.body.message, 'Wrong PIN');
  assert.equal((await busser.call('st_requests_between', { p_from: '2026-01-01T00:00:00Z', p_to: '2026-01-02T00:00:00Z' })).code, 'ST403');
  assert.equal((await env.rpc('st_bootstrap_manager', { p_display_name: 'x', p_pin: '123456' })).status, 401, 'setup function not callable by devices');
  await env.db.query('begin; set local role anon');
  const rows = await env.db.query('select * from st_requests');
  const staff = await env.db.query('select * from st_staff');
  const settings = await env.db.query('select * from st_settings');
  await assert.rejects(env.db.query(`insert into st_requests (section, side, item_type, item_text, created_by) values ('a','b','drink','x',1)`));
  await env.db.query('rollback');
  assert.equal(rows.rowCount, 0); assert.equal(staff.rowCount, 0); assert.equal(settings.rowCount, 0, 'PIN secret not readable');
});

test('people added before PIN-only login still get in with their old PIN', async () => {
  await env.db.query(`insert into st_staff (display_name, role, dashboards, pin_hash) values ('Legacy', 'busser', '{busser}', extensions.crypt('6060', extensions.gen_salt('bf')))`);
  const s = await env.login('6060');
  assert.equal(s.user.display_name, 'Legacy'); assert.equal(s.user.role, 'busser');
  const { rows } = await env.db.query(`select pin_key from st_staff where display_name = 'Legacy'`);
  assert.ok(rows[0].pin_key, 'lookup key stored after first login');
  assert.equal((await env.login('6060')).user.display_name, 'Legacy');
});

test('logout ends the session; 20 wrong PINs in 5 minutes pause logins', async () => {
  const s = await env.login('2222');
  await s.call('st_logout');
  assert.equal((await s.call('st_queue')).code, 'ST401');
  await env.db.query('delete from st_login_failures');
  for (let i = 0; i < 20; i++) await env.rpc('st_login', { p_pin: '0000', p_side: null });
  assert.equal((await env.rpc('st_login', { p_pin: '3333', p_side: null })).code, 'ST429');
  await env.db.query(`update st_login_failures set failed_at = now() - interval '6 minutes'`);
  assert.equal((await env.rpc('st_login', { p_pin: '3333', p_side: null })).status, 200, 'works again after 5 minutes');
});

test('anyone changes their own PIN (no current PIN needed); other devices are logged out; rules still apply', async () => {
  const add = await env.mgr.call('st_staff_save', { p_id: null, p_display_name: 'Pat', p_dashboards: ['busser'], p_pin: '4040', p_active: true });
  assert.equal(add.status, 200);
  const a = await env.login('4040'), b = await env.login('4040');
  assert.equal((await a.call('st_change_pin', { p_new: '1111' })).code, 'ST400', 'PIN taken');
  assert.equal((await a.call('st_change_pin', { p_new: '12' })).code, 'ST400');
  assert.equal((await a.call('st_change_pin', { p_new: '5050' })).body.ok, true);
  assert.equal((await a.call('st_queue')).status, 200, 'this device stays logged in');
  assert.equal((await b.call('st_queue')).code, 'ST401', 'other devices logged out');
  assert.equal((await env.rpc('st_login', { p_pin: '4040', p_side: null })).code, 'ST401');
  assert.equal((await env.login('5050')).user.display_name, 'Pat');
  assert.equal((await env.rpc('st_change_pin', { p_token: 'nope', p_new: '6161' })).code, 'ST401', 'must be logged in');
  const m = await env.login('999999');
  assert.equal((await m.call('st_change_pin', { p_new: '123' })).code, 'ST400', 'PIN must be 4–8 digits');
});

test('accountability: manager sees who sent, dispatched, finished or undid each request', async () => {
  const r = (await toHost(runner, 'tables', 'T9', 'left', 'Bread')).body.request;
  await host.call('st_dispatch', { p_id: r.id }); await host.call('st_complete', { p_id: r.id });
  const u = (await drink(busser, 'left', 'Oops')).body.request; await busser.call('st_cancel', { p_id: u.id });
  const rows = (await env.mgr.call('st_requests_between', { p_from: new Date(Date.now() - 3600e3).toISOString(), p_to: new Date(Date.now() + 3600e3).toISOString() })).body;
  const rr = rows.find(x => x.id === r.id), uu = rows.find(x => x.id === u.id);
  assert.equal(rr.created_by_name, 'runner1'); assert.equal(rr.dispatched_by_name, 'host1'); assert.equal(rr.completed_by_name, 'host1');
  assert.equal(uu.cancelled_by_name, 'busser1');
});

test('nudge: manager only, recorded with who and how many times, shows on the receiving screen', async () => {
  const sup = (await supplies(barW, [['Ice', 2]])).body.requests[0];
  assert.equal((await barW.call('st_nudge', { p_id: sup.id })).code, 'ST403');
  assert.equal((await busser.call('st_nudge', { p_id: sup.id })).code, 'ST403');
  const n1 = (await env.mgr.call('st_nudge', { p_id: sup.id })).body.request;
  assert.ok(n1.nudged_at); assert.equal(n1.nudge_count, 1); assert.equal(n1.nudged_by_name, 'Manager One');
  const n2 = (await env.mgr.call('st_nudge', { p_id: sup.id })).body.request;
  assert.equal(n2.nudge_count, 1, 'repeat tap within 10 s ignored');
  await env.db.query(`update st_requests set nudged_at = now() - interval '11 seconds' where id = $1`, [sup.id]);
  assert.equal((await env.mgr.call('st_nudge', { p_id: sup.id })).body.request.nudge_count, 2);
  const row = (await queue(busser)).requests.find(r => r.id === sup.id);
  assert.ok(row.nudged_at); assert.equal(row.nudged_by_name, 'Manager One');
  await busser.call('st_complete', { p_id: sup.id });
  assert.equal((await env.mgr.call('st_nudge', { p_id: sup.id })).code, 'ST409', 'cannot nudge a finished request');
});

test('every screen gets who is bartending each side', async () => {
  await restaff();
  const snap = await queue(busser);
  assert.deepEqual(snap.bartenders.window, ['barw']);
  assert.deepEqual(snap.bartenders.left, ['barl']);
  await unstaff('left');
  assert.equal((await queue(env.mgr)).bartenders.left, undefined);
  await restaff();
});

test('non-managers cannot see staff, change anyone’s access (their own included), or open the manager dashboard', async () => {
  const me = busser.user.id;
  for (const who of [busser, runner, host, barW]) {
    assert.equal((await who.call('st_staff_list')).code, 'ST403');
    assert.equal((await who.call('st_staff_save', { p_id: null, p_display_name: 'Sneaky', p_dashboards: ['manager'], p_pin: '246824', p_active: true })).code, 'ST403');
    assert.equal((await who.call('st_staff_save', { p_id: who.user.id, p_display_name: 'Me', p_dashboards: ['busser', 'manager'], p_pin: null, p_active: true })).code, 'ST403', 'not even their own dashboards');
    assert.equal((await who.call('st_staff_save', { p_id: me, p_display_name: 'x', p_dashboards: ['busser'], p_pin: '7070', p_active: false })).code, 'ST403');
    assert.equal((await who.call('st_switch', { p_role: 'manager', p_side: null })).code, 'ST403');
    assert.equal((await who.call('st_requests_between', { p_from: '2026-01-01T00:00:00Z', p_to: '2026-01-02T00:00:00Z' })).code, 'ST403');
  }
  const { rows } = await env.db.query(`select count(*) n from st_staff where display_name in ('Sneaky', 'Me', 'x')`);
  assert.equal(Number(rows[0].n), 0);
  // a manager working another dashboard can't manage staff until they switch back to manager
  const m = await env.login('999999');
  await m.call('st_switch', { p_role: 'busser', p_side: null });
  assert.equal((await m.call('st_staff_list')).code, 'ST403');
  await m.call('st_switch', { p_role: 'manager', p_side: null });
  assert.equal((await m.call('st_staff_list')).status, 200);
});

test('demo account (PIN "demo"): every dashboard, but only demo data — and real staff never see demo data', async () => {
  const demo = await env.login('Demo');
  assert.equal(demo.user.demo, true);
  assert.deepEqual(demo.user.dashboards, ['busser', 'runner', 'host', 'bartender', 'manager']);
  await demo.call('st_switch', { p_role: 'manager', p_side: null });
  const real = (await drink(busser, 'window', 'Real Negroni')).body.request;
  const mine = (await drink(demo, 'left', 'Demo Spritz')).body.request;
  assert.equal(mine.demo, true);
  const dq = await queue(demo), mq = await queue(env.mgr);
  assert.ok(ids(dq).includes(mine.id) && !ids(dq).includes(real.id), 'demo sees only demo requests');
  assert.ok(ids(mq).includes(real.id) && !ids(mq).includes(mine.id), 'manager never sees demo requests');
  assert.ok(!ids(await queue(barL)).includes(mine.id), 'real bar never gets demo drinks');
  assert.deepEqual(dq.bartenders, {}, 'demo sees no real bartender names');
  assert.ok(!JSON.stringify(dq.on_duty).includes('busser1'), 'demo sees no real staff on duty');
  // can't touch real requests or real data
  assert.equal((await demo.call('st_complete', { p_id: real.id })).code, 'ST404');
  assert.equal((await demo.call('st_nudge', { p_id: real.id })).code, 'ST404');
  assert.equal((await env.mgr.call('st_complete', { p_id: mine.id })).code, 'ST404', 'and real managers can’t touch demo rows');
  const from = new Date(Date.now() - 3600e3).toISOString(), to = new Date(Date.now() + 60e3).toISOString();
  const dr = (await demo.call('st_requests_between', { p_from: from, p_to: to })).body;
  assert.ok(dr.length && dr.every(r => r.demo), 'demo reports: demo rows only');
  const mr = (await env.mgr.call('st_requests_between', { p_from: from, p_to: to })).body;
  assert.ok(mr.every(r => !r.demo), 'real reports never include demo rows');
  // no real staff, no changes
  const staff = (await demo.call('st_staff_list')).body;
  assert.deepEqual(staff.map(p => p.display_name), ['Demo']);
  assert.ok(!(await env.mgr.call('st_staff_list')).body.some(p => p.display_name === 'Demo'), 'demo hidden from real staff list');
  assert.equal((await demo.call('st_staff_save', { p_id: null, p_display_name: 'x', p_dashboards: ['busser'], p_pin: '7171', p_active: true })).code, 'ST403');
  assert.equal((await demo.call('st_change_pin', { p_new: '7272' })).code, 'ST403');
  assert.equal((await demo.call('st_wifi_save', { p_ssid: 'x', p_password: 'y', p_security: 'WPA' })).code, 'ST403');
  assert.equal((await demo.call('st_wifi')).body.ssid, 'Demo Guest WiFi');
  assert.equal((await demo.call('st_complete', { p_id: mine.id })).status, 200, 'demo can finish its own');
  await env.mgr.call('st_complete', { p_id: real.id });
});

test('manager sees who is on each dashboard right now', async () => {
  await restaff(); await queue(busser); await queue(runner); await queue(host);
  const od = (await queue(env.mgr)).on_duty;
  assert.ok(od.busser.includes('busser1') && od.runner.includes('runner1') && od.host.includes('host1'));
  assert.ok(od['bartender:window'].includes('barw') && od['bartender:left'].includes('barl'));
  assert.ok(!od.busser.includes('runner1'), 'listed under the dashboard they are on');
  assert.equal((await queue(busser)).on_duty, null, 'only the manager gets the list');
});

test('guest wi-fi: manager sets it, everyone logged in can show it', async () => {
  assert.deepEqual((await busser.call('st_wifi')).body, {});
  assert.equal((await busser.call('st_wifi_save', { p_ssid: 'x', p_password: 'y', p_security: 'WPA' })).code, 'ST403');
  const w = (await env.mgr.call('st_wifi_save', { p_ssid: 'Cafe Guest', p_password: 'coffee;123', p_security: 'WPA' })).body;
  assert.equal(w.ssid, 'Cafe Guest');
  assert.deepEqual((await host.call('st_wifi')).body, { ssid: 'Cafe Guest', password: 'coffee;123', security: 'WPA' });
  assert.equal((await env.mgr.call('st_wifi_save', { p_ssid: 'Open', p_password: '', p_security: 'WPA' })).body.security, 'nopass');
  assert.equal((await env.mgr.call('st_wifi_save', { p_ssid: 'x'.repeat(33), p_password: '', p_security: 'WPA' })).code, 'ST400');
  assert.equal((await env.rpc('st_wifi', { p_token: 'nope' })).code, 'ST401');
});

test('runner logs a request they handle themselves: tracked, not sent to the host', async () => {
  const r = (await runner.call('st_create_request', { p_target: 'runner', p_section: 'tables', p_seat: 'T7', p_side: 'left',
    p_item_type: 'other', p_item_text: 'Extra ketchup', p_quantity: 1, p_transcript_raw: null, p_client_key: null })).body.request;
  assert.equal(r.target_role, 'runner'); assert.equal(r.seat, 'T7');
  assert.ok(ids(await queue(runner)).includes(r.id), 'in the runner’s own list');
  assert.ok(!ids(await queue(host)).includes(r.id), 'host is not alerted');
  assert.ok(ids(await queue(env.mgr)).includes(r.id), 'manager sees it');
  assert.equal((await busser.call('st_create_request', { p_target: 'runner', p_section: 'tables', p_seat: 'T7', p_side: 'left',
    p_item_type: 'other', p_item_text: 'x', p_quantity: 1, p_transcript_raw: null, p_client_key: null })).code, 'ST403');
  assert.equal((await runner.call('st_create_request', { p_target: 'runner', p_section: null, p_seat: null, p_side: 'left',
    p_item_type: 'other', p_item_text: 'x', p_quantity: 1, p_transcript_raw: null, p_client_key: null })).code, 'ST400', 'section required');
  assert.equal((await host.call('st_dispatch', { p_id: r.id })).code, 'ST400', 'nothing to dispatch');
  assert.equal((await runner.call('st_complete', { p_id: r.id })).status, 200, 'runner marks it done');
  const from = new Date(Date.now() - 3600e3).toISOString(), to = new Date(Date.now() + 60e3).toISOString();
  const row = (await env.mgr.call('st_requests_between', { p_from: from, p_to: to })).body.find(x => x.id === r.id);
  assert.equal(row.created_by_role, 'runner'); assert.equal(row.completed_by_name, 'runner1');
});
