const test = require('node:test');
const assert = require('node:assert');
const { boot, drink, toHost, supplies } = require('./helpers');

// Push alerts: who gets which. The sending itself (Edge Function) is tested in push-crypto.test.js.
let env, busser, runner, host, barW, mgr;
const P256 = 'B' + 'A'.repeat(86), AUTH = 'a'.repeat(22);
const sub = (who, n) => who.call('st_push_subscribe', { p_endpoint: `https://web.push.apple.com/dev-${n}`, p_p256dh: P256, p_auth: AUTH });
const claim = async () => (await env.db.query('select st_push_claim(50) as j')).rows[0].j;
const to = (jobs, n) => jobs.filter(j => j.subs.some(s => s.endpoint.endsWith(`dev-${n}`)));

test.before(async () => {
  env = await boot();
  busser = await env.login('1111'); runner = await env.login('2222'); host = await env.login('3333');
  barW = await env.login('4444', 'window'); mgr = env.mgr;
  for (const [who, n] of [[busser, 'busser'], [runner, 'runner'], [host, 'host'], [barW, 'bar'], [mgr, 'mgr']]) {
    assert.equal((await sub(who, n)).status, 200);
  }
  await claim(); // start clean
});
test.after(() => env.close());

test('push: only real push addresses and keys are accepted', async () => {
  const bad = await runner.call('st_push_subscribe', { p_endpoint: 'https://evil.example.com/x', p_p256dh: P256, p_auth: AUTH });
  assert.equal(bad.code, 'ST400');
  assert.equal((await runner.call('st_push_subscribe', { p_endpoint: 'https://fcm.googleapis.com/fcm/send/x', p_p256dh: 'short', p_auth: AUTH })).code, 'ST400');
  assert.equal((await env.rpc('st_push_subscribe', { p_token: 'nope', p_endpoint: 'https://web.push.apple.com/x', p_p256dh: P256, p_auth: AUTH })).code, 'ST401');
  assert.equal((await env.rpc('st_push_claim', { p_limit: 5 })).status >= 400, true, 'the app cannot claim alerts');
});

test('push: host request → runners; runner request → host; supplies → busser; drinks to the bar → nobody', async () => {
  await env.mgr.call('st_create_request', { p_target: 'run', p_section: null, p_seat: null, p_side: null, p_item_type: 'plates', p_item_text: 'Large side plates x4', p_quantity: 1, p_transcript_raw: null, p_client_key: null });
  await host.call('st_switch', { p_role: 'host', p_side: null });
  await host.call('st_create_request', { p_target: 'run', p_section: null, p_seat: null, p_side: null, p_item_type: 'condiment', p_item_text: 'Salt x2', p_quantity: 1, p_transcript_raw: null, p_client_key: null });
  assert.equal((await toHost(runner, 'bar', 'B11', 'left', 'Check', { item_type: 'check' })).status, 200);
  await supplies(barW, [['Ice', 2], ['Oranges', 1]]);
  await drink(busser, 'window', 'Margarita');
  const jobs = await claim();
  const run = to(jobs, 'runner');
  assert.ok(run.some(j => j.payload.title === 'Host needs' && j.payload.body.includes('Salt x2') && j.payload.url === 'runner.html'), JSON.stringify(run));
  const h = to(jobs, 'host');
  assert.equal(h.length, 1); assert.equal(h[0].payload.title, 'Runner needs a server'); assert.match(h[0].payload.body, /Check · B11/);
  const b = to(jobs, 'busser');
  assert.equal(b.length, 1, 'one alert for both supplies');
  assert.match(b[0].payload.title, /^Bar needs · window side$/); assert.equal(b[0].payload.body, '2 × Ice, 1 × Oranges');
  assert.equal(to(jobs, 'bar').length, 0, 'bartenders never get alerts');
  assert.ok(!jobs.some(j => j.payload.body.includes('Margarita')), 'drinks to the bar send no alert');
  assert.equal((await claim()).length, 0, 'each alert is sent once');
});

test('push: a nudge goes to whoever it waits on; never the bar; late requests go to managers', async () => {
  const sup = (await supplies(barW, [['Limes', 1]])).body.requests[0];
  const dr = (await drink(busser, 'window', 'Mule')).body.request;
  await claim();
  await mgr.call('st_nudge', { p_id: sup.id });
  await mgr.call('st_nudge', { p_id: dr.id });
  let jobs = await claim();
  assert.ok(to(jobs, 'busser').some(j => j.payload.title === 'Nudge from Manager One' && j.payload.body.includes('Limes')));
  assert.equal(to(jobs, 'bar').length, 0, 'a nudge for the bar is on screen only');
  // goes late
  await env.db.query(`update st_requests set created_at = now() - interval '5 minutes' where id = $1`, [dr.id]);
  await env.db.query('select st_sweep()');
  jobs = await claim();
  const m = to(jobs, 'mgr');
  assert.ok(m.some(j => /late request/i.test(j.payload.title) && j.payload.body.includes('Mule') && j.payload.url === 'manager.html'), JSON.stringify(jobs));
  assert.equal(to(jobs, 'runner').length, 0);
});

test('push: a phone stops getting alerts when it logs out or switches to the bar; test goes to that phone only', async () => {
  const r2 = await env.login('2222');
  await sub(r2, 'runner2');
  assert.equal((await r2.call('st_push_test')).status, 200);
  let jobs = await claim();
  assert.equal(jobs.length, 1); assert.deepEqual(jobs[0].subs.map(s => s.endpoint), ['https://web.push.apple.com/dev-runner2']);
  await r2.call('st_logout');
  await env.mgr.call('st_create_request', { p_target: 'run', p_section: null, p_seat: null, p_side: null, p_item_type: 'boxes', p_item_text: 'Boxes', p_quantity: 1, p_transcript_raw: null, p_client_key: null });
  jobs = await claim();
  assert.ok(to(jobs, 'runner').length === 1 && to(jobs, 'runner2').length === 0, 'logged-out phone gets nothing');
  // gone addresses are removed
  await env.db.query(`select st_push_gone(array['https://web.push.apple.com/dev-runner'])`);
  assert.equal((await env.db.query(`select count(*)::int n from st_push_subs where endpoint like '%dev-runner'`)).rows[0].n, 0);
  for (let i = 0; i < 5; i++) await host.call('st_push_test');
  assert.equal((await host.call('st_push_test')).code, 'ST429');
});
