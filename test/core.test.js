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

test('runner and host can ask for a table to be bussed; a table is required; the busser sees it, the bar does not', async () => {
  const bus = (who, sec, seat) => who.call('st_create_request', { p_target: 'busser', p_section: sec, p_seat: seat, p_side: null, p_item_type: 'bus', p_item_text: 'x' });
  assert.equal((await bus(runner, 'tables', null)).code, 'ST400', 'a table must be picked');
  assert.equal((await bus(runner, null, null)).code, 'ST400', 'a section must be picked');
  assert.equal((await bus(busser, 'tables', 'T3')).code, 'ST403');
  const r = (await bus(runner, 'tables', 'T3')).body.request;
  assert.equal(r.target_role, 'busser'); assert.equal(r.item_type, 'bus'); assert.equal(r.item_text, 'Bus table'); assert.equal(r.seat, 'T3'); assert.equal(r.side, null);
  const h = (await bus(host, 'outdoor', 'OD2')).body.request;
  const snap = async who => (await who.call('st_queue')).body.requests.map(x => x.id);
  assert.ok((await snap(busser)).includes(r.id) && (await snap(busser)).includes(h.id));
  assert.ok((await snap(host)).includes(h.id), 'the host sees the ones it sent');
  assert.ok(!(await snap(barW)).includes(r.id) && !(await snap(barL)).includes(r.id), 'not on the bar');
  assert.equal((await busser.call('st_complete', { p_id: r.id })).status, 200);
  assert.equal((await host.call('st_complete', { p_id: h.id })).status, 200);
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
  assert.deepEqual(m.user.dashboards, ['bartender', 'busser', 'host', 'runner', 'manager']);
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
  assert.equal((await env.rpc('st_login', { p_restaurant: 'millys', p_pin: '4444', p_side: null })).code, 'ST_SIDE');
  assert.equal((await env.rpc('st_login', { p_restaurant: 'millys', p_pin: '4444', p_side: 'window' })).body.user.display_name, 'barw');
  const bad = await env.rpc('st_login', { p_restaurant: 'millys', p_pin: '0000', p_side: null });
  assert.equal(bad.code, 'ST401'); assert.equal(bad.body.message, 'Wrong PIN');
  assert.equal((await busser.call('st_requests_between', { p_from: '2026-01-01T00:00:00Z', p_to: '2026-01-02T00:00:00Z' })).code, 'ST403');
  assert.equal((await env.rpc('st_bootstrap_manager', { p_restaurant: 'rays', p_display_name: 'x', p_pin: '123456' })).status, 401, 'setup function not callable by devices');
  await env.db.query('begin; set local role anon');
  const rows = await env.db.query('select * from st_requests');
  const staff = await env.db.query('select * from st_staff');
  const settings = await env.db.query('select * from st_settings');
  const rests = await env.db.query('select * from st_restaurants');
  await assert.rejects(env.db.query(`insert into st_requests (section, side, item_type, item_text, created_by) values ('a','b','drink','x',1)`));
  await env.db.query('rollback');
  assert.equal(rows.rowCount, 0); assert.equal(staff.rowCount, 0); assert.equal(settings.rowCount, 0, 'PIN secret not readable');
  assert.equal(rests.rowCount, 0, 'restaurants (wi-fi passwords) not readable');
});

