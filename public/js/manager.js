// Manager: live (all flows), send, nightly report + CSV, request review with visit checks, settings.
(function () {
  const $ = id => document.getElementById(id);
  const esc = ServTek.esc;
  let config = null, snap = null, connected = false, tab = 'live', flashTimer;

  const overdueMs = () => (config?.overdue_minutes || 3) * 60000;
  const isLate = r => !(r.target_role === 'host' && r.dispatched_at) && ServTek.ageMs(r.created_at) > overdueMs();
  // Report times in whole minutes, rounded up (any part of a minute counts as a minute).
  const dur = s => (s == null ? '—' : `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`); // minutes:seconds
  const night = () => $('night').value;
  const localHM = iso => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  // After copying long text: confirmation with a "didn't paste?" link that opens the text to copy by hand.
  let lastCopied = '';
  function copiedFlash(msg, text) {
    lastCopied = text;
    flash(`${msg} <button type="button" class="flash-link" data-copy-box>didn’t paste? tap here</button>`, 'ok', 7000);
  }
  document.addEventListener('click', e => { if (e.target.closest('[data-copy-box]') && lastCopied) { $('flash').classList.add('hidden'); ServTek.copyBox(lastCopied); } });
  function flash(html, kind = 'bad', ms = 4000) {
    const el = $('flash'); clearTimeout(flashTimer);
    el.className = `flash ${kind}`; el.innerHTML = `<span>${html}</span>`;
    flashTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  // ---------- tabs ----------
  // Top tabs: live, send, admin (report / requests / staff), settings.
  let floorEditor = null;
  const ADMIN = ['report', 'requests', 'staff', 'floor', 'wifi'];
  let lastAdmin = 'report';
  function showTab(t) {
    if (t === 'admin') t = lastAdmin;
    if (ADMIN.includes(t)) lastAdmin = t;
    tab = t;
    const top = ADMIN.includes(t) ? 'admin' : t;
    document.querySelectorAll('#tabs [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === top));
    document.querySelectorAll('#admin-nav [data-sub]').forEach(b => b.classList.toggle('active', b.dataset.sub === t));
    $('admin-nav').classList.toggle('hidden', top !== 'admin');
    for (const id of ['live', 'send', 'report', 'requests', 'staff', 'floor', 'wifi', 'settings']) $(`tab-${id}`).classList.toggle('hidden', id !== t);
    $('night-bar').classList.toggle('hidden', !['report', 'requests'].includes(t));
    history.replaceState(null, '', t === 'live' ? location.pathname : `#${t}`);
    loadTab();
  }
  $('tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });
  $('admin-nav').addEventListener('click', e => { const b = e.target.closest('[data-sub]'); if (b) showTab(b.dataset.sub); });
  $('night').addEventListener('change', loadTab);
  $('refresh').addEventListener('click', loadTab);

  async function loadTab() {
    try {
      if (tab === 'report') await loadReport();
      else if (tab === 'requests') await loadRequests();
      else if (tab === 'staff') renderStaff(await ServTek.rpc('st_staff_list'));
      else if (tab === 'floor') await floorEditor.load();
    } catch (e) { flash(`Couldn’t load: ${esc(e.message)}`); }
  }

  // ---------- live: every flow, with DONE (and DISPATCH for runner → host) ----------
  const FLOWS = [['busser', 'bar → busser (supplies)'], ['bartender', 'busser → bar (drinks)'], ['host', 'runner → host'], ['runner', 'runner handling it themselves'], ['run', 'host → runner (bring to host stand)']];
  function renderLive() {
    if (!snap || !config) return;
    const late = snap.requests.filter(isLate);
    $('late-badge').textContent = `${late.length} late`;
    $('late-badge').classList.toggle('hidden', !late.length);
    $('escalated').innerHTML = late.length ? `<ul class="reqs">${late.map(r => ServTek.rowHtml(r, { flow: true, nudge: true, dispatch: r.target_role === 'host', connected, del: true, edit: true })).join('')}</ul>`
      : '<p class="note">nothing late.</p>';
    $('open').innerHTML = FLOWS.map(([t, label]) => {
      const rows = snap.requests.filter(r => r.target_role === t);
      return `<h3 class="sub">${esc(label)} <span class="count">${rows.length || ''}</span></h3>` + (rows.length
        ? `<ul class="reqs">${rows.map(r => ServTek.rowHtml(r, { nudge: true, dispatch: t === 'host', connected, del: true, edit: true })).join('')}</ul>` : '<p class="note">none open.</p>');
    }).join('');
    // who is on each dashboard right now
    const od = snap.on_duty || {};
    const slot = (label, names) => `<span class="${names && names.length ? '' : 'off'}"><small>${esc(label)}</small><b class="name">${esc((names || []).join(', ') || 'nobody')}</b></span>`;
    const staffed = snap.staffed_sides || [];
    const barSlot = (id, s) => {
      const names = od[`bartender:${id}`];
      if (names && names.length) return slot(`bartender · ${s.label}`, names);
      const other = staffed.find(x => x !== id);
      return `<span class="off"><small>${esc(`bartender · ${s.label}`)}</small><b class="name">nobody</b>${other && config.sides[other] ? `<small>drinks show on ${esc(config.sides[other].label.toLowerCase())} ipad</small>` : ''}</span>`;
    };
    $('presence').innerHTML = Object.entries(config.sides).map(([id, s]) => barSlot(id, s)).join('')
      + slot('busser', od.busser) + slot('runner', od.runner) + slot('host', od.host);
  }
  setInterval(() => {
    if (!snap) return;
    document.querySelectorAll('#tab-requests .time').forEach(t => { if (t.dataset.created) t.textContent = ServTek.elapsed(t.dataset.created); });
    const lateNow = snap.requests.filter(isLate).length;
    if (String(lateNow) !== $('late-badge').textContent.split(' ')[0] && (lateNow || !$('late-badge').classList.contains('hidden'))) renderLive();
  }, 1000);
  ServTek.bindActions($('tab-live'), { isConnected: () => connected, onFlash: h => flash(h), getRow: id => snap && snap.requests.find(x => x.id === id), onChange: (id, what, req) => {
    const row = snap.requests.find(x => x.id === id);
    if (what === 'nudged' && req) {
      if (row) Object.assign(row, { nudged_at: req.nudged_at, nudge_count: req.nudge_count, nudged_by_name: req.nudged_by_name });
      const to = { busser: 'the busser', bartender: 'the bar', host: 'the host' }[req.target_role] || 'them';
      flash(`nudged ${to}: ${esc(ServTek.itemLabel(req))}`, 'ok', 2500);
    } else if (what === 'edited' && req) { if (row) Object.assign(row, req); flash(`saved: ${esc(ServTek.itemLabel(req))}`, 'ok', 2500); }
    else if (what === 'dispatched' && req) { if (row) { row.dispatched_at = req.dispatched_at; row.status = req.status; } }
    else snap.requests = snap.requests.filter(r => r.id !== id);
    renderLive();
  } });

  // ---------- report ----------
  function table(title, rows) {
    if (!rows.length) return `<h2 class="sec">${esc(title)}</h2><p class="note">No requests.</p>`;
    return `<h2 class="sec">${esc(title)}</h2><div class="tablewrap"><table class="data">
      <thead><tr class="grp"><th></th><th colspan="3"></th><th colspan="3">Host dispatch</th><th colspan="3">Dispatched → done</th><th colspan="3">Time to done</th></tr>
      <tr><th>${esc(title.replace(/^By /, ''))}</th><th>Count</th><th>Done</th><th>Escal.</th>
      <th>n</th><th>Average</th><th>p90</th><th>n</th><th>Average</th><th>p90</th><th>n</th><th>Average</th><th>p90</th></tr></thead>
      <tbody>${rows.map(s => `<tr><td>${esc(s.label)}</td><td>${s.count}</td><td>${s.done}</td><td>${s.escalated}</td>
        <td>${s.host.n}</td><td>${dur(s.host.avg)}</td><td>${dur(s.host.p90)}</td>
        <td>${s.dispatchDone.n}</td><td>${dur(s.dispatchDone.avg)}</td><td>${dur(s.dispatchDone.p90)}</td>
        <td>${s.bartender.n}</td><td>${dur(s.bartender.avg)}</td><td>${dur(s.bartender.p90)}</td></tr>`).join('')}</tbody>
    </table></div>`;
  }
  // Every request of the selected night (cancelled included), with derived report fields.
  async function fetchNight(n = night()) {
    const { from, to } = ServTekReports.nightRange(n);
    const rows = await ServTek.rpc('st_requests_between', { p_from: from, p_to: to });
    return ServTekReports.nightRows(rows, n, config, { includeCancelled: true });
  }
  const active = rows => rows.filter(r => r.status !== 'cancelled');
  function download(name, text) {
    const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: (/\.txt$/.test(name) ? 'text/plain' : 'text/csv') + ';charset=utf-8' })); // BOM so Excel reads UTF-8
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  $('csv-requests').addEventListener('click', async e => {
    e.preventDefault();
    try { download(`servtek-requests-${night()}.csv`, ServTekReports.requestsCsv(await fetchNight(), config)); }
    catch (err) { flash(`Couldn’t export: ${esc(err.message)}`); }
  });
  $('csv-report').addEventListener('click', async e => {
    e.preventDefault();
    try { download(`servtek-report-${night()}.csv`, ServTekReports.reportCsv(ServTekReports.report(active(await fetchNight()), config), night())); }
    catch (err) { flash(`Couldn’t export: ${esc(err.message)}`); }
  });

  // Coaching: every timed job per person for the night (who finished it, how fast, on time, late, nudged).
  function coachTable(people) {
    const rows = people.flatMap(p => [
      ...p.jobs.map(j => ({ name: p.name, what: j.job, n: j.n, avg: j.avg_sec, p90: j.p90_sec, on: j.on_time_pct, late: j.late, nudged: j.nudged })),
      ...(p.dispatching ? [{ name: p.name, what: 'dispatching (host)', n: p.dispatching.n, avg: p.dispatching.avg_sec, p90: p.dispatching.p90_sec }] : []),
      ...(p.picking_up ? [{ name: p.name, what: 'picking up errands (runner)', n: p.picking_up.n, avg: p.picking_up.avg_sec, p90: p.picking_up.p90_sec }] : []),
    ]);
    if (!rows.length) return '<h2 class="sec">coaching</h2><p class="note">no finished requests this night.</p>';
    const flag = x => (x.on != null && x.on < 80) || x.late > 0 || x.nudged > 0;
    return `<h2 class="sec">coaching</h2><p class="note">every timed job, for the person who did it. on time = done within 5 min. rows with under 80% on time, late or nudged requests are marked.</p>
      <div class="tablewrap"><table class="data coach"><thead><tr><th>Person</th><th>Job</th><th>n</th><th>Average</th><th>p90</th><th>On time</th><th>Late</th><th>Nudged</th></tr></thead>
      <tbody>${rows.map(x => `<tr class="${flag(x) ? 'needs' : ''}"><td>${esc(x.name)}</td><td>${esc(x.what)}</td><td>${x.n}</td><td>${dur(x.avg)}</td><td>${dur(x.p90)}</td>
        <td>${x.on == null ? '—' : x.on + '%'}</td><td>${x.late ?? '—'}</td><td>${x.nudged ?? '—'}</td></tr>`).join('')}</tbody></table></div>`;
  }
  let nightRowsCache = [];
  // Rows for the last n nights up to the selected one (the server returns at most 4 days per call, so fetch in steps).
  async function fetchNights(n) {
    const end = night(), nights = [];
    for (let i = n - 1; i >= 0; i--) { const d = new Date(end + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - i); nights.push(d.toISOString().slice(0, 10)); }
    const byId = new Map();
    for (let i = 0; i < nights.length; i += 2) {
      const { from } = ServTekReports.nightRange(nights[i]), { to } = ServTekReports.nightRange(nights[Math.min(i + 1, nights.length - 1)]);
      (await ServTek.rpc('st_requests_between', { p_from: from, p_to: to })).forEach(r => byId.set(r.id, r));
    }
    const all = [...byId.values()];
    return { nights, rows: nights.flatMap(nt => ServTekReports.nightRows(all, nt, config, { includeCancelled: true })) };
  }
  async function aiPackage() {
    const n = Number($('ai-range')?.value || 7); // copy, share and download all use the period picked (last 7 nights unless changed)
    const both = await fetchNights(2 * n); // this period and the one before it, for week-over-week
    const prevNights = both.nights.slice(0, n), nights = both.nights.slice(n);
    const rows = both.rows.filter(r => nights.includes(r.night)), prevRows = both.rows.filter(r => prevNights.includes(r.night));
    const label = `the ${n} nights ${nights[0]} to ${nights[nights.length - 1]}`, prevLabel = `the ${n} nights before (${prevNights[0]} to ${prevNights[prevNights.length - 1]})`;
    return { ...ServTekReports.aiPackage(rows, config, { label, nights, overdueMin: config.overdue_minutes || 3, prevRows, prevLabel }), name: `servtek-report-${nights[0]}-to-${nights[nights.length - 1]}` };
  }
  // The package is built ahead (when the report opens or the period changes) so Copy can write to the clipboard
  // straight from the tap: iPhone and iPad Safari refuse to copy once a tap has waited on the network.
  const pkgCache = new Map(); // key -> { promise, value }
  function getPkg() {
    const key = `${night()}|${$('ai-range')?.value || 7}`;
    if (!pkgCache.has(key)) {
      const entry = { promise: aiPackage() };
      entry.promise.then(v => { entry.value = v; }, () => pkgCache.delete(key));
      pkgCache.set(key, entry);
    }
    return pkgCache.get(key);
  }
  $('report').addEventListener('change', e => { if (e.target.id === 'ai-range') getPkg(); });
  async function copyPkg() {
    const entry = getPkg();
    if (entry.value) { await ServTek.copyText(entry.value.text, true); return; }       // ready: plain copy, still inside the tap
    if (window.ClipboardItem && navigator.clipboard?.write) {                            // not ready: hand Safari a promise now
      try { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': entry.promise.then(p => new Blob([p.text], { type: 'text/plain' })) })]); return; }
      catch (err) { if (err.name === 'AbortError') throw err; }
    }
    await ServTek.copyText((await entry.promise).text, true);                            // other browsers
  }
  $('report').addEventListener('click', async e => {
    const b = e.target.closest('[data-ai]'); if (!b) return;
    const what = b.dataset.ai; b.disabled = true;
    try {
      if (what === 'copy') {
        await copyPkg();
        const ready = getPkg(); copiedFlash('copied — open Claude and paste it into a new chat.', ready.value?.text || (await ready.promise).text);
        return;
      }
      const pkg = await getPkg().promise;
      if (what === 'download') download(`${pkg.name}.txt`, pkg.text);
      else {
        const file = new File([pkg.text], `${pkg.name}.txt`, { type: 'text/plain' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: 'ServTek coaching data' });
        else if (navigator.share) await navigator.share({ title: 'ServTek coaching data', text: pkg.text });
        else { await ServTek.copyText(pkg.text, true); flash('sharing isn’t available here — copied instead.', 'info', 3000); }
      }
    } catch (err) {
      if (err.name === 'AbortError' || err.name === 'CopyBlocked') return;
      flash(what === 'copy' ? 'couldn’t copy on this device — use Share… or Download instead.' : `couldn’t make the package: ${esc(err.message)}`);
    }
    finally { b.disabled = false; }
  });

  // Graphs for the 7 nights up to the picked one: trends, speed and on-time per person, busiest times, slowest items.
  let graphLines = [];
  const shortNight = n => { const d = new Date(n + 'T12:00:00Z'); return d.toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric', timeZone: 'UTC' }); };
  async function loadGraphs() {
    const box = $('graphs'); if (!box) return;
    const C = window.ServTekCharts, mss = C.mss;
    let data;
    try { const { nights, rows } = await fetchNights(7); data = ServTekReports.aiPackage(rows, config, { label: '', nights, overdueMin: config.overdue_minutes || 3 }).data; }
    catch (err) { box.innerHTML = `<h2 class="sec">graphs · last 7 nights</h2><p class="note">couldn’t load graphs — ${esc(err.message)}</p>`; return; }
    if (!$('graphs')) return; // left the tab
    const jobs = data.people.flatMap(p => p.jobs.map(j => ({ ...j, name: p.name })));
    const short = j => j.split(' (')[0];
    const card = (title, note, body) => `<div class="gcard"><h3>${esc(title)}</h3>${note ? `<p class="note">${esc(note)}</p>` : ''}${body}</div>`;
    box.innerHTML = `<h2 class="sec">graphs · last 7 nights</h2>
      <p class="note">${data.totals.requests} requests from ${esc(shortNight(data.nights[0]))} to ${esc(shortNight(data.nights[data.nights.length - 1]))}. red = slower than the 5:00 target or under 80% on time. tap or hover a bar or point for its numbers.</p>
      <div class="gcards">
        ${card('average time to done, by night', 'lower is better', '<div class="ch-line-box" data-g="avg"></div>')}
        ${card('% on time, by night', 'done within 5 minutes · higher is better', '<div class="ch-line-box" data-g="ontime"></div>')}
        ${card('speed per person', 'average time to done for each job they finished', C.bars(jobs.filter(j => j.avg_sec != null).sort((a, b) => b.avg_sec - a.avg_sec).slice(0, 24)
          .map(j => ({ label: j.name, sub: `${short(j.job)} · ${j.n} done`, value: j.avg_sec, text: mss(j.avg_sec), bad: j.avg_sec > 300 })), { target: 300, targetLabel: '5:00 target', fmt: mss }))}
        ${card('on time per person', '% of their jobs done within 5 minutes', C.bars(jobs.filter(j => j.on_time_pct != null).sort((a, b) => a.on_time_pct - b.on_time_pct).slice(0, 24)
          .map(j => ({ label: j.name, sub: `${short(j.job)} · ${j.n} done`, value: j.on_time_pct, text: `${j.on_time_pct}%`, bad: j.on_time_pct < 80 })), { max: 100, target: 80, targetLabel: '80%' }))}
        ${card('busiest times', 'requests per hour block, with their average time', C.bars(data.by_hour_block.filter(h => h.n)
          .map(h => ({ label: h.group, sub: `avg ${mss(h.avg_sec)} · ${h.on_time_pct ?? '—'}% on time`, value: h.n, text: String(h.n), bad: (h.avg_sec ?? 0) > 300 }))))}
        ${card('slowest items', 'average time to done, items requested at least twice', C.bars(data.items_slowest.slice(0, 10)
          .map(i => ({ label: i.item, sub: `${short(i.job)} · ${i.requests}×`, value: i.avg_sec, text: mss(i.avg_sec), bad: i.avg_sec > 300 })), { target: 300, targetLabel: '5:00 target', fmt: mss }))}
      </div>`;
    const byNight = Object.fromEntries(data.by_night.map(n => [n.group, n]));
    graphLines = [
      [box.querySelector('[data-g="avg"]'), data.nights.map(n => ({ x: shortNight(n), y: byNight[n]?.avg_sec ?? null, n: byNight[n]?.n, bad: (byNight[n]?.avg_sec ?? 0) > 300 })), { target: 300, targetLabel: '5:00 target', fmt: mss, step: 60, label: 'average time to done by night' }],
      [box.querySelector('[data-g="ontime"]'), data.nights.map(n => ({ x: shortNight(n), y: byNight[n]?.on_time_pct ?? null, n: byNight[n]?.n, bad: (byNight[n]?.on_time_pct ?? 100) < 80 })), { min: 0, max: 100, target: 80, targetLabel: '80%', fmt: v => `${Math.round(v)}%`, label: '% on time by night' }],
    ];
    graphLines.forEach(([el, pts, o]) => el && C.line(el, pts, o));
    setTimeout(() => { if ($('ai-range')) getPkg(); }, 300); // build the Claude package ahead so Copy works straight from the tap
    renderRecs(ServTekReports.recommendations(data), `the 7 nights ${shortNight(data.nights[0])} to ${shortNight(data.nights[data.nights.length - 1])}`, data);
  }
  // Team recommendations (same 7 nights): per person status, why, what to try, goal, who to pair with, a note to send.
  const LEVELS = { coach: 'needs coaching', watch: 'watch', great: 'doing great', ok: 'on track', few: 'too few to judge' };
  let lastRecs = null, lastRecsLabel = '', lastRecsData = null;
  function renderRecs(rec, label, data) {
    const box = $('recs'); if (!box) return;
    lastRecs = rec; lastRecsLabel = label || 'the last 7 nights'; lastRecsData = data;
    const li = list => list.map(x => `<li>${esc(x)}</li>`).join('');
    const person = p => `<div class="rec rec-${p.level}">
        <div class="rec-head"><b>${esc(p.name)}</b><span class="rec-badge">${LEVELS[p.level]}</span><small>${p.total} jobs${p.minutes_over_target ? ` · ${p.minutes_over_target} min over target` : ''}</small></div>
        ${p.level === 'few' ? '<p class="note">fewer than 5 timed jobs in these nights, so there isn’t enough to go on yet.</p>' : ''}
        ${p.points.length ? `<p class="rec-k">why</p><ul>${li(p.points)}</ul>` : ''}
        ${p.wins.length && p.level !== 'few' ? `<p class="rec-k">going well</p><ul>${li(p.wins)}</ul>` : ''}
        ${p.tips.length ? `<p class="rec-k">what to try</p><ul>${li(p.tips.map(t => t[0].toUpperCase() + t.slice(1) + '.'))}</ul>` : ''}
        ${p.goals.length ? `<p class="rec-k">goal for next week</p><ul>${li(p.goals.map(g => g[0].toUpperCase() + g.slice(1) + '.'))}</ul>` : ''}
        ${p.pair ? `<p class="rec-k">pair with</p><ul><li>${esc(p.pair)}</li></ul>` : ''}
        ${p.note ? `<div class="rec-note"><p>${esc(p.note)}</p><button type="button" class="btn-small slate" data-rec-copy="${esc(p.note)}">Copy note</button></div>` : ''}
      </div>`;
    const main = rec.people.filter(p => p.level !== 'ok' && p.level !== 'few'), rest = rec.people.filter(p => p.level === 'ok' || p.level === 'few');
    box.innerHTML = `<h2 class="sec">team recommendations · last 7 nights</h2>
      <p class="note">worked out from every timed job: who needs coaching and why, what to try, a goal, and a kind note you can copy and text them or bring up at pre-shift. based on numbers only, so use your judgment too (a tough section or a new hire can explain a slow week).</p>
      <div class="rec rec-team"><div class="rec-head"><b>the whole team</b></div><ul>${rec.team.length ? li(rec.team) : '<li>nothing to flag.</li>'}</ul>
        <div class="rec-actions"><button type="button" class="btn-small slate" data-rec-team="team">Copy for team</button><button type="button" class="btn-small slate" data-rec-team="claude">Copy for Claude</button></div></div>
      <div class="recs-grid">${main.map(person).join('') || '<p class="note">nobody needs coaching right now.</p>'}</div>
      ${rest.length ? `<details class="recs-more"><summary>${rest.length} more on track or too few to judge</summary><div class="recs-grid">${rest.map(person).join('')}</div></details>` : ''}`;
  }
  $('report').addEventListener('click', e => {
    const t = e.target.closest('[data-rec-team]');
    if (t && lastRecs) {
      const forClaude = t.dataset.recTeam === 'claude';
      const text = forClaude
        ? ServTekReports.teamPrompt(lastRecs, lastRecsData, { label: lastRecsLabel, restaurant: config.restaurant?.name })
        : lastRecs.team.map(x => `• ${x[0].toUpperCase()}${x.slice(1)}`).join('\n'); // exactly the whole-team text shown
      ServTek.copyText(text, true).then(() => copiedFlash(forClaude ? 'copied — paste it into a new Claude chat.' : 'copied — paste it into your team chat.', text), () => {});
      return;
    }
    const b = e.target.closest('[data-rec-copy]'); if (!b) return;
    ServTek.copyText(b.dataset.recCopy, true).then(() => copiedFlash('note copied — paste it into a text or message.', b.dataset.recCopy), () => {});
  });
  let graphResize = 0;
  window.addEventListener('resize', () => { clearTimeout(graphResize); graphResize = setTimeout(() => graphLines.forEach(([el, pts, o]) => el && el.isConnected && window.ServTekCharts.line(el, pts, o)), 200); });

  async function loadReport() {
    pkgCache.clear();
    nightRowsCache = await fetchNight();
    const r = ServTekReports.report(active(nightRowsCache), config);
    const o = r.overall;
    $('report').innerHTML = `<div class="cards">
        <div class="card"><div class="k">Requests</div><div class="v">${o.count}</div><div class="s">${o.done} done · ${o.escalated} escalated</div></div>
        <div class="card"><div class="k">Host dispatch</div><div class="v">${dur(o.host.avg)}</div><div class="s">average · p90 ${dur(o.host.p90)} · n ${o.host.n}</div></div>
        <div class="card"><div class="k">Dispatched → done</div><div class="v">${dur(o.dispatchDone.avg)}</div><div class="s">average · p90 ${dur(o.dispatchDone.p90)} · n ${o.dispatchDone.n}</div></div>
        <div class="card"><div class="k">Time to done</div><div class="v">${dur(o.bartender.avg)}</div><div class="s">average · p90 ${dur(o.bartender.p90)} · n ${o.bartender.n}</div></div>
      </div>
      <p class="note">times are minutes:seconds from when the request was sent. host dispatch applies to runner → host requests only. dispatched → done is the time from the host dispatching (or a runner tapping on my way) until done. undone (cancelled) requests are left out.</p>
      <div class="graphs" id="graphs"><h2 class="sec">graphs · last 7 nights</h2><p class="note">loading graphs…</p></div>
      <div class="recs" id="recs"></div>
      <div class="ai-share">
        <h2 class="sec">share with ai</h2>
        <p class="note">copies a detailed prompt plus every request from the last 7 nights (up to the night picked above) and the 7 nights before for comparison. paste it into Claude for a full report: data check, week over week, staff rankings and a scorecard for everyone, what needs fixing, graphs and a plan. staff names are included; there's no guest information.</p>
        <div class="ai-row">
          <select id="ai-range" aria-label="period"><option value="7" selected>last 7 nights</option><option value="30">last 30 nights</option></select>
          <button type="button" class="btn-small slate" data-ai="copy">Copy</button>
          <button type="button" class="btn-small" data-ai="share">Share…</button>
          <button type="button" class="btn-small" data-ai="download">Download</button>
        </div>
      </div>
      ${coachTable(ServTekReports.coaching(active(nightRowsCache), config, config.overdue_minutes || 3))}
      ${table('By flow', r.by_flow)}${table('By section (runner requests)', r.by_section)}${table('By side', r.by_side)}${table('By hour block', r.by_hour_block)}${table('Sent by', r.by_staff)}${table('Dispatched by', r.by_dispatched)}${table('Completed by', r.by_completed)}`;
    loadGraphs();
  }

  // ---------- requests + visit checks ----------
  async function loadRequests() {
    const requests = await fetchNight();
    $('requests').innerHTML = requests.length ? requests.slice().reverse().map(r => {
      const heard = r.transcript_raw && r.transcript_raw.trim().toLowerCase() !== r.item_text.trim().toLowerCase()
        ? `<span class="heard">Heard: “${esc(r.transcript_raw)}”</span>` : '';
      const visit = r.status === 'cancelled' || r.target_role === 'busser' ? '' : `<span class="visit" data-id="${r.id}"><span class="q">Server visited in 5 min?</span>${
        ['yes', 'no', '10+'].map(a => `<button type="button" data-answer="${a}" class="${r.visit_check === a ? 'on' : ''}">${a}</button>`).join('')}</span>`;
      return `<div class="mrow">
        <span class="item">${esc(ServTek.itemLabel(r))}</span>
        <span class="meta">${localHM(r.created_at)} · ${esc(ServTek.FLOW_LABEL[r.target_role] || '')} · ${esc(ServTek.where(r))} · by ${esc(r.created_by_name)}</span>
        <span class="st">${esc(r.status)}</span>
        ${['open', 'escalated', 'dispatched'].includes(r.status)
          ? `<span class="time" data-created="${esc(r.created_at)}">${ServTek.elapsed(r.created_at)}</span>${r.dispatched_at ? `<span class="meta">${r.target_role === 'run' ? 'on the way' : 'dispatched'} ${localHM(r.dispatched_at)} by ${esc(r.dispatched_by_name)}</span>` : ''}`
          : `<span class="meta">${r.dispatched_at && (r.target_role === 'host' || r.target_role === 'run')
              ? `${r.target_role === 'run' ? 'on the way' : 'dispatched'} ${localHM(r.dispatched_at)} by ${esc(r.dispatched_by_name)} (${dur(r.target_role === 'run' ? r.runner_pickup_sec : r.host_response_sec)} after sent) · ` : ''}${
              r.status === 'done' ? `done ${localHM(r.completed_at)} by ${esc(r.completed_by_name)} in ${dur(r.bartender_completion_sec)}${r.dispatch_done_sec != null ? ` (${dur(r.dispatch_done_sec)} after dispatch)` : ''}` : r.status === 'cancelled' ? `undone by ${esc(r.cancelled_by_name)}` : ''}</span>`}
        ${(() => { const d = ServTek.doneIn5(r); return r.status === 'cancelled' ? '' : `<span class="in5 ${d}">done in 5 min: <b>${d || '…'}</b></span>`; })()}
        ${visit}${heard}
      </div>`;
    }).join('') : '<p class="note">No requests for this night.</p>';
  }
  $('requests').addEventListener('click', async e => {
    const b = e.target.closest('[data-answer]'); if (!b) return;
    const wrap = b.closest('.visit');
    const answer = b.classList.contains('on') ? null : b.dataset.answer; // tap again to clear
    try {
      await ServTek.rpc('st_set_visit_check', { p_id: Number(wrap.dataset.id), p_answer: answer });
      wrap.querySelectorAll('button').forEach(x => x.classList.toggle('on', x.dataset.answer === answer));
    } catch (err) { flash(`Not saved — ${esc(err.message)}`); }
  });

  // ---------- staff: logins, PINs and which dashboards each person can open ----------
  let myId = null;
  const DASHES = ['bartender', 'busser', 'host', 'runner', 'manager'];
  // Manager access includes every dashboard: when it is on, the others show on and locked.
  const toggles = (d, self) => {
    const mgr = d.includes('manager');
    return `<div class="toggles">${DASHES.map(x => {
      const on = mgr || d.includes(x), locked = (x === 'manager' && self) || (x !== 'manager' && mgr);
      return `<label class="toggle"><input type="checkbox" name="dash" value="${x}" ${on ? 'checked' : ''} ${locked ? 'disabled' : ''}><span>${ServTek.DASH_LABEL[x]}</span></label>`;
    }).join('')}</div><div class="toggle-note ${mgr ? '' : 'hidden'}">all dashboards included with manager${self ? ' · you can’t remove your own manager access' : ''}</div>`;
  };
  const picked = el => {
    const d = [...el.querySelectorAll('input[name=dash]')].filter(i => i.checked).map(i => i.value);
    return d.includes('manager') ? DASHES.slice() : d;
  };
  // Flipping manager on/off locks or unlocks the other toggles right away.
  document.addEventListener('change', e => {
    const i = e.target.closest('input[name=dash][value=manager]'); if (!i) return;
    const box = i.closest('.toggles');
    box.querySelectorAll('input[name=dash]').forEach(x => {
      if (x.value === 'manager') return;
      if (i.checked) { x.dataset.was = x.checked ? '1' : ''; x.checked = true; x.disabled = true; }
      else { x.checked = x.dataset.was === '1'; x.disabled = false; }
    });
    box.nextElementSibling?.classList.toggle('hidden', !i.checked);
  });
  function renderStaff(list) {
    $('staff').innerHTML = `
      <form class="staff-form" id="staff-new" autocomplete="off">
        <h3 class="sub" style="margin-top:0">add a person</h3>
        <input name="display_name" placeholder="name" required>
        <div class="pin-gen"><input name="pin" placeholder="PIN" inputmode="numeric" pattern="[0-9]{4,8}" maxlength="8" required aria-label="PIN">
          <button type="button" class="btn-small slate" data-gen-pin>Generate</button></div>
        <div class="full"><div class="k">dashboards they can open</div>${toggles(['busser'], false)}</div>
        <button type="submit">add</button>
      </form>
      <p class="note">staff log in with their pin only, so every pin must be different. manager turns on every dashboard. someone with more than one dashboard picks which one at login and can switch from the dashboards button.</p>
      <div class="staff-list">${list.map(p => `<div class="staff-card ${p.active ? '' : 'off'}" data-id="${p.id}">
          <input name="display_name" value="${esc(p.display_name)}" aria-label="name">
          <div class="pin-gen"><input name="pin" placeholder="new PIN" inputmode="numeric" pattern="[0-9]{4,8}" maxlength="8" aria-label="new PIN">
            <button type="button" class="btn-small slate" data-gen-pin>Generate</button></div>
          <label class="toggle active-t"><input type="checkbox" name="active" ${p.active ? 'checked' : ''} ${p.id === myId ? 'disabled' : ''}><span>login on</span></label>
          <div class="full">${toggles(p.dashboards && p.dashboards.length ? p.dashboards : [p.role], p.id === myId)}</div>
          <button type="button" data-save="${p.id}">save</button>
        </div>`).join('')}</div>
      <p class="note">turning a login off or changing its pin logs that person out of every device. turning a dashboard off sends their device back to the picker. past requests keep their name.</p>`;
  }
  async function saveStaff(fields) {
    try {
      renderStaff(await ServTek.rpc('st_staff_save', fields));
      flash('saved.', 'ok', 1500);
    } catch (err) { flash(`not saved — ${esc(err.message)}`); }
  }
  $('staff').addEventListener('submit', e => {
    if (e.target.id !== 'staff-new') return;
    e.preventDefault();
    const f = new FormData(e.target);
    saveStaff({ p_id: null, p_display_name: f.get('display_name'), p_dashboards: picked(e.target), p_pin: f.get('pin'), p_active: true });
  });
  // Generate: a random 4-digit PIN no one here uses, filled into the box next to it (still needs add / save).
  $('staff').addEventListener('click', async e => {
    const g = e.target.closest('[data-gen-pin]'); if (!g) return;
    const box = g.parentElement.querySelector('input[name="pin"]');
    g.disabled = true;
    try { box.value = await ServTek.rpc('st_suggest_pin'); box.dispatchEvent(new Event('input', { bubbles: true })); flash(`new PIN ${esc(box.value)} filled in — tap ${g.closest('#staff-new') ? 'add' : 'save'} to keep it.`, 'ok', 3500); }
    catch (err) { flash(err.network ? 'no connection — couldn’t make a PIN' : esc(err.message)); }
    finally { g.disabled = false; }
  });
  $('staff').addEventListener('click', e => {
    const b = e.target.closest('[data-save]'); if (!b) return;
    const card = b.closest('.staff-card'), q = n => card.querySelector(`[name="${n}"]`);
    const d = picked(card); if (Number(card.dataset.id) === myId && !d.includes('manager')) d.push('manager');
    saveStaff({ p_id: Number(card.dataset.id), p_display_name: q('display_name').value,
      p_dashboards: d, p_pin: q('pin').value.trim() || null, p_active: q('active').checked });
  });

  // ---------- startup ----------
  (async function init() {
    const me = await ServTek.requirePage('manager');
    ServTek.push.mount(document.getElementById('mgr-push')).catch(() => {});
    myId = me.id;
    $('me-name').textContent = me.display_name;
    $('me-rest').textContent = me.restaurant?.name || '';
    ServTek.mountProfile($('mgr-profile'), me, u => { $('me-name').textContent = u.display_name; });
    $('set-pin').onclick = () => ServTek.openChangePin(me);
    if (me.demo) $('set-pin').remove();
    floorEditor = ServTekFloorEditor($('floor-edit'), { readOnly: !!me.demo, requestButtons: true,
      load: () => ServTek.rpc('st_floor'), save: floor => ServTek.rpc('st_floor_save', { p_floor: floor }),
      onSaved: async () => { config = await ServTek.loadConfig(); renderLive(); } });
    // guest wi-fi (managers set it; everyone can show it from the wi-fi button)
    const wf = $('wifi-form');
    ServTek.rpc('st_wifi').then(w => { wf.ssid.value = w.ssid || ''; wf.password.value = w.password || ''; }).catch(() => {});
    if (me.demo) wf.querySelectorAll('input, button').forEach(i => { i.disabled = true; });
    wf.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        const w = await ServTek.rpc('st_wifi_save', { p_ssid: wf.ssid.value, p_password: wf.password.value, p_security: 'WPA' });
        ServTek.wifiCache = w;
        flashMsg('ok', w.ssid ? `wi-fi saved: ${esc(w.ssid)}` : 'wi-fi cleared', null, 2500);
      } catch (x) { flash(`not saved — ${esc(x.message)}`); }
    });
    window.ServTekShowTab = showTab;
    window.ServTekConfig = () => config;
    window.ServTekConnected = () => connected;
    $('who').textContent = me.display_name;
    config = await ServTek.loadConfig();
    ServTek.watchConfig(c => { config = c; renderLive(); });
    // Current night by the database clock (synced on the first check-in) in the restaurant's timezone.
    const first = await ServTek.rpc('st_queue');
    ServTek.syncClock(first.server_now);
    $('night').value = ServTekReports.nightOf(new Date(ServTek.serverNow()).toISOString(), config);
    if (/^#(settings|send|admin|report|requests|staff|floor|wifi)$/.test(location.hash)) showTab(location.hash.slice(1));
    ServTek.connectLive({
      getConfig: () => config,
      onStatus: c => {
        connected = c;
        ServTek.renderConnBanner(c, 'Showing the last data loaded. Saving is paused until it reconnects.');
      },
      onSnapshot: s => {
        document.querySelectorAll('.ovm').forEach(e => { e.textContent = config.overdue_minutes; });
        const before = snap ? snap.requests.map(r => r.id + r.status).join() : null;
        snap = s; renderLive();
        if (tab === 'requests' && before !== s.requests.map(r => r.id + r.status).join()) loadRequests().catch(() => {});
      },
    });
  })().catch(e => flash(`Couldn’t load: ${esc(e.message)}`, 'bad', 10000));
})();
