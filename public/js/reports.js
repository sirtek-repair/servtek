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

  // ---------- coaching: every timed job, per person ----------
  // Each request is one job for the person who finished it (tapped Done): drinks the bartender made, supplies the busser
  // brought, the host's runner requests, the runner's errands. Dispatching (host) and picking up (runner on my way) are
  // timed too, for the person who did them.
  const JOBS = { bartender: 'making drinks (bartender)', busser: 'bar supplies (busser)', host: 'runner → host requests (host)',
    run: 'errands from the host (runner)', runner: 'handled themselves (runner)' };
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
  function jobStats(rows, overdueSec) {
    const t = rows.map(r => r.bartender_completion_sec).filter(x => x != null);
    const st = stats(t);
    return { n: rows.length, avg_sec: st.avg == null ? null : Math.round(st.avg), p90_sec: st.p90 == null ? null : Math.round(st.p90),
      on_time_pct: pct(t.filter(x => x <= 300).length, t.length),
      // late = went red: for host requests that's not dispatched in time (as on the live screen); otherwise not done in time
      late: rows.filter(r => r.escalated_at || ((r.target_role === 'host' ? r.host_response_sec ?? r.bartender_completion_sec : r.bartender_completion_sec) ?? 0) > overdueSec).length,
      nudged: rows.filter(r => (r.nudge_count || 0) > 0).length };
  }
  function coaching(nrows, c, overdueMin = 3) {
    const overdueSec = overdueMin * 60, people = new Map();
    const person = (id, name) => { if (!people.has(id)) people.set(id, { id, name: name || 'unknown', jobs: {}, dispatch: [], pickup: [], sent: 0 }); return people.get(id); };
    for (const r of nrows) {
      if (r.created_by != null) person(r.created_by, r.created_by_name).sent += 1;
      if (r.completed_at && r.completed_by != null) { const p = person(r.completed_by, r.completed_by_name); (p.jobs[r.target_role || 'bartender'] ||= []).push(r); }
      if (r.dispatched_at && r.dispatched_by != null) {
        const p = person(r.dispatched_by, r.dispatched_by_name);
        if (r.target_role === 'run') p.pickup.push(r.runner_pickup_sec); else if (r.target_role === 'host') p.dispatch.push(r.host_response_sec);
      }
    }
    const sec = v => (v == null ? null : Math.round(v));
    return [...people.values()].map(p => ({
      name: p.name, requests_sent: p.sent,
      jobs: Object.keys(JOBS).filter(k => p.jobs[k]).map(k => ({ job: JOBS[k], ...jobStats(p.jobs[k], overdueSec) })),
      dispatching: p.dispatch.length ? { n: p.dispatch.length, avg_sec: sec(stats(p.dispatch).avg), p90_sec: sec(stats(p.dispatch).p90) } : null,
      picking_up: p.pickup.length ? { n: p.pickup.length, avg_sec: sec(stats(p.pickup).avg), p90_sec: sec(stats(p.pickup).p90) } : null,
    })).filter(p => p.jobs.length || p.dispatching || p.picking_up || p.requests_sent).sort((a, b) => a.name.localeCompare(b.name));
  }

  // A package to paste or share into Claude (or any AI assistant): a detailed coaching prompt + the numbers.
  // ServTek stores no guest information; the data has staff names and request details only.
  function aiPackage(nrowsAll, c, { label, nights, overdueMin = 3 }) {
    const rows = nrowsAll.filter(r => r.status !== 'cancelled'), overdueSec = overdueMin * 60, TARGET = 300;
    const jobOf = r => JOBS[r.target_role || 'bartender'] || r.target_role;
    const groupStats = (list, keyFn, order) => groupBy(list, keyFn, order).map(g => ({ group: keyFn(g[0]), ...jobStats(g, overdueSec) }));
    const excessMin = list => Math.round(list.reduce((t, r) => t + Math.max(0, (r.bartender_completion_sec ?? 0) - TARGET), 0) / 6) / 10;
    const lt = iso => localTime(iso, c).slice(11, 16);
    // per person: every job they finished, with a nightly trend, hour blocks, slowest requests and minutes lost
    const finished = rows.filter(r => r.completed_at && r.completed_by != null);
    const people = coaching(rows, c, overdueMin).map(p => {
      const mine = finished.filter(r => (r.completed_by_name || 'unknown') === p.name);
      return {
        ...p,
        minutes_over_target: excessMin(mine),
        items: Object.entries(mine.reduce((m, r) => { const k = r.item_text || '—'; m[k] = (m[k] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([item, n]) => ({ item, n })),
        by_night: groupStats(mine, r => r.night, nights).map(({ group, n, avg_sec, on_time_pct, late, nudged }) => ({ night: group, n, avg_sec, on_time_pct, late, nudged })),
        by_hour_block: groupStats(mine, r => r.hour_block, blockLabels(mine, c)).map(({ group, n, avg_sec, on_time_pct, late }) => ({ hour_block: group, n, avg_sec, on_time_pct, late })),
        slowest: mine.slice().sort((a, b) => (b.bartender_completion_sec ?? 0) - (a.bartender_completion_sec ?? 0)).slice(0, 5)
          .map(r => ({ night: r.night, time: lt(r.created_at), job: jobOf(r), item: r.item_text, quantity: r.quantity || 1, seconds: Math.round(r.bartender_completion_sec ?? 0),
            where: r.section_label || r.side_label || null, nudged: (r.nudge_count || 0) > 0, sent_by: r.created_by_name })),
      };
    });
    // items: how often and how fast (slow items point at prep, stock or recipe problems)
    const items = new Map();
    for (const r of rows) { const k = `${r.target_role}|${String(r.item_text || '').trim().toLowerCase()}`; if (!items.has(k)) items.set(k, []); items.get(k).push(r); }
    const itemStats = [...items.values()].map(g => ({ item: g[0].item_text, job: jobOf(g[0]), requests: g.length, quantity: g.reduce((t, r) => t + (r.quantity || 1), 0), ...jobStats(g, overdueSec), minutes_over_target: excessMin(g) }));
    const visits = rows.filter(r => r.target_role !== 'busser');
    const senders = groupBy(nrowsAll, r => r.created_by, null).map(g => ({ name: g[0].created_by_name, sent: g.length, undone: g.filter(r => r.status === 'cancelled').length }));
    const data = {
      restaurant: c.restaurant?.name || null, period: label, nights, timezone: c.timezone, generated_at: new Date().toISOString(),
      targets: { done_within_sec: TARGET, goes_red_after_sec: overdueSec },
      definitions: {
        seconds: 'all times are seconds; avg_sec = average, p90_sec = 90% of requests were faster than this',
        time_to_done: 'from the request being sent to someone tapping Done (the person who tapped Done owns the job)',
        on_time_pct: `share of finished requests done within ${TARGET / 60} minutes`,
        late: `went red: not done within ${overdueMin} minutes (host requests: not dispatched within ${overdueMin} minutes)`,
        nudged: 'someone had to nudge the request', minutes_over_target: `total minutes beyond the ${TARGET / 60}-minute target (lost time)`,
        dispatching: 'host: seconds from a runner request to the host dispatching it', picking_up: 'runner: seconds from a host errand to the runner tapping on my way',
        undone: 'requests the sender took back (often a mistake or duplicate)', jobs: JOBS,
      },
      totals: { requests: rows.length, undone: nrowsAll.length - rows.length, ...jobStats(rows, overdueSec), minutes_over_target: excessMin(rows) },
      by_night: groupStats(rows, r => r.night, nights),
      by_job: groupStats(rows, jobOf, Object.values(JOBS)).map(g => ({ ...g, minutes_over_target: excessMin(rows.filter(r => jobOf(r) === g.group)) })),
      by_hour_block: groupStats(rows, r => r.hour_block, blockLabels(rows, c)),
      by_job_and_hour_block: Object.values(JOBS).flatMap(j => groupStats(rows.filter(r => jobOf(r) === j), r => r.hour_block, blockLabels(rows, c)).map(g => ({ job: j, ...g }))),
      by_section: groupStats(rows.filter(r => r.section), r => r.section_label),
      by_bar_side: groupStats(rows.filter(r => r.target_role === 'bartender' || r.target_role === 'busser'), r => r.side_label),
      people,
      items_most_requested: itemStats.slice().sort((a, b) => b.requests - a.requests).slice(0, 20),
      items_slowest: itemStats.filter(i => i.n >= 2 && i.avg_sec != null).sort((a, b) => b.avg_sec - a.avg_sec).slice(0, 15),
      senders,
      server_visit_check: { yes: visits.filter(r => r.visit_check === 'yes').length, no: visits.filter(r => r.visit_check === 'no').length,
        ten_plus: visits.filter(r => r.visit_check === '10+').length, unanswered: visits.filter(r => !r.visit_check).length },
    };
    const text = `You are a senior restaurant operations analyst and floor coach. I run ${data.restaurant || 'a restaurant'} and use ServTek, an app that times every hand-off between staff: drinks the bartender makes for bussers, supplies the busser brings the bar, requests runners send the host (which the host dispatches), and errands the host sends runners. The data below covers ${label}. Every number is real; nothing is estimated.

Targets: every request done within ${TARGET / 60} minutes; a request goes red (late) after ${overdueMin} minutes. All times in the data are seconds — write them as minutes:seconds (e.g. 4:05).

I need a surgically detailed review. Use only this data, quote the exact numbers behind every claim, and say "too few requests to judge" for anyone or anything with fewer than 5 requests instead of guessing.

1. HEADLINE — 4 to 6 bullets: overall speed, on-time %, late and nudged counts, minutes lost over target, and whether things got better or worse night to night.

2. STAFF SPEED RANKING — one table per job (making drinks, bar supplies, host requests, runner errands, plus host dispatching and runner pick-up). Rank fastest to slowest with columns: rank, name, requests, average, p90, on-time %, late, nudged, minutes over target. Mark small samples.

3. WHO NEEDS COACHING — rank the people who need help most, by minutes over target and late/nudged counts. For each person:
   - the problem in one line;
   - the evidence: exact numbers, which nights, which hour blocks, and their slowest requests (item, time, seconds);
   - the most likely cause, based on the pattern (e.g. only slow in the rush, only on certain items, getting worse each night);
   - one specific coaching action for their next shift;
   - a measurable target for next week (e.g. "on-time from 62% to 85%, p90 under 6:00").

4. WHAT NEEDS TO BE FIXED — problems in the operation, not the person: slow jobs, hour blocks, bar sides, sections and items (use items_slowest and by_job_and_hour_block). Rank by minutes over target. For each give the evidence and a concrete fix (staffing, prep or par levels, station setup, who covers what), and the expected effect.

5. NEEDS MORE ATTENTION — a watch list of things that aren't failing yet but are trending the wrong way or are borderline, with the numbers.

6. RECOGNITION — who is performing best and what the rest of the team can copy from them.

7. GRAPHS — build an interactive dashboard (an artifact) from this data with: average time per person for each job (bar chart, target line at ${TARGET / 60}:00), on-time % per person, nightly trend lines (average and on-time %), a job × hour-block heat map of average time, and the slowest items. Label every axis, use the real names and numbers, and don't invent data.

8. NEXT 7 DAYS — a short action plan: the 3 changes that would save the most minutes, who owns each, and how we'll know it worked.

DATA (JSON):
${JSON.stringify(data)}
`;
    return { data, text };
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

  // ---------- team recommendations: plain rules over the 7-night package data ----------
  // Every point quotes the numbers behind it. People with fewer than minJobs timed jobs are "too few to judge".
  const KEY_OF = Object.fromEntries(Object.entries(JOBS).map(([k, v]) => [v, k]));
  const TIPS = {
    bartender: 'batch the most-ordered drinks, keep ice, fruit and garnish stocked before the rush, and work requests oldest first',
    busser: 'keep a par of ice, fruit and glassware near the bar so runs are short, and check the screen after every table',
    host: 'dispatch the nearest free runner as soon as a request comes in, then follow up if it isn’t done in a few minutes',
    run: 'tap On My Way the moment an errand shows up and group errands headed the same way',
    runner: 'finish the request before starting something new, and ask the host for help when the floor is slammed',
  };
  const NAMEJOB = { bartender: 'drinks', busser: 'bar supplies', host: 'runner requests', run: 'errands', runner: 'runner requests' };
  const ms = v => (v == null ? '—' : `${Math.floor(Math.round(v) / 60)}:${String(Math.round(v) % 60).padStart(2, '0')}`);
  function recommendations(data, { minJobs = 5 } = {}) {
    const jobAvg = Object.fromEntries(data.by_job.map(j => [KEY_OF[j.group], j]));
    const people = data.people.map(p => {
      const jobs = p.jobs.map(j => ({ ...j, key: KEY_OF[j.job] || 'bartender' }));
      const judged = jobs.filter(j => j.n >= minJobs);
      const total = jobs.reduce((n, j) => n + j.n, 0);
      const points = [], wins = [], tips = new Set(), goals = [], you = [];
      let level = 'ok';
      for (const j of judged) {
        const team = jobAvg[j.key];
        const vsTeam = team?.avg_sec != null && j.avg_sec != null ? ` (team ${ms(team.avg_sec)})` : '';
        if ((j.on_time_pct ?? 100) < 80 || (j.avg_sec ?? 0) > 300) {
          level = 'coach';
          points.push(`${NAMEJOB[j.key]}: ${j.on_time_pct}% on time, average ${ms(j.avg_sec)}${vsTeam}, slowest 10% over ${ms(j.p90_sec)}, ${j.late} late of ${j.n}.`);
          you.push(`your ${NAMEJOB[j.key]} averaged ${ms(j.avg_sec)}${vsTeam ? ` (the team's average is ${ms(team.avg_sec)})` : ''} and ${j.on_time_pct}% were done within 5 minutes`);
          tips.add(TIPS[j.key]); goals.push(`${NAMEJOB[j.key]} at least ${Math.min(95, Math.max(80, (j.on_time_pct ?? 0) + 20))}% on time, average under 5:00`);
        } else if ((j.on_time_pct ?? 100) < 90 || (j.avg_sec ?? 0) > 240) {
          if (level === 'ok') level = 'watch';
          points.push(`${NAMEJOB[j.key]}: ${j.on_time_pct}% on time, average ${ms(j.avg_sec)}${vsTeam} — close to the line.`);
          you.push(`your ${NAMEJOB[j.key]} were ${j.on_time_pct}% on time, just under our goal`);
          tips.add(TIPS[j.key]); goals.push(`${NAMEJOB[j.key]} 90%+ on time`);
        } else if ((j.on_time_pct ?? 0) >= 95 && !j.late) wins.push(`${NAMEJOB[j.key]}: ${j.on_time_pct}% on time, average ${ms(j.avg_sec)}${vsTeam}.`);
        else wins.push(`${NAMEJOB[j.key]}: ${j.on_time_pct}% on time, average ${ms(j.avg_sec)}.`);
      }
      // patterns: the rush, the trend, items, nudges
      const blocks = (p.by_hour_block || []).filter(b => b.n >= 3 && b.avg_sec != null);
      if (blocks.length > 1 && level !== 'ok') {
        const worst = blocks.slice().sort((a, b) => b.avg_sec - a.avg_sec)[0];
        const rest = blocks.filter(b => b !== worst), restAvg = rest.reduce((t, b) => t + b.avg_sec * b.n, 0) / rest.reduce((t, b) => t + b.n, 0);
        if (worst.avg_sec - restAvg > 45) { points.push(`Slows down at ${worst.hour_block}: average ${ms(worst.avg_sec)} vs ${ms(restAvg)} the rest of the night.`); you.push(`it's mostly during ${worst.hour_block} (${ms(worst.avg_sec)} vs ${ms(restAvg)} the rest of the night)`); tips.add(`get set up and stocked before ${worst.hour_block.split('–')[0]} so the rush starts ready`); }
      }
      const nights = (p.by_night || []).filter(n => n.n >= 3 && n.avg_sec != null);
      if (nights.length >= 3) {
        const h = Math.floor(nights.length / 2), avg = l => l.reduce((t, n) => t + n.avg_sec * n.n, 0) / l.reduce((t, n) => t + n.n, 0);
        const early = avg(nights.slice(0, h)), late = avg(nights.slice(-h));
        if (late - early > 30 && late > early * 1.2) { points.push(`Getting slower: ${ms(early)} average earlier in the week, ${ms(late)} in the last nights.`); you.push(`things got slower toward the end of the week (${ms(early)} to ${ms(late)})`); if (level === 'ok') level = 'watch'; tips.add('check in to see what changed (station, section, workload) before it becomes a habit'); }
        else if (early - late > 30 && early > late * 1.2) wins.push(`Improving: from ${ms(early)} to ${ms(late)} average over the week.`);
      }
      const items = {}; for (const r of p.slowest || []) items[r.item] = (items[r.item] || 0) + 1;
      const share = it => ((p.items || []).find(x => x.item === it)?.n || 0) / Math.max(1, total);
      const nSlow = (p.slowest || []).length;
      const rep = Object.entries(items).filter(([it, n]) => n >= 2 && n / nSlow >= share(it) * 1.5 + 0.1).sort((a, b) => b[1] - a[1])[0];
      if (rep && level !== 'ok') { points.push(`${rep[1]} of their ${nSlow} slowest were ${rep[0]}.`); you.push(`${rep[0]} is the one that takes longest`); tips.add(`walk through ${rep[0]} with them (build, where everything is, prepping ahead)`); }
      const nudged = jobs.reduce((t, j) => t + (j.nudged || 0), 0);
      if (nudged >= 2 && nudged / Math.max(1, total) >= 0.08) { points.push(`Needed nudging ${nudged} times (${Math.round((nudged / total) * 100)}% of their jobs).`); if (level === 'ok') level = 'watch'; tips.add('keep an eye on the screen and tap On My Way or Done as soon as they act, so nobody has to chase'); }
      if (p.dispatching?.n >= minJobs && p.dispatching.avg_sec > 90) { points.push(`Dispatching takes ${ms(p.dispatching.avg_sec)} on average (slowest 10% ${ms(p.dispatching.p90_sec)}).`); you.push(`dispatching takes about ${ms(p.dispatching.avg_sec)} on average`); if (level === 'ok') level = 'watch'; tips.add(TIPS.host); goals.push('dispatch within 1:00'); }
      else if (p.dispatching?.n >= minJobs) wins.push(`Dispatches in ${ms(p.dispatching.avg_sec)} on average.`);
      if (p.picking_up?.n >= minJobs && p.picking_up.avg_sec > 60) { points.push(`Takes ${ms(p.picking_up.avg_sec)} on average to tap On My Way for errands.`); you.push(`it takes about ${ms(p.picking_up.avg_sec)} to tap On My Way on errands`); if (level === 'ok') level = 'watch'; tips.add(TIPS.run); goals.push('tap On My Way within 1:00'); }
      if (!judged.length && !(p.dispatching?.n >= minJobs) && !(p.picking_up?.n >= minJobs)) level = 'few';
      else if (level === 'ok' && judged.length && judged.every(j => (j.on_time_pct ?? 0) >= 95 && !j.late) && !points.length) level = 'great';
      return { name: p.name, level, total, jobs, points, wins, you, tips: [...tips], goals, minutes_over_target: p.minutes_over_target };
    });
    // pair anyone who needs coaching with the strongest teammate on the same job
    for (const p of people.filter(x => x.level === 'coach' || x.level === 'watch')) {
      const key = p.jobs.filter(j => j.n >= minJobs).sort((a, b) => (a.on_time_pct ?? 100) - (b.on_time_pct ?? 100))[0]?.key;
      const best = people.filter(o => o !== p && (o.level === 'great' || o.level === 'ok')).map(o => ({ o, j: o.jobs.find(j => j.key === key && j.n >= minJobs) })).filter(x => x.j)
        .sort((a, b) => (b.j.on_time_pct - a.j.on_time_pct) || (a.j.avg_sec - b.j.avg_sec))[0];
      if (best) p.pair = `${best.o.name} (${best.j.on_time_pct}% on time, average ${ms(best.j.avg_sec)} on ${NAMEJOB[key]})`;
    }
    for (const p of people) {
      const first = p.name.split(' ')[0];
      p.note = p.level === 'coach' || p.level === 'watch'
        ? `Hi ${first}, thanks for your work this week. One thing to focus on: ${(p.you.slice(0, 2).join(', and ') || 'keeping requests on time')}. On your next shift, try to ${p.tips[0] || 'stay on top of the screen'}.${p.goals.length ? ` Goal for this week: ${p.goals[0]}.` : ''}${p.pair ? ` ${p.pair.split(' (')[0]} is great at this, so ask them for tips!` : ''} You've got this.`
        : p.level === 'great' ? `Hi ${first}, great work this week! ${p.jobs.filter(j => j.n >= minJobs).slice(0, 2).map(j => `Your ${NAMEJOB[j.key]} were ${j.on_time_pct}% on time, averaging ${ms(j.avg_sec)}.`).join(' ')} Thank you, keep it up!` : null;
    }
    const order = { coach: 0, watch: 1, great: 2, ok: 3, few: 4 };
    people.sort((a, b) => order[a.level] - order[b.level] || (b.minutes_over_target || 0) - (a.minutes_over_target || 0) || a.name.localeCompare(b.name));
    // team-level
    const team = [];
    const blocks = data.by_hour_block.filter(b => b.n >= minJobs && b.avg_sec != null);
    const slowBlock = blocks.slice().sort((a, b) => (a.on_time_pct ?? 100) - (b.on_time_pct ?? 100))[0];
    if (slowBlock && (slowBlock.on_time_pct ?? 100) < 85) team.push(`${slowBlock.group} is the slowest stretch: ${slowBlock.on_time_pct}% on time, average ${ms(slowBlock.avg_sec)} over ${slowBlock.n} requests. Add help or pre-stock (ice, fruit, glassware, boxes) before it starts.`);
    const jobsSlow = data.by_job.filter(j => j.n >= minJobs && (j.on_time_pct ?? 100) < 85).sort((a, b) => a.on_time_pct - b.on_time_pct);
    for (const j of jobsSlow.slice(0, 2)) team.push(`${j.group}: ${j.on_time_pct}% on time, average ${ms(j.avg_sec)}, ${j.minutes_over_target} minutes lost over target. ${TIPS[KEY_OF[j.group]] ? 'Remind the team to ' + TIPS[KEY_OF[j.group]] + '.' : ''}`);
    const items = (data.items_slowest || []).filter(i => i.requests >= minJobs && i.avg_sec > 300).slice(0, 3);
    if (items.length) team.push(`Slow items: ${items.map(i => `${i.item} (${ms(i.avg_sec)}, ${i.requests}×)`).join(', ')}. Prep or batch these before service and check they're stocked.`);
    const sides = data.by_bar_side.filter(x => x.n >= minJobs && x.avg_sec != null);
    if (sides.length === 2 && Math.abs(sides[0].avg_sec - sides[1].avg_sec) > 60) { const [f, sl] = sides.slice().sort((a, b) => a.avg_sec - b.avg_sec); const nm = g => { const t = String(g).toLowerCase(); return t[0].toUpperCase() + t.slice(1); }; team.push(`${nm(sl.group)} is slower than ${nm(f.group).toLowerCase()}: ${ms(sl.avg_sec)} vs ${ms(f.avg_sec)}. Check its setup and staffing.`); }
    if (data.totals.n >= minJobs && data.totals.nudged / data.totals.n >= 0.08) team.push(`${data.totals.nudged} requests needed a nudge (${Math.round((data.totals.nudged / data.totals.n) * 100)}%). Remind everyone to tap On My Way or Done right away.`);
    // the same points written to the staff, for the team group chat (no one is singled out for coaching)
    const chat = [];
    if (slowBlock && (slowBlock.on_time_pct ?? 100) < 85) chat.push(`${slowBlock.group} is where we slow down most (${slowBlock.on_time_pct}% on time). Let's be set up and stocked before it starts.`);
    const CHATJOB = { bartender: 'Drinks for the floor', busser: 'Bar supplies', host: 'Runner requests', run: 'Host errands', runner: 'Runner requests' };
    for (const j of jobsSlow.slice(0, 2)) { const k = KEY_OF[j.group]; chat.push(`${CHATJOB[k] || j.group}: ${j.on_time_pct}% done within 5 minutes. ${TIPS[k] ? TIPS[k][0].toUpperCase() + TIPS[k].slice(1) + '.' : ''}`); }
    if (items.length) chat.push(`${items.map(i => i.item).join(', ')} ${items.length > 1 ? 'take' : 'takes'} the longest. Prep or batch ${items.length > 1 ? 'them' : 'it'} before service.`);
    if (team.some(t => / is slower than /.test(t))) { const t = team.find(x => / is slower than /.test(x)); chat.push(t.replace(' Check its setup and staffing.', ' Let\'s look at how that side is set up.')); }
    if (data.totals.n >= minJobs && data.totals.nudged / data.totals.n >= 0.08) chat.push(`${data.totals.nudged} requests needed a nudge. Tap On My Way or Done as soon as you act so nobody has to chase.`);
    if (!team.length && data.totals.n >= minJobs) team.push(`The floor is on track: ${data.totals.on_time_pct}% on time, average ${ms(data.totals.avg_sec)}. Keep doing what you're doing.`);
    return { people, team, chat, summary: { n: data.totals.n, on_time_pct: data.totals.on_time_pct, avg_sec: data.totals.avg_sec } };
  }

  // Plain-text versions of the recommendations to paste into a text, email or pre-shift notes.
  const LEVEL_TEXT = { coach: 'Needs coaching', watch: 'Watch', great: 'Doing great', ok: 'On track', few: 'Too few requests to judge' };
  function recommendationsText(rec, { label = 'the last 7 nights', restaurant = null, people = true } = {}) {
    const cap = t => t[0].toUpperCase() + t.slice(1);
    const lines = [`Team recommendations${restaurant ? ` · ${restaurant}` : ''} · ${label}`, '', 'Whole team:', ...(rec.team.length ? rec.team.map(t => `• ${cap(t)}`) : ['• Nothing to flag.'])];
    if (people) for (const p of rec.people) {
      lines.push('', `${p.name}: ${LEVEL_TEXT[p.level]} (${p.total} jobs${p.minutes_over_target ? `, ${p.minutes_over_target} min over target` : ''})`);
      if (p.level === 'few') continue;
      const sect = (title, list) => { if (list.length) lines.push(`  ${title}:`, ...list.map(x => `  • ${cap(x).replace(/\.?$/, '.')}`)); };
      sect('Why', p.points); sect('Going well', p.wins); sect('What to try', p.tips); sect('Goal for next week', p.goals);
      if (p.pair) lines.push(`  Pair with: ${p.pair}`);
    }
    return lines.join('\n') + '\n';
  }

  // A message for the staff group chat: how the week went, shout-outs, what to focus on. Never names anyone who needs coaching.
  function teamMessage(rec, { label = 'the last 7 nights', restaurant = null } = {}) {
    const stars = rec.people.filter(p => p.level === 'great').map(p => p.name);
    const sm = rec.summary || {};
    const lines = [`Hi team! Here's how ${label} went${restaurant ? ` at ${restaurant}` : ''}:`];
    if (sm.n) lines.push(`• ${sm.n} requests, ${sm.on_time_pct}% done within 5 minutes, ${ms(sm.avg_sec)} on average.`);
    if (stars.length) lines.push('', `Shout-out to ${stars.length > 1 ? stars.slice(0, -1).join(', ') + ' and ' + stars[stars.length - 1] : stars[0]} for keeping everything on time. Great work!`);
    lines.push('', rec.chat?.length ? 'What to focus on this week:' : 'Everything was on track. Keep it up!', ...(rec.chat || []).map(t => `• ${t}`));
    lines.push('', 'Thanks for everything you do!');
    return lines.join('\n') + '\n';
  }

  const api = { localParts, nightOf, hourBlockOf, localTime, nightRange, stats, median, percentile, nightRows, report, requestsCsv, reportCsv, minutesUp, coaching, aiPackage, recommendations, recommendationsText, teamMessage, JOBS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ServTekReports = api;
})(typeof window !== 'undefined' ? window : globalThis);
