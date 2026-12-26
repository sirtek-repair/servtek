// Host.
//   runner requests: from food runners, oldest first. DISPATCH records the time the host called a server over; DONE closes it.
//     Not dispatched after the overdue time → red, and it shows as escalated for the manager.
//   need from a runner: when a server asks for large side plates, boxes, ketchup, salt, pepper, hot sauce, mayo, aioli or anything else, the host sends it to the
//     runners (quick hit, typed or spoken). A runner taps "on my way", brings it to the host stand and taps done; the host
//     takes it to the table or hands it to the server (the host can also tap done).
(function () {
  const $ = id => document.getElementById(id);
  let snap = null, config = null, connected = false, sending = false, presetType = null;
  let section = null, seat = null, busArmed = false;   // busArmed: Bussin! tapped, the next table picked goes to the busser   // optional: the table it's for (tap a section, then a seat; tap again to clear)
  const flash = (html, ms = 4000) => flashMsg('bad', html, null, ms);
  const compose = createComposer('hreq', { onFlash: m => flashMsg('info', m, null, 3000) });
  const overdueMs = () => (config?.overdue_minutes || 3) * 60000;
  const isLate = r => !r.dispatched_at && ServTek.ageMs(r.created_at) > overdueMs();
  const incoming = () => snap.requests.filter(r => r.target_role === 'host');
  const runs = () => snap.requests.filter(r => r.target_role === 'run' || (r.target_role === 'busser' && r.item_type === 'bus'));

  const sec = () => (config && section ? config.sections.find(s => s.id === section) : null);
  function renderTables() {
    if (!config) return;
    $('h-sections').innerHTML = config.sections.map(s =>
      `<button type="button" data-id="${ServTek.esc(s.id)}" class="${s.id === section ? 'selected' : ''}">${ServTek.esc(s.label)}<small>${ServTek.esc(s.seats)}</small></button>`).join('');
    const seats = sec() ? sec().seat_list : [];
    $('h-seat-wrap').classList.toggle('hidden', !seats.length);
    $('h-seats').innerHTML = seats.map(x => `<button type="button" data-seat="${ServTek.esc(x)}" class="${x === seat ? 'selected' : ''}">${ServTek.esc(x)}</button>`).join('');
  }
  $('h-sections').addEventListener('click', e => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    if (section === b.dataset.id && !busArmed) { section = null; seat = null; } else { section = b.dataset.id; seat = null; }
    renderTables();
    if (busArmed && !sec().seat_list.length) bus();
  });
  $('h-seats').addEventListener('click', e => {
    const b = e.target.closest('[data-seat]'); if (!b) return;
    seat = seat === b.dataset.seat && !busArmed ? null : b.dataset.seat; renderTables();
    if (busArmed) bus();
  });
  function render() {
    $('hsend').disabled = !connected || !!sending; $('hbus').disabled = !connected || !!sending;
    $('hbus').innerHTML = !connected ? 'not connected' : sending === 'bus' ? 'sending…' : busArmed ? 'Bussin!<small>now tap the table · tap here to cancel</small>' : 'Bussin!<small>tap, then the table</small>';
    $('hbus').classList.toggle('armed', busArmed);
    document.body.classList.toggle('bus-armed', busArmed);
    $('hsend').textContent = !connected ? 'not connected' : sending ? 'sending…' : 'Send To Runner!';
    if (!snap || !config) return;
    const rows = incoming();
    const late = rows.filter(isLate).length, waiting = rows.filter(r => !r.dispatched_at).length;
    $('counts').innerHTML = rows.length ? `· ${waiting} to dispatch` + (late ? ` · <span class="late-txt">${late} late</span>` : '') : '';
    $('empty').classList.toggle('hidden', rows.length > 0);
    $('queue').innerHTML = rows.map(r => ServTek.rowHtml(r, { dispatch: true, done: true, connected })).join('');
    const rr = runs(), waitingRun = rr.filter(r => !r.dispatched_at).length;
    $('run-counts').textContent = rr.length ? `· ${waitingRun ? `${waitingRun} waiting for a runner` : 'all on the way'}` : '';
    $('runs').innerHTML = rr.map(r => ServTek.rowHtml({ ...r, created_by_name: null }, { done: true, connected })).join('');
    $('runs-empty').classList.toggle('hidden', rr.length > 0);
  }
  setInterval(() => { if (snap) { const n = incoming().filter(isLate).length; if (!$('counts').innerHTML.includes(`${n} late`) && n) render(); } }, 1000);

  const onChange = (id, what, req) => {
    if (what === 'dispatched' && req) { const r = snap.requests.find(x => x.id === id); if (r) Object.assign(r, req); }
    else snap.requests = snap.requests.filter(r => r.id !== id);
    render();
  };
  ServTek.bindActions($('queue'), { isConnected: () => connected, onFlash: flash, onChange });
  ServTek.bindActions($('runs'), { isConnected: () => connected, onFlash: flash, onChange });

  // quick hits fill in the request (the host can add a count or detail); the type is kept while the text starts with it
  // quick hits: each tap adds one ("Salt x2, Pepper"), shown picked in slate with a count. Tapping doesn't open the
  // keyboard. Anything typed after the list stays (a table, a note); rewriting the list by hand turns the taps off.
  const taps = new Map();   // fill → count, in the order first tapped
  let extra = '';
  const built = () => [...taps].map(([f, n]) => n > 1 ? `${f} x${n}` : f).join(', ');
  const markPreset = () => document.querySelectorAll('.host-ask .presets [data-fill]').forEach(b => {
    const n = taps.get(b.dataset.fill) || 0;
    b.classList.toggle('on', n > 0);
    let badge = b.querySelector('.n'); if (!badge) { badge = document.createElement('span'); badge.className = 'n'; b.appendChild(badge); }
    badge.textContent = n > 1 ? `×${n}` : '';
    let less = b.querySelector('.less');
    if (!less) { less = document.createElement('span'); less.className = 'less'; less.setAttribute('role', 'button'); less.setAttribute('aria-label', 'one less'); less.textContent = '−'; b.appendChild(less); }
    less.hidden = !n;
  });
  const typeOf = () => {
    const types = new Set([...taps.keys()].map(f => document.querySelector(`.host-ask [data-fill="${f}"]`)?.dataset.type));
    return types.size === 1 ? [...types][0] : null;
  };
  const clearTaps = () => { taps.clear(); extra = ''; presetType = null; markPreset(); };
  document.querySelector('.host-ask .presets').addEventListener('click', e => {
    const b = e.target.closest('[data-fill]'); if (!b) return;
    compose.stop();
    if (e.target.closest('.less')) {   // take one off; at zero it leaves the list
      const n = (taps.get(b.dataset.fill) || 0) - 1;
      if (n > 0) taps.set(b.dataset.fill, n); else taps.delete(b.dataset.fill);
      $('hreq-text').value = taps.size ? built() + extra : extra.trim();
      if (!taps.size) extra = '';
      presetType = typeOf(); markPreset();
      return;
    }
    if (!taps.size) { extra = $('hreq-text').value.trim() ? ' ' + $('hreq-text').value.trim() : ''; }
    taps.set(b.dataset.fill, Math.min(20, (taps.get(b.dataset.fill) || 0) + 1));
    $('hreq-text').value = built() + extra; presetType = typeOf();
    $('hreq-text').dispatchEvent(new Event('input', { bubbles: true }));
    markPreset();
  });
  // keep the keyboard closed: tapping a quick hit never moves focus into the text box
  document.querySelector('.host-ask .presets').addEventListener('pointerdown', e => { if (e.target.closest('[data-fill]')) e.preventDefault(); });
  $('hreq-text').addEventListener('input', () => {
    if (!taps.size) return;
    const v = $('hreq-text').value, b = built();
    if (v.startsWith(b)) extra = v.slice(b.length); else clearTaps();
  });
  async function send() {
    if (sending) return;
    const text = compose.value();
    if (!text) { flashMsg('info', 'type or say what’s needed, or tap a quick hit.', null, 2500); return; }
    if (!connected) { flash('not sent — connection lost. wait for it to reconnect.'); return; }
    compose.stop();
    const payload = { p_target: 'run', p_section: section, p_seat: section ? seat : null, p_side: null, p_item_type: presetType || 'other',
      p_item_text: text, p_quantity: 1, p_transcript_raw: compose.transcript() || null, p_client_key: ServTek.newKey() };
    const attempt = async () => {
      sending = true; render();
      try {
        const res = await ServTek.rpc('st_create_request', payload);
        ServTek.notifyChanged();
        clearTaps(); compose.reset(); section = null; seat = null; renderTables();
        if (snap && !snap.requests.some(r => r.id === res.request.id)) snap.requests.push(res.request);
        flashMsg('sent', `sent to runner: ${ServTek.esc(text)}`, { label: 'undo', run: () => undoRequest(res.request.id) }, res.undo_ms || 10000);
      } catch (e) {
        flashMsg('bad', e.network ? 'not sent — no connection.' : `not sent — ${ServTek.esc(e.message)}`,
          e.network ? { label: 'retry', run: () => { hideFlash(); attempt(); } } : null);
      } finally { sending = false; render(); }
    };
    await attempt();
  }
  $('hsend').addEventListener('click', send);
  // a table needs bussing: a specific table must be picked
  async function bus() {
    if (sending) return;
    busArmed = false;
    const s = sec();
    if (!s || (s.seat_list.length && !seat)) {
      flashMsg('info', !s ? 'pick the table that needs bussing first.' : 'pick the table / seat first.', null, 2500);
      $(s ? 'h-seats' : 'h-sections').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!connected) { flash('not sent — connection lost. wait for it to reconnect.'); return; }
    const payload = { p_target: 'busser', p_section: section, p_seat: seat, p_side: null, p_item_type: 'bus', p_item_text: 'Bus table',
      p_quantity: 1, p_transcript_raw: null, p_client_key: ServTek.newKey() };
    const where = ServTek.where({ target_role: 'busser', item_type: 'bus', section, seat, section_label: s.label });
    const attempt = async () => {
      sending = 'bus'; render();
      try {
        const res = await ServTek.rpc('st_create_request', payload);
        ServTek.notifyChanged();
        section = null; seat = null; renderTables();
        if (snap && !snap.requests.some(r => r.id === res.request.id)) snap.requests.push(res.request);
        flashMsg('sent', `busser alerted: bus ${ServTek.esc(where)}`, { label: 'undo', run: () => undoRequest(res.request.id) }, res.undo_ms || 10000);
      } catch (e) {
        flashMsg('bad', e.network ? 'not sent — no connection.' : `not sent — ${ServTek.esc(e.message)}`,
          e.network ? { label: 'retry', run: () => { hideFlash(); attempt(); } } : null);
      } finally { sending = false; render(); }
    };
    await attempt();
  }
  // Bussin!: tap it, then the table — it goes to the busser as soon as the table is picked (tap again to cancel)
  $('hbus').addEventListener('click', () => {
    busArmed = !busArmed; section = null; seat = null; renderTables(); render();
    if (busArmed) { flashMsg('info', 'pick the table to bus.', null, 2500); $('h-sections').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  });

  (async function init() {
    const me = await ServTek.requirePage('host');
    $('who').textContent = me.display_name;
    config = await ServTek.loadConfig();
    ServTek.renderButtons(document.querySelector('.host-ask .presets'), config.hostButtons, 'host'); markPreset();
    renderTables();
    ServTek.watchConfig(c => { config = c; if (section && !sec()) { section = null; seat = null; } renderTables(); render(); });
    ServTek.connectLive({
      getConfig: () => config,
      onStatus: c => { connected = c; ServTek.renderConnBanner(c, 'showing the last list loaded. sending, dispatch and done are paused until it reconnects.'); render(); },
      onSnapshot: s => { snap = s; render(); },
    });
  })().catch(e => flash(`couldn’t load: ${ServTek.esc(e.message)}`, 10000));
})();
