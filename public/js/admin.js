// Owner screen (admin.html): the SiR Tek owner account. Not staff of any restaurant and has no dashboards.
//   restaurants: every restaurant at a glance, add one; open one for its staff, floor, wi-fi, night report, name / on-off
//   trends:      how each restaurant is doing over time (by week or by night), and how much it has improved
//   change log:  everything changed from this screen
// The owner login is kept apart from staff logins on this device (its own token).
(function () {
  const $ = id => document.getElementById(id);
  const esc = ServTek.esc;
  const TOKEN = 'servtek_owner_token';
  const flash = (html, kind = 'bad', ms = 4000) => flashMsg(kind, html, null, ms);
  const token = () => localStorage.getItem(TOKEN) || '';
  // Owner calls carry the owner token; a lapsed login goes back to the login form.
  async function call(fn, args = {}) {
    try { return await ServTek.rpc(fn, { p_token: token(), ...args }, { auth: false }); }
    catch (e) { if (e.code === 'ST401' || e.status === 401) { localStorage.removeItem(TOKEN); showLogin(); } throw e; }
  }
  const mins = s => (s == null ? '—' : `${ServTekReports.minutesUp(s)} min`);
  const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);
  const DASHES = ['bartender', 'busser', 'host', 'runner', 'manager'];
  // Line colors per restaurant, in this fixed order (checked for color-blind separation on the dark surface).
  const COLORS = ['#338ced', '#d28e05', '#00a888', '#9887ef'];
  let restaurants = [], current = null, floorEditor = null, currentFloor = null;

  // ---------- login ----------
  function showLogin() { $('app').classList.add('hidden'); $('login-view').classList.remove('hidden'); document.body.classList.add('login-page'); }
  function showApp(me) {
    $('login-view').classList.add('hidden'); $('app').classList.remove('hidden'); document.body.classList.remove('login-page');
    $('who').textContent = me.name; $('me-name').textContent = me.name;
    showTab('restaurants');
    call('st_owner_requests').then(renderRequests, () => {}); // the waiting-requests count on the tab
  }
  $('login-form').addEventListener('submit', async e => {
    e.preventDefault(); $('login-error').textContent = '';
    const f = e.target;
    try {
      const r = await ServTek.rpc('st_owner_login', { p_name: f.name.value, p_password: f.password.value }, { auth: false });
      localStorage.setItem(TOKEN, r.token); f.password.value = '';
      showApp(r.owner);
    } catch (x) { $('login-error').textContent = x.network ? 'no connection' : x.message; f.password.value = ''; }
  });
  $('logout').addEventListener('click', async () => {
    try { await call('st_owner_logout'); } catch {}
    localStorage.removeItem(TOKEN); showLogin();
  });
  $('pw-form').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    if (f.new1.value !== f.new2.value) { flash('the new passwords don’t match'); return; }
    try { await call('st_owner_change_password', { p_old: f.old.value, p_new: f.new1.value }); f.reset(); flash('password changed. your other devices were logged out.', 'ok'); }
    catch (x) { flash(esc(x.message)); }
  });

  // ---------- tabs ----------
  function showTab(t) {
    document.querySelectorAll('#tabs [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
    for (const id of ['restaurants', 'trends', 'requests', 'demos', 'log', 'account']) $(`tab-${id}`).classList.toggle('hidden', id !== t);
    if (t === 'restaurants') { closeRestaurant(); loadOverview(); }
    else if (t === 'trends') loadTrends();
    else if (t === 'log') loadLog();
    else if (t === 'demos') loadDemos();
    else if (t === 'requests') loadRequests();
  }
  $('tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });

  // ---------- restaurants overview ----------
  const signupLink = setup => `${location.origin}${location.pathname.replace(/[^/]*$/, '')}signup.html${setup ? `?code=${encodeURIComponent(setup)}` : ''}`;
  const deviceLink = code => `${location.origin}${location.pathname.replace(/[^/]*$/, '')}index.html?r=${encodeURIComponent(code)}`;
  async function loadOverview() {
    try { restaurants = await call('st_owner_restaurants'); } catch (e) { flash(`couldn’t load: ${esc(e.message)}`); return; }
    const zones = ServTekFloor.ZONES;
    $('rest-overview').innerHTML = `
      <div class="rest-list">${restaurants.map(r => `<div class="card rest-card ${r.active ? '' : 'off'}">
        <div class="rest-head"><b>${esc(r.name)}</b> <span class="muted">code: ${esc(r.code)}</span>${r.address ? `<div class="rest-addr">${esc(r.address)}</div>` : r.demo ? '' : '<div class="rest-addr muted">no address yet</div>'}
          ${r.demo ? '<span class="demo-tag">demo</span>' : ''}${r.active ? '' : '<span class="tag late">turned off</span>'}</div>
        <div class="rest-stats">
          <span><b>${r.on_now}</b> on now</span><span><b>${r.staff}</b> staff</span>
          <span><b>${r.requests_7d}</b> requests · 7 days</span><span><b>${mins(r.avg_done_sec_7d)}</b> avg to done</span>
          <span><b>${r.requests_7d ? `${pct(r.late_7d, r.requests_7d)}%` : '—'}</b> late</span>
        </div>
        <div class="note">${r.demo ? `“try the demo” makes private copies of this restaurant (demo rooms) that delete themselves after a day. ${r.demo_rooms ? `<b>${r.demo_rooms}</b> open now.` : 'none open now.'}
          <div class="my-demo">${r.my_demo_room
            ? `your demo room <b class="setup-code">${esc(r.my_demo_room)}</b> never expires. to show someone: <i>try the demo</i> → join → <b>${esc(r.my_demo_room)}</b>. no sign-up form, and it isn’t counted as a sign-up.
               <form class="my-demo-form" data-mydemo autocomplete="off"><input name="room" inputmode="numeric" maxlength="4" placeholder="pick a number" aria-label="room number"><button type="submit" class="btn-small slate">change number</button>
               <button type="button" class="btn-plain" data-mydemo-clear>clear its requests</button></form>`
            : `<button type="button" class="btn-small" data-mydemo-make>make my demo room</button> a room number that never expires, for showing ServTek to people.`}</div>` : `managers: ${r.managers.length ? r.managers.map(esc).join(', ') : '<b>none yet</b>'}`}</div>
        ${!r.demo && !r.staff ? `<div class="setup-box">setup code <b class="setup-code">${esc(r.setup_code || '—')}</b>
          <span class="note">it works once. ${r.invited_at ? `invited <b>${esc(r.invite_name)}</b> (${esc(r.invite_email)}) ${esc(new Date(r.invited_at).toLocaleDateString())}.` : 'invite the manager who will set it up:'}</span>
          <form class="invite-form" data-invite="${esc(r.code)}" autocomplete="off">
            <input name="name" placeholder="manager’s name" maxlength="40" value="${esc(r.invite_name || '')}" required>
            <input name="email" type="email" placeholder="their email" maxlength="120" value="${esc(r.invite_email || '')}" required>
            <button type="submit">${r.invited_at ? 'send again' : 'send invite'}</button>
          </form>
          <span class="note">or share the link yourself: <a href="${esc(signupLink(r.setup_code))}">${esc(signupLink(r.setup_code))}</a></span>
          <button type="button" class="btn-plain" data-newcode="${esc(r.code)}">new code</button></div>` : ''}
        <button type="button" class="btn-small" data-open="${esc(r.code)}">open</button>
      </div>`).join('')}</div>
      <h2 class="sec">add a restaurant</h2>
      <p class="note">it gets a one-time setup code. invite its manager from its card: they set up the floor and their login with the sign-up guide.</p>
      <form id="rest-new" class="staff-form" autocomplete="off">
        <input name="name" placeholder="restaurant name" maxlength="60" required>
        <input name="address" placeholder="street address, city, state (the manager can fill it in)" maxlength="160">
        <input name="zip" placeholder="zip code (5 digits)" inputmode="numeric" maxlength="5" pattern="[0-9]{5}" required aria-label="zip code">
        <select name="tz" aria-label="time zone">${zones.map(z => `<option>${esc(z)}</option>`).join('')}</select>
        <button type="submit">add</button>
      </form>`;
  }
  // the owner's own demo room (never expires)
  $('rest-overview').addEventListener('submit', async e => {
    const f = e.target.closest('[data-mydemo]'); if (!f) return;
    e.preventDefault();
    const room = f.room.value.trim();
    if (room && !/^\d{4}$/.test(room)) { flash('the room number is 4 digits'); return; }
    if (!confirm(room ? `change your demo room to ${room}?` : 'give your demo room a new random number?')) return;
    try { const r = await call('st_owner_demo_room', { p_room: room, p_clear: false }); await loadOverview(); flash(`your demo room is now <b>${esc(r.room)}</b>.`, 'ok', 5000); }
    catch (x) { flash(`not changed — ${esc(x.message)}`); }
  });
  $('rest-overview').addEventListener('click', async e => {
    if (e.target.closest('[data-mydemo-make]')) {
      try { const r = await call('st_owner_demo_room', { p_room: null, p_clear: false }); await loadOverview(); flash(`your demo room is <b>${esc(r.room)}</b>. it never expires.`, 'ok', 6000); }
      catch (x) { flash(`not made — ${esc(x.message)}`); }
      return;
    }
    if (e.target.closest('[data-mydemo-clear]')) {
      if (!confirm('clear every request in your demo room, so it starts fresh?')) return;
      try { await call('st_owner_demo_room', { p_room: null, p_clear: true }); await loadOverview(); flash('cleared. your demo room starts fresh.', 'ok', 3000); }
      catch (x) { flash(`not cleared — ${esc(x.message)}`); }
      return;
    }
  });
  $('rest-overview').addEventListener('click', async e => {
    const nc = e.target.closest('[data-newcode]');
    if (nc) {
      if (!confirm('make a new setup code? the old one stops working.')) return;
      try { await call('st_owner_setup_code', { p_code: nc.dataset.newcode }); flash('new setup code made', 'ok', 2000); await loadOverview(); }
      catch (x) { flash(esc(x.message)); }
      return;
    }
    const b = e.target.closest('[data-open]'); if (b) openRestaurant(b.dataset.open);
  });
  // The invitation email (a plain first version; a designed template comes later). Opens the owner's email app.
  function inviteMail(r) {
    const link = signupLink(r.setup_code);
    const first = String(r.invite_name).split(/\s+/)[0];
    const subject = `Set up ServTek for ${r.name}`;
    const body = [
      `Hi ${first},`,
      '',
      `You're invited to set up ServTek for ${r.name}. ServTek connects your servers, bussers, runners, host and bar on their phones and iPads, so requests get to the right person fast.`,
      '',
      'It takes about 3 minutes:',
      `1. Open this link on your phone or computer: ${link}`,
      `2. Your setup code is ${r.setup_code} (the link fills it in for you).`,
      '3. Follow the 5 short steps: your restaurant, you, your tables and bar, other areas, review.',
      '',
      'The code works once. After that, you add your staff and their PINs from your manager screen.',
      '',
      'Questions? Just reply to this email.',
      '',
      'SiR Tek',
    ].join('\n');
    return `mailto:${encodeURIComponent(r.invite_email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }
  $('rest-overview').addEventListener('submit', async e => {
    if (e.target.matches('.invite-form')) {
      e.preventDefault(); const f = e.target;
      try {
        restaurants = await call('st_owner_invite', { p_code: f.dataset.invite, p_name: f.name.value, p_email: f.email.value });
        const r = restaurants.find(x => x.code === f.dataset.invite);
        location.href = inviteMail(r);
        flash('your email app opened with the invitation. send it from there.', 'ok', 6000);
        loadOverview();
      } catch (x) { flash(esc(x.message)); }
      return;
    }
    if (e.target.id !== 'rest-new') return;
    e.preventDefault(); const f = e.target;
    const before = new Set(restaurants.map(r => r.code));
    try {
      const list = await call('st_owner_restaurant_save', { p_code: null, p_name: f.name.value, p_timezone: f.tz.value, p_active: true, p_address: f.address.value, p_zip: f.zip.value });
      const added = list.find(r => !before.has(r.code));
      await loadOverview();
      flash(`added ${esc(added ? added.name : '')} (code <b>${esc(added ? added.code : '')}</b>). invite its manager from its card below.`, 'ok', 8000);
    }
    catch (x) { flash(`not added — ${esc(x.message)}`); }
  });

  // ---------- one restaurant ----------
  function closeRestaurant() { current = null; $('rest-detail').classList.add('hidden'); $('rest-overview').classList.remove('hidden'); }
  $('back').addEventListener('click', () => { closeRestaurant(); loadOverview(); });
  function openRestaurant(code) {
    current = restaurants.find(r => r.code === code); if (!current) return;
    $('rest-overview').classList.add('hidden'); $('rest-detail').classList.remove('hidden');
    $('rd-title').textContent = current.name;
    $('rd-link').innerHTML = current.demo ? 'the demo restaurant (pin demo).' :
      `set up a device with <a href="${esc(deviceLink(code))}">${esc(deviceLink(code))}</a> (or the restaurant code <b>${esc(code)}</b>); it remembers the restaurant`;
    floorEditor = ServTekFloorEditor($('rd-floor'), {
      load: async () => (currentFloor = await call('st_owner_floor', { p_code: code })),
      save: floor => call('st_owner_floor_save', { p_code: code, p_floor: floor }),
    });
    showSub('staff');
  }
  function showSub(t) {
    document.querySelectorAll('#rd-nav [data-sub]').forEach(b => b.classList.toggle('active', b.dataset.sub === t));
    for (const id of ['staff', 'floor', 'wifi', 'night', 'settings']) $(`rd-${id}`).classList.toggle('hidden', id !== t);
    const code = current.code;
    (async () => {
      if (t === 'staff') renderStaff(await call('st_owner_staff_list', { p_code: code }));
      else if (t === 'floor') await floorEditor.load();
      else if (t === 'wifi') { const w = (await call('st_owner_wifi', { p_code: code })) || {}; $('wifi-form').ssid.value = w.ssid || ''; $('wifi-form').password.value = w.password || ''; }
      else if (t === 'night') {
        currentFloor = await call('st_owner_floor', { p_code: code });
        if (!$('night').value) $('night').value = ServTekReports.nightOf(new Date(Date.now() - 864e5).toISOString(), floorConfig());
        await loadNight();
      } else if (t === 'settings') { $('rest-edit').name.value = current.name; $('rest-edit').address.value = current.address || ''; $('rest-edit').zip.value = current.zip || ''; $('rest-edit').active.checked = current.active;
        $('code-edit').code.value = current.code; $('code-edit').classList.toggle('hidden', !!current.demo); }
    })().catch(e => flash(`couldn’t load: ${esc(e.message)}`));
  }
  $('rd-nav').addEventListener('click', e => { const b = e.target.closest('[data-sub]'); if (b) showSub(b.dataset.sub); });

  // staff (same rules as the manager's staff tab; the owner can also add a restaurant's first manager)
  const toggles = d => {
    const mgr = d.includes('manager');
    return `<div class="toggles">${DASHES.map(x => `<label class="toggle"><input type="checkbox" name="dash" value="${x}" ${mgr || d.includes(x) ? 'checked' : ''} ${x !== 'manager' && mgr ? 'disabled' : ''}><span>${ServTek.DASH_LABEL[x]}</span></label>`).join('')}</div>`;
  };
  const picked = el => {
    const d = [...el.querySelectorAll('input[name=dash]')].filter(i => i.checked).map(i => i.value);
    return d.includes('manager') ? DASHES.slice() : d;
  };
  document.addEventListener('change', e => {
    const i = e.target.closest('#rd-staff input[name=dash][value=manager]'); if (!i) return;
    i.closest('.toggles').querySelectorAll('input[name=dash]').forEach(x => { if (x.value !== 'manager') { x.checked = i.checked || x.checked; x.disabled = i.checked; } });
  });
  function renderStaff(list) {
    const people = list.filter(p => p.display_name !== 'Demo' || !current.demo);
    $('rd-staff').innerHTML = `
      <form class="staff-form" id="staff-new" autocomplete="off">
        <h3 class="sub" style="margin-top:0">add a person</h3>
        <input name="display_name" placeholder="name" required>
        <input name="pin" placeholder="PIN" inputmode="numeric" pattern="[0-9]{4,8}" required>
        <div class="full"><div class="k">dashboards they can open</div>${toggles(people.length ? ['busser'] : ['manager'])}</div>
        <button type="submit">add</button>
      </form>
      ${people.length ? '' : '<p class="note"><b>no staff yet:</b> add the first manager (manager is already on above). they can add everyone else.</p>'}
      <div class="staff-list">${people.map(p => `<div class="staff-card ${p.active ? '' : 'off'}" data-id="${p.id}">
          <input name="display_name" value="${esc(p.display_name)}" aria-label="name">
          <input name="pin" placeholder="new pin" inputmode="numeric" pattern="[0-9]{4,8}" aria-label="new pin">
          <label class="toggle active-t"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}><span>login on</span></label>
          <div class="full">${toggles(p.dashboards && p.dashboards.length ? p.dashboards : [p.role])}</div>
          <button type="button" data-save="${p.id}">save</button>
        </div>`).join('')}</div>
      <p class="note">pins only need to be different within this restaurant. turning a login off or changing its pin logs that person out.</p>`;
  }
  async function saveStaff(fields) {
    try { renderStaff(await call('st_owner_staff_save', { p_code: current.code, ...fields })); flash('saved.', 'ok', 1500); }
    catch (err) { flash(`not saved — ${esc(err.message)}`); }
  }
  $('rd-staff').addEventListener('submit', e => {
    if (e.target.id !== 'staff-new') return;
    e.preventDefault(); const f = e.target;
    saveStaff({ p_id: null, p_display_name: f.display_name.value, p_dashboards: picked(f), p_pin: f.pin.value, p_active: true });
  });
  $('rd-staff').addEventListener('click', e => {
    const b = e.target.closest('[data-save]'); if (!b) return;
    const card = b.closest('.staff-card'), q = n => card.querySelector(`[name="${n}"]`);
    saveStaff({ p_id: Number(card.dataset.id), p_display_name: q('display_name').value, p_dashboards: picked(card),
      p_pin: q('pin').value.trim() || null, p_active: q('active').checked });
  });

  $('wifi-form').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    try { const w = await call('st_owner_wifi_save', { p_code: current.code, p_ssid: f.ssid.value, p_password: f.password.value });
      flash(w.ssid ? `wi-fi saved: ${esc(w.ssid)}` : 'wi-fi cleared', 'ok', 2500); }
    catch (x) { flash(`not saved — ${esc(x.message)}`); }
  });
  // change the code when the restaurant asks: a new random one, or the one they want
  async function changeCode(wanted) {
    const what = wanted ? `to ${wanted}` : 'to a new random code';
    if (!confirm(`change ${current.name}'s code from ${current.code} ${what}? devices set up with ${current.code} keep working.`)) return;
    const before = new Set(restaurants.map(r => r.code));
    try {
      restaurants = await call('st_owner_restaurant_code', { p_code: current.code, p_new: wanted || null });
      current = restaurants.find(r => r.code === wanted) || restaurants.find(r => !before.has(r.code)) || current;
      $('code-edit').code.value = current.code;
      flash(`code changed to <b>${esc(current.code)}</b>. new devices use ${esc(deviceLink(current.code))}`, 'ok', 6000);
    } catch (x) { $('code-edit').code.value = current.code; flash(`not changed — ${esc(x.message)}`); }
  }
  $('code-edit').addEventListener('submit', e => {
    e.preventDefault(); const nc = e.target.code.value.trim().toLowerCase();
    if (nc && nc !== current.code) changeCode(nc);
  });
  $('code-random').addEventListener('click', () => changeCode(null));
  $('rest-edit').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    if (!f.active.checked && current.active && !confirm(`turn ServTek off at ${current.name}? everyone there is logged out.`)) return;
    try {
      restaurants = await call('st_owner_restaurant_save', { p_code: current.code, p_name: f.name.value, p_timezone: '', p_active: f.active.checked, p_address: f.address.value, p_zip: f.zip.value || null });
      current = restaurants.find(r => r.code === current.code); $('rd-title').textContent = current.name;
      flash('saved.', 'ok', 1500);
    } catch (x) { flash(`not saved — ${esc(x.message)}`); }
  });

  // night report (same math as the manager's report)
  const floorConfig = () => ServTek.normalizeFloor(currentFloor, { drinks: [] });
  async function fetchNight() {
    const c = floorConfig(), n = $('night').value;
    const { from, to } = ServTekReports.nightRange(n);
    const rows = await call('st_owner_requests_between', { p_code: current.code, p_from: from, p_to: to });
    return { c, n, rows: ServTekReports.nightRows(rows, n, c, { includeCancelled: true }) };
  }
  async function loadNight() {
    const { c, rows } = await fetchNight();
    const rep = ServTekReports.report(rows.filter(r => r.status !== 'cancelled'), c), o = rep.overall;
    const tbl = (title, groups) => groups.length ? `<h3 class="sub">${esc(title)}</h3><div class="tablewrap"><table class="data"><thead><tr><th></th><th>requests</th><th>done</th><th>late</th><th>avg to done</th><th>p90</th></tr></thead><tbody>${
      groups.map(g => `<tr><td>${esc(g.label)}</td><td>${g.count}</td><td>${g.done}</td><td>${g.escalated}</td><td>${mins(g.bartender.avg)}</td><td>${mins(g.bartender.p90)}</td></tr>`).join('')}</tbody></table></div>` : '';
    $('night-report').innerHTML = o.count ? `<div class="cards">
        <div class="card"><div class="k">requests</div><div class="v">${o.count}</div><div class="s">${o.done} done · ${o.escalated} late</div></div>
        <div class="card"><div class="k">host dispatch</div><div class="v">${mins(o.host.avg)}</div><div class="s">average · p90 ${mins(o.host.p90)}</div></div>
        <div class="card"><div class="k">time to done</div><div class="v">${mins(o.bartender.avg)}</div><div class="s">average · p90 ${mins(o.bartender.p90)}</div></div>
      </div>${tbl('by flow', rep.by_flow)}${tbl('by section', rep.by_section)}${tbl('by hour block', rep.by_hour_block)}`
      : '<p class="note">no requests that night.</p>';
  }
  $('night-load').addEventListener('click', () => loadNight().catch(e => flash(esc(e.message))));
  $('night-csv').addEventListener('click', async () => {
    try {
      const { c, n, rows } = await fetchNight();
      const url = URL.createObjectURL(new Blob(['\ufeff' + ServTekReports.requestsCsv(rows, c)], { type: 'text/csv;charset=utf-8' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `servtek-${current.code}-${n}.csv` });
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { flash(esc(e.message)); }
  });

  // ---------- trends ----------
  let unit = 'week', trends = null;
  $('unit').addEventListener('click', e => {
    const b = e.target.closest('[data-unit]'); if (!b) return;
    unit = b.dataset.unit; document.querySelectorAll('#unit [data-unit]').forEach(x => x.classList.toggle('on', x === b)); loadTrends();
  });
  // weighted averages over a run of buckets
  function period(bs) {
    const n = bs.reduce((a, b) => a + b.requests, 0), done = bs.reduce((a, b) => a + (b.avg_done_sec != null ? b.done : 0), 0);
    return {
      n, late: n ? bs.reduce((a, b) => a + b.late, 0) / n : null,
      avg: done ? bs.reduce((a, b) => a + (b.avg_done_sec != null ? b.avg_done_sec * b.done : 0), 0) / done : null,
    };
  }
  // all restaurants: every location added together, one line in ServTek gold.
  // compare: any combination of restaurants (up to 4 at once, so each keeps its own line color); one = that location alone.
  let view = 'all', chosen = null;
  const ALL_COLOR = '#a3823f', MAX_PICK = 4;
  $('view').addEventListener('click', e => {
    const b = e.target.closest('[data-view]'); if (!b) return;
    view = b.dataset.view; document.querySelectorAll('#view [data-view]').forEach(x => x.classList.toggle('on', x === b)); renderTrends();
  });
  $('pick').addEventListener('click', e => {
    const b = e.target.closest('[data-pick]'); if (!b || b.disabled) return;
    const c = b.dataset.pick;
    if (chosen.has(c)) chosen.delete(c); else if (chosen.size < MAX_PICK) chosen.add(c);
    renderTrends();
  });
  // Adds restaurants' weekly / nightly numbers together. p90 and host dispatch can't be added up, so they're left out.
  function combine(list) {
    const by = new Map();
    for (const r of list) for (const b of r.buckets) {
      const t = by.get(b.start) || { start: b.start, requests: 0, done: 0, late: 0, doneSec: 0, timed: 0, current: false, avg_done_sec: null, p90_done_sec: null, avg_host_dispatch_sec: null };
      t.requests += b.requests; t.done += b.done; t.late += b.late; t.current = t.current || b.current;
      if (b.avg_done_sec != null) { t.doneSec += b.avg_done_sec * b.done; t.timed += b.done; }
      by.set(b.start, t);
    }
    return [...by.values()].sort((a, b) => (a.start < b.start ? -1 : 1)).map(t => ({ ...t, avg_done_sec: t.timed ? t.doneSec / t.timed : null }));
  }
  async function loadTrends() {
    try { trends = await call('st_owner_trends', { p_unit: unit, p_count: unit === 'week' ? 12 : 30 }); }
    catch (e) { flash(`couldn’t load: ${esc(e.message)}`); return; }
    renderTrends();
  }
  function renderTrends() {
    if (!trends) return;
    // each restaurant keeps the same color whatever is chosen (its place in the list of restaurants)
    const all = trends.restaurants.map((r, i) => ({ ...r, color: COLORS[i % COLORS.length] }));
    const withData = all.filter(r => r.buckets.length);
    if (!chosen) chosen = new Set(withData.slice(0, MAX_PICK).map(r => r.code));
    $('pick').classList.toggle('hidden', view !== 'compare');
    $('pick').innerHTML = `<span class="note">compare:</span>` + all.map(r => {
      const on = chosen.has(r.code), full = !on && chosen.size >= MAX_PICK;
      return `<button type="button" class="chip ${on ? 'on' : ''}" data-pick="${esc(r.code)}" ${full ? 'disabled' : ''}>
        ${on ? `<span class="swatch" style="background:${r.color}"></span>` : ''}${esc(r.name)}${r.buckets.length ? '' : ' <small>(no data)</small>'}</button>`;
    }).join('') + (chosen.size >= MAX_PICK ? `<span class="note">up to ${MAX_PICK} at once</span>` : '');
    const shown = view === 'all'
      ? (withData.length ? [{ name: 'all restaurants', color: ALL_COLOR, buckets: combine(withData), combined: true }] : [])
      : withData.filter(r => chosen.has(r.code));
    const k = unit === 'week' ? 2 : 7, word = unit === 'week' ? 'weeks' : 'nights';
    if (!shown.length) {
      $('improve').innerHTML = withData.length ? '<p class="note">pick one or more restaurants above.</p>' : '<p class="note">no requests yet. trends show here once restaurants are using ServTek.</p>';
      $('charts').innerHTML = ''; $('trend-table').innerHTML = ''; return;
    }
    const sw = r => (shown.length > 1 ? `<span class="swatch" style="background:${r.color}"></span>` : '');
    $('improve').innerHTML = `<div class="cards improve">${shown.map(r0 => {
      const r = { ...r0, buckets: r0.buckets.filter(b => !b.current) }; // compare finished weeks / nights only
      if (r.buckets.length < 2 * k) return `<div class="card"><div class="k">${sw(r)}${esc(r.name)}</div>
        <div class="s">needs ${2 * k} finished ${word} to compare (has ${r.buckets.length}).</div></div>`;
      const a = period(r.buckets.slice(0, k)), b = period(r.buckets.slice(-k));
      const change = a.avg && b.avg ? Math.round(100 * (a.avg - b.avg) / a.avg) : null;
      return `<div class="card"><div class="k">${sw(r)}${esc(r.name)}</div>
        <div class="v">${change == null ? '—' : change >= 0 ? `${change}% faster` : `${-change}% slower`}</div>
        <div class="s">time to done: first ${k} ${word} ${mins(a.avg)} → last ${k} ${word} ${mins(b.avg)}</div>
        <div class="s">late: ${a.late == null ? '—' : `${Math.round(a.late * 100)}%`} → ${b.late == null ? '—' : `${Math.round(b.late * 100)}%`}</div></div>`;
    }).join('')}</div>`;
    const metrics = [
      ['average time to done', 'minutes; lower is better', b => (b.avg_done_sec == null ? null : b.avg_done_sec / 60), v => `${ServTekReports.minutesUp(v * 60)} min`],
      ['late requests', 'share not picked up within the overdue time; lower is better', b => (b.requests ? (100 * b.late) / b.requests : null), v => `${Math.round(v)}%`],
      ['requests', view === 'all' ? 'all restaurants together' : 'how much ServTek is used', b => b.requests, v => `${Math.round(v)}`],
    ];
    const legend = shown.length > 1 ? `<div class="legend">${shown.map(r => `<span>${sw(r)}${esc(r.name)}</span>`).join('')}</div>` : '';
    $('charts').innerHTML = legend + metrics.map(([title, sub], mi) =>
      `<div class="chart-card"><div class="chart-title">${esc(title)}</div><div class="chart-sub">${esc(sub)}</div><div class="chart" data-m="${mi}"></div></div>`).join('');
    document.querySelectorAll('#charts .chart').forEach(el => {
      const [, , get, fmt] = metrics[+el.dataset.m];
      lineChart(el, shown.map(r => ({ name: r.name, color: r.color, points: r.buckets.map(b => ({ x: b.start, y: get(b), current: b.current })) })), fmt);
    });
    $('charts').insertAdjacentHTML('beforeend', `<p class="note">dashed: this ${unit === 'week' ? 'week' : 'night'} so far (still in progress).${view === 'all' ? ` combined across ${withData.length} restaurant${withData.length > 1 ? 's' : ''}.` : ''}</p>`);
    $('trend-table').innerHTML = shown.map(r => `<h3 class="sub">${esc(r.name)}</h3><div class="tablewrap"><table class="data"><thead><tr>
      <th>${unit === 'week' ? 'week of' : 'night'}</th><th>requests</th><th>done</th><th>late</th><th>avg to done</th>${r.combined ? '' : '<th>p90</th><th>host dispatch</th>'}</tr></thead><tbody>${
      r.buckets.map(b => `<tr><td>${esc(b.start)}${b.current ? ' (so far)' : ''}</td><td>${b.requests}</td><td>${b.done}</td><td>${b.late}</td><td>${mins(b.avg_done_sec)}</td>${
        r.combined ? '' : `<td>${mins(b.p90_done_sec)}</td><td>${mins(b.avg_host_dispatch_sec)}</td>`}</tr>`).join('')}</tbody></table></div>`).join('');
  }

  // Small SVG line chart: one y scale, 2px lines, 8px markers with a surface ring, end labels, crosshair + tooltip on hover.
  function lineChart(el, series, fmt) {
    const xs = [...new Set(series.flatMap(s => s.points.map(p => p.x)))].sort();
    const W = Math.max(320, el.clientWidth || 640), H = 200, L = 46, R = 90, T = 12, B = 28;
    const vals = series.flatMap(s => s.points.map(p => p.y)).filter(v => v != null);
    const max = Math.max(1, ...vals) * 1.15;
    const X = i => L + (xs.length < 2 ? (W - L - R) / 2 : (i * (W - L - R)) / (xs.length - 1));
    const Y = v => T + (H - T - B) * (1 - v / max);
    const ticks = [0, max / 2, max].map(v => Math.round(v * 10) / 10);
    const label = x => { const d = new Date(`${x}T12:00:00Z`); return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); };
    const every = Math.ceil(xs.length / 6);
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img">`;
    svg += ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}" class="grid"/><text x="${L - 8}" y="${Y(t) + 4}" class="axis" text-anchor="end">${esc(fmt(t))}</text>`).join('');
    svg += xs.map((x, i) => (i % every === 0 || i === xs.length - 1) ? `<text x="${X(i)}" y="${H - 8}" class="axis" text-anchor="middle">${esc(label(x))}</text>` : '').join('');
    const ends = [];
    for (const s of series) {
      const pts = s.points.filter(p => p.y != null).map(p => [X(xs.indexOf(p.x)), Y(p.y), p]);
      if (!pts.length) continue;
      const line = (ps, dash) => ps.length > 1 ? `<path d="${ps.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('')}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${dash ? ' stroke-dasharray="5 5"' : ''}/>` : '';
      // the in-progress week / night is joined with a dashed segment
      const partial = pts.length > 1 && pts[pts.length - 1][2].current;
      svg += line(partial ? pts.slice(0, -1) : pts, false) + (partial ? line(pts.slice(-2), true) : '');
      svg += pts.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="${s.color}" stroke="#18181b" stroke-width="2"/>`).join('');
      const last = pts[pts.length - 1]; ends.push({ y: last[1], x: last[0], name: s.name, v: last[2].y });
    }
    // end labels, nudged apart so they never overlap
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;
    svg += ends.map(e => `<text x="${e.x + 8}" y="${e.y + 4}" class="endlabel">${esc(e.name)}</text>`).join('');
    svg += `<line class="xhair hidden" y1="${T}" y2="${H - B}"/><rect class="hit" x="${L - 10}" y="0" width="${W - L - R + 20}" height="${H}" fill="transparent"/></svg>`;
    el.innerHTML = svg + '<div class="tip hidden"></div>';
    const sv = el.querySelector('svg'), hair = el.querySelector('.xhair'), tip = el.querySelector('.tip');
    const move = ev => {
      const r = sv.getBoundingClientRect(), px = ((ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left) * (W / r.width);
      let i = 0, best = Infinity; xs.forEach((x, j) => { const d = Math.abs(X(j) - px); if (d < best) { best = d; i = j; } });
      hair.setAttribute('x1', X(i)); hair.setAttribute('x2', X(i)); hair.classList.remove('hidden');
      tip.innerHTML = `<b>${esc(label(xs[i]))}</b>` + series.map(s => { const p = s.points.find(q => q.x === xs[i]);
        return `<div><span class="swatch" style="background:${s.color}"></span>${esc(s.name)}: ${p && p.y != null ? esc(fmt(p.y)) : '—'}${p && p.current ? ' (so far)' : ''}</div>`; }).join('');
      tip.classList.remove('hidden');
      const left = (X(i) / W) * r.width; tip.style.left = `${Math.min(r.width - 170, Math.max(0, left + 12))}px`;
    };
    el.querySelector('.hit').addEventListener('mousemove', move);
    el.querySelector('.hit').addEventListener('touchstart', move, { passive: true });
    el.querySelector('.hit').addEventListener('mouseleave', () => { hair.classList.add('hidden'); tip.classList.add('hidden'); });
  }

  // ---------- requests: demo requests to approve, one-time sign-up links ----------
  const joinLink = tok => `${location.origin}${location.pathname.replace(/[^/]*$/, '')}join.html?t=${encodeURIComponent(tok)}`;
  const whenShort = at => new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  function contactLinks(q, setup) {
    const msg = setup ? `Hi ${q.manager}, you're approved for ServTek! Set up ${q.restaurant} here (about 3 minutes): ${signupLink(setup)}` : '';
    return [q.phone ? `<a href="${setup ? `sms:${esc(q.phone.replace(/[^0-9+]/g, ''))}?&body=${encodeURIComponent(msg)}` : `tel:${esc(q.phone.replace(/[^0-9+]/g, ''))}`}">${setup ? 'text setup link' : esc(q.phone)}</a>` : '',
      q.email ? `<a href="mailto:${esc(q.email)}${setup ? `?subject=${encodeURIComponent('Your ServTek setup link')}&body=${encodeURIComponent(msg)}` : ''}">${setup ? 'email setup link' : esc(q.email)}</a>` : ''].filter(Boolean).join(' · ');
  }
  function renderRequests(d) {
    const pending = d.requests.filter(q => q.status === 'pending'), done = d.requests.filter(q => q.status !== 'pending');
    $('req-count').textContent = pending.length || ''; $('req-count').classList.toggle('hidden', !pending.length);
    const card = q => `<div class="req-card${q.status !== 'pending' ? ' decided' : ''}">
      <div class="rest-head"><b>${esc(q.restaurant)}</b> <span class="muted">${esc(whenShort(q.at))}${q.source === 'demo' ? ` · from demo${q.room ? ' room ' + esc(q.room) : ''}` : ' · sign-up link'}</span>
        ${q.status === 'approved' ? '<span class="tag ok-tag">approved</span>' : q.status === 'denied' ? '<span class="tag late">denied</span>' : ''}</div>
      <div class="req-lines"><span>${esc(q.manager)}</span>${q.address ? `<span>${esc(q.address)}</span>` : ''}<span>zip ${esc(q.zip)}</span><span>${contactLinks(q)}</span>
        ${q.tables_note ? `<span class="muted">“${esc(q.tables_note)}”</span>` : ''}</div>
      ${q.status === 'pending' ? `<div class="small-row"><button type="button" class="btn-small" data-approve="${q.id}">approve</button><button type="button" class="btn-plain" data-deny="${q.id}">deny</button></div>`
        : q.status === 'approved' && q.code ? `<div class="req-lines"><span>code <b>${esc(q.code)}</b>${q.setup_code ? ` · setup code <b>${esc(q.setup_code)}</b>` : ' · set up'}</span>
          ${q.setup_code ? `<span>${contactLinks(q, q.setup_code)} · <a href="#" data-copy="${esc(signupLink(q.setup_code))}">copy setup link</a></span>` : ''}</div>` : ''}
    </div>`;
    $('req-list').innerHTML = pending.length ? pending.map(card).join('') : '<p class="note">no requests waiting.</p>';
    $('req-done').innerHTML = done.length ? done.map(card).join('') : '<p class="note">none yet.</p>';
    $('link-list').innerHTML = d.links.length ? `<div class="tablewrap"><table class="data"><thead><tr><th>made</th><th>for</th><th>status</th><th></th></tr></thead><tbody>${d.links.map(l =>
      `<tr><td>${esc(whenShort(l.at))}</td><td>${esc(l.label || '—')}</td>
       <td>${l.used_at ? `used ${esc(whenShort(l.used_at))}${l.restaurant ? ` · ${esc(l.restaurant)} (${esc(l.code)})` : ''}` : new Date(l.expires_at) < new Date() ? 'expired' : 'not used yet'}</td>
       <td>${!l.used_at && new Date(l.expires_at) > new Date() ? `<a href="#" data-copy="${esc(joinLink(l.token))}">copy link</a>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '';
  }
  async function loadRequests() {
    try { renderRequests(await call('st_owner_requests')); } catch (e) { flash(`couldn’t load: ${esc(e.message)}`); }
  }
  $('tab-requests').addEventListener('click', async e => {
    const cp = e.target.closest('[data-copy]');
    if (cp) { e.preventDefault(); ServTek.copyText(cp.dataset.copy, true).then(() => flash('link copied.', 'ok', 1500), () => {}); return; }
    const ap = e.target.closest('[data-approve]'), dn = e.target.closest('[data-deny]');
    if (!ap && !dn) return;
    const id = +(ap || dn).dataset[ap ? 'approve' : 'deny'];
    if (dn && !confirm('deny this request? it moves to decided requests.')) return;
    try {
      renderRequests(await call('st_owner_request_decide', { p_id: id, p_approve: !!ap }));
      if (ap) { await loadOverview(); flash('approved: the restaurant is made. send its manager the setup link (in decided requests).', 'ok', 6000); $('tab-requests').querySelector('details.table-view').open = true; }
      else flash('denied.', 'ok', 1500);
    } catch (x) { flash(`not done — ${esc(x.message)}`); }
  });
  $('link-new').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    try {
      const { token } = await call('st_owner_join_link', { p_label: f.label.value });
      f.reset(); await loadRequests();
      const url = joinLink(token);
      ServTek.copyText(url, true).then(() => flash(`link copied: <b>${esc(url)}</b>`, 'ok', 8000), () => flash(`your link: <b>${esc(url)}</b>`, 'ok', 15000));
    } catch (x) { flash(`not made — ${esc(x.message)}`); }
  });

  // ---------- demo sign-ups ----------
  let demoRows = [];
  async function loadDemos() {
    try {
      demoRows = await call('st_owner_demo_leads');
      const when = at => new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
      $('demos').innerHTML = demoRows.length ? `<p class="note">${demoRows.length} sign-up${demoRows.length === 1 ? '' : 's'} · <button type="button" class="btn-small slate" id="demos-csv">download CSV</button></p>
        <div class="tablewrap"><table class="data"><thead><tr><th>when</th><th>restaurant</th><th>manager</th><th>zip</th><th>phone</th><th>email</th></tr></thead><tbody>${demoRows.map(d =>
          `<tr><td>${esc(when(d.at))}</td><td>${esc(d.restaurant)}</td><td>${esc(d.manager)}</td><td>${esc(d.zip)}</td>
           <td>${d.phone ? `<a href="tel:${esc(d.phone.replace(/[^0-9+]/g, ''))}">${esc(d.phone)}</a>` : '—'}</td>
           <td>${d.email ? `<a href="mailto:${esc(d.email)}">${esc(d.email)}</a>` : '—'}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="note">nobody has started a demo yet.</p>';
    } catch (e) { flash(`couldn’t load: ${esc(e.message)}`); }
  }
  $('demos').addEventListener('click', e => {
    if (!e.target.closest('#demos-csv')) return;
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [['when', 'restaurant', 'manager', 'zip', 'phone', 'email'].join(',')]
      .concat(demoRows.map(d => [d.at, d.restaurant, d.manager, d.zip, d.phone, d.email].map(q).join(','))).join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `servtek-demo-signups-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // ---------- change log ----------
  async function loadLog() {
    try {
      const rows = await call('st_owner_log_list');
      $('log').innerHTML = rows.length ? `<div class="tablewrap"><table class="data"><thead><tr><th>when</th><th>who</th><th>restaurant</th><th>what</th></tr></thead><tbody>${rows.map(l => {
        const d = l.detail || {}, extra = d.name ? ` · ${d.name}` : d.ssid ? ` · ${d.ssid}` : d.to ? ` · ${d.from} → ${d.to}` : '';
        return `<tr><td>${esc(new Date(l.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</td><td>${esc(l.owner)}</td><td>${esc(l.restaurant || '—')}</td><td>${esc(l.action + extra)}${d.pin_changed ? ' · new pin' : ''}${d.active === false ? ' · login off' : ''}</td></tr>`;
      }).join('')}</tbody></table></div>` : '<p class="note">nothing yet.</p>';
    } catch (e) { flash(`couldn’t load: ${esc(e.message)}`); }
  }

  // ---------- start ----------
  if (!ServTek.configured()) { showLogin(); $('login-error').textContent = 'ServTek isn’t connected to Supabase yet.'; return; }
  if (!token()) { showLogin(); return; }
  call('st_owner_me').then(showApp).catch(e => { if (e.network) { showLogin(); $('login-error').textContent = 'no connection'; } });
})();
