// Report math and CSV, run in the manager's browser on the rows
// returned by st_requests_between. Works in the browser (window.ServTekReports) and in Node (tests).
//   host dispatch = created_at → dispatched_at (runner → host requests)
//   runner on the way = created_at → dispatched_at (host → runner requests; CSV only)
//   time to done  = created_at → completed_at (every flow)
//   dispatched → done = dispatched_at → completed_at (host and runner flows: after it was dispatched / picked up)
// Flows (target_role): bartender = busser drink → bar, busser = bar supply → busser, host = runner → host,
// runner = runner handled it, run = host → runner (bring to the host stand).
// A "night" is a service date: times before night_rollover_hour (5 a.m.) belong to the previous date.
(function (root) {
  const fmts = {};
  const fmt = tz => fmts[tz] || (fmts[tz] = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }));
  function localParts(iso, tz) {
    const p = Object.fromEntries(fmt(tz).formatToParts(new Date(iso)).map(x => [x.type, x.value]));
    return { y: +p.year, m: +p.month, d: +p.day, H: +p.hour, M: +p.minute, S: +p.second };
  }
  const pad = n => String(n).padStart(2, '0');
  const ymd = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };
  const toMin = hhmm => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };

  function nightOf(iso, c) {
    const p = localParts(iso, c.timezone);
    return p.H < (c.night_rollover_hour ?? 5) ? ymd(p.y, p.m, p.d - 1) : ymd(p.y, p.m, p.d);
  }
  function hourBlockOf(iso, c) {
    const p = localParts(iso, c.timezone), t = p.H * 60 + p.M;
    for (const b of c.hour_blocks || []) {
      const s = toMin(b.start), e = toMin(b.end);
      if (s < e ? t >= s && t < e : t >= s || t < e) return b.label;
    }
    return 'Other';
  }
  function localTime(iso, c) {
    if (!iso) return '';
    const p = localParts(iso, c.timezone);
    return `${p.y}-${pad(p.m)}-${pad(p.d)} ${pad(p.H)}:${pad(p.M)}:${pad(p.S)}`;
  }
  // UTC range wide enough to hold every request of a night in any timezone; rows are then filtered with nightOf.
  function nightRange(night) {
    const [y, m, d] = night.split('-').map(Number);
    return { from: new Date(Date.UTC(y, m - 1, d - 1)).toISOString(), to: new Date(Date.UTC(y, m - 1, d + 2)).toISOString() };
  }

  const secs = (a, b) => (a && b ? Math.max(0, (Date.parse(b) - Date.parse(a)) / 1000) : null);
  function median(v) { const n = v.length; if (!n) return null; return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2; }
  function percentile(v, p) { const n = v.length; if (!n) return null; return v[Math.max(0, Math.ceil((p / 100) * n) - 1)]; } // nearest rank
  function stats(values) {
    const v = values.filter(x => x != null).sort((a, b) => a - b);
    return { n: v.length, avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null, p90: percentile(v, 90) };
  }

  // Rows of one night with derived fields. Cancelled rows kept only when includeCancelled.
  function nightRows(rows, night, c, { includeCancelled = false } = {}) {
    const sectionLabel = Object.fromEntries(c.sections.map(s => [s.id, s.label]));
    return rows
      .filter(r => nightOf(r.created_at, c) === night && (includeCancelled || r.status !== 'cancelled'))
      .map(r => ({
        ...r, night, hour_block: hourBlockOf(r.created_at, c),
        section_label: sectionLabel[r.section] || r.section, side_label: r.side ? (c.sides[r.side]?.label || r.side) : 'bar (no side)',
        host_response_sec: r.target_role === 'run' ? null : secs(r.created_at, r.dispatched_at),
        runner_pickup_sec: r.target_role === 'run' ? secs(r.created_at, r.dispatched_at) : null, bartender_completion_sec: secs(r.created_at, r.completed_at),
        // once dispatched (host sent someone / runner tapped on my way), how long until done
        dispatch_done_sec: r.dispatched_at && r.completed_at ? secs(r.dispatched_at, r.completed_at) : null,
      }));
  }
  function blockLabels(rows, c) {
    const labels = (c.hour_blocks || []).map(b => b.label);
    if (rows.some(r => r.hour_block === 'Other')) labels.push('Other');
    return labels;
  }
  const summarize = (key, label, rows) => ({
    key, label, count: rows.length,
    dispatched: rows.filter(r => r.dispatched_at).length, done: rows.filter(r => r.completed_at).length,
    escalated: rows.filter(r => r.escalated_at).length,
    host: stats(rows.map(r => r.host_response_sec)), bartender: stats(rows.map(r => r.bartender_completion_sec)),
    dispatchDone: stats(rows.map(r => r.dispatch_done_sec)),
  });
  function groupBy(rows, keyFn, order) {
    const map = new Map();
    for (const r of rows) { const k = keyFn(r); if (!map.has(k)) map.set(k, []); map.get(k).push(r); }
    const keys = order ? [...order.filter(k => map.has(k)), ...[...map.keys()].filter(k => !order.includes(k))] : [...map.keys()];
    return keys.map(k => map.get(k));
  }

  const FLOWS = { bartender: 'busser → bar', busser: 'bar → busser', host: 'runner → host', runner: 'runner handled', run: 'host → runner' };
  function report(nrows, c) {
    const flowOf = r => r.target_role || 'bartender';
    const withSection = nrows.filter(r => r.section);
    return {
      overall: summarize('*', 'All requests', nrows),
      by_flow: groupBy(nrows, flowOf, Object.keys(FLOWS)).map(g => summarize(flowOf(g[0]), FLOWS[flowOf(g[0])] || flowOf(g[0]), g)),
      by_section: groupBy(withSection, r => r.section, c.sections.map(s => s.id)).map(g => summarize(g[0].section, g[0].section_label, g)),
      by_side: groupBy(nrows, r => r.side, Object.keys(c.sides)).map(g => summarize(g[0].side, g[0].side_label, g)),
      by_hour_block: groupBy(nrows, r => r.hour_block, blockLabels(nrows, c)).map(g => summarize(g[0].hour_block, g[0].hour_block, g)),
      by_staff: groupBy(nrows, r => r.created_by, null)
        .map(g => summarize(String(g[0].created_by), `${g[0].created_by_name} (${g[0].created_by_role})`, g))
        .sort((a, b) => a.label.localeCompare(b.label)),
      // who dispatched (hosts): how fast they dispatched and how long until those were done
      by_dispatched: groupBy(nrows.filter(r => r.dispatched_at && r.dispatched_by != null), r => r.dispatched_by, null)
        .map(g => summarize(String(g[0].dispatched_by), g[0].dispatched_by_name || 'unknown', g))
        .sort((a, b) => a.label.localeCompare(b.label)),
      // who tapped Done (the requests each person finished)
      by_completed: groupBy(nrows.filter(r => r.completed_at && r.completed_by != null), r => r.completed_by, null)
        .map(g => summarize(String(g[0].completed_by), g[0].completed_by_name || 'unknown', g))
        .sort((a, b) => a.label.localeCompare(b.label)),
    };
  }

  function csvCell(v) {
    if (v == null) return '';
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheets running text as a formula
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }
  const toCsv = (header, rows) => [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  // Whole minutes, rounded up, never below 1: up to 60 s → 1, 60.5 s → 2.
  // finished within 5 minutes of being sent: 'yes' / 'no', or '' while still open and under 5 minutes (or undone)
  const doneIn5 = r => {
    if (r.status === 'cancelled' || !r.created_at) return '';
    const sent = Date.parse(r.created_at);
    if (r.completed_at) return Date.parse(r.completed_at) - sent <= 300000 ? 'yes' : 'no';
    return Date.now() - sent > 300000 ? 'no' : '';
  };
  const minutesUp = x => (x == null ? null : Math.max(1, Math.ceil(x / 60)));

  function requestsCsv(nrowsAll, c) {
    const header = ['id', 'night', 'hour_block', 'created_at_utc', 'created_local', 'flow', 'section', 'seat', 'side',
      'item_type', 'quantity', 'item_text', 'transcript_raw', 'created_by', 'created_by_role', 'dispatched_at_utc', 'dispatched_by',
      'completed_at_utc', 'completed_by', 'escalated_at_utc', 'cancelled_at_utc', 'cancelled_by', 'nudge_count', 'last_nudged_by', 'status',
      'host_dispatch_min', 'runner_on_the_way_min', 'dispatched_to_done_min', 'time_to_done_min', 'done_within_5min', 'server_visited_5min'];
    return toCsv(header, nrowsAll.map(r => [
      r.id, r.night, r.hour_block, r.created_at, localTime(r.created_at, c), FLOWS[r.target_role || 'bartender'], r.section ? r.section_label : '', r.seat, r.side_label,
      r.item_type, r.quantity ?? 1, r.item_text, r.transcript_raw, r.created_by_name, r.created_by_role, r.dispatched_at, r.dispatched_by_name,
      r.completed_at, r.completed_by_name, r.escalated_at, r.cancelled_at, r.cancelled_by_name, r.nudge_count ?? 0, r.nudged_by_name, r.status,
      minutesUp(r.host_response_sec), minutesUp(r.runner_pickup_sec), minutesUp(r.dispatch_done_sec), minutesUp(r.bartender_completion_sec), doneIn5(r), r.visit_check]));
  }
  function reportCsv(rep, night) {
    const header = ['night', 'group', 'value', 'count', 'dispatched', 'done', 'escalated',
      'host_dispatch_n', 'host_dispatch_avg_min', 'host_dispatch_p90_min', 'dispatched_to_done_n', 'dispatched_to_done_avg_min', 'dispatched_to_done_p90_min', 'done_n', 'done_avg_min', 'done_p90_min'];
    const line = (g, s) => [night, g, s.label, s.count, s.dispatched, s.done, s.escalated,
      s.host.n, minutesUp(s.host.avg), minutesUp(s.host.p90), s.dispatchDone.n, minutesUp(s.dispatchDone.avg), minutesUp(s.dispatchDone.p90), s.bartender.n, minutesUp(s.bartender.avg), minutesUp(s.bartender.p90)];
    return toCsv(header, [line('overall', rep.overall), ...rep.by_flow.map(s => line('flow', s)), ...rep.by_section.map(s => line('section', s)),
      ...rep.by_side.map(s => line('side', s)), ...rep.by_hour_block.map(s => line('hour_block', s)),
      ...rep.by_staff.map(s => line('sent_by', s)), ...(rep.by_dispatched || []).map(s => line('dispatched_by', s)), ...(rep.by_completed || []).map(s => line('completed_by', s))]);
  }

  const api = { localParts, nightOf, hourBlockOf, localTime, nightRange, stats, median, percentile, nightRows, report, requestsCsv, reportCsv, minutesUp };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ServTekReports = api;
})(typeof window !== 'undefined' ? window : globalThis);
