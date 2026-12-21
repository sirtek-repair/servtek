// Live updates over Server-Sent Events. Each connected screen gets a snapshot scoped to
// its role whenever anything changes, plus a heartbeat so it can detect a dropped connection.
// Bartender presence (which sides have an iPad connected) drives the COVERING flag.
const cfg = require('./config');
const { listActive } = require('./requests');

const HEARTBEAT_MS = 5000;
const PRESENCE_GRACE_MS = Number(process.env.SERVTEK_PRESENCE_GRACE_MS) || 20000; // a brief reconnect shouldn't flip a side to "uncovered"

const clients = new Set();
const lastSeenBySide = {}; // side -> ms when last bartender connection for it closed

function staffedSides() {
  const t = Date.now();
  const staffed = new Set();
  for (const c of clients) if (c.user.role === 'bartender' && c.user.side) staffed.add(c.user.side);
  for (const [side, ts] of Object.entries(lastSeenBySide)) if (t - ts < PRESENCE_GRACE_MS) staffed.add(side);
  return staffed;
}

function presence() {
  const staffed = staffedSides();
  return Object.fromEntries(cfg.sideIds().map(id => [id, staffed.has(id)]));
}

// Sides a bartender iPad should show: its own, plus any side with no bartender logged in.
function sidesFor(user) {
  const staffed = staffedSides();
  const covering = cfg.sideIds().filter(id => id !== user.side && !staffed.has(id));
  return { own: user.side, covering };
}

function snapshotFor(user, active) {
  const base = { type: 'snapshot', server_now: new Date().toISOString(), presence: presence(), config_version: configVersion() };
  if (user.role === 'bartender') {
    const { own, covering } = sidesFor(user);
    const requests = active.filter(r => r.side === own || covering.includes(r.side))
      .map(r => ({ ...r, covering: r.side !== own }));
    return { ...base, side: own, covering_sides: covering, requests };
  }
  if (user.role === 'host' || user.role === 'manager') return { ...base, requests: active };
  // busser/runner: only the requests they sent, so they can see how long each has been waiting
  return { ...base, requests: active.filter(r => r.created_by === user.id) };
}

function configVersion() {
  // Changes whenever either config file is reloaded, so clients refetch /api/config.
  return hash(JSON.stringify(cfg.publicConfig()));
}
function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }

function write(c, obj) {
  try { c.res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* closed; cleanup happens on 'close' */ }
}

function broadcast() {
  const active = listActive();
  for (const c of clients) write(c, snapshotFor(c.user, active));
}

function connect(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  const client = { res, user: req.user };
  const wasStaffed = req.user.role === 'bartender' && staffedSides().has(req.user.side);
  clients.add(client);
  if (req.user.role === 'bartender' && !wasStaffed) broadcast(); // other iPad stops covering
  else write(client, snapshotFor(req.user, listActive()));

  req.on('close', () => {
    clients.delete(client);
    if (req.user.role === 'bartender' && req.user.side) {
      lastSeenBySide[req.user.side] = Date.now();
      // After the grace period, re-broadcast so the other iPad starts covering if nobody came back.
      setTimeout(broadcast, PRESENCE_GRACE_MS + 500).unref();
    }
  });
}

let timer;
function start() {
  timer = setInterval(() => {
    const ts = new Date().toISOString();
    for (const c of clients) write(c, { type: 'ping', server_now: ts });
  }, HEARTBEAT_MS);
  timer.unref();
}

module.exports = { connect, broadcast, start, presence, sidesFor, clientCount: () => clients.size };
