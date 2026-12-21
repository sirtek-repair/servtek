const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { boot, drink, toHost, supplies } = require('./helpers');
const R = require('../public/js/reports.js');

// Same shape the browser builds from the config files (ServTek.loadConfig).
const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'config', 'servtek.config.json'), 'utf8'));
const config = { ...raw, sides: Object.fromEntries(Object.entries(raw.sides).map(([id, s]) => [id, { label: s.label, header: s.header }])) };

const NIGHT = '2026-12-18'; // America/New_York, UTC-5
const at = (hhmm, day = 0) => { const [h, m] = hhmm.split(':').map(Number); return new Date(Date.UTC(2026, 11, 18 + day, h + 5, m)).toISOString(); };

let env, busser, runner, host, barW;
const ids = {};
test.before(async () => {
  env = await boot();
  busser = await env.login('1111'); runner = await env.login('2222'); host = await env.login('3333');
  barW = await env.login('4444', 'window');
  // section null = busser drink to that side; section set = runner request to the host; 'supply' = bar → busser
  const create = (who, section, side, type, text) =>
    type === 'supply' ? supplies(barW, [[text, 2]]).then(r => ({ body: { request: r.body.requests[0] } }))
      : section ? toHost(who, section, section === 'tables' ? 'T3' : null, side, text, { item_type: type }) : drink(who, side, text);
  const mk = async (who, section, side, type, text, created, dispatchSec, doneSec) => {
    const r = (await create(who, section, side, type, text)).body.request;
    await env.db.query(`update st_requests set created_at = $1::timestamptz,
        dispatched_at = case when $2::int is null then null else $1::timestamptz + make_interval(secs => $2::int) end,
        dispatched_by = case when $2::int is null then null else created_by end,
        completed_at = case when $3::int is null then null else $1::timestamptz + make_interval(secs => $3::int) end,
        completed_by = case when $3::int is null then null else created_by end,
        status = case when $3::int is null then 'open' else 'done' end where id = $4`, [created, dispatchSec, doneSec, r.id]);
    return r.id;
  };
  ids.a = await mk(busser, null, 'window', 'drink', 'Margarita', at('17:30'), null, 120);
  ids.b = await mk(busser, null, 'window', 'drink', 'Negroni', at('18:10'), null, 240);
  ids.c = await mk(runner, 'tables', 'left', 'food', 'Fries', at('19:15'), 90, 180);
  ids.d = await mk(runner, 'tables', 'left', 'napkins', 'Napkins', at('20:00'), 30, 60);
  ids.e = await mk(busser, null, 'left', 'drink', '=HYPERLINK("x")', at('01:30', 1), null, null); // after midnight → same night
  ids.f = await mk(busser, null, 'left', 'drink', 'Water', at('17:45', 1), null, null);   // next night
  ids.g = await mk(busser, null, 'left', 'drink', 'Soda', at('21:30'), null, null);
  ids.h = await mk(barW, null, 'window', 'supply', 'Ice', at('18:30'), null, 90);
  await env.db.query(`update st_requests set status = 'cancelled', cancelled_at = created_at where id = $1`, [ids.g]);
});
test.after(() => env.close());

async function nightRows(includeCancelled) {
  const { from, to } = R.nightRange(NIGHT);
  const rows = (await env.mgr.call('st_requests_between', { p_from: from, p_to: to })).body;
  return R.nightRows(rows, NIGHT, config, { includeCancelled });
}

test('report: counts, median and p90 by flow, section, side, hour block and person', async () => {
  const rep = R.report(await nightRows(false), config);
  assert.equal(rep.overall.count, 6);
  assert.deepEqual(rep.overall.host, { n: 2, median: 60, p90: 90 });
  assert.deepEqual(rep.overall.bartender, { n: 5, median: 120, p90: 240 });
  const flow = Object.fromEntries(rep.by_flow.map(s => [s.key, s]));
  assert.equal(flow.bartender.count, 3); assert.equal(flow.host.count, 2); assert.equal(flow.busser.count, 1);
  assert.equal(flow.busser.label, 'bar → busser');
  const side = Object.fromEntries(rep.by_side.map(s => [s.key, s]));
  assert.equal(side.window.count, 3); assert.equal(side.left.count, 3);
  assert.equal(side.left.label, 'BATHROOM SIDE');
  assert.deepEqual(Object.fromEntries(rep.by_hour_block.map(s => [s.key, s.count])), { '5–7': 3, '7–9': 2, '9–close': 1 });
  const staff = Object.fromEntries(rep.by_staff.map(s => [s.label.split(' ')[0], s.count]));
  assert.equal(staff.busser1, 3); assert.equal(staff.runner1, 2); assert.equal(staff.barw, 1);
  assert.deepEqual(rep.by_section.map(s => s.key), ['tables'], 'sections are for runner requests');
});

