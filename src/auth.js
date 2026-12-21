// Staff login: username + PIN, one account per person, each with a role.
// Session is an HMAC-signed cookie (no session table to clean up).
// A bartender's cookie also carries the bar side that iPad is logged in to.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { db, now } = require('./db');

const ROLES = ['busser', 'runner', 'host', 'bartender', 'manager'];
const COOKIE = 'servtek_session';
const SESSION_HOURS = 16; // one service night

function loadSecret() {
  if (process.env.SERVTEK_SECRET) return process.env.SERVTEK_SECRET;
  const file = process.env.SERVTEK_SECRET_FILE || path.join(__dirname, '..', 'data', 'session.secret');
  try { return fs.readFileSync(file, 'utf8').trim(); } catch {
    const s = crypto.randomBytes(32).toString('hex');
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, s, { mode: 0o600 }); } catch {}
    return s;
  }
}
const SECRET = loadSecret();

function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pin), salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}
function checkPin(pin, stored) {
  const [saltHex, hashHex] = stored.split(':');
  const hash = crypto.scryptSync(String(pin), Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

function createUser({ username, display_name, role, pin }) {
  if (!ROLES.includes(role)) throw new Error(`role must be one of ${ROLES.join(', ')}`);
  if (!/^\d{4,8}$/.test(String(pin))) throw new Error('PIN must be 4–8 digits');
  return db.prepare('INSERT INTO users (username, display_name, role, pin_hash, created_at) VALUES (?,?,?,?,?)')
    .run(username, display_name || username, role, hashPin(pin), now()).lastInsertRowid;
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}
function verify(token) {
  if (!token || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expect = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (mac.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

// Attaches req.user = { id, username, display_name, role, side } or null.
function sessionMiddleware(req, res, next) {
  const p = verify(parseCookies(req)[COOKIE]);
  req.user = null;
  if (p) {
    const u = db.prepare('SELECT id, username, display_name, role FROM users WHERE id = ? AND active = 1').get(p.uid);
    if (u) req.user = { ...u, side: p.side || null };
  }
  next();
}

function setSessionCookie(req, res, user, side) {
  const token = sign({ uid: user.id, side: side || null, exp: Date.now() + SESSION_HOURS * 3600e3 });
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}${secure ? '; Secure' : ''}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}

function login(username, pin) {
  const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(String(username || '').trim());
  if (!u || !checkPin(pin, u.pin_hash)) return null;
  return { id: u.id, username: u.username, display_name: u.display_name, role: u.role };
}

// requireRole('busser','runner') → 401 if not logged in, 403 if wrong role.
const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not logged in' });
  if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({ error: 'Not allowed for your role' });
  next();
};

module.exports = { ROLES, createUser, login, sessionMiddleware, setSessionCookie, clearSessionCookie, requireRole, parseCookies };
