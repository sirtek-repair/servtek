const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { boot, login, stream } = require('./helpers');

const env = boot();
const base = env.base();
test.after(() => env.server.close());

test('busser sends a drink to WINDOW SIDE; side comes from config; timestamps are server-generated', async () => {
  const busser = await login(base, 'busser1');
  const before = Date.now();
  const r = await busser.post('/requests', {
    section: 'window_tables', item_type: 'drink', item_text: 'Margarita',
    created_at: '1999-01-01T00:00:00.000Z', completed_at: '1999-01-01T00:00:00.000Z', status: 'done', // must be ignored
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.request.side, 'window');
  assert.equal(r.body.request.status, 'open');
  assert.equal(r.body.request.completed_at, null);
  const created = Date.parse(r.body.request.created_at);
  assert.ok(created >= before - 5 && created <= Date.now() + 5, 'created_at is the server time');
});

test('WINDOW SIDE iPad sees only WINDOW SIDE requests; DONE removes the row and records completed_at', async () => {
  const busser = await login(base, 'busser1');
  const barW = await login(base, 'barW', 'window');
  const barL = await login(base, 'barL', 'left');
  const sW = await stream(base, barW.cookie);
  const sL = await stream(base, barL.cookie); // both sides staffed, so no covering
  await sL.next();
  const w = (await busser.post('/requests', { section: 'window_bar', item_type: 'drink', item_text: 'Negroni' })).body.request;
  const l = (await busser.post('/requests', { section: 'tables', item_type: 'napkins', item_text: 'Napkins' })).body.request;

  const snap = await sW.next(s => s.requests.some(r => r.id === w.id));
  assert.equal(snap.side, 'window');
  assert.ok(snap.requests.every(r => r.side === 'window'), 'only window-side rows');
  assert.ok(!snap.requests.some(r => r.id === l.id));
  assert.deepEqual(snap.covering_sides, []);
  // oldest first
  const times = snap.requests.map(r => r.created_at);
  assert.deepEqual(times, [...times].sort());

  // Window bartender cannot clear a left-side request while left is staffed.
  assert.equal((await barW.post(`/requests/${l.id}/done`)).status, 403);

  const done = await barW.post(`/requests/${w.id}/done`);
  assert.equal(done.status, 200);
  assert.equal(done.body.request.status, 'done');
  assert.ok(done.body.request.completed_at);
  assert.ok(done.body.request.completed_by);
  const after = await sW.next(s => !s.requests.some(r => r.id === w.id));
  assert.ok(after);
  // DONE twice is a clean conflict, not a crash
  assert.equal((await barW.post(`/requests/${w.id}/done`)).status, 409);
  sW.close(); sL.close();
});

test('a side with no bartender logged in shows on the other iPad flagged COVERING', async () => {
  const busser = await login(base, 'busser1');
  const barW = await login(base, 'barW', 'window');
  // The left iPad from the previous test disconnected; wait out the (shortened) grace period.
  await new Promise(r => setTimeout(r, 900));
  const sW = await stream(base, barW.cookie);
  const req = (await busser.post('/requests', { section: 'outdoor', item_type: 'check', item_text: 'Check' })).body.request;
  assert.equal(req.side, 'left');
  const snap = await sW.next(s => s.requests.some(r => r.id === req.id));
  const row = snap.requests.find(r => r.id === req.id);
  assert.equal(row.covering, true);
  assert.deepEqual(snap.covering_sides, ['left']);
  assert.equal((await barW.post(`/requests/${req.id}/done`)).status, 200, 'covering iPad can clear it');
  sW.close();
});

test('requests over 3 minutes are overdue and escalate; host and manager see them', async () => {
  const busser = await login(base, 'busser1');
  const host = await login(base, 'host1');
  const r = (await busser.post('/requests', { section: 'bar', item_type: 'food', item_text: 'Fries' })).body.request;
  env.db.prepare('UPDATE requests SET created_at=? WHERE id=?').run(new Date(Date.now() - 3 * 60000 - 1000).toISOString(), r.id);
  env.sweep();
  const s = await stream(base, host.cookie);
  const snap = await s.next(x => x.requests.some(q => q.id === r.id));
  const row = snap.requests.find(q => q.id === r.id);
  assert.equal(row.status, 'escalated');
  assert.equal(row.overdue, true);
  assert.ok(row.escalated_at);
  const mgr = await login(base, 'mgr');
  const ms = await stream(base, mgr.cookie);
  assert.ok((await ms.next()).requests.some(q => q.id === r.id && q.status === 'escalated'));
  // DISPATCH records dispatched_at (server time)
  const d = await host.post(`/requests/${r.id}/dispatch`);
  assert.equal(d.body.request.status, 'dispatched');
  assert.ok(d.body.request.dispatched_at);
  s.close(); ms.close();
});

test('resending with the same client_key never creates a duplicate', async () => {
  const busser = await login(base, 'busser1');
  const body = { section: 'tables', item_type: 'utensils', item_text: 'Utensils', client_key: 'abc-123' };
  const a = await busser.post('/requests', body);
  const b = await busser.post('/requests', body);
  assert.equal(a.status, 201); assert.equal(b.status, 200);
  assert.equal(a.body.request.id, b.body.request.id);
  assert.equal(env.db.prepare("SELECT COUNT(*) n FROM requests WHERE client_key='abc-123'").get().n, 1);
});

test('busser can change the side; transcript_raw is stored next to the final text', async () => {
  const busser = await login(base, 'busser1');
  const r = await busser.post('/requests', { section: 'tables', side: 'window', item_type: 'drink', item_text: 'two Margarita no salt', transcript_raw: 'two marguerites no salt' });
  assert.equal(r.body.request.side, 'window');
  assert.equal(r.body.request.side_overridden, 1);
  assert.equal(r.body.request.transcript_raw, 'two marguerites no salt');
  assert.equal(r.body.request.item_text, 'two Margarita no salt');
});

test('undo: sender can cancel within the window; others cannot', async () => {
  const busser = await login(base, 'busser1');
  const runner = await login(base, 'runner1');
  const r = (await busser.post('/requests', { section: 'bar', item_type: 'drink', item_text: 'Water' })).body.request;
  assert.equal((await runner.post(`/requests/${r.id}/cancel`)).status, 403);
  const c = await busser.post(`/requests/${r.id}/cancel`);
  assert.equal(c.body.request.status, 'cancelled');
});

test('role checks: bartender cannot create, busser cannot DONE, logged-out gets 401', async () => {
  const bar = await login(base, 'barW', 'window');
  const busser = await login(base, 'busser1');
  assert.equal((await bar.post('/requests', { section: 'bar', item_type: 'drink', item_text: 'x' })).status, 403);
  assert.equal((await busser.post('/requests/1/done')).status, 403);
  assert.equal((await fetch(base + '/api/config')).status, 401);
  const noSide = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'barW', pin: '1234' }) });
  assert.equal(noSide.status, 400, 'bartender must pick a side');
});