test('people added before PIN-only login still get in with their old PIN', async () => {
  await env.db.query(`insert into st_staff (display_name, role, dashboards, pin_hash, restaurant_id) values ('Legacy', 'busser', '{busser}', extensions.crypt('6060', extensions.gen_salt('bf')), (select id from st_restaurants where code = 'millys'))`);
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
  for (let i = 0; i < 20; i++) await env.rpc('st_login', { p_restaurant: 'millys', p_pin: '0000', p_side: null });
  assert.equal((await env.rpc('st_login', { p_restaurant: 'millys', p_pin: '3333', p_side: null })).code, 'ST429');
  await env.db.query(`update st_login_failures set failed_at = now() - interval '6 minutes'`);
  assert.equal((await env.rpc('st_login', { p_restaurant: 'millys', p_pin: '3333', p_side: null })).status, 200, 'works again after 5 minutes');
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
  assert.equal((await env.rpc('st_login', { p_restaurant: 'millys', p_pin: '4040', p_side: null })).code, 'ST401');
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

test('edit: manager only, open requests only, item / quantity / section / seat, marked edited everywhere', async () => {
  const sup = (await supplies(barW, [['Ice', 2]])).body.requests[0];
  assert.equal((await barW.call('st_edit_request', { p_id: sup.id, p_item_text: 'Lemons', p_quantity: 3 })).code, 'ST403');
  const e1 = (await env.mgr.call('st_edit_request', { p_id: sup.id, p_item_text: ' Lemons ', p_quantity: 3, p_section: 'tables', p_seat: 'T1' })).body.request;
  assert.equal(e1.item_text, 'Lemons'); assert.equal(e1.quantity, 3); assert.equal(e1.edited_by_name, 'Manager One');
  assert.equal(e1.section, sup.section, 'bar supplies keep their (empty) section');
  const row = (await queue(busser)).requests.find(r => r.id === sup.id);
  assert.equal(row.item_text, 'Lemons'); assert.ok(row.edited_at, 'busser sees it marked edited');
  assert.equal((await env.mgr.call('st_edit_request', { p_id: sup.id, p_item_text: '', p_quantity: 1 })).code, 'ST400');
  assert.equal((await env.mgr.call('st_edit_request', { p_id: sup.id, p_item_text: 'x', p_quantity: 100 })).code, 'ST400');
  const r = (await toHost(runner, 'tables', 'T9', 'left', 'Bread')).body.request;
  const e2 = (await env.mgr.call('st_edit_request', { p_id: r.id, p_item_text: 'Bread', p_quantity: 1, p_section: 'tables', p_seat: 'T4' })).body.request;
  assert.equal(e2.seat, 'T4');
  assert.equal((await env.mgr.call('st_edit_request', { p_id: r.id, p_item_text: 'Bread', p_quantity: 1, p_section: '', p_seat: 'T4' })).code, 'ST400', 'host requests need a section');
  const same = (await env.mgr.call('st_edit_request', { p_id: r.id, p_item_text: 'Bread', p_quantity: 1, p_section: 'tables', p_seat: 'T4' })).body.request;
  assert.equal(same.edited_at, e2.edited_at, 'saving with no change does not re-mark it');
  await busser.call('st_complete', { p_id: sup.id });
  assert.equal((await env.mgr.call('st_edit_request', { p_id: sup.id, p_item_text: 'Limes', p_quantity: 1 })).code, 'ST409', 'finished requests cannot be edited');
});

test('my profile: anyone changes their own name, phone and email; rules checked; demo cannot', async () => {
  const r = (await runner.call('st_update_profile', { p_name: ' Rae ', p_phone: '(512) 555-0100', p_email: ' Rae@Example.com ' })).body.user;
  assert.equal(r.display_name, 'Rae'); assert.equal(r.phone, '(512) 555-0100'); assert.equal(r.email, 'rae@example.com');
  assert.equal((await runner.call('st_me')).body.email, 'rae@example.com');
  assert.equal((await runner.call('st_update_profile', { p_name: '', p_phone: null, p_email: null })).code, 'ST400');
  assert.equal((await runner.call('st_update_profile', { p_name: 'Rae', p_phone: 'call me', p_email: null })).code, 'ST400');
  assert.equal((await runner.call('st_update_profile', { p_name: 'Rae', p_phone: null, p_email: 'nope' })).code, 'ST400');
  const cleared = (await runner.call('st_update_profile', { p_name: 'runner1', p_phone: '', p_email: '' })).body.user;
  assert.equal(cleared.phone, null); assert.equal(cleared.email, null); assert.equal(cleared.display_name, 'runner1');
});

test('team: everyone sees their own restaurant’s active staff with phone and email', async () => {
  await runner.call('st_update_profile', { p_name: 'runner1', p_phone: '512 555 0100', p_email: 'r@example.com' });
  const t = (await busser.call('st_team')).body;
  const r = t.find(x => x.display_name === 'runner1');
  assert.equal(r.phone, '512 555 0100'); assert.equal(r.email, 'r@example.com'); assert.equal(r.me, false);
  assert.ok(t.some(x => x.me), 'marks me');
  assert.ok(!t.some(x => x.display_name === 'pin_secret'), 'no settings leak');
  await runner.call('st_update_profile', { p_name: 'runner1', p_phone: '', p_email: '' });
});

test('generate PIN: managers get a free, non-trivial 4-digit PIN that saves', async () => {
  const pins = new Set();
  for (let i = 0; i < 15; i++) {
    const p = (await env.mgr.call('st_suggest_pin')).body;
    assert.match(p, /^\d{4}$/); assert.ok(!/^(\d)\1{3}$/.test(p) && p.slice(0, 2) !== p.slice(2), 'not an easy PIN: ' + p);
    assert.ok(!['1111', '2222', '3333', '4444', '5555'].includes(p), 'not someone else’s PIN');
    pins.add(p);
  }
  assert.ok(pins.size > 5, 'random');
  assert.equal((await busser.call('st_suggest_pin')).code, 'ST403', 'managers only');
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
  const demo = await env.login('Demo', null, 'demo');
  assert.equal(demo.user.demo, true);
  assert.deepEqual(demo.user.dashboards, ['bartender', 'busser', 'host', 'runner', 'manager']);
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

// ---------- restaurants: one database, each restaurant sees only its own ----------
test('restaurants: Milly’s and Ray’s never see or change each other’s staff, requests, reports, floor or wi-fi', async () => {
  // the owner adds Ray's first manager; a PIN already used at Milly's is refused (the PIN alone picks the restaurant)
  const ow = env.owner;
  const rlist = (await ow.call('st_owner_restaurant_save', { p_code: 'rays', p_name: 'Ray’s', p_timezone: 'America/Chicago', p_active: true })).body;
  assert.ok(rlist.some(r => r.code === 'rays' && r.name === 'Ray’s' && r.timezone === 'America/Chicago'));
  // the owner adds Ray's first manager, with the SAME pin as Milly's manager (PINs only need to differ within a restaurant)
  assert.equal((await ow.call('st_owner_staff_save', { p_code: 'rays', p_id: null, p_display_name: 'Ray', p_dashboards: ['manager'], p_pin: '999999', p_active: true })).status, 200);
  const ray = await env.login('999999', null, 'rays');
  assert.equal((await env.login('999999')).user.display_name, 'Manager One', 'same pin on a Milly’s device is still Milly’s manager');
  // a device that doesn't know its restaurant: a PIN at two restaurants asks for the code; a PIN at only one logs straight in
  assert.equal((await env.rpc('st_login', { p_restaurant: null, p_pin: '999999', p_side: null })).body.error, 'ST_RESTAURANT');
  assert.equal((await env.rpc('st_login', { p_restaurant: null, p_pin: '919191', p_side: null })).body.error, 'ST401');
  const side = (await env.rpc('st_login', { p_restaurant: null, p_pin: '4444', p_side: null })).body;
  assert.equal(side.error, 'ST_SIDE'); assert.deepEqual(Object.keys(side.sides).sort(), ['left', 'window'], 'bar iPad gets its restaurant’s sides');
  assert.equal(ray.user.restaurant.code, 'rays'); assert.equal(ray.user.display_name, 'Ray'); assert.equal(ray.user.owner, undefined);
  assert.equal((await ray.call('st_owner_restaurants')).code, 'ST401', 'a manager’s login is not an owner login');
  assert.equal((await env.mgr.call('st_owner_restaurants')).code, 'ST401');
  await ray.call('st_switch', { p_role: 'manager', p_side: null });

  // Ray's own staff: a busser whose PIN 1111 is also Milly's busser1, and a bartender on Ray's one bar side
  assert.equal((await ray.call('st_staff_save', { p_id: null, p_display_name: 'raybus', p_dashboards: ['busser'], p_pin: '1111', p_active: true })).status, 200);
  assert.equal((await ray.call('st_staff_save', { p_id: null, p_display_name: 'dup', p_dashboards: ['busser'], p_pin: '1111', p_active: true })).code, 'ST400', 'unique within Ray’s');
  assert.equal((await ray.call('st_staff_save', { p_id: null, p_display_name: 'raybar', p_dashboards: ['bartender'], p_pin: '8181', p_active: true })).status, 200);
  const rayBus = await env.login('1111', null, 'rays'), rayBar = await env.login('8181', 'bar', 'rays');
  assert.equal(rayBus.user.display_name, 'raybus');
  assert.equal((await env.login('1111')).user.display_name, 'busser1');
  assert.equal((await env.rpc('st_login', { p_restaurant: 'rays', p_pin: '4444', p_side: 'window' })).code, 'ST401', 'Milly’s pins don’t work at Ray’s');
  assert.equal((await env.rpc('st_login', { p_restaurant: 'nope', p_pin: '1111', p_side: null })).code, 'ST404');

  // staff lists
  const rs = (await ray.call('st_staff_list')).body.map(p => p.display_name).sort();
  assert.deepEqual(rs, ['Ray', 'raybar', 'raybus']);
  assert.ok(!(await env.mgr.call('st_staff_list')).body.some(p => p.display_name.startsWith('ray') || p.display_name === 'Ray'));
  const millyBusser = (await env.mgr.call('st_staff_list')).body.find(p => p.display_name === 'busser1');
  assert.equal((await ray.call('st_staff_save', { p_id: millyBusser.id, p_display_name: 'hacked', p_dashboards: ['busser'], p_pin: null, p_active: false })).code, 'ST404',
    'Ray’s manager can’t edit Milly’s staff');

  // requests: each side sends one; neither queue shows the other's
  const busserM = await env.login('1111'), barLM = await env.login('5555', 'left');
  const millyDrink = (await drink(busserM, 'left', 'Milly Spritz')).body.request;
  const rayDrink = (await drink(rayBus, 'bar', 'Ray Rum')).body.request;
  assert.equal(rayDrink.restaurant_id === millyDrink.restaurant_id, false);
  const idsOf = async w => (await w.call('st_queue')).body.requests.map(r => r.id);
  assert.ok((await idsOf(rayBar)).includes(rayDrink.id) && !(await idsOf(rayBar)).includes(millyDrink.id));
  assert.ok(!(await idsOf(barLM)).includes(rayDrink.id), 'Milly’s bar never gets Ray’s drinks');
  assert.ok(!(await idsOf(env.mgr)).includes(rayDrink.id) && !(await idsOf(ray)).includes(millyDrink.id));
  const rq = (await ray.call('st_queue')).body;
  assert.ok(!JSON.stringify(rq.on_duty).includes('busser1') && !JSON.stringify(rq.bartenders).includes('barl'), 'no Milly’s names at Ray’s');
  assert.deepEqual(rq.bartenders, { bar: ['raybar'] });
  // actions on the other restaurant's request: not found
  for (const fn of ['st_complete', 'st_nudge', 'st_cancel']) {
    assert.equal((await ray.call(fn, { p_id: millyDrink.id })).code, 'ST404', `${fn} across restaurants`);
  }
  assert.equal((await ray.call('st_edit_request', { p_id: millyDrink.id, p_item_text: 'x', p_quantity: 1 })).code, 'ST404', 'edit across restaurants');
  assert.equal((await ray.call('st_set_visit_check', { p_id: millyDrink.id, p_answer: 'yes' })).code, 'ST404');
  // same client key in both restaurants is two different requests, not a "duplicate"
  const k = 'shared-key-' + Date.now();
  const a1 = await rayBus.call('st_create_request', { p_target: 'bartender', p_section: null, p_seat: null, p_side: 'bar', p_item_type: 'drink', p_item_text: 'A', p_client_key: k });
  const a2 = await busserM.call('st_create_request', { p_target: 'bartender', p_section: null, p_seat: null, p_side: 'left', p_item_type: 'drink', p_item_text: 'B', p_client_key: k + 'm' });
  assert.equal(a1.body.duplicate, false); assert.equal(a2.body.duplicate, false);
  // reports
  const from = new Date(Date.now() - 3600e3).toISOString(), to = new Date(Date.now() + 3600e3).toISOString();
  const rr = (await ray.call('st_requests_between', { p_from: from, p_to: to })).body;
  const mr = (await env.mgr.call('st_requests_between', { p_from: from, p_to: to })).body;
  assert.ok(rr.length && rr.every(r => r.restaurant_id === rayDrink.restaurant_id), 'Ray’s report: Ray’s rows only');
  assert.ok(mr.every(r => r.restaurant_id === millyDrink.restaurant_id), 'Milly’s report: Milly’s rows only');
  assert.equal((await rayBar.call('st_complete', { p_id: rayDrink.id })).status, 200);

  // floor: Ray's starts with one bar side in its own time zone; Milly's keeps window + bathroom side
  const rf = (await ray.call('st_floor')).body, mf = (await env.mgr.call('st_floor')).body;
  assert.deepEqual(Object.keys(rf.sides), ['bar']); assert.equal(rf.timezone, 'America/Chicago'); assert.equal(rf.restaurant.name, 'Ray’s');
  assert.deepEqual(Object.keys(mf.sides).sort(), ['left', 'window']);
  assert.ok(mf.sections.some(s => s.id === 'window_tables' && s.seat_list.join() === 'WT1,WT2,WT3,WT4'));
  rf.supplies = ['Limes', 'Ice'];
  rf.sections.push({ id: 'patio', label: 'PATIO', side: 'bar', seats: 'P1–P3', seat_list: ['P1', 'P2', 'P3'] });
  const saved = (await ray.call('st_floor_save', { p_floor: rf })).body;
  assert.deepEqual(saved.supplies, ['Limes', 'Ice']); assert.ok(saved.sections.some(s => s.id === 'patio'));
  assert.notDeepEqual((await env.mgr.call('st_floor')).body.supplies, ['Limes', 'Ice'], 'Milly’s floor untouched');
  assert.deepEqual((await rayBar.call('st_floor')).body.supplies, ['Limes', 'Ice'], 'Ray’s bartender sees the new supplies');
  assert.equal((await rayBar.call('st_floor_save', { p_floor: rf })).code, 'ST403', 'only managers change the floor');
  // floor checks
  const bad = async (f, why) => assert.equal((await ray.call('st_floor_save', { p_floor: { ...rf, ...f } })).code, 'ST400', why);
  await bad({ sides: {} }, 'needs a side');
  await bad({ sections: [] }, 'needs a section');
  await bad({ sections: [{ id: 'a', label: 'A', side: 'ghost', seat_list: [] }] }, 'section on a missing side');
  await bad({ sections: [{ id: 'a', label: 'A', side: 'bar' }, { id: 'a', label: 'B', side: 'bar' }] }, 'duplicate section id');
  await bad({ timezone: 'Mars/Base' }, 'bad time zone');
  await bad({ night_rollover_hour: 20 }, 'night start out of range');
  // host / runner request buttons: saved, kept by a save that leaves them out, checked
  const withBtns = (await ray.call('st_floor_save', { p_floor: { ...rf, host_buttons: ['Ranch', 'Boxes'], runner_buttons: ['Water refill', 'Check'] } })).body;
  assert.deepEqual(withBtns.host_buttons, ['Ranch', 'Boxes']); assert.deepEqual(withBtns.runner_buttons, ['Water refill', 'Check']);
  const { host_buttons, runner_buttons, ...noBtns } = withBtns;
  const kept = (await ray.call('st_floor_save', { p_floor: noBtns })).body;
  assert.deepEqual(kept.host_buttons, ['Ranch', 'Boxes'], 'a save without buttons keeps them');
  await bad({ host_buttons: [''] }, 'empty button');
  await bad({ runner_buttons: Array(25).fill('x') }, 'too many buttons');

  // wi-fi is per restaurant
  await ray.call('st_wifi_save', { p_ssid: 'RaysGuest', p_password: 'rays-pw', p_security: 'WPA' });
  assert.equal((await rayBus.call('st_wifi')).body.ssid, 'RaysGuest');
  assert.notEqual((await busserM.call('st_wifi')).body.ssid, 'RaysGuest');

  // before login, a device linking to a restaurant learns only its name and bar sides
  const pub = (await env.rpc('st_restaurant_public', { p_code: 'RAYS ' })).body;
  assert.deepEqual(Object.keys(pub).sort(), ['code', 'name', 'sides']);
  assert.equal((await env.rpc('st_restaurant_public', { p_code: 'nope' })).body.error, 'ST404');
});

test('setup: a restaurant’s first manager can also come from st_bootstrap_manager in the SQL editor, once', async () => {
  await env.db.query(`insert into st_restaurants (code, name, floor) values ('third', 'Third', st_default_floor())`);
  assert.match((await env.db.query(`select st_bootstrap_manager('third', 'Tess', '6161') as m`)).rows[0].m, /Manager created/);
  await assert.rejects(env.db.query(`select st_bootstrap_manager('third', 'Again', '6061')`), /already has staff/);
  assert.equal((await env.login('6161', null, 'third')).user.display_name, 'Tess');
});

test('owner account: separate login, every restaurant, staff / floor / wi-fi anywhere, turning a restaurant off, change log', async () => {
  const ow = env.owner;
  // login
  assert.equal((await env.rpc('st_owner_login', { p_name: 'Owner One', p_password: 'wrong-password-1' })).body.error, 'ST401');
  assert.equal((await env.rpc('st_owner_setup', { p_name: 'x', p_password: 'yyyyyyyyyyyyyyyy' })).status, 401, 'owner setup is SQL-editor only');
  await assert.rejects(env.db.query(`select st_owner_setup('Short', 'short')`), /12 characters/);
  await assert.rejects(env.db.query(`select st_owner_setup('Letters', 'only-letters-here')`), /letters and numbers/);
  await assert.rejects(env.db.query(`select st_owner_setup('Digits', '123456789012')`), /letters and numbers/);
  await assert.rejects(env.db.query(`select st_owner_setup('Sir Tek', 'SirTek1234')`), /12 characters/);
  await assert.rejects(env.db.query(`select st_owner_setup('Sir Tek', 'sirtek-12345')`), /mostly your name/);
  assert.equal((await ow.call('st_owner_me')).body.name, 'Owner One');
  assert.equal((await env.rpc('st_login', { p_restaurant: 'millys', p_pin: 'owner-password-123', p_side: null })).code, 'ST401', 'no dashboards with the owner password');
  // add a restaurant and its first manager
  assert.equal((await ow.call('st_owner_restaurant_save', { p_code: 'Bad Code!', p_name: 'X', p_timezone: '', p_active: true })).code, 'ST400');
  const list = (await ow.call('st_owner_restaurant_save', { p_code: 'fourth', p_name: 'Fourth', p_timezone: 'America/Denver', p_active: true })).body;
  assert.ok(list.some(r => r.code === 'fourth' && r.timezone === 'America/Denver'));
  assert.equal((await ow.call('st_owner_staff_save', { p_code: 'fourth', p_id: null, p_display_name: 'Fay', p_dashboards: ['manager'], p_pin: '4141', p_active: true })).status, 200);
  const fay = await env.login('4141', null, 'fourth');
  await fay.call('st_switch', { p_role: 'manager', p_side: null });
  // floor and wi-fi from the owner
  const f = (await ow.call('st_owner_floor', { p_code: 'fourth' })).body;
  f.supplies = ['Straws'];
  assert.deepEqual((await ow.call('st_owner_floor_save', { p_code: 'fourth', p_floor: f })).body.supplies, ['Straws']);
  assert.deepEqual((await fay.call('st_floor')).body.supplies, ['Straws']);
  await ow.call('st_owner_wifi_save', { p_code: 'fourth', p_ssid: 'FourthGuest', p_password: 'pw-4' });
  assert.equal((await fay.call('st_wifi')).body.ssid, 'FourthGuest');
  assert.equal((await ow.call('st_owner_staff_list', { p_code: 'nope' })).code, 'ST404');
  // reports: the owner reads a night like the manager does
  await drink(await env.login('1111'), 'left', 'Owner-visible drink');
  const from = new Date(Date.now() - 3600e3).toISOString(), to = new Date(Date.now() + 3600e3).toISOString();
  const rows = (await ow.call('st_owner_requests_between', { p_code: 'millys', p_from: from, p_to: to })).body;
  assert.ok(rows.some(r => r.item_text === 'Owner-visible drink'));
  // turning a restaurant off logs its staff out and stops new logins; on again works
  await ow.call('st_owner_restaurant_save', { p_code: 'fourth', p_name: '', p_timezone: '', p_active: false });
  assert.equal((await fay.call('st_queue')).code, 'ST401', 'logged out');
  assert.equal((await env.rpc('st_login', { p_restaurant: 'fourth', p_pin: '4141', p_side: null })).body.error, 'ST403');
  assert.equal((await env.rpc('st_restaurant_public', { p_code: 'fourth' })).body.error, 'ST403');
  await ow.call('st_owner_restaurant_save', { p_code: 'fourth', p_name: 'Fourth Place', p_timezone: '', p_active: true });
  assert.equal((await env.login('4141', null, 'fourth')).user.restaurant.name, 'Fourth Place');
  // change log
  const log = (await ow.call('st_owner_log_list')).body.map(l => `${l.action}:${l.restaurant || ''}`);
  for (const x of ['added restaurant:Fourth Place', 'added person:Fourth Place', 'changed floor:Fourth Place', 'changed wi-fi:Fourth Place',
    'turned off restaurant:Fourth Place', 'turned on restaurant:Fourth Place', 'renamed restaurant:Fourth Place']) assert.ok(log.includes(x), x);
  // password change logs out the owner's other devices
  const other = (await env.rpc('st_owner_login', { p_name: 'Owner One', p_password: 'owner-password-123' })).body.token;
  assert.equal((await ow.call('st_owner_change_password', { p_old: 'nope', p_new: 'another-password-9' })).body.error, 'ST401');
  assert.equal((await ow.call('st_owner_change_password', { p_old: 'owner-password-123', p_new: 'no-numbers-at-all' })).code, 'ST400', 'new password needs numbers');
  assert.equal((await ow.call('st_owner_change_password', { p_old: 'owner-password-123', p_new: 'another-password-9' })).status, 200);
  assert.equal((await env.rpc('st_owner_me', { p_token: other })).code, 'ST401');
  await ow.call('st_owner_change_password', { p_old: 'another-password-9', p_new: 'owner-password-123' });
});

test('owner trends: weekly and nightly numbers per restaurant, in each restaurant’s own time zone', async () => {
  const rid = (await env.db.query(`select id from st_restaurants where code = 'millys'`)).rows[0].id;
  const by = (await env.db.query(`select id from st_staff where display_name = 'busser1'`)).rows[0].id;
  // two nights 8 weeks apart, New York time: 3 requests done in 60/120/600 s (one late), then 2 done in 30/90 s
  const ins = (at, secs, late) => env.db.query(`insert into st_requests (restaurant_id, created_at, completed_at, escalated_at, status, target_role, side, item_type, item_text, created_by)
    values ($1, $2::timestamptz, $2::timestamptz + make_interval(secs => $3), case when $4 then $2::timestamptz + interval '3 minutes' end, 'done', 'bartender', 'left', 'drink', 'T', $5)`,
    [rid, at, secs, late, by]);
  const old = new Date(Date.now() - 56 * 864e5), now = new Date(Date.now() - 4 * 864e5);
  const at = (d, h) => `${d.toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}:00:00-05:00`;
  await ins(at(old, 19), 60, false); await ins(at(old, 20), 120, false); await ins(at(old, 21), 600, true);
  await ins(at(now, 19), 30, false); await ins(at(now, 20), 90, false);
  const t = (await env.owner.call('st_owner_trends', { p_unit: 'night', p_count: 90 })).body;
  const m = t.restaurants.find(r => r.code === 'millys');
  const first = m.buckets.find(b => b.start === at(old, 19).slice(0, 10)), last = m.buckets.find(b => b.start === at(now, 19).slice(0, 10));
  assert.deepEqual([first.requests, first.done, first.late, first.avg_done_sec, first.p90_done_sec], [3, 3, 1, 260, 600]);
  assert.deepEqual([last.requests, last.late, last.avg_done_sec], [2, 0, 60]);
  assert.equal(last.flows.bartender.n, 2);
  const w = (await env.owner.call('st_owner_trends', { p_unit: 'week', p_count: 12 })).body;
  assert.ok(w.restaurants.find(r => r.code === 'millys').buckets.length >= 2, 'weekly buckets');
  assert.ok(!w.restaurants.some(r => r.code === 'demo'), 'demo left out');
  assert.equal((await env.mgr.call('st_owner_trends', { p_unit: 'week', p_count: 12 })).code, 'ST401');
});

test('host → runner: the host asks for side plates, a runner takes it ("on my way") and brings it; nobody else sees it', async () => {
  const send = (who, extra = {}) => who.call('st_create_request', { p_target: 'run', p_section: null, p_seat: null, p_side: null,
    p_item_type: 'plates', p_item_text: '4 side plates', p_client_key: 'run-' + Math.random(), ...extra });
  const r = (await send(host)).body.request;
  assert.equal(r.target_role, 'run'); assert.equal(r.side, null); assert.equal(r.item_type, 'plates');
  assert.equal((await send(host, { p_item_type: 'boxes', p_item_text: '2 boxes', p_transcript_raw: 'two boxes' })).status, 200, 'spoken text is kept');
  assert.equal((await send(runner)).code, 'ST403', 'runners don’t send these');
  assert.equal((await send(busser)).code, 'ST403');
  assert.ok(ids(await queue(runner)).includes(r.id), 'runners see it');
  assert.ok(ids(await queue(host)).includes(r.id), 'host sees what they sent');
  assert.ok(!ids(await queue(busser)).includes(r.id) && !ids(await queue(barW)).includes(r.id), 'bar and busser don’t');
  assert.ok(ids(await queue(env.mgr)).includes(r.id), 'manager sees every flow');
  assert.equal((await host.call('st_dispatch', { p_id: r.id })).code, 'ST403', 'the host doesn’t take their own request');
  const taken = (await runner.call('st_dispatch', { p_id: r.id })).body.request;
  assert.ok(taken.dispatched_at); assert.equal(taken.dispatched_by_name, 'runner1');
  assert.equal((await queue(host)).requests.find(x => x.id === r.id).dispatched_by_name, 'runner1', 'host sees who is on the way');
  // runners can't dispatch runner → host requests
  const toH = (await toHost(runner, 'tables', 'T2', 'left', 'Check')).body.request;
  assert.equal((await runner.call('st_dispatch', { p_id: toH.id })).code, 'ST403');
  await host.call('st_complete', { p_id: toH.id });
  assert.equal((await busser.call('st_complete', { p_id: r.id })).code, 'ST403');
  assert.equal((await runner.call('st_complete', { p_id: r.id })).status, 200, 'runner taps done when it’s at the host stand');
  const from = new Date(Date.now() - 600e3).toISOString(), to = new Date(Date.now() + 600e3).toISOString();
  const row = (await env.mgr.call('st_requests_between', { p_from: from, p_to: to })).body.find(x => x.id === r.id);
  assert.equal(row.created_by_role, 'host'); assert.equal(row.status, 'done');
  // the host can also close one (e.g. grabbed it themselves)
  const two = (await queue(host)).requests.find(x => x.item_text === '2 boxes');
  assert.equal((await host.call('st_complete', { p_id: two.id })).status, 200);
});

test('sign-up: the owner adds a restaurant, its manager sets it up with the one-time setup code', async () => {
  const ow = env.owner;
  const list = (await ow.call('st_owner_restaurant_save', { p_code: 'gus', p_name: 'Gus', p_timezone: 'America/Chicago', p_active: true, p_address: '1 Elm St, Austin, TX' })).body;
  assert.equal(list.find(r => r.code === 'gus').address, '1 Elm St, Austin, TX');
  const setup = list.find(r => r.code === 'gus').setup_code;
  assert.match(setup, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal((await env.db.query(`select setup_code from st_restaurants where code = 'millys'`)).rows[0].setup_code, null, 'Milly’s never gets a setup code');
  // the owner invites the manager by name and email (a real-looking email is required)
  assert.equal((await ow.call('st_owner_invite', { p_code: 'gus', p_name: 'Dee Lane', p_email: 'not-an-email' })).code, 'ST400');
  const inv = (await ow.call('st_owner_invite', { p_code: 'gus', p_name: 'Dee Lane', p_email: ' Dee@Example.com ' })).body.find(r => r.code === 'gus');
  assert.deepEqual([inv.invite_name, inv.invite_email, inv.setup_code], ['Dee Lane', 'dee@example.com', setup]);
  // wrong code, then the right one typed loosely
  assert.equal((await env.rpc('st_signup_check', { p_setup: 'AAAA-AAAA' })).body.error, 'ST404');
  const chk = (await env.rpc('st_signup_check', { p_setup: ` ${setup.replace('-', '').toLowerCase()} ` })).body;
  assert.deepEqual([chk.code, chk.name, chk.timezone, chk.manager, chk.address], ['gus', 'Gus', 'America/Chicago', 'Dee Lane', '1 Elm St, Austin, TX']);
  const areas = [{ name: 'Patio', kind: 'tables', count: 6 }, { name: 'Rooftop Bar', kind: 'bar', count: 4 }];
  const go = p => env.rpc('st_signup', { p_setup: setup, p_restaurant: 'Gus’s Tavern', p_address: '12 Oak Ave, Austin, TX 78701', p_manager: 'Dee', p_pin: '246802', p_tables: ['1', '2', '3'],
    p_bar: ['B1', 'B2'], p_areas: areas, p_timezone: 'America/Chicago', ...p });
  // checks run before anything is saved
  assert.match((await go({ p_restaurant: '' })).body.message, /restaurant’s name/);
  assert.match((await go({ p_address: 'Austin' })).body.message, /street address/);
  assert.match((await go({ p_pin: '12' })).body.message, /4–8 digits/);
  assert.match((await go({ p_tables: [], p_bar: [] })).body.message, /table numbers or bar seats/);
  assert.match((await go({ p_areas: [{ name: 'Patio', kind: 'tables', count: 0 }] })).body.message, /How many/);
  assert.equal((await go({ p_setup: 'ZZZZ-ZZZZ' })).body.error, 'ST404');
  const r = await go({});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.code, 'gus'); assert.equal(r.body.name, 'Gus’s Tavern'); assert.ok(r.body.token);
  assert.equal(r.body.user.restaurant.code, 'gus'); assert.equal(r.body.user.display_name, 'Dee');
  const row = (await env.db.query(`select name, address, setup_code, floor from st_restaurants where code = 'gus'`)).rows[0];
  assert.equal(row.name, 'Gus’s Tavern'); assert.equal(row.address, '12 Oak Ave, Austin, TX 78701'); assert.equal(row.setup_code, null, 'the code works once');
  const f = row.floor;
  assert.deepEqual(Object.keys(f.sides).sort(), ['bar', 'rooftop_bar']);
  assert.deepEqual(f.sections.map(x => [x.id, x.side, x.seats]),
    [['tables', 'bar', '1–3'], ['bar', 'bar', 'B1, B2'], ['patio', 'bar', 'P1–P6'], ['rooftop_bar', 'rooftop_bar', 'RB1–RB4']]);
  assert.ok(f.supplies.length && f.hour_blocks.length, 'default supplies and hour blocks');
  assert.equal((await go({})).body.error, 'ST404', 'used code no longer works');
  assert.equal((await ow.call('st_owner_setup_code', { p_code: 'gus' })).code, 'ST409', 'no new code once set up');
  assert.equal((await ow.call('st_owner_invite', { p_code: 'gus', p_name: 'X', p_email: 'x@y.co' })).code, 'ST409', 'no invite once set up');
  // the manager adds staff: they belong to the manager's restaurant
  const mgr = { call: (fn, args = {}) => env.rpc(fn, { p_token: r.body.token, ...args }) };
  await mgr.call('st_switch', { p_role: 'manager', p_side: null });
  const staff = (await mgr.call('st_staff_save', { p_id: null, p_display_name: 'Newbie', p_dashboards: ['busser'], p_pin: '1111', p_active: true })).body;
  assert.deepEqual(staff.map(x => x.display_name).sort(), ['Dee', 'Newbie']);
  assert.equal((await env.login('1111', null, 'gus')).user.restaurant.code, 'gus');
  // random codes for new restaurants; the owner can change a code, the old one keeps working and is never reused
  const known = new Set(staff.length ? (await ow.call('st_owner_restaurants')).body.map(x => x.code) : []);
  assert.equal((await ow.call('st_owner_restaurant_save', { p_code: null, p_name: 'No Zip', p_timezone: '', p_active: true })).code, 'ST400', 'a new restaurant needs a zip');
  assert.equal((await ow.call('st_owner_restaurant_save', { p_code: null, p_name: 'Bad Zip', p_timezone: '', p_active: true, p_zip: '123' })).code, 'ST400');
  const auto = (await ow.call('st_owner_restaurant_save', { p_code: null, p_name: 'Gus’s Tavern', p_timezone: '', p_active: true, p_zip: '78701' })).body;
  const fresh1 = auto.find(x => !known.has(x.code));
  assert.match(fresh1.code, /^st-\d{4}-78701$/, 'codes are st-number-zip');
  assert.equal(fresh1.zip, '78701');
  const auto2 = (await ow.call('st_owner_restaurant_save', { p_code: '', p_name: 'Gus’s Tavern', p_timezone: '', p_active: true, p_address: '2 Oak St, Austin, TX 78702' })).body;
  assert.ok(auto2.some(x => x.code.endsWith('-78702')), 'or the zip at the end of the address');
  assert.equal(new Set(auto2.map(x => x.code)).size, auto2.length, 'codes are unique');
  const rnd = (await ow.call('st_owner_restaurant_code', { p_code: fresh1.code, p_new: null })).body;
  assert.ok(!rnd.some(x => x.code === fresh1.code) && rnd.some(x => x.name === 'Gus’s Tavern' && /^st-\d{4}-78701$/.test(x.code)), 'new random code on request');
  assert.equal((await ow.call('st_owner_restaurant_code', { p_code: 'gus', p_new: 'Bad Code!' })).code, 'ST400');
  assert.equal((await ow.call('st_owner_restaurant_code', { p_code: 'gus', p_new: 'millys' })).code, 'ST409');
  assert.equal((await ow.call('st_owner_restaurant_code', { p_code: 'gus', p_new: 'gus-austin' })).status, 200);
  assert.equal((await env.login('1111', null, 'gus')).user.restaurant.code, 'gus-austin', 'a device with the old code still logs in, and learns the new one');
  assert.equal((await env.rpc('st_restaurant_public', { p_code: 'gus' })).body.code, 'gus-austin');
  assert.equal((await ow.call('st_owner_restaurant_save', { p_code: 'gus', p_name: 'Someone Else', p_timezone: '', p_active: true })).code, 'ST409', 'old code never reused');
  assert.equal((await ow.call('st_owner_restaurant_code', { p_code: 'demo', p_new: 'demo-2' })).code, 'ST403');
  // a lost code can be replaced while nobody works there
  const l2 = (await ow.call('st_owner_restaurant_save', { p_code: 'hal', p_name: 'Hal', p_timezone: '', p_active: true })).body;
  const old = l2.find(x => x.code === 'hal').setup_code;
  const fresh = (await ow.call('st_owner_setup_code', { p_code: 'hal' })).body.find(x => x.code === 'hal').setup_code;
  assert.notEqual(old, fresh);
  assert.equal((await env.rpc('st_signup_check', { p_setup: old })).body.error, 'ST404');
  assert.equal((await env.rpc('st_signup_check', { p_setup: fresh })).body.code, 'hal');
});

const LEAD = { p_restaurant: 'Milly\'s', p_manager: 'Dana', p_zip: '11216', p_phone: '718-555-0100', p_email: null };
test('demo rooms: each "try the demo" is a private room other devices can join; rooms delete themselves', async () => {
  const a = (await env.rpc('st_demo_start', LEAD)).body;
  assert.match(a.room, /^\d{4}$/); assert.ok(a.token); assert.equal(a.user.demo, true);
  assert.equal(a.user.restaurant.code, `demo-${a.room}`);
  const b = (await env.rpc('st_demo_start', LEAD)).body;
  assert.notEqual(a.room, b.room);
  // a second device joins room a and opens the bar; the first sends a drink from the busser screen
  const j = (await env.rpc('st_demo_join', { p_room: a.room })).body;
  assert.equal(j.user.restaurant.code, `demo-${a.room}`);
  const as = tok => ({ call: (fn, args = {}) => env.rpc(fn, { p_token: tok, ...args }) });
  const run = as(a.token), bar = as(j.token), other = as(b.token);
  await run.call('st_switch', { p_role: 'busser', p_side: null });
  const sides = Object.keys((await env.db.query(`select floor->'sides' s from st_restaurants where code = 'demo-${a.room}'`)).rows[0].s);
  await bar.call('st_switch', { p_role: 'bartender', p_side: sides[0] });
  await other.call('st_switch', { p_role: 'bartender', p_side: sides[0] });
  const sent = await run.call('st_create_request', { p_target: 'bartender', p_section: null, p_seat: null, p_side: sides[0], p_item_type: 'drink',
    p_item_text: 'Spritz', p_transcript_raw: null, p_quantity: 1, p_client_key: 'room-test-1' });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.ok((await bar.call('st_queue')).body.requests.some(q => q.item_text === 'Spritz'), 'same room sees it');
  assert.ok(!(await other.call('st_queue')).body.requests.some(q => q.item_text === 'Spritz'), 'another room does not');
  assert.equal((await env.rpc('st_demo_join', { p_room: '0000' })).body.error, 'ST404');
  // the owner sees one demo card with the number of open rooms
  const list = (await env.owner.call('st_owner_restaurants')).body;
  assert.ok(!list.some(r => /^demo-\d{4}$/.test(r.code)), 'rooms are not listed');
  assert.ok(list.find(r => r.code === 'demo').demo_rooms >= 2);
  // a day later the room is gone, with its requests
  await env.db.query(`update st_restaurants set demo_expires = now() - interval '1 minute' where code = 'demo-${a.room}'`);
  await env.rpc('st_demo_start', LEAD);
  assert.equal((await env.db.query(`select count(*)::int n from st_restaurants where code = 'demo-${a.room}'`)).rows[0].n, 0);
  assert.equal((await env.rpc('st_demo_join', { p_room: a.room })).body.error, 'ST404');
  assert.equal((await bar.call('st_queue')).code, 'ST401', 'its logins end');
});

test('demo rooms need the restaurant, manager, zip and a phone or email; the details stay after the room is gone', async () => {
  const bad = async (args, msg) => { const r = await env.rpc('st_demo_start', { ...LEAD, ...args }); assert.equal(r.body.error || r.code, 'ST400', msg); };
  await bad({ p_restaurant: '  ' }, 'restaurant required');
  await bad({ p_manager: '' }, 'manager required');
  await bad({ p_zip: '1121' }, 'zip is 5 digits');
  await bad({ p_phone: null, p_email: null }, 'phone or email required');
  await bad({ p_phone: null, p_email: 'not-an-email' }, 'email checked');
  await bad({ p_phone: 'call me' }, 'phone checked');
  await env.db.query('delete from st_login_failures');
  const a = (await env.rpc('st_demo_start', { ...LEAD, p_restaurant: 'Lead Test Bistro', p_phone: null, p_email: 'Owner@Example.com' })).body;
  assert.match(a.room, /^\d{4}$/);
  assert.equal(a.user.restaurant.name, 'Lead Test Bistro', 'the room is named after their restaurant');
  const row = (await env.db.query(`select * from st_demo_leads where room = $1`, [a.room])).rows[0];
  assert.equal(row.restaurant_name, 'Lead Test Bistro'); assert.equal(row.manager_name, 'Dana'); assert.equal(row.zip, '11216');
  assert.equal(row.email, 'owner@example.com'); assert.equal(row.phone, null);
  await env.db.query(`update st_restaurants set demo_expires = now() - interval '1 minute' where code = 'demo-${a.room}'`);
  await env.rpc('st_demo_start', LEAD);
  assert.equal((await env.db.query(`select count(*)::int n from st_restaurants where code = 'demo-${a.room}'`)).rows[0].n, 0, 'room deleted');
  assert.equal((await env.db.query(`select count(*)::int n from st_demo_leads where room = $1`, [a.room])).rows[0].n, 1, 'details kept');
  const seen = (await env.owner.call('st_owner_demo_leads')).body;
  assert.ok(seen.some(d => d.restaurant === 'Lead Test Bistro' && d.email === 'owner@example.com' && d.zip === '11216'), 'owner sees who opened a demo');
  assert.equal((await env.rpc('st_owner_demo_leads', { p_token: 'nope' })).code, 'ST401', 'only the owner');
});

test('getting a new restaurant on: a one-time sign-up link, and a demo request the owner approves or denies after the room is gone', async () => {
  await env.db.query('delete from st_login_failures');
  const ow = env.owner;
  // one-time link: made by the owner, used once, the restaurant exists right away
  const { token } = (await ow.call('st_owner_join_link', { p_label: 'for Pat' })).body;
  assert.equal((await env.rpc('st_join_check', { p_link: token })).body.ok, true);
  assert.equal((await env.rpc('st_join_check', { p_link: 'nope' })).body.error, 'ST404');
  const F = { p_restaurant: 'Pat’s Diner', p_address: '9 Pine St, Austin, TX', p_zip: '78703', p_manager: 'Pat', p_phone: null, p_email: 'pat@example.com' };
  assert.equal((await env.rpc('st_join_submit', { p_link: token, ...F, p_email: null })).code, 'ST400', 'phone or email required');
  const made = (await env.rpc('st_join_submit', { p_link: token, ...F })).body;
  assert.match(made.code, /^st-\d{4}-78703$/); assert.ok(made.setup_code);
  assert.equal((await env.rpc('st_signup_check', { p_setup: made.setup_code })).body.name, 'Pat’s Diner', 'goes on to the setup steps');
  assert.equal((await env.rpc('st_join_submit', { p_link: token, ...F })).body.error, 'ST409', 'works once');
  let rq = (await ow.call('st_owner_requests')).body;
  assert.ok(rq.links.some(l => l.label === 'for Pat' && l.used_at && l.code === made.code));
  assert.equal((await env.rpc('st_owner_requests', { p_token: 'nope' })).code, 'ST401');
  // demo request: filled in inside the room (starts from the details given to open it)
  const room = (await env.rpc('st_demo_start', LEAD)).body;
  const demo = { call: (fn, args = {}) => env.rpc(fn, { p_token: room.token, ...args }) };
  const pre = (await demo.call('st_demo_request_get')).body;
  assert.equal(pre.restaurant, 'Milly\'s'); assert.equal(pre.zip, '11216'); assert.equal(pre.status, null);
  const D = { p_restaurant: 'Milly’s Two', p_address: '5 Fulton St, Brooklyn, NY', p_zip: '11216', p_manager: 'Dana', p_phone: '718-555-0100', p_email: null, p_tables_note: '20 tables, 2 bars' };
  assert.equal((await demo.call('st_demo_request', D)).body.status, 'pending');
  assert.equal((await demo.call('st_demo_request', { ...D, p_tables_note: '22 tables' })).body.tables_note, '22 tables', 'updated while waiting, not doubled');
  assert.equal((await env.mgr.call('st_demo_request', D)).code, 'ST403', 'only from the demo');
  // the room deletes itself; the request is still there to decide
  await env.db.query(`update st_restaurants set demo_expires = now() - interval '1 minute' where code = 'demo-${room.room}'`);
  await env.rpc('st_demo_start', LEAD);
  rq = (await ow.call('st_owner_requests')).body;
  const mine = rq.requests.find(q => q.room === room.room);
  assert.equal(mine.status, 'pending'); assert.equal(mine.tables_note, '22 tables');
  assert.equal(rq.requests.filter(q => q.room === room.room).length, 1);
  rq = (await ow.call('st_owner_request_decide', { p_id: mine.id, p_approve: true })).body;
  const ok = rq.requests.find(q => q.id === mine.id);
  assert.equal(ok.status, 'approved'); assert.match(ok.code, /^st-\d{4}-11216$/); assert.ok(ok.setup_code);
  assert.equal((await ow.call('st_owner_request_decide', { p_id: mine.id, p_approve: false })).code, 'ST409', 'decided once');
  // and a denied one
  const room2 = (await env.rpc('st_demo_start', LEAD)).body;
  await env.rpc('st_demo_request', { p_token: room2.token, ...D, p_restaurant: 'Nope Cafe' });
  const q2 = (await ow.call('st_owner_requests')).body.requests.find(q => q.room === room2.room);
  const after = (await ow.call('st_owner_request_decide', { p_id: q2.id, p_approve: false })).body;
  assert.equal(after.requests.find(q => q.id === q2.id).status, 'denied');
  assert.ok(!(await ow.call('st_owner_restaurants')).body.some(r => r.name === 'Nope Cafe'), 'denied makes no restaurant');
});

test('the owner’s own demo room never expires, is joined by its number, can change number and be cleared', async () => {
  const ow = env.owner;
  const made = (await ow.call('st_owner_demo_room', { p_room: null, p_clear: false })).body;
  assert.match(made.room, /^\d{4}$/);
  assert.equal((await ow.call('st_owner_demo_room', { p_room: null, p_clear: false })).body.room, made.room, 'asking again keeps it');
  const j = (await env.rpc('st_demo_join', { p_room: made.room })).body;
  assert.equal(j.user.demo, true);
  const as = { call: (fn, args = {}) => env.rpc(fn, { p_token: j.token, ...args }) };
  await as.call('st_switch', { p_role: 'host', p_side: null });
  // the daily cleanup of demo rooms leaves it alone
  await env.db.query(`update st_restaurants set demo_expires = now() - interval '1 minute' where demo_expires <> 'infinity' and is_demo and code like 'demo-%'`);
  await env.rpc('st_demo_start', LEAD);
  assert.equal((await env.rpc('st_demo_join', { p_room: made.room })).body.user.demo, true, 'still there after the cleanup');
  assert.equal((await ow.call('st_owner_restaurants')).body.find(r => r.code === 'demo').my_demo_room, made.room);
  // pick a number
  const pick = made.room === '2468' ? '1357' : '2468';
  assert.equal((await ow.call('st_owner_demo_room', { p_room: pick, p_clear: false })).body.room, pick);
  assert.equal((await env.rpc('st_demo_join', { p_room: made.room })).body.error, 'ST404', 'the old number is gone');
  assert.equal((await ow.call('st_owner_demo_room', { p_room: '12', p_clear: false })).code, 'ST400');
  assert.equal((await ow.call('st_owner_demo_room', { p_room: null, p_clear: true })).body.room, pick);
  assert.equal((await env.rpc('st_owner_demo_room', { p_token: 'nope' })).code, 'ST401', 'owner only');
});

test('staff logins end 12 hours after they start', async () => {
  const r = (await env.rpc('st_login', { p_restaurant: 'millys', p_pin: '4444', p_side: 'window' })).body;
  const row = (await env.db.query(`select extract(epoch from expires_at - created_at)::int s from st_sessions where token = $1`, [r.token])).rows[0];
  assert.equal(row.s, 12 * 3600);
  await env.db.query(`update st_sessions set expires_at = now() - interval '1 second' where token = $1`, [r.token]);
  assert.equal((await env.rpc('st_queue', { p_token: r.token })).code, 'ST401');
});

