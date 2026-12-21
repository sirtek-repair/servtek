// Manager reports, CSV export, Toast reconciliation and visit checks.
// Intervals per request:
//   host response        = created_at → dispatched_at
//   bartender completion = created_at → completed_at
// Cancelled (undone) requests are left out of every count.
const { db, now } = require('./db');
const cfg = require('./config');
const T = require('./time');

const secs = (a, b) => (a && b ? Math.max(0, (Date.parse(b) - Date.parse(a)) / 1000) : null);

function median(sorted) {
  const n = sorted.length; if (!n) return null;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}
// Nearest-rank percentile: the smallest value with at least p% of values at or below it.
function percentile(sorted, p) {
  const n = sorted.length; if (!n) return null;
  return sorted[Math.max(0, Math.ceil((p / 100) * n) - 1)];
}
function stats(values) {
  const v = values.filter(x => x != null).sort((a, b) => a - b);
  return { n: v.length, median: median(v), p90: percentile(v, 90) };
}

// All requests of a night with derived fields. includeCancelled for the CSV only.
function nightRows(night, { includeCancelled = false } = {}) {
  const c = cfg.getConfig();
  const { from, to } = T.nightQueryRange(night);
  const rows = db.prepare(`
    SELECT r.*, cu.display_name AS created_by_name, cu.role AS created_by_role,
           du.display_name AS dispatched_by_name, xu.display_name AS completed_by_name,
           (SELECT answer FROM visit_checks v WHERE v.request_id = r.id ORDER BY v.id DESC LIMIT 1) AS visit_check
    FROM requests r
    JOIN users cu ON cu.id = r.created_by
    LEFT JOIN users du ON du.id = r.dispatched_by
    LEFT JOIN users xu ON xu.id = r.completed_by
    WHERE r.created_at >= ? AND r.created_at < ? ORDER BY r.created_at, r.id`).all(from, to);
  const sectionLabel = Object.fromEntries(c.sections.map(s => [s.id, s.label]));
  return rows
    .filter(r => T.nightOf(r.created_at, c) === night && (includeCancelled || r.status !== 'cancelled'))
    .map(r => ({
      ...r,
      night,
      hour_block: T.hourBlockOf(r.created_at, c),
      section_label: sectionLabel[r.section] || r.section,
      side_label: c.sides[r.side]?.label || r.side,
      host_response_sec: secs(r.created_at, r.dispatched_at),
      bartender_completion_sec: secs(r.created_at, r.completed_at),
    }));
}

function blockLabels(rows) {
  const labels = (cfg.getConfig().hour_blocks || []).map(b => b.label);
  if (rows.some(r => r.hour_block === 'Other')) labels.push('Other');
  return labels;
}

function summarize(key, label, rows) {
  return {
    key, label,
    count: rows.length,
    dispatched: rows.filter(r => r.dispatched_at).length,
    done: rows.filter(r => r.completed_at).length,
    escalated: rows.filter(r => r.escalated_at).length,
    host: stats(rows.map(r => r.host_response_sec)),
    bartender: stats(rows.map(r => r.bartender_completion_sec)),
  };
}

function groupBy(rows, keyFn, order) {
  const map = new Map();
  for (const r of rows) { const k = keyFn(r); if (!map.has(k)) map.set(k, []); map.get(k).push(r); }
  const keys = order ? [...order.filter(k => map.has(k)), ...[...map.keys()].filter(k => !order.includes(k))] : [...map.keys()];
  return keys.map(k => map.get(k));
}

function report(night) {
  const c = cfg.getConfig();
  const rows = nightRows(night);
  const staffRows = rows.filter(r => r.created_by_role === 'busser' || r.created_by_role === 'runner' || r.created_by_role === 'manager');
  return {
    night,
    overall: summarize('*', 'All requests', rows),
    by_section: groupBy(rows, r => r.section, c.sections.map(s => s.id)).map(g => summarize(g[0].section, g[0].section_label, g)),
    by_side: groupBy(rows, r => r.side, Object.keys(c.sides)).map(g => summarize(g[0].side, g[0].side_label, g)),
    by_hour_block: groupBy(rows, r => r.hour_block, blockLabels(rows)).map(g => summarize(g[0].hour_block, g[0].hour_block, g)),
    by_staff: groupBy(staffRows, r => r.created_by, null)
      .map(g => summarize(String(g[0].created_by), `${g[0].created_by_name} (${g[0].created_by_role})`, g))
      .sort((a, b) => a.label.localeCompare(b.label)),
  };
}

