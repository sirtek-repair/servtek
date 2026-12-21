// Request lifecycle. Status flow:
//   open ──(3 min, no DISPATCH/DONE)──▶ escalated
//   open/escalated ──DISPATCH──▶ dispatched
//   open/escalated/dispatched ──DONE──▶ done
//   open/escalated ──cancel (undo)──▶ cancelled
// "Overdue" for the bartender row = older than overdue_minutes and not done (dispatch doesn't matter).
const { db, now } = require('./db');
const cfg = require('./config');

const ITEM_TYPES = ['drink', 'food', 'napkins', 'utensils', 'check', 'other'];
const ACTIVE = ['open', 'escalated', 'dispatched'];
const MAX_TEXT = 200;
const UNDO_WINDOW_MS = 10_000;

class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function createRequest(input, user) {
  const section = cfg.sectionById(input.section);
  if (!section) throw new ApiError(400, 'Unknown section');
  const item_type = String(input.item_type || '');
  if (!ITEM_TYPES.includes(item_type)) throw new ApiError(400, 'Unknown item type');
  const item_text = String(input.item_text || '').trim().slice(0, MAX_TEXT);
  if (!item_text) throw new ApiError(400, 'Item text is empty');
  const transcript_raw = input.transcript_raw ? String(input.transcript_raw).slice(0, 1000) : null;

  // Side comes from the config mapping unless the busser/runner explicitly changed it.
  let side = section.side, side_overridden = 0;
  if (input.side && input.side !== section.side) {
    if (!cfg.sideIds().includes(input.side)) throw new ApiError(400, 'Unknown side');
    side = input.side; side_overridden = 1;
  }

  // client_key makes sends safe to retry: a resend after a dropped response returns the same row.
  const client_key = input.client_key ? String(input.client_key).slice(0, 64) : null;
  if (client_key) {
    const existing = db.prepare('SELECT * FROM requests WHERE client_key = ?').get(client_key);
    if (existing) return { request: existing, duplicate: true };
  }

  const info = db.prepare(`INSERT INTO requests
    (created_at, section, side, side_overridden, item_type, item_text, transcript_raw, created_by, status, client_key)
    VALUES (?,?,?,?,?,?,?,?, 'open', ?)`)
    .run(now(), section.id, side, side_overridden, item_type, item_text, transcript_raw, user.id, client_key);
  return { request: getRequest(info.lastInsertRowid), duplicate: false };
}

const getRequest = id => db.prepare('SELECT * FROM requests WHERE id = ?').get(id);

function mustBeActive(id) {
  const r = getRequest(id);
  if (!r) throw new ApiError(404, 'Request not found');
  if (!ACTIVE.includes(r.status)) throw new ApiError(409, `Request is already ${r.status}`);
  return r;
}

function completeRequest(id, user, allowedSides) {
  const r = mustBeActive(id);
  if (allowedSides && !allowedSides.includes(r.side)) throw new ApiError(403, 'Request belongs to another side');
  db.prepare("UPDATE requests SET status='done', completed_at=?, completed_by=? WHERE id=?").run(now(), user.id, id);
  return getRequest(id);
}

function dispatchRequest(id, user) {
  const r = mustBeActive(id);
  if (r.dispatched_at) return r; // second tap is a no-op; keep the first time
  db.prepare("UPDATE requests SET status='dispatched', dispatched_at=?, dispatched_by=? WHERE id=?").run(now(), user.id, id);
  return getRequest(id);
}

// Undo for a mistaken one-tap send: creator only, within a few seconds, before anyone acted on it.
function cancelRequest(id, user) {
  const r = mustBeActive(id);
  const isManager = user.role === 'manager';
  if (!isManager) {
    if (r.created_by !== user.id) throw new ApiError(403, 'Only the sender can undo');
    if (Date.now() - Date.parse(r.created_at) > UNDO_WINDOW_MS) throw new ApiError(409, 'Too late to undo');
    if (r.dispatched_at) throw new ApiError(409, 'Already dispatched');
  }
  db.prepare("UPDATE requests SET status='cancelled', cancelled_at=?, cancelled_by=? WHERE id=?").run(now(), user.id, id);
  return getRequest(id);
}

// Marks open requests escalated once they pass the overdue threshold without DISPATCH or DONE.
function escalationSweep() {
  const cutoff = new Date(Date.now() - cfg.overdueMs()).toISOString();
  return db.prepare("UPDATE requests SET status='escalated', escalated_at=? WHERE status='open' AND created_at <= ?")
    .run(now(), cutoff).changes;
}

// Active requests, oldest first, with display labels added.
function listActive() {
  const c = cfg.getConfig();
  const sectionLabel = Object.fromEntries(c.sections.map(s => [s.id, s.label]));
  const rows = db.prepare(`SELECT r.*, u.display_name AS created_by_name
    FROM requests r JOIN users u ON u.id = r.created_by
    WHERE r.status IN ('open','escalated','dispatched') ORDER BY r.created_at ASC, r.id ASC`).all();
  const overdueMs = cfg.overdueMs(), t = Date.now();
  return rows.map(r => ({
    id: r.id, created_at: r.created_at, section: r.section, section_label: sectionLabel[r.section] || r.section,
    side: r.side, side_label: c.sides[r.side]?.label || r.side, side_overridden: !!r.side_overridden,
    item_type: r.item_type, item_text: r.item_text, created_by: r.created_by, created_by_name: r.created_by_name,
    dispatched_at: r.dispatched_at, escalated_at: r.escalated_at, status: r.status,
    overdue: t - Date.parse(r.created_at) > overdueMs,
  }));
}

module.exports = { ITEM_TYPES, ApiError, createRequest, completeRequest, dispatchRequest, cancelRequest, escalationSweep, listActive, getRequest, UNDO_WINDOW_MS };
