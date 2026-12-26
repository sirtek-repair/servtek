// Busser: the one busser covers the whole floor.
//   left  — "bar needs": supply requests from both bar iPads (labeled by side), with DONE
//   right — send a drink to WINDOW SIDE or BATHROOM SIDE (typed or MIC), and the drinks they sent
(function () {
  const $ = id => document.getElementById(id);
  let config = null, connected = false, sending = false, side = null, snap = null;
  const flash = (html, kind = 'bad', ms = 4000) => flashMsg(kind, html, null, ms);
  const compose = createComposer('drink', { onFlash: m => flash(m, 'info') });

  function renderSides() {
    $('sides').innerHTML = Object.entries(config.sides).map(([id, s]) =>
      `<button type="button" data-side="${ServTek.esc(id)}" class="${id === side ? 'selected' : ''}">${ServTek.esc(s.label)}<small>${ServTek.esc(barName(id))}</small></button>`).join('');
    $('send').disabled = !connected || sending;
    $('send').textContent = sending ? 'sending…' : !connected ? 'not connected — can’t send' : 'Send To Bartender!';
  }
  // Who is on that bar right now (or which side is covering it).
  function barName(id) {
    if (!snap) return '';
    const names = (snap.bartenders || {})[id] || [];
    if (names.length) return names.join(', ');
    const other = Object.keys(config.sides).find(x => x !== id && ((snap.bartenders || {})[x] || []).length);
    return other ? `no bartender · shows on ${config.sides[other].label.toLowerCase()} ipad` : 'no bartender logged in';
  }
  function renderLists() {
    if (!snap) return;
    const bus = snap.requests.filter(r => r.target_role === 'busser' && r.item_type === 'bus');
    $('bus-list').innerHTML = bus.map(r => ServTek.rowHtml(r, { connected })).join('');
    $('bus-empty').classList.toggle('hidden', bus.length > 0);
    $('bus-count').textContent = bus.length ? `· ${bus.length}` : '';
    const sup = snap.requests.filter(r => r.target_role === 'busser' && r.item_type !== 'bus');
    const mine = snap.requests.filter(r => r.target_role === 'bartender' && r.created_by === ServTek.me.id);
    $('supplies').innerHTML = sup.map(r => ServTek.rowHtml(r, { connected })).join('');
    $('supplies-empty').classList.toggle('hidden', sup.length > 0);
    $('sup-count').textContent = sup.length ? `· ${sup.length}` : '';
    $('mine').innerHTML = mine.map(r => ServTek.rowHtml({ ...r, created_by_name: null }, { connected })).join('');
    $('mine-empty').classList.toggle('hidden', mine.length > 0);
  }

  $('sides').addEventListener('click', e => {
    const b = e.target.closest('[data-side]'); if (!b) return;
    side = b.dataset.side; hideFlash(); renderSides();
  });

  async function send(payload) {
    if (sending) return;
    if (!connected) { flash('not sent — connection lost. wait for it to reconnect.'); return; }
    sending = true; renderSides();
    try {
      const res = await ServTek.rpc('st_create_request', payload);
      ServTek.notifyChanged();
      side = null; compose.reset();
      flashMsg('sent', `sent: ${ServTek.esc(payload.p_item_text)} → ${ServTek.esc(config.sides[payload.p_side]?.label)}`,
        { label: 'undo', run: () => undoRequest(res.request.id) }, res.undo_ms || 10000);
    } catch (e) {
      flashMsg('bad', e.network ? 'not sent — no connection.' : `not sent — ${ServTek.esc(e.message)}`,
        e.network ? { label: 'retry', run: () => { hideFlash(); send(payload); } } : null);
    } finally { sending = false; renderSides(); }
  }
  $('send').addEventListener('click', () => {
    if (!side) { flash('pick window side or bathroom side first.', 'info', 2500); return; }
    const text = compose.value();
    if (!text) { flash('type or dictate the drink first.', 'info', 2500); return; }
    compose.stop();
    send({ p_target: 'bartender', p_section: null, p_seat: null, p_side: side, p_item_type: 'drink', p_item_text: text,
      p_quantity: 1, p_transcript_raw: compose.transcript(), p_client_key: ServTek.newKey() });
  });

  const onChange = id => { snap.requests = snap.requests.filter(r => r.id !== id); renderLists(); };
  for (const el of [$('supplies'), $('mine')]) ServTek.bindActions(el, { isConnected: () => connected, onFlash: flash, onChange });

  (async function init() {
    const me = await ServTek.requirePage('busser');
    $('who').textContent = me.display_name;
    config = await ServTek.loadConfig();
    compose.setDrinks(config.drinks);
    renderSides();
    ServTek.watchConfig(c => { config = c; compose.setDrinks(c.drinks); if (side && !c.sides[side]) side = null; renderSides(); renderLists(); });
    ServTek.connectLive({
      getConfig: () => config,
      onStatus: c => { connected = c; ServTek.renderConnBanner(c, 'sending and done are paused. nothing already sent is lost.'); renderSides(); renderLists(); },
      onSnapshot: s => { snap = s; renderLists(); renderSides(); },
    });
  })().catch(e => flash(`couldn’t load: ${ServTek.esc(e.message)}`, 'bad', 10000));
})();
