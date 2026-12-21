const test = require('node:test');
const assert = require('node:assert');
const { boot, login } = require('./helpers');

const env = boot();
const base = env.base();
test.after(() => env.server.close());

// Night 2026-12-18 in America/New_York (UTC-5 in December).
const NIGHT = '2026-12-18';
const at = (hhmm, dayOffset = 0) => { // local time on the night (or the morning after)
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(2026, 11, 18 + dayOffset, h + 5, m)).toISOString();
};
const plus = (iso, sec) => new Date(Date.parse(iso) + sec * 1000).toISOString();

let busser, runner, mgr, host;
const ids = {};
test.before(async () => {
  busser = await login(base, 'busser1'); runner = await login(base, 'runner1');
  mgr = await login(base, 'mgr'); host = await login(base, 'host1');
  const mk = async (who, section, item_type, item_text, created, dispatchSec, doneSec, extra = {}) => {
    const r = (await who.post('/requests', { section, item_type, item_text, ...extra })).body.request;
    env.db.prepare('UPDATE requests SET created_at=?, dispatched_at=?, dispatched_by=?, completed_at=?, completed_by=?, status=? WHERE id=?').run(
      created, dispatchSec == null ? null : plus(created, dispatchSec), dispatchSec == null ? null : 3,
      doneSec == null ? null : plus(created, doneSec), doneSec == null ? null : 4, doneSec == null ? 'open' : 'done', r.id);
    return r.id;
  };
  ids.a = await mk(busser, 'window_tables', 'drink', 'Margarita', at('17:30'), 60, 120);   // 5–7, window
  ids.b = await mk(busser, 'window_bar', 'drink', 'Negroni', at('18:10'), 30, 240);        // 5–7, window
  ids.c = await mk(runner, 'tables', 'drink', 'Draft Beer', at('19:15'), 90, 180);         // 7–9, left
  ids.d = await mk(runner, 'tables', 'napkins', 'Napkins', at('20:00'), null, 60);         // 7–9, left, no dispatch
  ids.e = await mk(busser, 'bar', 'drink', '=HYPERLINK("x")', at('01:30', 1), 45, null);    // after midnight → same night, 9–close
  ids.f = await mk(busser, 'outdoor', 'drink', 'Water', at('17:45', 1));                  // next night: excluded
  ids.g = await mk(busser, 'bar', 'drink', 'Soda', at('21:30'), null, null);
  env.db.prepare("UPDATE requests SET status='cancelled', cancelled_at=? WHERE id=?").run(at('21:30'), ids.g); // cancelled: excluded from report
});

test('report: counts, median and p90 by section, side, hour block and busser/runner', async () => {
  const r = (await mgr.get(`/manager/report?night=${NIGHT}`)).body;
  assert.equal(r.overall.count, 5, 'excludes next night and cancelled');
  assert.deepEqual(r.overall.host, { n: 4, median: 52.5, p90: 90 });
  assert.deepEqual(r.overall.bartender, { n: 4, median: 150, p90: 240 });
  const side = Object.fromEntries(r.by_side.map(s => [s.key, s]));
  assert.equal(side.window.count, 2); assert.equal(side.left.count, 3);
  assert.deepEqual(side.window.bartender, { n: 2, median: 180, p90: 240 });
  const block = Object.fromEntries(r.by_hour_block.map(s => [s.key, s.count]));
  assert.deepEqual(block, { '5–7': 2, '7–9': 2, '9–close': 1 });
  assert.deepEqual(r.by_hour_block.map(s => s.key), ['5–7', '7–9', '9–close'], 'config order');
  const staff = Object.fromEntries(r.by_staff.map(s => [s.label.split(' ')[0], s.count]));
  assert.equal(staff.busser1, 3); assert.equal(staff.runner1, 2);
  assert.deepEqual(r.by_section.map(s => s.key), ['tables', 'bar', 'window_tables', 'window_bar'], 'config order');
});

