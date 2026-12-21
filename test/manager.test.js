const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { boot, send } = require('./helpers');
const R = require('../public/js/reports.js');

// Same shape the browser builds from the config files (ServTek.loadConfig).
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'config', 'servtek.config.json'), 'utf8'));
const config = { ...raw, sides: Object.fromEntries(Object.entries(raw.sides).map(([id, s]) => [id, { label: s.label, header: s.header }])) };

const NIGHT = '2026-12-18'; // America/New_York, UTC-5
const at = (hhmm, day = 0) => { const [h, m] = hhmm.split(':').map(Number); return new Date(Date.UTC(2026, 11, 18 + day, h + 5, m)).toISOString(); };

let env, busser, runner, host;
const ids = {};
test.before(async () => {
  env = await boot();
  busser = await env.login('busser1', '1234'); runner = await env.login('runner1', '1234'); host = await env.login('host1', '1234');
  const mk = async (who, section, side, type, text, created, dispatchSec, doneSec) => {
    const r = (await send(who, section, side, type, text)).body.request;
    await env.db.query(`update st_requests set created_at = $1::timestamptz,
        dispatched_at = case when $2::int is null then null else $1::timestamptz + make_interval(secs => $2::int) end,
        dispatched_by = case when $2::int is null then null else created_by end,
        completed_at = case when $3::int is null then null else $1::timestamptz + make_interval(secs => $3::int) end,
        completed_by = case when $3::int is null then null else created_by end,
        status = case when $3::int is null then 'open' else 'done' end where id = $4`, [created, dispatchSec, doneSec, r.id]);
    return r.id;
  };
  ids.a = await mk(busser, 'window_tables', 'window', 'drink', 'Margarita', at('17:30'), 60, 120);
  ids.b = await mk(busser, 'window_bar', 'window', 'drink', 'Negroni', at('18:10'), 30, 240);
  ids.c = await mk(runner, 'tables', 'left', 'drink', 'Draft Beer', at('19:15'), 90, 180);
  ids.d = await mk(runner, 'tables', 'left', 'napkins', 'Napkins', at('20:00'), null, 60);
  ids.e = await mk(busser, 'bar', 'left', 'drink', '=HYPERLINK("x")', at('01:30', 1), 45, null); // after midnight → same night
  ids.f = await mk(busser, 'outdoor', 'left', 'drink', 'Water', at('17:45', 1), null, null);   // next night
  ids.g = await mk(busser, 'bar', 'left', 'drink', 'Soda', at('21:30'), null, null);
  await env.db.query(`update st_requests set status = 'cancelled', cancelled_at = created_at where id = $1`, [ids.g]);
});
test.after(() => env.close());

async function nightRows(includeCancelled) {
  const { from, to } = R.nightRange(NIGHT);
  const rows = (await env.mgr.call('st_requests_between', { p_from: from, p_to: to })).body;
  return R.nightRows(rows, NIGHT, config, { includeCancelled });
}

test('report: counts, median and p90 by section, side, hour block and busser/runner', async () => {
  const rep = R.report(await nightRows(false), config);
  assert.equal(rep.overall.count, 5);
  assert.deepEqual(rep.overall.host, { n: 4, median: 52.5, p90: 90 });
  assert.deepEqual(rep.overall.bartender, { n: 4, median: 150, p90: 240 });
  const side = Object.fromEntries(rep.by_side.map(s => [s.key, s]));
  assert.equal(side.window.count, 2); assert.equal(side.left.count, 3);
  assert.equal(side.left.label, 'BATHROOM SIDE');
  assert.deepEqual(Object.fromEntries(rep.by_hour_block.map(s => [s.key, s.count])), { '5–7': 2, '7–9': 2, '9–close': 1 });
  const staff = Object.fromEntries(rep.by_staff.map(s => [s.label.split(' ')[0], s.count]));
  assert.equal(staff.busser1, 3); assert.equal(staff.runner1, 2);
  assert.deepEqual(rep.by_section.map(s => s.key), ['tables', 'bar', 'window_tables', 'window_bar']);
});

test('requests CSV for a night: all rows incl. cancelled, local time, intervals, formula-safe', async () => {
  const csv = R.requestsCsv(await nightRows(true), config);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 1 + 6);
  const marg = lines.find(l => l.includes('Margarita'));
  assert.ok(marg.includes('2026-12-18 17:30:00')); assert.ok(marg.includes(',60,120,'));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  const rep = R.reportCsv(R.report(await nightRows(false), config), NIGHT);
  assert.ok(rep.includes('hour_block,9–close,1')); assert.ok(rep.includes('overall,All requests,5'));
});

