// ServTek server: Express + SQLite + Server-Sent Events. Run with `npm start`.
const path = require('path');
const express = require('express');
const auth = require('./src/auth');
const cfg = require('./src/config');
const reqs = require('./src/requests');
const live = require('./src/live');
const reports = require('./src/reports');
const { nightOf, isNight } = require('./src/time');

const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use(auth.sessionMiddleware);

const HOME = { busser: '/entry', runner: '/entry', bartender: '/bar', host: '/host', manager: '/manager' };

// ---- pages ----
const page = (file, roles) => (req, res) => {
  if (!req.user) return res.redirect('/');
  if (roles && !roles.includes(req.user.role)) return res.redirect(HOME[req.user.role]);
  res.sendFile(path.join(__dirname, 'public', file));
};
app.get('/', (req, res) => req.user ? res.redirect(HOME[req.user.role]) : res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.get('/entry', page('entry.html', ['busser', 'runner', 'manager']));
app.get('/bar', page('bar.html', ['bartender']));
app.get('/host', page('host.html', ['host', 'manager']));
app.get('/manager', page('manager.html', ['manager']));
app.get('/fallback-sheet', require('./src/fallback-sheet'));
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: 0 }));

// ---- api ----
const api = express.Router();
const wrap = fn => (req, res) => {
  try { fn(req, res); } catch (e) {
    if (e instanceof reqs.ApiError || (e.status >= 400 && e.status < 500)) return res.status(e.status).json({ error: e.message });
    console.error(e); res.status(500).json({ error: 'Server error' });
  }
};

api.get('/health', (req, res) => res.json({ ok: true, server_now: new Date().toISOString() }));

api.post('/login', wrap((req, res) => {
  const { username, pin, side } = req.body || {};
  const user = auth.login(username, pin);
  if (!user) return res.status(401).json({ error: 'Wrong name or PIN' });
  let chosenSide = null;
  if (user.role === 'bartender') {
    if (!cfg.sideIds().includes(side)) return res.status(400).json({ error: 'Pick the bar side for this iPad', need_side: true, sides: cfg.publicConfig().sides });
    chosenSide = side;
  }
  auth.setSessionCookie(req, res, user, chosenSide);
  res.json({ user: { ...user, side: chosenSide }, home: HOME[user.role] });
}));

api.post('/logout', (req, res) => { auth.clearSessionCookie(res); res.json({ ok: true }); });
api.get('/me', auth.requireRole(), (req, res) => res.json({ user: req.user, home: HOME[req.user.role] }));
api.get('/config', auth.requireRole(), (req, res) => res.json(cfg.publicConfig()));
api.get('/stream', auth.requireRole(), (req, res) => live.connect(req, res));

api.post('/requests', auth.requireRole('busser', 'runner', 'manager'), wrap((req, res) => {
  const { request, duplicate } = reqs.createRequest(req.body || {}, req.user);
  if (!duplicate) live.broadcast();
  res.status(duplicate ? 200 : 201).json({ request, duplicate, undo_ms: reqs.UNDO_WINDOW_MS });
}));

api.post('/requests/:id/done', auth.requireRole('bartender', 'manager'), wrap((req, res) => {
  let allowed = null;
  if (req.user.role === 'bartender') {
    const { own, covering } = live.sidesFor(req.user);
    allowed = [own, ...covering];
  }
  const r = reqs.completeRequest(Number(req.params.id), req.user, allowed);
  live.broadcast();
  res.json({ request: r });
}));

api.post('/requests/:id/dispatch', auth.requireRole('host', 'manager'), wrap((req, res) => {
  const r = reqs.dispatchRequest(Number(req.params.id), req.user);
  live.broadcast();
  res.json({ request: r });
}));

api.post('/requests/:id/cancel', auth.requireRole('busser', 'runner', 'manager'), wrap((req, res) => {
  const r = reqs.cancelRequest(Number(req.params.id), req.user);
  live.broadcast();
  res.json({ request: r });
}));

// ---- optional "server visited in 5 min?" (host or manager) ----
api.post('/requests/:id/visit-check', auth.requireRole('host', 'manager'), wrap((req, res) => {
  const answer = req.body?.answer ?? null;
  reports.setVisitCheck(Number(req.params.id), answer, req.user);
  res.json({ ok: true, answer });
}));

// ---- manager ----
const mgr = auth.requireRole('manager');
const nightParam = req => {
  const n = req.query.night || nightOf(new Date().toISOString());
  if (!isNight(n)) throw new reqs.ApiError(400, 'night must be YYYY-MM-DD');
  return n;
};
api.get('/manager/night', mgr, (req, res) => res.json({ night: nightOf(new Date().toISOString()) }));
api.get('/manager/report', mgr, wrap((req, res) => res.json(reports.report(nightParam(req)))));
api.get('/manager/requests', mgr, wrap((req, res) => {
  const night = nightParam(req);
  res.json({ night, requests: reports.nightRows(night, { includeCancelled: true }).map(r => ({
    id: r.id, created_at: r.created_at, hour_block: r.hour_block, section_label: r.section_label, side_label: r.side_label,
    item_type: r.item_type, item_text: r.item_text, transcript_raw: r.transcript_raw, created_by_name: r.created_by_name,
    status: r.status, escalated_at: r.escalated_at, host_response_sec: r.host_response_sec,
    bartender_completion_sec: r.bartender_completion_sec, visit_check: r.visit_check })) });
}));
const csvSend = (fn, name) => wrap((req, res) => {
  const night = nightParam(req);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="servtek-${name}-${night}.csv"`);
  res.send('\ufeff' + fn(night)); // BOM so Excel reads the file as UTF-8
});
api.get('/manager/export/requests.csv', mgr, csvSend(reports.requestsCsv, 'requests'));
api.get('/manager/export/report.csv', mgr, csvSend(reports.reportCsv, 'report'));
api.get('/manager/reconcile', mgr, wrap((req, res) => res.json(reports.reconcile(nightParam(req)))));
api.post('/manager/toast-count', mgr, wrap((req, res) => {
  reports.setToastCount(req.body || {}, req.user);
  res.json(reports.reconcile(req.body.night));
}));

app.use('/api', api);

// ---- background: escalate overdue requests ----
function sweep() {
  try { if (reqs.escalationSweep() > 0) live.broadcast(); } catch (e) { console.error('[sweep]', e); }
}

function start(port = Number(process.env.PORT) || 3000) {
  cfg.getConfig(); cfg.getDrinks(); // fail fast on a broken config at boot
  live.start();
  setInterval(sweep, 5000).unref();
  return app.listen(port, () => console.log(`ServTek listening on http://localhost:${port}`));
}

if (require.main === module) start();
module.exports = { app, start, sweep };