test('requests CSV for a night: all rows incl. cancelled, intervals, formula-safe', async () => {
  const res = await fetch(`${base}/api/manager/export/requests.csv?night=${NIGHT}`, { headers: { cookie: mgr.cookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(res.headers.get('content-disposition'), /servtek-requests-2026-12-18\.csv/);
  const text = (await res.text()).replace(/^\ufeff/, '');
  const lines = text.trim().split('\r\n');
  assert.equal(lines.length, 1 + 6, 'header + 6 requests (5 + cancelled)');
  assert.ok(lines[0].startsWith('id,night,hour_block,created_at_utc,created_local'));
  const marg = lines.find(l => l.includes('Margarita'));
  assert.ok(marg.includes('2026-12-18 17:30:00'), 'local time column');
  assert.ok(marg.includes(',60,120,'), 'host and bartender seconds');
  assert.ok(text.includes(`"'=HYPERLINK(""x"")"`), 'formula neutralised and quoted');
  const rep = await fetch(`${base}/api/manager/export/report.csv?night=${NIGHT}`, { headers: { cookie: mgr.cookie } });
  const repText = await rep.text();
  assert.ok(repText.includes('hour_block,9–close,1'));
  assert.ok(repText.includes('overall,All requests,5'));
});

test('reconciliation: difference from manual Toast count, by side and hour block, flagged when not 0', async () => {
  let r = (await mgr.get(`/manager/reconcile?night=${NIGHT}`)).body;
  assert.equal(r.cells['*']['*'].servtek, 4, 'four drink requests that night');
  assert.equal(r.cells.window['5–7'].servtek, 2);
  assert.equal(r.cells['*']['*'].toast, null);
  assert.equal(r.flagged, 0);
  r = (await mgr.post('/manager/toast-count', { night: NIGHT, side: '*', hour_block: '*', drink_count: 6 })).body;
  assert.deepEqual(r.cells['*']['*'], { servtek: 4, toast: 6, diff: 2, flag: true });
  r = (await mgr.post('/manager/toast-count', { night: NIGHT, side: 'window', hour_block: '5–7', drink_count: 2 })).body;
  assert.deepEqual(r.cells.window['5–7'], { servtek: 2, toast: 2, diff: 0, flag: false });
  assert.equal(r.flagged, 1);
  r = (await mgr.post('/manager/toast-count', { night: NIGHT, side: '*', hour_block: '*', drink_count: null })).body;
  assert.equal(r.cells['*']['*'].toast, null, 'cleared');
  assert.equal((await mgr.post('/manager/toast-count', { night: NIGHT, side: '*', hour_block: '*', drink_count: -1 })).status, 400);
  assert.equal((await mgr.post('/manager/toast-count', { night: NIGHT, side: 'nope', hour_block: '*', drink_count: 1 })).status, 400);
});

test('visit check: optional yes/no/10+, one answer per request, host or manager only', async () => {
  assert.equal((await host.post(`/requests/${ids.a}/visit-check`, { answer: 'yes' })).status, 200);
  assert.equal((await mgr.post(`/requests/${ids.a}/visit-check`, { answer: '10+' })).status, 200);
  assert.equal(env.db.prepare('SELECT COUNT(*) n FROM visit_checks WHERE request_id=?').get(ids.a).n, 1);
  const list = (await mgr.get(`/manager/requests?night=${NIGHT}`)).body.requests;
  assert.equal(list.find(r => r.id === ids.a).visit_check, '10+');
  assert.equal((await mgr.post(`/requests/${ids.a}/visit-check`, { answer: 'maybe' })).status, 400);
  assert.equal((await busser.post(`/requests/${ids.a}/visit-check`, { answer: 'yes' })).status, 403);
  await mgr.post(`/requests/${ids.a}/visit-check`, { answer: null });
  assert.equal(env.db.prepare('SELECT COUNT(*) n FROM visit_checks WHERE request_id=?').get(ids.a).n, 0);
});

test('manager endpoints are manager-only and validate the night', async () => {
  assert.equal((await host.get(`/manager/report?night=${NIGHT}`)).status, 403);
  assert.equal((await busser.get(`/manager/reconcile?night=${NIGHT}`)).status, 403);
  assert.equal((await mgr.get('/manager/report?night=garbage')).status, 400);
  assert.match((await mgr.get('/manager/night')).body.night, /^\d{4}-\d{2}-\d{2}$/);
});
