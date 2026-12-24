const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { boot, drink, toHost, supplies } = require('./helpers');
const R = require('../public/js/reports.js');

// Milly's floor, read the way the browser reads it (st_floor).
let config;

const NIGHT = '2026-12-18'; // America/New_York, UTC-5
const at = (hhmm, day = 0) => { const [h, m] = hhmm.split(':').map(Number); return new Date(Date.UTC(2026, 11, 18 + day, h + 5, m)).toISOString(); };

let env, busser, runner, host, barW;
const ids = {};
test.before(async () => {
  env = await boot();
  config = (await env.mgr.call('st_floor')).body;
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

test('report: counts, average and p90 by flow, section, side, hour block and person', async () => {
  const rep = R.report(await nightRows(false), config);
  assert.equal(rep.overall.count, 6);
  assert.deepEqual(rep.overall.host, { n: 2, avg: 60, p90: 90 });
  assert.deepEqual(rep.overall.bartender, { n: 5, avg: 138, p90: 240 });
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
  // who tapped Done: every finished request counted once, under a name
  assert.equal(rep.by_completed.reduce((n, s) => n + s.count, 0), rep.overall.done);
  // dispatched → done: only requests that were dispatched and finished; who dispatched them
  const dd = (await nightRows(false)).filter(r => r.dispatched_at && r.completed_at);
  assert.ok(dd.length > 0, 'the sample night has dispatched requests that finished'); assert.equal(rep.overall.dispatchDone.n, dd.length);
  dd.forEach(r => assert.equal(r.dispatch_done_sec, Math.round((Date.parse(r.completed_at) - Date.parse(r.dispatched_at)) / 1000)));
  assert.equal(rep.by_dispatched.reduce((n, s) => n + s.count, 0), rep.overall.dispatched);
  assert.ok(rep.by_completed.length && rep.by_completed.every(s => s.label && s.label !== 'unknown'), JSON.stringify(rep.by_completed.map(s => s.label)));
});

test('coaching + AI package: every timed job per person, ready to paste', async () => {
  const rows = await nightRows(false);
  const people = R.coaching(rows, config, 3);
  const jobsDone = people.reduce((n, p) => n + p.jobs.reduce((m, j) => m + j.n, 0), 0);
  assert.equal(jobsDone, rows.filter(r => r.completed_at && r.completed_by != null).length, 'each finished request is one job for who finished it');
  // (this sample night records the sender as the finisher; the job labels follow the kind of request)
  assert.ok(people.some(p => p.jobs.some(j => j.job.startsWith('making drinks'))), 'drinks made are tracked');
  assert.ok(people.some(p => p.jobs.some(j => j.job.startsWith('bar supplies'))), 'busser supply runs are tracked');
  const dispatched = rows.filter(r => r.target_role === 'host' && r.dispatched_at && r.dispatched_by != null).length;
  assert.equal(people.reduce((n, p) => n + (p.dispatching?.n || 0), 0), dispatched, 'host dispatching is tracked');
  for (const p of people) for (const j of p.jobs) assert.ok(j.on_time_pct == null || (j.on_time_pct >= 0 && j.on_time_pct <= 100));
  const all = await nightRows(true);
  const pkg = R.aiPackage(all, config, { label: 'the night of ' + NIGHT, nights: [NIGHT], overdueMin: 3 });
  assert.ok(pkg.text.startsWith('You are a senior restaurant operations analyst and floor coach'));
  for (const part of ['Data check', 'Staff speed ranking', 'Staff scorecards', 'What needs to be fixed', 'Needs more attention', 'Graphs', 'Questions for me', 'REQUESTS (CSV):']) assert.ok(pkg.text.includes(part), part);
  const csv = pkg.text.slice(pkg.text.lastIndexOf('REQUESTS (CSV):') + 15).trim().split('\n');
  assert.ok(csv[0].startsWith('night,time,hour_block,job,item'));
  assert.equal(csv.length - 1, all.length, 'every request, one row each (undone included)');
  for (const p of pkg.data.people.filter(p => p.jobs.length)) { assert.ok('vs_peer_sec' in p && 'nights_worked' in p, p.name); }
  const prev = R.aiPackage(all, config, { label: 'x', nights: [NIGHT], prevRows: all, prevLabel: 'y' });
  assert.ok(prev.text.includes('Week over week') && prev.data.previous_period.totals.requests === rows.length);
  const js = pkg.text.slice(pkg.text.lastIndexOf('SUMMARY (JSON):') + 15, pkg.text.lastIndexOf('REQUESTS (CSV):'));
  const data = JSON.parse(js);
  assert.equal(data.totals.requests, rows.length);
  assert.deepEqual(data.people.map(p => p.name), people.map(p => p.name));
  assert.ok(data.items_most_requested.length && data.by_job.length && data.by_hour_block.length && data.by_job_and_hour_block.length);
  for (const p of data.people.filter(p => p.jobs.length)) {
    assert.ok(Array.isArray(p.by_night) && p.by_night.length && Array.isArray(p.slowest) && p.slowest.length <= 5, p.name);
    assert.equal(typeof p.minutes_over_target, 'number');
  }
  assert.equal(data.totals.undone, all.length - rows.length);
});

test('team recommendations: a slow person gets coaching with numbers, a note and a teammate to pair with', () => {
  const job = (job, n, avg, on, late = 0, nudged = 0) => ({ job: R.JOBS[job], n, avg_sec: avg, p90_sec: avg + 60, on_time_pct: on, late, nudged });
  const data = {
    by_job: [{ group: R.JOBS.bartender, n: 60, avg_sec: 250, on_time_pct: 75, minutes_over_target: 40 }],
    by_hour_block: [{ group: '5–7', n: 30, avg_sec: 200, on_time_pct: 90 }, { group: '7–9', n: 30, avg_sec: 330, on_time_pct: 60 }],
    by_bar_side: [], items_slowest: [], totals: { n: 60, avg_sec: 250, on_time_pct: 75, nudged: 1 },
    people: [
      { name: 'Dana Smith', jobs: [job('bartender', 30, 420, 40, 12, 1)], minutes_over_target: 30, items: [{ item: 'Mojito', n: 6 }, { item: 'Beer', n: 24 }],
        by_hour_block: [{ hour_block: '5–7', n: 15, avg_sec: 300 }, { hour_block: '7–9', n: 15, avg_sec: 540 }], by_night: [],
        slowest: [{ item: 'Mojito' }, { item: 'Mojito' }, { item: 'Mojito' }, { item: 'Beer' }, { item: 'Beer' }] },
      { name: 'Ace', jobs: [job('bartender', 30, 150, 98)], minutes_over_target: 0, by_hour_block: [], by_night: [], slowest: [] },
      { name: 'New', jobs: [job('bartender', 2, 500, 0)], minutes_over_target: 5, by_hour_block: [], by_night: [], slowest: [] },
    ],
  };
  const rec = R.recommendations(data);
  const [dana, ace, nw] = ['Dana Smith', 'Ace', 'New'].map(n => rec.people.find(p => p.name === n));
  assert.equal(dana.level, 'coach'); assert.equal(ace.level, 'great'); assert.equal(nw.level, 'few');
  assert.equal(rec.people[0].name, 'Dana Smith', 'coaching first');
  assert.ok(dana.points.some(x => x.includes('40% on time') && x.includes('7:00')));
  assert.ok(dana.points.some(x => x.includes('7–9')), 'rush pattern');
  assert.ok(dana.tips.some(x => x.includes('Mojito')), 'over-represented slow item');
  assert.ok(dana.pair.startsWith('Ace'));
  assert.ok(dana.note.startsWith('Hi Dana,') && dana.note.includes('your drinks averaged 7:00') && !/\btheir\b/.test(dana.note));
  assert.ok(ace.note.includes('great work'));
  assert.equal(nw.note, null);
  assert.ok(rec.team.some(x => x.startsWith('7–9 is the slowest stretch')));
  const prompt = R.teamPrompt(rec, { ...data, people: [{ name: 'Dana Smith' }], senders: [] }, { label: 'last week', restaurant: "Milly's" });
  for (const part of ['Where the time goes', 'Root causes', 'Fixes', 'Staffing by time of night', 'Prep list', 'Pre-shift huddle', 'TEAM DATA (JSON):', '7–9 is the slowest stretch']) assert.ok(prompt.includes(part), part);
  assert.ok(!prompt.includes('Dana'), 'team prompt has no per-person data');
  const teamOnly = R.recommendationsText(rec, { label: 'this week', restaurant: "Milly's", people: false });
  assert.ok(teamOnly.startsWith("Team recommendations · Milly's · this week") && teamOnly.includes('• 7–9 is the slowest stretch') && !teamOnly.includes('Dana'));
  const all = R.recommendationsText(rec, { label: 'this week' });
  assert.ok(all.includes('Dana Smith: Needs coaching') && all.includes('Pair with: Ace') && all.includes('New: Too few requests to judge') && all.includes('Ace: Doing great'));
});

test('requests CSV for a night: all rows incl. cancelled, local time, intervals, formula-safe', async () => {
  const csv = R.requestsCsv(await nightRows(true), config);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 1 + 7);
  assert.ok(lines[0].includes('flow,section,seat,side,item_type,quantity,item_text'));
  const marg = lines.find(l => l.includes('Margarita'));
  assert.ok(marg.includes('2026-12-18 17:30:00')); assert.ok(marg.includes(',,2,'), '120 s → 2 min');
  assert.ok(lines[0].includes('runner_on_the_way_min,dispatched_to_done_min,time_to_done_min,done_within_5min,server_visited_5min'));
  if (/,done,/.test(marg)) assert.ok(marg.includes(',2,yes,'), 'done in 2 min → done within 5 min: yes'); assert.ok(marg.includes('busser → bar'));
  assert.ok(lines.find(l => l.includes('Fries')).includes(',TABLES,T3,'));
  assert.ok(lines.find(l => l.includes('Ice')).includes(',supply,2,Ice,'));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  const rep = R.reportCsv(R.report(await nightRows(false), config), NIGHT);
  assert.ok(rep.includes('hour_block,9–close,1')); assert.ok(rep.includes('overall,All requests,6')); assert.ok(rep.includes('flow,runner → host,2'));
  assert.ok(rep.includes(',completed_by,') && rep.includes(',sent_by,'), 'sent by and completed by groups');
  assert.ok(rep.split('\r\n')[0].includes('dispatched_to_done_avg_min'));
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
  assert.equal((await env.rpc('st_login', { p_restaurant: 'millys', p_pin: '4321', p_side: null })).code, 'ST401', 'old PIN no longer works');
  const s2 = await env.login('5432');
  assert.equal(s2.user.role, 'runner'); assert.equal(s2.user.display_name, 'Maria G');
  await save({ p_id: maria.id, p_display_name: 'Maria G', p_dashboards: ['runner'], p_active: false });
  assert.equal((await s2.call('st_queue')).code, 'ST401');
  assert.equal((await env.rpc('st_login', { p_restaurant: 'millys', p_pin: '5432', p_side: null })).code, 'ST401', 'turned-off login refused');
  assert.equal((await save({ p_id: env.mgr.user.id, p_display_name: 'M', p_dashboards: ['manager'], p_active: false })).code, 'ST400', 'cannot turn off self');
  assert.equal((await host.call('st_staff_list')).code, 'ST403');
  const pins = await env.db.query(`select count(*) n from st_staff where pin_hash ~ '^\\d+$' or pin_key ~ '^\\d+$'`);
  assert.equal(Number(pins.rows[0].n), 0, 'PINs are stored hashed');
});

test('report times are whole minutes, rounded up, starting at 1', () => {
  assert.deepEqual([null, 0, 1, 59.4, 60, 60.6, 61, 125].map(R.minutesUp), [null, 1, 1, 1, 1, 2, 2, 3]);
});
