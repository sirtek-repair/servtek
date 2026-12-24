// Bartender iPad (one bar side).
//   left  — drinks from the busser for this side, oldest first, one big DONE each. Red + LATE after the
//           overdue time. If the other side has no bartender logged in, its drinks show here tagged "other side".
//   right — "need from busser": tap a supply to add one (tap again for more, − takes one off), or type / MIC something else, then send.
//           Below: what this side asked the busser for, with timers, until the busser taps DONE.
(function () {
  const $ = id => document.getElementById(id);
  let snap = null, config = null, connected = false, sending = false, announced = false;
  const counts = {};   // supply name → quantity picked
  const flash = (html, kind = 'bad', ms = 4000) => flashMsg(kind, html, null, ms);
  const compose = createComposer('sup', { onFlash: m => flash(m, 'info') });
  const sideLabel = id => config?.sides[id]?.label || id;
  // Change Side: the side picker, this iPad's side marked
  $('change-side').onclick = () => ServTek.openDashboardPicker(ServTek.me || ServTek.user(), false, true);

  const stepper = (key, n) => `<button type="button" class="minus" data-step="${ServTek.esc(key)}" data-d="-1" ${n ? '' : 'disabled'} aria-label="less">−</button>
    <span class="n">${n}</span><button type="button" class="plus" data-step="${ServTek.esc(key)}" data-d="1" aria-label="more">+</button>`;
  let openGroup = null; // the category showing its items (one at a time)
  const supplyBtn = (name, extra = '') => {
    const n = counts[name] || 0;
    return `<button type="button" class="supply tap-add ${n ? 'on' : ''} ${extra}" data-add="${ServTek.esc(name)}">
        <span class="name">${ServTek.esc(name)}</span>
        ${n ? `<span class="qty">×${n}</span><span class="minus" role="button" tabindex="0" data-step="${ServTek.esc(name)}" data-d="-1" aria-label="one less">−</span>` : ''}
      </button>`;
  };
  // A category (e.g. Fruit) is one button where its first item would be; tap it to show its items, tap again to fold.
  function renderSupplies() {
    const groups = config.supplyGroups || {}, placed = new Set();
    $('supply-grid').innerHTML = config.supplies.map(name => {
      const g = groups[name];
      if (!g) return supplyBtn(name);
      if (placed.has(g)) return '';
      placed.add(g);
      const items = config.supplies.filter(n => groups[n] === g), open = openGroup === g;
      const picked = items.reduce((t, n) => t + (counts[n] || 0), 0);
      return `<button type="button" class="supply group-toggle ${open ? 'open' : ''} ${picked ? 'on' : ''}" data-group="${ServTek.esc(g)}" aria-expanded="${open}">
          <span class="name">${ServTek.esc(g)} ${open ? '▴' : '▾'}</span>${picked ? `<span class="qty">×${picked}</span>` : ''}
        </button>${open ? `<div class="group-list">${items.map(n => supplyBtn(n, 'group-item')).join('')}</div>` : ''}`;
    }).join('');
    $('send-sup').disabled = !connected || sending;
    $('send-sup').textContent = sending ? 'sending…' : !connected ? 'not connected — can’t send' : 'Send To Busser!';
  }
  function render() {
    if (!snap || !config) return;
    $('side-header').textContent = String(sideLabel(snap.side) || 'bar').toLowerCase(); // the same name as the side button tapped
    if (!announced && snap.side) { announced = true; const just = sessionStorage.getItem('st_side_pick'); if (just) { sessionStorage.removeItem('st_side_pick'); flash(`this ipad is now <b>${ServTek.esc(sideLabel(snap.side).toLowerCase())}</b>`, 'ok', 3500); } }
    const cov = Object.keys(config.sides).filter(id => id !== snap.side && !snap.presence[id]);
    $('covering').classList.toggle('hidden', !cov.length);
    $('covering').textContent = cov.length ? `also showing ${cov.map(id => sideLabel(id).toLowerCase()).join(' + ')} drinks — no bartender logged in there` : '';
    const drinks = snap.requests.filter(r => r.target_role === 'bartender');
    const sent = snap.requests.filter(r => r.target_role === 'busser');
    $('count').textContent = drinks.length ? `· ${drinks.length} open` : '';
    $('empty').classList.toggle('hidden', drinks.length > 0);
    $('queue').innerHTML = drinks.map(r => ServTek.rowHtml(r.covering ? r : { ...r, side_label: '', side: '' }, { connected })).join('');
    $('sent').innerHTML = sent.map(r => ServTek.rowHtml({ ...r, side_label: '', side: '' }, { connected })).join('');
    $('sent-empty').classList.toggle('hidden', sent.length > 0);
  }

  document.addEventListener('click', e => {
    const grp = e.target.closest('[data-group]'); if (grp) { openGroup = openGroup === grp.dataset.group ? null : grp.dataset.group; renderSupplies(); return; }
    const add = !e.target.closest('[data-step]') && e.target.closest('[data-add]');
    if (add) { const k = add.dataset.add; counts[k] = Math.min(99, (counts[k] || 0) + 1); renderSupplies(); return; }
    const b = e.target.closest('[data-step]'); if (!b) return;
    const key = b.dataset.step, d = Number(b.dataset.d);
    counts[key] = Math.min(99, Math.max(0, (counts[key] || 0) + d));
    renderSupplies();
  });

  async function sendSupplies(items, key, transcript) {
    sending = true; renderSupplies();
    try {
      const res = await ServTek.rpc('st_create_supplies', { p_items: items, p_client_key: key, p_side: null, p_transcript_raw: transcript });
      ServTek.notifyChanged();
      for (const k of Object.keys(counts)) delete counts[k]; openGroup = null;
      compose.reset();
      const ids = res.requests.map(r => r.id);
      flashMsg('sent', `sent to busser: ${items.map(i => config.supplies.includes(i.item_text) ? `${i.quantity} × ${ServTek.esc(i.item_text)}` : ServTek.esc(i.item_text)).join(', ')}`,
        { label: 'undo', run: () => undoRequest(ids) }, res.undo_ms || 10000);
    } catch (e) {
      flashMsg('bad', e.network ? 'not sent — no connection.' : `not sent — ${ServTek.esc(e.message)}`,
        e.network ? { label: 'retry', run: () => { hideFlash(); sendSupplies(items, key, transcript); } } : null);
    } finally { sending = false; renderSupplies(); }
  }
  $('send-sup').addEventListener('click', () => {
    if (sending) return;
    if (!connected) { flash('not sent — connection lost.'); return; }
    compose.stop();
    const items = config.supplies.filter(n => counts[n]).map(n => ({ item_text: n, quantity: counts[n] }));
    const other = compose.value();
    if (other) items.push({ item_text: other, quantity: 1 });
    if (!items.length) { flash('tap what you need (tap again for more), or type / dictate it.', 'info', 2500); return; }
    sendSupplies(items, ServTek.newKey(), other ? compose.transcript() : null);
  });

  const onChange = id => { snap.requests = snap.requests.filter(r => r.id !== id); render(); };
  for (const el of [$('queue'), $('sent')]) ServTek.bindActions(el, { isConnected: () => connected, onFlash: flash, onChange });

  (async function init() {
    const me = await ServTek.requirePage('bartender');
    $('who').textContent = me.display_name;
    config = await ServTek.loadConfig();
    renderSupplies();
    ServTek.watchConfig(c => { config = c; renderSupplies(); render(); });
    ServTek.connectLive({
      getConfig: () => config,
      onStatus: c => { connected = c; ServTek.renderConnBanner(c, 'showing the last queue loaded. done and sending are paused until it reconnects.'); render(); renderSupplies(); },
      onSnapshot: s => { snap = s; render(); },
    });
  })().catch(e => flash(`couldn’t load: ${ServTek.esc(e.message)}`, 'bad', 10000));
})();