test('editing the config file remaps sections without a restart; a broken edit keeps the last good config', async () => {
  const file = path.join(env.dir, 'config', 'servtek.config.json');
  const orig = fs.readFileSync(file, 'utf8');
  const c = JSON.parse(orig);
  c.sections.find(s => s.id === 'outdoor').side = 'window';
  fs.writeFileSync(file, JSON.stringify(c));
  fs.utimesSync(file, new Date(), new Date(Date.now() + 2000));
  const busser = await login(base, 'busser1');
  let r = await busser.post('/requests', { section: 'outdoor', item_type: 'drink', item_text: 'Soda' });
  assert.equal(r.body.request.side, 'window');

  fs.writeFileSync(file, '{ not json');
  fs.utimesSync(file, new Date(), new Date(Date.now() + 4000));
  r = await busser.post('/requests', { section: 'outdoor', item_type: 'drink', item_text: 'Soda' });
  assert.equal(r.status, 201);
  assert.equal(r.body.request.side, 'window', 'still using last good config');
  fs.writeFileSync(file, orig);
  fs.utimesSync(file, new Date(), new Date(Date.now() + 6000));
});

test('host DISPATCH: records server time once, stops escalation, stays listed until DONE', async () => {
  const busser = await login(base, 'busser1');
  const host = await login(base, 'host1');
  const r = (await busser.post('/requests', { section: 'window_tables', item_type: 'drink', item_text: 'Water' })).body.request;
  const before = Date.now();
  const d1 = await host.post(`/requests/${r.id}/dispatch`);
  assert.equal(d1.status, 200);
  assert.ok(Math.abs(Date.parse(d1.body.request.dispatched_at) - before) < 2000);
  const d2 = await host.post(`/requests/${r.id}/dispatch`);
  assert.equal(d2.body.request.dispatched_at, d1.body.request.dispatched_at, 'second tap keeps the first time');
  // Aged past 3 min but dispatched: not escalated.
  env.db.prepare('UPDATE requests SET created_at=? WHERE id=?').run(new Date(Date.now() - 4 * 60000).toISOString(), r.id);
  env.sweep();
  const s = await stream(base, host.cookie);
  const snap = await s.next(x => x.requests.some(q => q.id === r.id));
  assert.equal(snap.requests.find(q => q.id === r.id).status, 'dispatched');
  // Busser and bartender cannot dispatch.
  assert.equal((await busser.post(`/requests/${r.id}/dispatch`)).status, 403);
  // DONE removes it from the host list.
  const barW = await login(base, 'barW', 'window');
  await barW.post(`/requests/${r.id}/done`);
  assert.ok(await s.next(x => !x.requests.some(q => q.id === r.id)));
  assert.equal((await host.post(`/requests/${r.id}/dispatch`)).status, 409);
  s.close();
});

test('busser/runner live view: only their own open requests, gone after DONE', async () => {
  const busser = await login(base, 'busser1');
  const runner = await login(base, 'runner1');
  const mine = (await busser.post('/requests', { section: 'window_bar', item_type: 'drink', item_text: 'Mine' })).body.request;
  const theirs = (await runner.post('/requests', { section: 'window_bar', item_type: 'drink', item_text: 'Theirs' })).body.request;
  const s = await stream(base, busser.cookie);
  const snap = await s.next(x => x.requests.some(r => r.id === mine.id));
  assert.ok(!snap.requests.some(r => r.id === theirs.id), 'no other staff requests');
  assert.ok(snap.requests.every(r => r.created_by === snap.requests[0].created_by));
  assert.ok(snap.requests.find(r => r.id === mine.id).created_at, 'has created_at for the timer');
  const mgr = await login(base, 'mgr');
  await mgr.post(`/requests/${mine.id}/done`);
  assert.ok(await s.next(x => !x.requests.some(r => r.id === mine.id)));
  s.close();
});
