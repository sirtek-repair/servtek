// Busser / runner order entry.
// Common drink = 2 taps: section, then the drink button (sends immediately, with UNDO).
(function () {
  const $ = id => document.getElementById(id);
  const S = {
    config: null, section: null, sideOverride: null,
    textType: 'other', textTypeAuto: true, transcript: '',
    connected: false, sending: false,
  };
  let flashTimer = null;

  const sectionObj = () => S.config.sections.find(s => s.id === S.section);
  const currentSide = () => S.sideOverride || sectionObj()?.side;
  const sideLabel = id => S.config.sides[id]?.label || id;
  const newKey = ServTek.newKey;
  const TYPE_LABEL = { drink: 'Drink', food: 'Food', napkins: 'Napkins', utensils: 'Utensils', check: 'Check', other: 'Other' };

  // ---------- rendering ----------
  function renderSections() {
    $('sections').innerHTML = S.config.sections.map(s =>
      `<button type="button" data-id="${ServTek.esc(s.id)}" class="${s.id === S.section ? 'selected' : ''}">
         ${ServTek.esc(s.label)}<small>${ServTek.esc(s.seats)}</small></button>`).join('');
  }

  function renderDrinks() {
    const btn = d => `<button type="button" class="tap" data-drink="${ServTek.esc(d.name)}">${ServTek.esc(d.name)}</button>`;
    $('drinks-quick').innerHTML = S.config.drinks.filter(d => d.quick).map(btn).join('');
    $('drinks-more').innerHTML = S.config.drinks.filter(d => !d.quick).map(btn).join('');
  }

  function renderSide() {
    const line = $('side-line');
    if (!S.section) { line.classList.add('hidden'); return; }
    line.classList.remove('hidden');
    const changed = !!S.sideOverride;
    $('side-text').className = changed ? 'changed' : '';
    $('side-text').innerHTML = `Side: <b>${ServTek.esc(sideLabel(currentSide()))}</b> ${changed ? '(changed)' : '(auto)'}`;
    $('side-change').textContent = changed ? 'Use auto' : 'Change';
    $('side-change').classList.toggle('hidden', Object.keys(S.config.sides).length < 2);
  }

  function renderLock() {
    const locked = !S.section;
    $('step2').classList.toggle('locked', locked);
    $('pick-first').classList.toggle('hidden', !locked);
    const canSend = S.connected && !S.sending;
    document.querySelectorAll('#step2 [data-drink], #step2 [data-send], #send').forEach(b => { b.disabled = !canSend; });
    $('send').textContent = S.sending ? 'Sending…' : (S.connected ? 'Send to bartender' : 'Not connected — can’t send');
  }

  function renderType() {
    $('type-label').textContent = TYPE_LABEL[S.textType] + (S.textTypeAuto && S.textType === 'drink' ? ' (matched)' : '');
    document.querySelectorAll('#presets [data-type]').forEach(b =>
      b.classList.toggle('active', !b.dataset.send && b.dataset.type === S.textType && !S.textTypeAuto));
  }

  function renderSuggestions() {
    const text = $('text').value;
    const box = $('suggest');
    const matches = text.trim() ? DrinkMatch.match(text, S.config.drinks) : [];
    if (S.textTypeAuto) {
      S.textType = matches[0] && matches[0].score >= 0.95 ? 'drink' : 'other';
      renderType();
    }
    if (!matches.length || S.textType === 'food') { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    box.innerHTML = `<div class="lead">Drink menu match — tap to fix:</div>` + matches.map((m, i) =>
      `<button type="button" data-match="${i}" class="${DrinkMatch.isExact(text, m) ? 'exact' : ''}">${ServTek.esc(m.name)}</button>`).join('');
    box._matches = matches;
  }

  function render() { renderSections(); renderSide(); renderLock(); renderType(); }

  // ---------- my open requests (live timers) ----------
  let mine = [];
  const overdueMs = () => (S.config?.overdue_minutes || 3) * 60000;
  function renderMine() {
    $('mine').innerHTML = mine.length ? mine.map(r => {
      const late = ServTek.ageMs(r.created_at) > overdueMs();
      return `<div class="mine-row ${late ? 'late' : ''}">
        <div class="main"><div class="item">${ServTek.esc(r.item_text)}</div>
          <div class="meta">${ServTek.esc(r.section_label)} · ${ServTek.esc(r.side_label)} · ${r.dispatched_at ? 'dispatched' : 'waiting'}${late ? ' · <b>LATE</b>' : ''}</div></div>
        <div class="time" data-created="${ServTek.esc(r.created_at)}">${ServTek.elapsed(r.created_at)}</div>
      </div>`;
    }).join('') : '<p class="hint">Nothing waiting. Requests you send show here with a timer until the bartender taps DONE.</p>';
  }
  setInterval(() => {
    let crossed = false;
    document.querySelectorAll('#mine .mine-row').forEach(el => {
      const t = el.querySelector('.time'); t.textContent = ServTek.elapsed(t.dataset.created);
      if (!el.classList.contains('late') && ServTek.ageMs(t.dataset.created) > overdueMs()) crossed = true;
    });
    if (crossed) renderMine();
  }, 1000);

  // ---------- flash messages ----------
  function flash(kind, html, action, ms) {
    const el = $('flash');
    clearTimeout(flashTimer);
    el.className = `flash ${kind}`;
    el.innerHTML = `<span>${html}</span>` + (action ? `<button type="button" id="flash-act">${ServTek.esc(action.label)}</button>` : '');
    if (action) $('flash-act').onclick = action.run;
    if (ms) flashTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }
  const hideFlash = () => { clearTimeout(flashTimer); $('flash').classList.add('hidden'); };

  // ---------- sending ----------
  function needSection() {
    if (S.section) return false;
    flash('info', 'Pick a section first.', null, 2500);
    $('sections').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return true;
  }

  function buildPayload(item_type, item_text, transcript_raw) {
    return { section: S.section, side: currentSide(), auto_side: sectionObj().side, item_type, item_text, transcript_raw: transcript_raw || null, client_key: newKey() };
  }

  async function send(payload, { clearText } = {}) {
    if (S.sending) return;
    if (!S.connected) { flash('bad', 'NOT SENT — connection lost. Wait for it to reconnect.', null, 4000); return; }
    S.sending = true; renderLock();
    const where = `${ServTek.esc(S.config.sections.find(s => s.id === payload.section)?.label)} · ${ServTek.esc(sideLabel(payload.side))}`;
    try {
      const res = await ServTek.rpc('st_create_request', {
        p_section: payload.section, p_side: payload.side, p_auto_side: payload.auto_side, p_item_type: payload.item_type,
        p_item_text: payload.item_text, p_transcript_raw: payload.transcript_raw, p_client_key: payload.client_key });
      ServTek.notifyChanged();
      // Reset for the next request: section must be picked again so nothing goes to the wrong side.
      S.section = null; S.sideOverride = null;
      if (clearText) resetText();
      const id = res.request.id;
      flash('ok', `Sent: ${ServTek.esc(payload.item_text)} → ${where}`, { label: 'UNDO', run: () => undo(id) }, res.undo_ms || 10000);
    } catch (e) {
      // Never drop silently: keep everything on screen and offer a retry with the same key
      // (the server ignores the duplicate if the first attempt actually got through).
      const msg = e.network ? 'NOT SENT — no connection.' : `NOT SENT — ${ServTek.esc(e.message)}`;
      flash('bad', msg, e.network ? { label: 'RETRY', run: () => { hideFlash(); send(payload, { clearText }); } } : null);
    } finally {
      S.sending = false; render();
    }
  }

  async function undo(id) {
    try {
      await ServTek.rpc('st_cancel', { p_id: id });
      ServTek.notifyChanged();
      flash('info', 'Undone. Request removed.', null, 2500);
    } catch (e) { flash('bad', `Couldn’t undo: ${ServTek.esc(e.message)}`, null, 4000); }
  }

  function resetText() {
    $('text').value = ''; S.transcript = ''; S.textType = 'other'; S.textTypeAuto = true;
    renderSuggestions(); renderType();
  }

  // ---------- events ----------
  $('sections').addEventListener('click', e => {
    const b = e.target.closest('button[data-id]'); if (!b) return;
    if (S.section !== b.dataset.id) S.sideOverride = null;
    S.section = b.dataset.id; hideFlash(); render();
  });

  $('side-change').addEventListener('click', () => {
    if (S.sideOverride) { S.sideOverride = null; }
    else {
      const ids = Object.keys(S.config.sides), auto = sectionObj().side;
      S.sideOverride = ids[(ids.indexOf(auto) + 1) % ids.length];
    }
    renderSide();
  });

  $('step2').addEventListener('click', e => {
    const drink = e.target.closest('[data-drink]');
    if (drink) { if (!needSection()) send(buildPayload('drink', drink.dataset.drink)); return; }
    const preset = e.target.closest('[data-type]');
    if (preset) {
      if (preset.dataset.send) { if (!needSection()) send(buildPayload(preset.dataset.type, preset.dataset.send)); return; }
      S.textType = preset.dataset.type; S.textTypeAuto = false;
      $('drinks-more').classList.toggle('hidden', S.textType !== 'drink');
      renderType(); renderSuggestions();
      if (S.textType !== 'drink') $('text').focus();
      return;
    }
    const m = e.target.closest('[data-match]');
    if (m) {
      const match = $('suggest')._matches[Number(m.dataset.match)];
      $('text').value = DrinkMatch.apply($('text').value, match);
      S.textType = 'drink'; S.textTypeAuto = false;
      renderType(); renderSuggestions();
    }
  });

  let debounce;
  $('text').addEventListener('input', () => {
    if (!$('text').value.trim()) S.transcript = '';
    clearTimeout(debounce); debounce = setTimeout(renderSuggestions, 120);
  });

  $('send').addEventListener('click', () => {
    if (needSection()) return;
    const text = $('text').value.trim();
    if (!text) { flash('info', 'Type, dictate, or tap a button first.', null, 2500); return; }
    if (dictation.isListening()) dictation.stop();
    send(buildPayload(S.textType, text, S.transcript), { clearText: true });
  });

  // ---------- MIC ----------
  const dictation = window.createDictation({
    onText: (text, isFinal, rawPart) => {
      $('text').value = text;
      if (isFinal && rawPart) S.transcript = S.transcript ? `${S.transcript} | ${rawPart}` : rawPart;
      renderSuggestions();
    },
    onState: s => {
      $('mic').classList.toggle('listening', s === 'listening');
      $('mic-label').textContent = s === 'listening' ? 'STOP' : 'MIC';
    },
    onError: msg => flash('info', ServTek.esc(msg), null, 3500),
  });
  if (!dictation.supported) { $('mic').style.opacity = .35; $('voice-note').textContent = '· voice not available on this device'; }
  $('mic').addEventListener('click', () => dictation.toggle($('text').value));

  // ---------- startup ----------
  async function loadConfig() {
    S.config = await ServTek.loadConfig();
    if (S.section && !sectionObj()) S.section = null;
    renderDrinks(); render(); renderSuggestions();
  }

  (async function init() {
    const me = await ServTek.requirePage(['busser', 'runner', 'manager']);
    $('who').textContent = `${me.display_name} · ${me.role}`;
    await loadConfig();
    ServTek.watchConfig(c => { S.config = c; if (S.section && !sectionObj()) S.section = null; renderDrinks(); render(); renderSuggestions(); });
    ServTek.connectLive({
      getConfig: () => S.config,
      onStatus: c => { S.connected = c; ServTek.renderConnBanner(c, 'Sending is paused. Nothing you already sent is lost.'); renderLock(); },
      onSnapshot: snap => {
        mine = snap.requests || []; renderMine();
      },
    });
  })().catch(e => flash('bad', `Couldn’t load: ${ServTek.esc(e.message)}`));
})();
