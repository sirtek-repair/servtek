// Self sign-up: a manager names their restaurant, enters their tables, bar seats and other areas, and gets logged in.
(function () {
  const $ = id => document.getElementById(id);
  const esc = ServTek.esc;
  const { parseSeats, seatsText } = window.ServTekFloor;

  // time zone: the restaurant's (set when it was added), this device's, and the US zones
  const US = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];
  const mine = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
  function zonesFor(theirs) {
    const zones = [...new Set([theirs, mine, ...US].filter(Boolean))];
    $('tz').innerHTML = zones.map(z => `<option value="${esc(z)}">${esc(z.replace('_', ' '))}${z === mine ? ' (this device)' : ''}</option>`).join('');
    $('tz').value = theirs || mine;
  }
  zonesFor(null);

  // the setup code: checked before anything else, and shows which restaurant it's for
  let checked = null; // {setup, code, name, timezone}
  const setupVal = () => $('setup').value.trim().toUpperCase();
  async function checkSetup() {
    const r = await ServTek.rpc('st_signup_check', { p_setup: setupVal() }, { auth: false });
    checked = { setup: setupVal(), ...r };
    $('found').innerHTML = `code accepted: <b>${esc(r.name)}</b>`;
    if (!$('r-name').value.trim() || $('r-name').dataset.auto === '1') { $('r-name').value = r.name; $('r-name').dataset.auto = '1'; }
    zonesFor(r.timezone);
    if (r.manager && !$('m-name').value.trim()) $('m-name').value = r.manager;
    if (r.address && !$('r-addr').value.trim()) $('r-addr').value = r.address;
    $('r-fields').classList.remove('hidden');
    $('r-name').focus();
  }
  $('r-name').addEventListener('input', () => { $('r-name').dataset.auto = '0'; });
  $('setup').addEventListener('input', () => { if (checked && setupVal() !== checked.setup) { checked = null; $('r-fields').classList.add('hidden'); } });
  const params = new URLSearchParams(location.search);
  if (params.get('code')) $('setup').value = params.get('code');

  // other areas
  function addArea(a = { name: '', kind: 'tables', count: '' }) {
    const row = document.createElement('div');
    row.className = 'area-row';
    row.innerHTML = `<input data-f="name" placeholder="area name (e.g. patio)" maxlength="30" value="${esc(a.name)}">
      <input data-f="count" placeholder="how many" inputmode="numeric" maxlength="2" value="${esc(a.count)}">
      <select data-f="kind"><option value="tables">tables</option><option value="bar">bar seats</option></select>
      <button type="button" class="btn-plain" data-rm aria-label="remove area">×</button>`;
    row.querySelector('[data-f=kind]').value = a.kind;
    $('areas').appendChild(row);
    preview();
  }
  $('add-area').addEventListener('click', () => { addArea(); $('areas').lastElementChild.querySelector('input').focus(); $('next').textContent = 'next'; });
  $('areas').addEventListener('click', e => { if (e.target.closest('[data-rm]')) { e.target.closest('.area-row').remove(); preview(); if (step === 4) $('next').textContent = areas().length ? 'next' : 'skip'; } });

  const areas = () => [...document.querySelectorAll('.area-row')].map(r => ({
    name: r.querySelector('[data-f=name]').value.trim(),
    kind: r.querySelector('[data-f=kind]').value,
    count: r.querySelector('[data-f=count]').value.trim(),
  })).filter(a => a.name || a.count);
  // same naming as the database: the area's initials and a number
  const initials = name => (name.replace(/[^A-Za-z ]/g, '').split(/\s+/).filter(Boolean).map(w => w[0]).join('').slice(0, 3).toUpperCase());

  function preview() {
    const t = parseSeats($('tables').value), b = parseSeats($('bar').value);
    const rows = [];
    if (t.length) rows.push(['tables', seatsText(t), 'main bar']);
    if (b.length) rows.push(['bar', seatsText(b), 'main bar']);
    for (const a of areas()) {
      const n = +a.count, p = initials(a.name);
      if (!a.name || !(n >= 1 && n <= 80)) continue;
      const list = Array.from({ length: n }, (_, i) => `${p}${i + 1}`);
      rows.push([a.name.toLowerCase(), seatsText(list), a.kind === 'bar' ? 'its own bartender' : 'main bar']);
    }
    $('preview').innerHTML = rows.length
      ? `<div class="tablewrap"><table class="data"><thead><tr><th>area</th><th>tables / seats</th><th>drinks from</th></tr></thead><tbody>${
        rows.map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="note">your tables and areas show here as you type.</p>';
  }
  $('signup').addEventListener('input', () => { preview(); counts(); });
  preview();

  // ---------- steps ----------
  let step = 1;
  const LAST = 5;
  function counts() {
    const t = parseSeats($('tables').value).length, b = parseSeats($('bar').value).length;
    $('count3').textContent = t || b ? `${t} table${t === 1 ? '' : 's'} and ${b} bar seat${b === 1 ? '' : 's'}.` : '';
  }
  function show(n) {
    step = n;
    document.querySelectorAll('.step').forEach(x => x.classList.toggle('hidden', +x.dataset.step !== n));
    document.querySelectorAll('#steps li').forEach(li => {
      li.classList.toggle('on', +li.dataset.s === n); li.classList.toggle('done', +li.dataset.s < n);
    });
    $('back').classList.toggle('invisible', n === 1);
    $('next').textContent = n === LAST ? 'create my restaurant' : n === 4 && !areas().length ? 'skip' : 'next';
    $('error').textContent = '';
    if (n === 4 && !document.querySelector('.area-row')) addArea();
    if (n === LAST) summary();
    const first = document.querySelector(`.step[data-step="${n}"] input, .step[data-step="${n}"] select`);
    if (first && n < LAST) first.focus({ preventScroll: true });
    window.scrollTo(0, 0); document.body.scrollTo(0, 0);
  }
  // each step is checked before moving on
  function check(n) {
    if (n === 1 && !checked) return 'enter your setup code';
    if (n === 1 && $('r-name').value.trim().length < 2) return 'enter your restaurant’s name';
    if (n === 1 && ($('r-addr').value.trim().length < 8 || !/\d/.test($('r-addr').value))) return 'enter your restaurant’s street address, city and state';
    if (n === 2) {
      if (!$('m-name').value.trim()) return 'enter your name';
      if (!/^\d{4,8}$/.test($('pin1').value)) return 'your pin is 4–8 digits';
      if ($('pin1').value !== $('pin2').value) return 'the two pins don’t match';
    }
    if (n === 3 && !parseSeats($('tables').value).length && !parseSeats($('bar').value).length) return 'enter your table numbers or bar seats (or both)';
    if (n === 4) {
      const bad = areas().find(a => !a.name || !/^\d{1,2}$/.test(a.count) || +a.count < 1 || +a.count > 80);
      if (bad) return bad.name ? `how many tables or seats in ${bad.name}? (1–80)` : 'each area needs a name';
    }
    return '';
  }
  function summary() {
    $('summary').innerHTML = `<div class="examples"><span><b>restaurant</b> <span class="summary-v">${esc($('r-name').value.trim())}</span></span>
      <span><b>address</b> <span class="summary-v">${esc($('r-addr').value.trim())}</span></span>
      <span><b>manager</b> <span class="summary-v">${esc($('m-name').value.trim())}</span></span><span><b>time zone</b> ${esc($('tz').value.replace('_', ' '))}</span></div>`;
  }
  $('back').addEventListener('click', () => { if (step > 1) show(step - 1); });
  document.querySelectorAll('#steps li').forEach(li => li.addEventListener('click', () => {
    const n = +li.dataset.s;
    if (n < step) show(n);
    else { for (let i = step; i < n; i++) { const m = check(i); if (m) { show(i); $('error').textContent = m; return; } } show(n); }
  }));
  $('areas').addEventListener('input', () => { if (step === 4) $('next').textContent = areas().length ? 'next' : 'skip'; });

  let result = null;
  $('signup').addEventListener('submit', async e => {
    e.preventDefault();
    if (step === 1 && !checked) {
      if (!setupVal()) { $('error').textContent = 'enter your setup code'; return; }
      $('error').textContent = '';
      try { await checkSetup(); } catch (err) { $('error').textContent = err.network ? 'no connection to ServTek' : err.message; }
      return;
    }
    const m = check(step);
    if (m) { $('error').textContent = m; return; }
    if (step < LAST) { show(step + 1); return; }
    $('next').disabled = true; $('next').textContent = 'creating…';
    try {
      result = await ServTek.rpc('st_signup', {
        p_setup: checked.setup, p_restaurant: $('r-name').value, p_address: $('r-addr').value, p_manager: $('m-name').value, p_pin: $('pin1').value,
        p_tables: parseSeats($('tables').value), p_bar: parseSeats($('bar').value),
        p_areas: areas().map(a => ({ name: a.name, kind: a.kind, count: +a.count })), p_timezone: $('tz').value,
      }, { auth: false });
      ServTek.setRestaurant({ code: result.code, name: result.name });
      ServTek.setSession(result.token, result.user);
      const link = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}index.html?r=${encodeURIComponent(result.code)}`;
      $('d-code').textContent = result.code;
      $('d-link').textContent = link; $('d-link').href = link;
      $('signup').classList.add('hidden'); $('steps').classList.add('hidden'); $('done').classList.remove('hidden');
      window.scrollTo(0, 0); document.body.scrollTo(0, 0);
    } catch (err) {
      $('error').textContent = err.network ? 'no connection to ServTek' : err.message;
      // send them back to the step the problem is on
      const msg = (err.message || '').toLowerCase();
      if (/setup code|already set up|turned off/.test(msg)) { checked = null; $('r-fields').classList.add('hidden'); }
      const back = /setup code|already set up|turned off|restaurant’s name|street address|time zone/.test(msg) ? 1 : /pin|your name/.test(msg) ? 2 : /table numbers|bar seats/.test(msg) && !/area/.test(msg) ? 3 : /area|how many/.test(msg) ? 4 : 0;
      if (back) { const text = $('error').textContent; show(back); $('error').textContent = text; }
    } finally { $('next').disabled = false; if (step === LAST) $('next').textContent = 'create my restaurant'; }
  });
  $('open').addEventListener('click', async () => {
    try { await ServTek.switchTo('manager'); } catch { location.replace('index.html?pick=1'); }
  });
  show(1);
})();