test('requests CSV for a night: all rows incl. cancelled, local time, intervals, formula-safe', async () => {
  const csv = R.requestsCsv(await nightRows(true), config);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 1 + 7);
  assert.ok(lines[0].includes('flow,section,seat,side,item_type,quantity,item_text'));
  const marg = lines.find(l => l.includes('Margarita'));
  assert.ok(marg.includes('2026-12-18 17:30:00')); assert.ok(marg.includes(',,120,')); assert.ok(marg.includes('busser → bar'));
  assert.ok(lines.find(l => l.includes('Fries')).includes(',TABLES,T3,'));
  assert.ok(lines.find(l => l.includes('Ice')).includes(',supply,2,Ice,'));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  const rep = R.reportCsv(R.report(await nightRows(false), config), NIGHT);
  assert.ok(rep.includes('hour_block,9–close,1')); assert.ok(rep.includes('overall,All requests,6')); assert.ok(rep.includes('flow,runner → host,2'));
});

test('reconciliation against manually entered Toast counts, flagged when the difference is not 0', async () => {
  const rows = await nightRows(false);
  let toast = (await env.mgr.call('st_set_toast_count', { p_night: NIGHT, p_side: '*', p_hour_block: '*', p_count: 6 })).body;
  let rc = R.reconcile(rows, toast, config);
  assert.deepEqual(rc.cells['*']['*'], { servtek: 3, toast: 6, diff: 3, flag: true }, 'only busser → bar drinks count');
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
  ids.a = ids.c;
  assert.equal((await host.call('st_set_visit_check', { p_id: ids.a, p_answer: 'yes' })).status, 200);
  assert.equal((await env.mgr.call('st_set_visit_check', { p_id: ids.a, p_answer: '10+' })).status, 200);
  assert.equal((await nightRows(false)).find(r => r.id === ids.a).visit_check, '10+');
  assert.equal((await env.mgr.call('st_set_visit_check', { p_id: ids.a, p_answer: 'maybe' })).code, 'ST400');
  assert.equal((await busser.call('st_set_visit_check', { p_id: ids.a, p_answer: 'yes' })).code, 'ST403');
  await env.mgr.call('st_set_visit_check', { p_id: ids.a, p_answer: null });
  assert.equal((await nightRows(false)).find(r => r.id === ids.a).visit_check, null);
});

test('staff: add, rename, reset PIN, turn off (logs them out)', async () => {
  const save = (f) => env.mgr.call('st_staff_save', { p_id: null, p_active: true, p_pin: null, ...f });
  const add = await save({ p_display_name: 'Maria', p_dashboards: ['busser'], p_pin: '4321' });
  assert.equal(add.status, 200);
  const maria = add.body.find(p => p.display_name === 'Maria');
  assert.equal((await save({ p_display_name: 'x', p_dashboards: ['busser'], p_pin: '12' })).code, 'ST400', 'short PIN');
  const s = await env.login('4321');
  await save({ p_id: maria.id, p_display_name: 'Maria G', p_dashboards: ['runner'], p_pin: '5432' });
  assert.equal((await s.call('st_queue')).code, 'ST401', 'PIN change logs out old devices');
  assert.equal((await env.rpc('st_login', { p_pin: '4321', p_side: null })).code, 'ST401', 'old PIN no longer works');
  const s2 = await env.login('5432');
  assert.equal(s2.user.role, 'runner'); assert.equal(s2.user.display_name, 'Maria G');
  await save({ p_id: maria.id, p_display_name: 'Maria G', p_dashboards: ['runner'], p_active: false });
  assert.equal((await s2.call('st_queue')).code, 'ST401');
  assert.equal((await env.rpc('st_login', { p_pin: '5432', p_side: null })).code, 'ST401', 'turned-off login refused');
  assert.equal((await save({ p_id: env.mgr.user.id, p_display_name: 'M', p_dashboards: ['manager'], p_active: false })).code, 'ST400', 'cannot turn off self');
  assert.equal((await host.call('st_staff_list')).code, 'ST403');
  const pins = await env.db.query(`select count(*) n from st_staff where pin_hash ~ '^\\d+$' or pin_key ~ '^\\d+$'`);
  assert.equal(Number(pins.rows[0].n), 0, 'PINs are stored hashed');
});
