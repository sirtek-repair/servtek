// Food runner. Pick the section, then the exact table / bar seat, then type or dictate the request.
// "host" sends it to the host; "I'll handle it" only logs it (tracked in reports, nobody alerted).
// The choice stays until changed, and applies to the one-tap napkins / utensils / check too.
(function () {
  const $ = id => document.getElementById(id);
  let config = null, connected = false, sending = false, section = null, seat = null, snap = null, handler = 'host';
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
    document.querySelectorAll('#step2 [data-send]').forEach(b => { b.disabled = !ok; });
    $('send').disabled = !ok;
    document.querySelectorAll('#handler [data-handler]').forEach(b => b.classList.toggle('selected', b.dataset.handler === handler));
    $('send').classList.toggle('self', handler === 'runner');
    $('send').textContent = sending ? 'saving…' : !connected ? 'not connected — can’t send' : handler === 'runner' ? 'log it — I’ll handle it' : 'send to host';
  }
  function renderMine() {
    if (!snap) return;
    $('mine').innerHTML = snap.requests.map(r => ServTek.rowHtml({ ...r, created_by_name: null }, { connected })).join('');
    $('mine-empty').classList.toggle('hidden', snap.requests.length > 0);
  }
  const enriched = r => ({ ...r, section_label: sec()?.label });

  function needPick() {
    if (ready()) return false;
    flash(!section ? 'pick a section first.' : 'pick the table / seat first.', 'info', 2500);
    (section ? $('seats') : $('sections')).scrollIntoView({ behavior: 'smooth', block: 'center' });
    return true;
  }
  async function send(item_type, item_text, transcript, clearText) {
    if (sending) return;
    if (!connected) { flash('not sent — connection lost. wait for it to reconnect.'); return; }
    const target = handler;
    const payload = { p_target: target, p_section: section, p_seat: seat, p_side: sec().side, p_item_type: item_type,
      p_item_text: item_text, p_quantity: 1, p_transcript_raw: transcript || null, p_client_key: ServTek.newKey() };
    const where = ServTek.where(enriched({ target_role: target, section, seat }));
    const attempt = async () => {
      sending = true; render();
      try {
        const res = await ServTek.rpc('st_create_request', payload);
        ServTek.notifyChanged();
        section = null; seat = null; if (clearText) compose.reset();
        flashMsg('ok', target === 'runner' ? `logged: ${ServTek.esc(item_text)} · ${ServTek.esc(where)} — tap done when handled` : `sent to host: ${ServTek.esc(item_text)} → ${ServTek.esc(where)}`,
          { label: 'undo', run: () => undoRequest(res.request.id) }, res.undo_ms || 10000);
      } catch (e) {
        flashMsg('bad', e.network ? 'not saved — no connection.' : `not sent — ${ServTek.esc(e.message)}`,
          e.network ? { label: 'retry', run: () => { hideFlash(); attempt(); } } : null);
      } finally { sending = false; render(); }
    };
    await attempt();
  }

  $('handler').addEventListener('click', e => {
    const b = e.target.closest('[data-handler]'); if (!b) return;
    handler = b.dataset.handler; render();
  });
  $('sections').addEventListener('click', e => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    if (section !== b.dataset.id) seat = null;
    section = b.dataset.id; hideFlash(); render();
    if (seatsFor().length) $('seat-wrap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('seats').addEventListener('click', e => {
    const b = e.target.closest('[data-seat]'); if (!b) return;
    seat = b.dataset.seat; hideFlash(); render();
  });
  $('step2').addEventListener('click', e => {
    const b = e.target.closest('[data-send]'); if (!b) return;
    if (!needPick()) send(b.dataset.type, b.dataset.send);
  });
  $('send').addEventListener('click', () => {
    if (needPick()) return;
    const text = compose.value();
    if (!text) { flash('type or dictate the request first.', 'info', 2500); return; }
    compose.stop();
    send('other', text, compose.transcript(), true);
  });
  ServTek.bindActions($('mine'), { isConnected: () => connected, onFlash: flash,
    onChange: id => { snap.requests = snap.requests.filter(r => r.id !== id); renderMine(); } });

  (async function init() {
    const me = await ServTek.requirePage('runner');
    $('who').textContent = me.display_name;
    config = await ServTek.loadConfig();
    render();
    ServTek.watchConfig(c => { config = c; if (section && !sec()) { section = null; seat = null; } render(); });
    ServTek.connectLive({
      getConfig: () => config,
      onStatus: c => { connected = c; ServTek.renderConnBanner(c, 'sending is paused. nothing already sent is lost.'); render(); renderMine(); },
      onSnapshot: s => { snap = s; renderMine(); },
    });
  })().catch(e => flash(`couldn’t load: ${ServTek.esc(e.message)}`, 'bad', 10000));
})();
