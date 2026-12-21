// Manager: live escalations, nightly report + CSV, Toast reconciliation, request review with visit checks.
(function () {
  const $ = id => document.getElementById(id);
  const esc = ServTek.esc;
  let config = null, snap = null, connected = false, tab = 'live', flashTimer;

  const overdueMs = () => (config?.overdue_minutes || 3) * 60000;
  const isLate = r => !r.dispatched_at && ServTek.ageMs(r.created_at) > overdueMs();
  const dur = s => { if (s == null) return '—'; s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const night = () => $('night').value;
  const localHM = iso => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  function flash(html, kind = 'bad', ms = 4000) {
    const el = $('flash'); clearTimeout(flashTimer);
    el.className = `flash ${kind}`; el.innerHTML = `<span>${html}</span>`;
    flashTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  // ---------- tabs ----------
  function showTab(t) {
    tab = t;
    document.querySelectorAll('#tabs [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
    for (const id of ['live', 'report', 'recon', 'requests', 'staff']) $(`tab-${id}`).classList.toggle('hidden', id !== t);
    $('night-bar').classList.toggle('hidden', t === 'live' || t === 'staff');
    loadTab();
  }
  $('tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });
  $('night').addEventListener('change', loadTab);
  $('refresh').addEventListener('click', loadTab);

  async function loadTab() {
    try {
      if (tab === 'report') await loadReport();
      else if (tab === 'recon') await loadRecon();
      else if (tab === 'requests') await loadRequests();
      else if (tab === 'staff') renderStaff(await ServTek.rpc('st_staff_list'));
    } catch (e) { flash(`Couldn’t load: ${esc(e.message)}`); }
  }

  // ---------- live ----------
  function liveRow(r) {
    const late = isLate(r);
    const st = r.dispatched_at ? 'dispatched' : late ? 'escalated' : 'open';
    return `<div class="mrow ${late ? 'late' : ''}">
      <span class="item">${esc(r.item_text)}</span>
      <span class="meta">${esc(r.section_label)} · ${esc(r.side_label)} · by ${esc(r.created_by_name)}</span>
      <span class="st">${st}</span>
      <span class="time" data-created="${esc(r.created_at)}">${ServTek.elapsed(r.created_at)}</span>
    </div>`;
  }
  function renderLive() {
    if (!snap || !config) return;
    const late = snap.requests.filter(isLate);
    $('late-badge').textContent = `${late.length} LATE`;
    $('late-badge').classList.toggle('hidden', !late.length);
    $('escalated').innerHTML = late.length ? late.map(liveRow).join('') : '<p class="note">Nothing escalated.</p>';
    $('open').innerHTML = snap.requests.length ? snap.requests.map(liveRow).join('') : '<p class="note">No open requests.</p>';
    $('presence').innerHTML = Object.entries(snap.presence || {}).map(([id, on]) =>
      `<span class="${on ? '' : 'off'}">${esc(config.sides[id]?.label || id)}: ${on ? 'bartender on' : 'NO BARTENDER'}</span>`).join('');
  }
  setInterval(() => {
    if (!snap) return;
    document.querySelectorAll('#tab-live .time, #tab-requests .time').forEach(t => { t.textContent = ServTek.elapsed(t.dataset.created); });
    const lateNow = snap.requests.filter(isLate).length;
    if (String(lateNow) !== $('late-badge').textContent.split(' ')[0] && (lateNow || !$('late-badge').classList.contains('hidden'))) renderLive();
  }, 1000);

  // ---------- report ----------
  function table(title, rows) {
    if (!rows.length) return `<h2 class="sec">${esc(title)}</h2><p class="note">No requests.</p>`;
    return `<h2 class="sec">${esc(title)}</h2><div class="tablewrap"><table class="data">
      <thead><tr class="grp"><th></th><th colspan="3"></th><th colspan="3">Host response</th><th colspan="3">Bartender completion</th></tr>
      <tr><th>${esc(title.replace(/^By /, ''))}</th><th>Count</th><th>Done</th><th>Escal.</th>
      <th>n</th><th>Median</th><th>p90</th><th>n</th><th>Median</th><th>p90</th></tr></thead>
      <tbody>${rows.map(s => `<tr><td>${esc(s.label)}</td><td>${s.count}</td><td>${s.done}</td><td>${s.escalated}</td>
        <td>${s.host.n}</td><td>${dur(s.host.median)}</td><td>${dur(s.host.p90)}</td>
        <td>${s.bartender.n}</td><td>${dur(s.bartender.median)}</td><td>${dur(s.bartender.p90)}</td></tr>`).join('')}</tbody>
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
    const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' })); // BOM so Excel reads UTF-8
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

  async function loadReport() {
    const r = ServTekReports.report(active(await fetchNight()), config);
    const o = r.overall;
    $('report').innerHTML = `<div class="cards">
        <div class="card"><div class="k">Requests</div><div class="v">${o.count}</div><div class="s">${o.done} done · ${o.escalated} escalated</div></div>
        <div class="card"><div class="k">Host response</div><div class="v">${dur(o.host.median)}</div><div class="s">median · p90 ${dur(o.host.p90)} · n ${o.host.n}</div></div>
        <div class="card"><div class="k">Bartender completion</div><div class="v">${dur(o.bartender.median)}</div><div class="s">median · p90 ${dur(o.bartender.p90)} · n ${o.bartender.n}</div></div>
      </div>
      <p class="note">Times are minutes:seconds from when the request was sent. Undone (cancelled) requests are left out.</p>
      ${table('By section', r.by_section)}${table('By side', r.by_side)}${table('By hour block', r.by_hour_block)}${table('By busser / runner', r.by_staff)}`;
  }

  // ---------- reconciliation ----------
  function renderRecon(r) {
    $('recon-badge').textContent = r.flagged; $('recon-badge').classList.toggle('hidden', !r.flagged);
    const blockName = b => (b === '*' ? 'Whole night' : b);
    const cell = (side, b) => {
      const c = r.cells[side][b];
      const diff = c.diff == null ? '' : `<span class="lbl">Diff</span><b>${c.diff > 0 ? '+' : ''}${c.diff}</b>`;
      return `<td class="${c.flag ? 'flag' : c.diff === 0 ? 'ok' : ''}"><div class="cell">
        <span class="lbl">ServTek</span><b>${c.servtek}</b>
        <span class="lbl">Toast</span><input inputmode="numeric" pattern="[0-9]*" value="${c.toast ?? ''}" data-side="${esc(side)}" data-block="${esc(b)}" aria-label="Toast count ${esc(side)} ${esc(b)}" ${connected ? '' : 'disabled'}>
        ${diff}</div></td>`;
    };
    $('recon').innerHTML = `<div class="tablewrap recon"><table class="data">
      <thead><tr><th>Side</th>${r.blocks.map(b => `<th>${esc(blockName(b))}</th>`).join('')}</tr></thead>
      <tbody>${r.sides.map(s => `<tr class="${s.id === '*' ? 'total' : ''}"><td>${esc(s.label)}</td>${r.blocks.map(b => cell(s.id, b)).join('')}</tr>`).join('')}</tbody>
    </table></div>
    <p class="note">${r.flagged ? `<b style="color:#ff8a8a">${r.flagged} difference${r.flagged > 1 ? 's' : ''} flagged.</b>` : 'No differences flagged.'}</p>`;
  }
  async function reconData(n = night()) {
    const [rows, toast] = await Promise.all([fetchNight(n), ServTek.rpc('st_toast_counts', { p_night: n })]);
    return ServTekReports.reconcile(active(rows), toast, config);
  }
  async function loadRecon() { renderRecon(await reconData()); }
  $('recon').addEventListener('change', async e => {
    const inp = e.target.closest('input[data-side]'); if (!inp) return;
    const v = inp.value.trim();
    if (v !== '' && !/^\d+$/.test(v)) { flash('Enter a whole number, or leave it empty.'); return; }
    try {
      await ServTek.rpc('st_set_toast_count', { p_night: night(), p_side: inp.dataset.side, p_hour_block: inp.dataset.block, p_count: v === '' ? null : Number(v) });
      renderRecon(await reconData());
      flash('Saved.', 'ok', 1200);
    } catch (err) { flash(`Not saved — ${esc(err.message)}`); }
  });

  // ---------- requests + visit checks ----------
  async function loadRequests() {
    const requests = await fetchNight();
    $('requests').innerHTML = requests.length ? requests.slice().reverse().map(r => {
      const heard = r.transcript_raw && r.transcript_raw.trim().toLowerCase() !== r.item_text.trim().toLowerCase()
        ? `<span class="heard">Heard: “${esc(r.transcript_raw)}”</span>` : '';
      const visit = r.status === 'cancelled' ? '' : `<span class="visit" data-id="${r.id}"><span class="q">Server visited in 5 min?</span>${
        ['yes', 'no', '10+'].map(a => `<button type="button" data-answer="${a}" class="${r.visit_check === a ? 'on' : ''}">${a}</button>`).join('')}</span>`;
      return `<div class="mrow">
        <span class="item">${esc(r.item_text)}</span>
        <span class="meta">${localHM(r.created_at)} · ${esc(r.section_label)} · ${esc(r.side_label)} · by ${esc(r.created_by_name)}</span>
        <span class="st">${esc(r.status)}</span>
        ${['open', 'escalated', 'dispatched'].includes(r.status)
          ? `<span class="time" data-created="${esc(r.created_at)}">${ServTek.elapsed(r.created_at)}</span>`
          : `<span class="meta">host ${dur(r.host_response_sec)} · bar ${dur(r.bartender_completion_sec)}</span>`}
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

  // ---------- staff (logins and PINs) ----------
  let myId = null;
  const ROLES = ['busser', 'runner', 'host', 'bartender', 'manager'];
  const roleSelect = (name, value) => `<select name="${name}">${ROLES.map(r => `<option value="${r}" ${r === value ? 'selected' : ''}>${r}</option>`).join('')}</select>`;
  function renderStaff(list) {
    $('staff').innerHTML = `
      <form class="staff-form" id="staff-new" autocomplete="off">
        <h2 class="sec" style="margin-top:0">Add a person</h2>
        <input name="display_name" placeholder="Name shown on screens, e.g. Maria" required>
        <input name="username" placeholder="Login name, e.g. maria" autocapitalize="none" autocorrect="off" required>
        ${roleSelect('role', 'busser')}
        <input name="pin" placeholder="PIN (4–8 digits)" inputmode="numeric" pattern="[0-9]{4,8}" required>
        <button type="submit">Add</button>
      </form>
      <div class="tablewrap"><table class="data staff-table">
        <thead><tr><th>Name</th><th>Login</th><th>Role</th><th>New PIN</th><th>Active</th><th></th></tr></thead>
        <tbody>${list.map(p => `<tr data-id="${p.id}" class="${p.active ? '' : 'off'}">
          <td><input name="display_name" value="${esc(p.display_name)}"></td>
          <td><input name="username" value="${esc(p.username)}" autocapitalize="none"></td>
          <td>${roleSelect('role', p.role)}</td>
          <td><input name="pin" placeholder="keep" inputmode="numeric" pattern="[0-9]{4,8}" size="6"></td>
          <td><input type="checkbox" name="active" ${p.active ? 'checked' : ''} ${p.id === myId ? 'disabled' : ''}></td>
          <td><button type="button" data-save="${p.id}">Save</button></td>
        </tr>`).join('')}</tbody>
      </table></div>
      <p class="note">Turning a login off or changing its PIN logs that person out of every device. Past requests keep their name.</p>`;
  }
  async function saveStaff(fields) {
    try {
      renderStaff(await ServTek.rpc('st_staff_save', fields));
      flash('Saved.', 'ok', 1500);
    } catch (err) { flash(`Not saved — ${esc(err.message)}`); }
  }
  $('staff').addEventListener('submit', e => {
    if (e.target.id !== 'staff-new') return;
    e.preventDefault();
    const f = new FormData(e.target);
    saveStaff({ p_id: null, p_username: f.get('username'), p_display_name: f.get('display_name'), p_role: f.get('role'), p_pin: f.get('pin'), p_active: true });
  });
  $('staff').addEventListener('click', e => {
    const b = e.target.closest('[data-save]'); if (!b) return;
    const tr = b.closest('tr'), q = n => tr.querySelector(`[name="${n}"]`);
    saveStaff({ p_id: Number(tr.dataset.id), p_username: q('username').value, p_display_name: q('display_name').value,
      p_role: q('role').value, p_pin: q('pin').value.trim() || null, p_active: q('active').checked });
  });

  // ---------- startup ----------
  (async function init() {
    const me = await ServTek.requirePage(['manager']);
    myId = me.id;
    $('who').textContent = me.display_name;
    config = await ServTek.loadConfig();
    ServTek.watchConfig(c => { config = c; renderLive(); });
    // Current night by the database clock (synced on the first check-in) in the restaurant's timezone.
    const first = await ServTek.rpc('st_queue');
    ServTek.syncClock(first.server_now);
    $('night').value = ServTekReports.nightOf(new Date(ServTek.serverNow()).toISOString(), config);
    reconData().then(r => {
      $('recon-badge').textContent = r.flagged; $('recon-badge').classList.toggle('hidden', !r.flagged);
    }).catch(() => {});
    ServTek.connectLive({
      getConfig: () => config,
      onStatus: c => {
        connected = c;
        ServTek.renderConnBanner(c, 'Showing the last data loaded. Saving is paused until it reconnects.');
        document.querySelectorAll('#recon input').forEach(i => { i.disabled = !c; });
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
