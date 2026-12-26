// Food runner. Pick the section, then the exact table / bar seat, then type or dictate the request
// (or tap a quick hit — drinks, food, check, general question, napkins, utensils — to fill it in; detail can be added),
// then one of two buttons:
//   send to host — needs a server: the host gets it, DISPATCH then DONE
//   log it       — the runner handles it: only tracked (reports), nobody alerted; the runner taps DONE
// "bring to host" (top): what the host needs brought to the host stand (condiments, side plates, boxes, …).
//   Any runner taps "on my way" (the host sees who), brings it and taps done.
(function () {
  const $ = id => document.getElementById(id);
  let config = null, connected = false, sending = false, section = null, seat = null, snap = null, presetType = null;
  let busArmed = false;   // Bussin! tapped: the next table picked is sent to the busser right away
  const flash = (html, kind = 'bad', ms = 4000) => flashMsg(kind, html, null, ms);
  const compose = createComposer('req', { onFlash: m => flash(m, 'info') });
  const sec = () => config.sections.find(s => s.id === section);
  const seatsFor = () => (sec() ? sec().seat_list : []);
  const ready = () => section && (!seatsFor().length || seat);

  function render() {
    $('sections').innerHTML = config.sections.map(s =>
      `<button type="button" data-id="${ServTek.esc(s.id)}" class="${s.id === section ? 'selected' : ''}">
         ${ServTek.esc(s.label)}<small>${ServTek.esc(s.seats)}</small></button>`).join('');
    const seats = seatsFor();
    $('seat-wrap').classList.toggle('hidden', !seats.length);
    $('seats').innerHTML = seats.map(x => `<button type="button" data-seat="${ServTek.esc(x)}" class="${x === seat ? 'selected' : ''}">${ServTek.esc(x)}</button>`).join('');
    $('req-num').textContent = seats.length ? '3' : '2';
    $('step2').classList.toggle('locked', !ready());
    $('pick-first').textContent = !section ? 'pick a section first.' : 'pick the table / seat.';
    $('pick-first').classList.toggle('hidden', !!ready());
    const ok = connected && !sending;
    $('send').disabled = !ok; $('log').disabled = !ok; $('bus').disabled = !ok;
    $('bus').innerHTML = !connected ? 'not connected' : sending === 'busser' ? 'sending…' : busArmed ? 'Bussin!<small>now tap the table · tap here to cancel</small>' : 'Bussin!<small>tap, then the table</small>';
    $('bus').classList.toggle('armed', busArmed);
    document.body.classList.toggle('bus-armed', busArmed);
    $('send').innerHTML = !connected ? 'not connected' : sending === 'host' ? 'sending…' : 'Needs A Server.<small>send to host</small>';
    $('log').innerHTML = !connected ? 'not connected' : sending === 'runner' ? 'saving…' : 'I’ll Handle It.<small>log it</small>';
  }
  let me = null, seenRuns = null;
  const runs = () => snap.requests.filter(r => r.target_role === 'run');
  const mine = () => snap.requests.filter(r => r.target_role !== 'run');
  function renderRuns() {
    if (!snap) return;
    const rr = runs(), open = rr.filter(r => !r.dispatched_at).length;
    $('runs-wrap').classList.toggle('hidden', !rr.length);
    $('run-counts').textContent = rr.length ? `· ${open ? `${open} waiting` : 'all on the way'}` : '';
    $('runs').innerHTML = rr.map(r => ServTek.rowHtml(r, { dispatch: true, dispatchLabel: 'on my way', done: true, connected })).join('');
    // something new from the host: say so (and buzz phones that can)
    const ids = new Set(rr.map(r => r.id));
    if (seenRuns) {
      const fresh = rr.filter(r => !seenRuns.has(r.id));
      if (fresh.length) {
        flashMsg('info', `host needs: ${fresh.map(r => ServTek.esc(r.item_text)).join(', ')}`, null, 5000);
        try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch {}
      }
    }
    seenRuns = ids;
  }
  function renderMine() {
    if (!snap) return;
    renderRuns();
    const list = mine();
    $('mine').innerHTML = list.map(r => ServTek.rowHtml({ ...r, created_by_name: null }, { connected })).join('');
    $('mine-empty').classList.toggle('hidden', list.length > 0);
  }
  const enriched = r => ({ ...r, section_label: sec()?.label });

  function needPick() {
    if (ready()) return false;
    flash(!section ? 'pick a section first.' : 'pick the table / seat first.', 'info', 2500);
    (section ? $('seats') : $('sections')).scrollIntoView({ behavior: 'smooth', block: 'center' });
    return true;
  }
  async function send(target, item_type, item_text, transcript) {
    if (sending) return;
    if (!connected) { flash('not sent — connection lost. wait for it to reconnect.'); return; }
    const payload = { p_target: target, p_section: section, p_seat: seat, p_side: sec().side, p_item_type: item_type,
      p_item_text: item_text, p_quantity: 1, p_transcript_raw: transcript || null, p_client_key: ServTek.newKey() };
    const where = ServTek.where(enriched({ target_role: target, item_type, section, seat }));
    const attempt = async () => {
      sending = target; render();
      try {
        const res = await ServTek.rpc('st_create_request', payload);
        ServTek.notifyChanged();
        section = null; seat = null; presetType = null; compose.reset();
        if (target === 'busser') flashMsg('sent', `busser alerted: bus ${ServTek.esc(where)}`, { label: 'undo', run: () => undoRequest(res.request.id) }, res.undo_ms || 10000);
        else flashMsg(target === 'runner' ? 'ok' : 'sent', target === 'runner' ? `logged: ${ServTek.esc(item_text)} · ${ServTek.esc(where)} — tap done when handled` : `sent to host: ${ServTek.esc(item_text)} → ${ServTek.esc(where)}`,
          { label: 'undo', run: () => undoRequest(res.request.id) }, res.undo_ms || 10000);
      } catch (e) {
        flashMsg('bad', e.network ? 'not saved — no connection.' : `not sent — ${ServTek.esc(e.message)}`,
          e.network ? { label: 'retry', run: () => { hideFlash(); attempt(); } } : null);
      } finally { sending = false; render(); }
    };
    await attempt();
  }

  // a table needs bussing: a specific table must be picked; no text needed
  // Bussin!: tap it, then the table — it goes to the busser as soon as the table is picked (tap again to cancel)
  const sendBus = () => { busArmed = false; send('busser', 'bus', 'Bus table'); };
  $('bus').addEventListener('click', () => {
    if (busArmed) { busArmed = false; section = null; seat = null; render(); return; }
    section = null; seat = null; busArmed = true; hideFlash(); render();
    flash('pick the table to bus.', 'info', 2500);
    $('sections').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('sections').addEventListener('click', e => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    if (section !== b.dataset.id) seat = null;
    section = b.dataset.id; hideFlash(); render();
    if (busArmed && !seatsFor().length) { sendBus(); return; }
    if (seatsFor().length) $('seat-wrap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('seats').addEventListener('click', e => {
    const b = e.target.closest('[data-seat]'); if (!b) return;
    seat = b.dataset.seat; hideFlash(); render();
    if (busArmed) sendBus();
  });
  // quick hits fill in the request (the runner can add detail); the type is kept for reports while the text starts with it
  $('step2').addEventListener('click', e => {
    const b = e.target.closest('[data-fill]'); if (!b) return;
    compose.stop(); $('req-text').value = b.dataset.fill + ' '; presetType = b.dataset.type; $('req-text').focus();
    $('req-text').dispatchEvent(new Event('input', { bubbles: true }));
  });
  $('req-text').addEventListener('input', () => {
    const t = presetType && document.querySelector(`#step2 [data-type="${presetType}"]`);
    if (t && !$('req-text').value.trim().toLowerCase().startsWith(t.dataset.fill.toLowerCase())) presetType = null;
  });
  function go(target) {
    if (needPick()) return;
    const text = compose.value();
    if (!text) { flash('type or dictate the request first, or tap a quick hit.', 'info', 2500); return; }
    compose.stop();
    send(target, presetType || 'other', text, compose.transcript());
  }
  $('send').addEventListener('click', () => go('host'));
  $('log').addEventListener('click', () => go('runner'));
  ServTek.bindActions($('mine'), { isConnected: () => connected, onFlash: flash,
    onChange: id => { snap.requests = snap.requests.filter(r => r.id !== id); renderMine(); } });
  ServTek.bindActions($('runs'), { isConnected: () => connected, onFlash: flash, onChange: (id, what, req) => {
    if (what === 'dispatched' && req) { const r = snap.requests.find(x => x.id === id); if (r) Object.assign(r, req); }
    else snap.requests = snap.requests.filter(r => r.id !== id);
    renderMine();
  } });

  (async function init() {
    me = await ServTek.requirePage('runner');
    $('who').textContent = me.display_name;
    config = await ServTek.loadConfig();
    ServTek.renderButtons(document.querySelector('#step2 .presets'), config.runnerButtons, 'runner');
    render();
    ServTek.watchConfig(c => { config = c; if (section && !sec()) { section = null; seat = null; } render(); });
    ServTek.connectLive({
      getConfig: () => config,
      onStatus: c => { connected = c; ServTek.renderConnBanner(c, 'sending is paused. nothing already sent is lost.'); render(); renderMine(); },
      onSnapshot: s => { snap = s; renderMine(); },
    });
  })().catch(e => flash(`couldn’t load: ${ServTek.esc(e.message)}`, 'bad', 10000));
})();