test('reconciliation against manually entered Toast counts, flagged when the difference is not 0', async () => {
  const rows = await nightRows(false);
  let toast = (await env.mgr.call('st_set_toast_count', { p_night: NIGHT, p_side: '*', p_hour_block: '*', p_count: 6 })).body;
  let rc = R.reconcile(rows, toast, config);
  assert.deepEqual(rc.cells['*']['*'], { servtek: 4, toast: 6, diff: 2, flag: true });
  toast = (await env.mgr.call('st_set_toast_count', { p_night: NIGHT, p_side: 'window', p_hour_block: '5–7', p_count: 2 })).body;
  rc = R.reconcile(rows, toast, config);
  assert.deepEqual(rc.cells.window['5–7'], { servtek: 2, toast: 2, diff: 0, flag: false });
  assert.equal(rc.flagged, 1);
  toast = (await env.mgr.call('st_set_toast_count', { p_night: NIGHT, p_side: '*', p_hour_block: '*', p_count: null })).body;
  assert.equal(R.reconcile(rows, toast, config).cells['*']['*'].toast, null);
  assert.equal((await env.mgr.call('st_set_toast_count', { p_night: NIGHT, p_side: '*', p_hour_block: '*', p_count: -1 })).code, 'ST400');
  assert.equal((await host.call('st_toast_counts', { p_night: NIGHT })).code, 'ST403');
});

test('visit check: optional yes/no/10+, one answer per request, host or manager only', async () => {
  assert.equal((await host.call('st_set_visit_check', { p_id: ids.a, p_answer: 'yes' })).status, 200);
  assert.equal((await env.mgr.call('st_set_visit_check', { p_id: ids.a, p_answer: '10+' })).status, 200);
  assert.equal((await nightRows(false)).find(r => r.id === ids.a).visit_check, '10+');
  assert.equal((await env.mgr.call('st_set_visit_check', { p_id: ids.a, p_answer: 'maybe' })).code, 'ST400');
  assert.equal((await busser.call('st_set_visit_check', { p_id: ids.a, p_answer: 'yes' })).code, 'ST403');
  await env.mgr.call('st_set_visit_check', { p_id: ids.a, p_answer: null });
  assert.equal((await nightRows(false)).find(r => r.id === ids.a).visit_check, null);
});

test('staff: add, rename, reset PIN, turn off (logs them out), guard rails', async () => {
  const add = await env.mgr.call('st_staff_save', { p_id: null, p_username: 'Maria', p_display_name: 'Maria', p_role: 'busser', p_pin: '4321', p_active: true });
  assert.equal(add.status, 200);
  const maria = add.body.find(p => p.username === 'maria');
  assert.ok(maria, 'login name stored lowercase');
  assert.equal((await env.mgr.call('st_staff_save', { p_id: null, p_username: 'maria', p_display_name: 'x', p_role: 'busser', p_pin: '1111', p_active: true })).code, 'ST400', 'duplicate name');
  assert.equal((await env.mgr.call('st_staff_save', { p_id: null, p_username: 'new1', p_display_name: 'x', p_role: 'busser', p_pin: '12', p_active: true })).code, 'ST400', 'short PIN');
  const s = await env.login('maria', '4321');
  await env.mgr.call('st_staff_save', { p_id: maria.id, p_username: 'maria', p_display_name: 'Maria G', p_role: 'runner', p_pin: '5555', p_active: true });
  assert.equal((await s.call('st_queue')).code, 'ST401', 'PIN change logs out old devices');
  const s2 = await env.login('maria', '5555');
  assert.equal(s2.user.role, 'runner');
  await env.mgr.call('st_staff_save', { p_id: maria.id, p_username: 'maria', p_display_name: 'Maria G', p_role: 'runner', p_pin: null, p_active: false });
  assert.equal((await s2.call('st_queue')).code, 'ST401');
  assert.equal((await env.rpc('st_login', { p_username: 'maria', p_pin: '5555', p_side: null })).code, 'ST401', 'turned-off login refused');
  assert.equal((await env.mgr.call('st_staff_save', { p_id: env.mgr.user.id, p_username: 'mgr', p_display_name: 'M', p_role: 'manager', p_pin: null, p_active: false })).code, 'ST400', 'cannot turn off self');
  assert.equal((await host.call('st_staff_list')).code, 'ST403');
  const pins = await env.db.query(`select count(*) n from st_staff where pin_hash ~ '^\\d+$'`);
  assert.equal(Number(pins.rows[0].n), 0, 'PINs are stored hashed');
});
