// Host.
//   runner requests: from food runners, oldest first. DISPATCH records the time the host called a server over; DONE closes it.
//     Not dispatched after the overdue time → red, and it shows as escalated for the manager.
//   need from a runner: when a server asks for large side plates, boxes, ketchup, salt, pepper, hot sauce, mayo, aioli or anything else, the host sends it to the
//     runners (quick hit, typed or spoken). A runner taps "on my way", brings it to the host stand and taps done; the host
//     takes it to the table or hands it to the server (the host can also tap done).
(function () {
  const $ = id => document.getElementById(id);
  let snap = null, config = null, connected = false, sending = false, presetType = null;
  const flash = (html, ms = 4000) => flashMsg('bad', html, null, ms);
  const compose = createComposer('hreq', { onFlash: m => flashMsg('info', m, null, 3000) });
  const overdueMs = () => (config?.overdue_minutes || 3) * 60000;
  const isLate = r => !r.dispatched_at && ServTek.ageMs(r.created_at) > overdueMs();
  const incoming = () => snap.requests.filter(r => r.target_role === 'host');
  const runs = () => snap.requests.filter(r => r.target_role === 'run');

  function render() {
    $('hsend').disabled = !connected || !!sending;
    $('hsend').textContent = !connected ? 'not connected' : sending ? 'sending…' : 'send to runner';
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
  // one quick hit at a time (shown picked in slate); "how many" sets the count (1-20)
  let presetFill = null, qty = 1;
  const markPreset = () => document.querySelectorAll('.host-ask .presets [data-fill]')
    .forEach(b => b.classList.toggle('on', b.dataset.fill === presetFill));
  const drawQty = () => {
    $('hqty').innerHTML = `<button type="button" class="minus" data-hq="-1" ${qty > 1 ? '' : 'disabled'} aria-label="less">−</button>
      <span class="n">${qty}</span><button type="button" class="plus" data-hq="1" ${qty < 20 ? '' : 'disabled'} aria-label="more">+</button>`;
  };
  $('hqty').addEventListener('click', e => {
    const b = e.target.closest('[data-hq]'); if (!b) return;
    qty = Math.min(20, Math.max(1, qty + Number(b.dataset.hq))); drawQty();
  });
  drawQty();
  document.querySelector('.host-ask .presets').addEventListener('click', e => {
    const b = e.target.closest('[data-fill]'); if (!b) return;
    compose.stop(); $('hreq-text').value = b.dataset.fill + ' '; presetType = b.dataset.type; presetFill = b.dataset.fill; $('hreq-text').focus();
    $('hreq-text').dispatchEvent(new Event('input', { bubbles: true }));
    markPreset();
  });
  $('hreq-text').addEventListener('input', () => {
    if (presetFill && !$('hreq-text').value.trim().toLowerCase().startsWith(presetFill.toLowerCase())) { presetType = null; presetFill = null; }
    markPreset();
  });
  async function send() {
    if (sending) return;
    const text = compose.value();
    if (!text) { flashMsg('info', 'type or say what’s needed, or tap a quick hit.', null, 2500); return; }
    if (!connected) { flash('not sent — connection lost. wait for it to reconnect.'); return; }
    compose.stop();
    const payload = { p_target: 'run', p_section: null, p_seat: null, p_side: null, p_item_type: presetType || 'other',
      p_item_text: text, p_quantity: qty, p_transcript_raw: compose.transcript() || null, p_client_key: ServTek.newKey() };
    const attempt = async () => {
      sending = true; render();
      try {
        const res = await ServTek.rpc('st_create_request', payload);
        ServTek.notifyChanged();
        const sentQty = payload.p_quantity;
        presetType = null; presetFill = null; qty = 1; drawQty(); markPreset(); compose.reset();
        if (snap && !snap.requests.some(r => r.id === res.request.id)) snap.requests.push(res.request);
        flashMsg('ok', `sent to runner: ${sentQty > 1 ? sentQty + ' × ' : ''}${ServTek.esc(text)}`, { label: 'undo', run: () => undoRequest(res.request.id) }, res.undo_ms || 10000);
      } catch (e) {
        flashMsg('bad', e.network ? 'not sent — no connection.' : `not sent — ${ServTek.esc(e.message)}`,
          e.network ? { label: 'retry', run: () => { hideFlash(); attempt(); } } : null);
      } finally { sending = false; render(); }
    };
    await attempt();
  }
  $('hsend').addEventListener('click', send);

  (async function init() {
    const me = await ServTek.requirePage('host');
    $('who').textContent = me.display_name;
    config = await ServTek.loadConfig();
    ServTek.watchConfig(c => { config = c; render(); });
    ServTek.connectLive({
      getConfig: () => config,
      onStatus: c => { connected = c; ServTek.renderConnBanner(c, 'showing the last list loaded. sending, dispatch and done are paused until it reconnects.'); render(); },
      onSnapshot: s => { snap = s; render(); },
    });
  })().catch(e => flash(`couldn’t load: ${ServTek.esc(e.message)}`, 10000));
})();