// ---------- CSV ----------
function csvCell(v) {
  if (v == null) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheets running text as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const toCsv = (header, rows) => [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const round1 = x => (x == null ? null : Math.round(x * 10) / 10);

function requestsCsv(night) {
  const c = cfg.getConfig();
  const header = ['id', 'night', 'hour_block', 'created_at_utc', 'created_local', 'section', 'side', 'side_changed_by_sender',
    'item_type', 'item_text', 'transcript_raw', 'created_by', 'created_by_role', 'dispatched_at_utc', 'dispatched_by',
    'completed_at_utc', 'completed_by', 'escalated_at_utc', 'cancelled_at_utc', 'status',
    'host_response_sec', 'bartender_completion_sec', 'server_visited_5min'];
  const rows = nightRows(night, { includeCancelled: true }).map(r => [
    r.id, r.night, r.hour_block, r.created_at, T.localTime(r.created_at, c), r.section_label, r.side_label, r.side_overridden ? 'yes' : 'no',
    r.item_type, r.item_text, r.transcript_raw, r.created_by_name, r.created_by_role, r.dispatched_at, r.dispatched_by_name,
    r.completed_at, r.completed_by_name, r.escalated_at, r.cancelled_at, r.status,
    round1(r.host_response_sec), round1(r.bartender_completion_sec), r.visit_check]);
  return toCsv(header, rows);
}

function reportCsv(night) {
  const rep = report(night);
  const header = ['night', 'group', 'value', 'count', 'dispatched', 'done', 'escalated',
    'host_n', 'host_median_sec', 'host_p90_sec', 'bartender_n', 'bartender_median_sec', 'bartender_p90_sec'];
  const line = (group, s) => [night, group, s.label, s.count, s.dispatched, s.done, s.escalated,
    s.host.n, round1(s.host.median), round1(s.host.p90), s.bartender.n, round1(s.bartender.median), round1(s.bartender.p90)];
  const rows = [line('overall', rep.overall),
    ...rep.by_section.map(s => line('section', s)), ...rep.by_side.map(s => line('side', s)),
    ...rep.by_hour_block.map(s => line('hour_block', s)), ...rep.by_staff.map(s => line('busser_runner', s))];
  return toCsv(header, rows);
}

// ---------- Toast reconciliation ----------
// Grid of sides × hour blocks, plus totals ('*'). The manager enters Toast counts in any cells
// they have; ServTek drink requests are counted for every cell. A difference other than 0 is flagged.
function reconcile(night) {
  const c = cfg.getConfig();
  const drinks = nightRows(night).filter(r => r.item_type === 'drink');
  const blocks = [...blockLabels(drinks), '*'];
  const sides = [...Object.keys(c.sides), '*'];
  const toast = {};
  for (const t of db.prepare('SELECT side, hour_block, drink_count FROM toast_counts WHERE night = ?').all(night))
    toast[`${t.side}|${t.hour_block}`] = t.drink_count;
  const cells = {};
  for (const s of sides) {
    cells[s] = {};
    for (const b of blocks) {
      const servtek = drinks.filter(r => (s === '*' || r.side === s) && (b === '*' || r.hour_block === b)).length;
      const t = toast[`${s}|${b}`];
      const diff = t == null ? null : t - servtek;
      cells[s][b] = { servtek, toast: t ?? null, diff, flag: diff != null && diff !== 0 };
    }
  }
  return {
    night, blocks, cells,
    sides: sides.map(id => ({ id, label: id === '*' ? 'Whole night' : c.sides[id].label })),
    flagged: Object.values(cells).flatMap(r => Object.values(r)).filter(x => x.flag).length,
  };
}

function setToastCount({ night, side, hour_block, drink_count }, user) {
  const c = cfg.getConfig();
  if (!T.isNight(night)) throw Object.assign(new Error('Bad night date'), { status: 400 });
  if (side !== '*' && !c.sides[side]) throw Object.assign(new Error('Unknown side'), { status: 400 });
  const blocks = [...(c.hour_blocks || []).map(b => b.label), 'Other', '*'];
  if (!blocks.includes(hour_block)) throw Object.assign(new Error('Unknown hour block'), { status: 400 });
  if (drink_count === null || drink_count === '') {
    db.prepare('DELETE FROM toast_counts WHERE night=? AND side=? AND hour_block=?').run(night, side, hour_block);
    return;
  }
  const n = Number(drink_count);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw Object.assign(new Error('Count must be a whole number, 0 or more'), { status: 400 });
  db.prepare(`INSERT INTO toast_counts (night, side, hour_block, drink_count, entered_by, entered_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(night, side, hour_block) DO UPDATE SET drink_count=excluded.drink_count, entered_by=excluded.entered_by, entered_at=excluded.entered_at`)
    .run(night, side, hour_block, n, user.id, now());
}

// ---------- "Server visited in 5 min?" ----------
// Optional, one answer per request (a new answer replaces the old one). Not used for dispatch.
const VISIT_ANSWERS = ['yes', 'no', '10+'];
const setVisitCheck = db.transaction((requestId, answer, user) => {
  if (!VISIT_ANSWERS.includes(answer) && answer !== null) throw Object.assign(new Error('Answer must be yes, no or 10+'), { status: 400 });
  if (!db.prepare('SELECT 1 FROM requests WHERE id=?').get(requestId)) throw Object.assign(new Error('Request not found'), { status: 404 });
  db.prepare('DELETE FROM visit_checks WHERE request_id=?').run(requestId);
  if (answer) db.prepare('INSERT INTO visit_checks (request_id, answer, recorded_by, recorded_at) VALUES (?,?,?,?)').run(requestId, answer, user.id, now());
});

module.exports = { stats, median, percentile, nightRows, report, requestsCsv, reportCsv, reconcile, setToastCount, setVisitCheck, VISIT_ANSWERS };
