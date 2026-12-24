// Manager "send" tab: send to the bartender (side + drink), the busser (side + supplies), the host
// (section + seat + request) or a runner (bring something: to the host stand, or a section / seat if picked) without switching dashboards. Every send is recorded under the manager's name.
(function () {
  const $ = id => document.getElementById(id);
  const esc = ServTek.esc;
  const S = { dest: null, side: null, section: null, seat: null, counts: {}, otherQty: 1, sending: false };
  const config = () => window.ServTekConfig && window.ServTekConfig();
  const connected = () => window.ServTekConnected && window.ServTekConnected();
  const flash = (html, kind = 'bad', ms = 4000) => flashMsg(kind, html, null, ms);
  const compose = createComposer('msend', { onFlash: m => flash(m, 'info') });
  const sec = () => config()?.sections.find(s => s.id === S.section);
  const stepper = (key, n, min) => `<button type="button" class="minus" data-mstep="${esc(key)}" data-d="-1" ${n > min ? '' : 'disabled'} aria-label="less">−</button>
    <span class="n">${n}</span><button type="button" class="plus" data-mstep="${esc(key)}" data-d="1" aria-label="more">+</button>`;

  function render() {
    const c = config(); if (!c) return;
    document.querySelectorAll('#send-dest [data-dest]').forEach(b => b.classList.toggle('selected', b.dataset.dest === S.dest));
    const needSide = S.dest === 'bartender';
    $('send-side-wrap').classList.toggle('hidden', !needSide);
    $('send-sides').innerHTML = Object.entries(c.sides).map(([id, s]) =>
      `<button type="button" data-mside="${esc(id)}" class="${id === S.side ? 'selected' : ''}">${esc(s.label)}</button>`).join('');
    $('send-host-wrap').classList.toggle('hidden', S.dest !== 'host' && S.dest !== 'run');
    $('send-run-wrap').classList.toggle('hidden', S.dest !== 'run');
    $('send-sec-label').textContent = S.dest === 'run' ? 'section (optional — leave blank for the host stand)' : 'section';
    if (S.dest === 'run') ServTek.renderButtons($('send-run-presets'), c.hostButtons, 'host');
    $('send-sections').innerHTML = c.sections.map(s =>
      `<button type="button" data-msec="${esc(s.id)}" class="${s.id === S.section ? 'selected' : ''}">${esc(s.label)}<small>${esc(s.seats)}</small></button>`).join('');
    const seats = sec()?.seat_list || [];
    $('send-seat-wrap').classList.toggle('hidden', (S.dest !== 'host' && S.dest !== 'run') || !seats.length);
    $('send-seats').innerHTML = seats.map(x => `<button type="button" data-mseat="${esc(x)}" class="${x === S.seat ? 'selected' : ''}">${esc(x)}</button>`).join('');
    $('send-supplies-wrap').classList.toggle('hidden', S.dest !== 'busser');
    $('send-supply-grid').innerHTML = c.supplies.map(n => {
      const k = S.counts[n] || 0;
      return `<div class="supply ${k ? 'on' : ''}"><span class="name">${esc(n)}</span><div class="stepper">${stepper(n, k, 0)}</div></div>`;
    }).join('');
    $('send-text-wrap').classList.toggle('hidden', !S.dest);
    $('send-qty-row').classList.toggle('hidden', S.dest !== 'busser');
    $('send-other-qty').innerHTML = stepper('__other', S.otherQty, 1);
    $('send-text-label').textContent = S.dest === 'bartender' ? 'drink' : S.dest === 'busser' ? 'something else?' : S.dest === 'run' ? 'what to bring' : 'request';
    compose.setDrinks(S.dest === 'bartender' ? c.drinks : null);
    const to = { bartender: 'Send To Bartender!', busser: 'Send To Busser!', host: 'Send To Host!', run: 'Send To Runner!' }[S.dest] || 'Send!';
    $('msend').disabled = !connected() || S.sending;
    $('msend').textContent = S.sending ? 'sending…' : connected() ? to : 'not connected — can’t send';
  }

  $('tab-send').addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.dest) { if (S.dest !== t.dataset.dest) Object.assign(S, { dest: t.dataset.dest, side: null, section: null, seat: null, counts: {}, otherQty: 1 }); }
    else if (t.dataset.mside) S.side = t.dataset.mside;
    else if (t.dataset.msec) {
      if (S.dest === 'run' && S.section === t.dataset.msec) { S.section = null; S.seat = null; } // optional for a runner: tap again to clear
      else { if (S.section !== t.dataset.msec) S.seat = null; S.section = t.dataset.msec; }
    }
    else if (t.dataset.fill) { // runner quick hit: each tap adds one ("Salt x2, Boxes")
      compose.stop();
      const m = new Map(); ($('msend-text').value || '').split(',').map(x => x.trim()).filter(Boolean).forEach(x => { const k = x.match(/^(.*?)(?: x(\d+))?$/); m.set(k[1], +(k[2] || 1)); });
      m.set(t.dataset.fill, Math.min(20, (m.get(t.dataset.fill) || 0) + 1));
      $('msend-text').value = [...m].map(([f, n]) => (n > 1 ? `${f} x${n}` : f)).join(', ');
      return;
    }
    else if (t.dataset.mseat) S.seat = t.dataset.mseat;
    else if (t.dataset.mstep) {
      const d = Number(t.dataset.d);
      if (t.dataset.mstep === '__other') S.otherQty = Math.min(99, Math.max(1, S.otherQty + d));
      else S.counts[t.dataset.mstep] = Math.min(99, Math.max(0, (S.counts[t.dataset.mstep] || 0) + d));
    } else return;
    render();
  });

  async function run(fn, args, label, ids) {
    S.sending = true; render();
    try {
      const res = await ServTek.rpc(fn, args);
      ServTek.notifyChanged();
      const got = res.requests ? res.requests.map(r => r.id) : [res.request.id];
      Object.assign(S, { side: null, section: null, seat: null, counts: {}, otherQty: 1 }); compose.reset();
      flashMsg('sent', `sent: ${label}`, { label: 'undo', run: () => undoRequest(got) }, res.undo_ms || 10000);
    } catch (e) {
      flashMsg('bad', e.network ? 'not sent — no connection.' : `not sent — ${esc(e.message)}`,
        e.network ? { label: 'retry', run: () => { hideFlash(); run(fn, args, label, ids); } } : null);
    } finally { S.sending = false; render(); }
  }

  $('msend').addEventListener('click', () => {
    if (S.sending || !S.dest) return;
    if (!connected()) { flash('not sent — connection lost.'); return; }
    compose.stop();
    const c = config(), text = compose.value();
    if (S.dest === 'bartender') {
      if (!S.side) return flash('pick the bar side first.', 'info', 2500);
      if (!text) return flash('type or dictate the drink first.', 'info', 2500);
      run('st_create_request', { p_target: 'bartender', p_section: null, p_seat: null, p_side: S.side, p_item_type: 'drink', p_item_text: text,
        p_quantity: 1, p_transcript_raw: compose.transcript(), p_client_key: ServTek.newKey() }, `${esc(text)} → ${esc(c.sides[S.side].label)}`);
    } else if (S.dest === 'busser') {
      const items = c.supplies.filter(n => S.counts[n]).map(n => ({ item_text: n, quantity: S.counts[n] }));
      if (text) items.push({ item_text: text, quantity: S.otherQty });
      if (!items.length) return flash('tap + on what’s needed, or type / dictate it.', 'info', 2500);
      run('st_create_supplies', { p_items: items, p_client_key: ServTek.newKey(), p_side: null, p_transcript_raw: text ? compose.transcript() : null },
        `${items.map(i => `${i.quantity} × ${esc(i.item_text)}`).join(', ')} → busser`);
    } else if (S.dest === 'run') {
      if (!text) return flash('type, dictate or tap what the runner should bring.', 'info', 2500);
      const where = ServTek.where({ target_role: 'run', section: S.section, section_label: sec()?.label, seat: S.seat });
      const kinds = new Set(text.split(',').map(x => ServTek.buttonType(x.replace(/ x\d+$/, '').trim(), 'host')));
      const type = kinds.size === 1 ? [...kinds][0] : 'other'; // one kind of thing → its type; a mix → other
      run('st_create_request', { p_target: 'run', p_section: S.section, p_seat: S.seat, p_side: null, p_item_type: type, p_item_text: text,
        p_quantity: 1, p_transcript_raw: compose.transcript(), p_client_key: ServTek.newKey() }, `${esc(text)} → runner · ${esc(where)}`);
    } else {
      if (!S.section) return flash('pick a section first.', 'info', 2500);
      if ((sec().seat_list || []).length && !S.seat) return flash('pick the table / seat first.', 'info', 2500);
      if (!text) return flash('type or dictate the request first.', 'info', 2500);
      const where = ServTek.where({ target_role: 'host', section_label: sec().label, seat: S.seat });
      run('st_create_request', { p_target: 'host', p_section: S.section, p_seat: S.seat, p_side: sec().side, p_item_type: 'other', p_item_text: text,
        p_quantity: 1, p_transcript_raw: compose.transcript(), p_client_key: ServTek.newKey() }, `${esc(text)} → host · ${esc(where)}`);
    }
  });

  // Render once the manager screen has its config; keep the send button in step with the connection.
  const wait = setInterval(() => { if (config()) { render(); clearInterval(wait); } }, 200);
  setInterval(() => { if (config() && !$('tab-send').classList.contains('hidden')) {
    const want = !connected() || S.sending; if ($('msend').disabled !== want) render(); } }, 1000);
})();
