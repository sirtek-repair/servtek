// Boots the server on a random port with a temp database and a temp copy of the config.
const fs = require('fs');
const os = require('os');
const path = require('path');

function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'servtek-test-'));
  fs.mkdirSync(path.join(dir, 'config'));
  for (const f of ['servtek.config.json', 'drinks.json'])
    fs.copyFileSync(path.join(__dirname, '..', 'config', f), path.join(dir, 'config', f));
  process.env.SERVTEK_DB = path.join(dir, 'test.db');
  process.env.SERVTEK_CONFIG_DIR = path.join(dir, 'config');
  process.env.SERVTEK_SECRET = 'test-secret';
  process.env.SERVTEK_PRESENCE_GRACE_MS = '300';
  const { start, sweep } = require('../server');
  const { createUser } = require('../src/auth');
  const { db } = require('../src/db');
  const users = [['busser1', 'busser'], ['runner1', 'runner'], ['host1', 'host'], ['barW', 'bartender'], ['barL', 'bartender'], ['mgr', 'manager']];
  for (const [u, r] of users) createUser({ username: u, role: r, pin: '1234' });
  const server = start(0);
  const base = () => `http://127.0.0.1:${server.address().port}`;
  return { dir, server, base, db, sweep };
}

async function login(base, username, side) {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, pin: '1234', side }) });
  if (!r.ok) throw new Error(`login ${username}: ${r.status} ${await r.text()}`);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const call = async (method, p, body) => {
    const res = await fetch(base + '/api' + p, { method, headers: { cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { cookie, get: p => call('GET', p), post: (p, b) => call('POST', p, b || {}) };
}

// Opens the SSE stream; returns { next(pred) -> snapshot, close() }.
async function stream(base, cookie) {
  const ctrl = new AbortController();
  const res = await fetch(base + '/api/stream', { headers: { cookie }, signal: ctrl.signal });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const queue = [];
  let waiter = null;
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = chunk.split('\n').find(l => l.startsWith('data: '));
          if (!line) continue;
          const msg = JSON.parse(line.slice(6));
          if (msg.type !== 'snapshot') continue;
          queue.push(msg);
          if (waiter) waiter();
        }
      }
    } catch { /* aborted */ }
  })();
  async function next(pred = () => true, timeout = 3000) {
    const end = Date.now() + timeout;
    for (;;) {
      const idx = queue.findIndex(pred);
      if (idx >= 0) return queue.splice(0, idx + 1).pop();
      queue.length = 0;
      if (Date.now() > end) throw new Error('timed out waiting for snapshot');
      await new Promise(r => { waiter = r; setTimeout(r, 100); });
    }
  }
  return { next, close: () => ctrl.abort() };
}

module.exports = { boot, login, stream };
