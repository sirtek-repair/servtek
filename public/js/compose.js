// Type-or-speak box shared by the busser, runner and bartender screens.
//   <div class="textrow"><textarea id="X-text"></textarea><button class="mic" id="X-mic"><span class="dot"></span><span class="mic-label">mic</span></button></div>
//   <div class="type-line" id="X-note"></div><div class="suggest hidden" id="X-suggest"></div>
// Dictation fills the text box; nothing is sent automatically. With drinks, close drink-menu
// matches show as tap-to-fix buttons (for misheard names).
(function () {
  window.createComposer = function (prefix, { drinks = null, onFlash = () => {} } = {}) {
    const $ = id => document.getElementById(`${prefix}-${id}`);
    const text = $('text'), mic = $('mic'), note = $('note'), box = $('suggest');
    let transcript = '';
    let drinkList = drinks;

    // With a drink menu, an order of several drinks reads as one line with a dot between drinks:
    // "two margaritas · a beer". Spoken orders are tidied as soon as the words are final; typed ones when you leave
    // the box or send.
    const tidy = () => { if (drinkList && text.value.trim()) { const f = DrinkMatch.formatOrder(text.value, drinkList); if (f !== text.value) text.value = f; } };
    function suggestions() {
      if (!box) return;
      const t = text.value;
      const parts = drinkList && t.trim() ? DrinkMatch.splitItems(t, drinkList) : [];
      const matches = [];
      parts.forEach((p, pi) => { for (const m of DrinkMatch.match(p, drinkList, { limit: parts.length > 1 ? 2 : 3 })) matches.push({ ...m, pi, exact: DrinkMatch.isExact(p, m) }); });
      const show = matches.slice(0, 6);
      box.classList.toggle('hidden', !show.length);
      box.innerHTML = show.length ? '<div class="lead">drink menu match — tap to fix:</div>' + show.map((m, i) =>
        `<button type="button" data-match="${i}" class="${m.exact ? 'exact' : ''}">${ServTek.esc(m.name)}</button>`).join('') : '';
      box._matches = show; box._parts = parts;
    }
    if (box) box.addEventListener('click', e => {
      const b = e.target.closest('[data-match]'); if (!b) return;
      const m = box._matches[Number(b.dataset.match)], parts = box._parts.slice();
      parts[m.pi] = DrinkMatch.apply(parts[m.pi], m);
      text.value = parts.length > 1 ? parts.join(' · ') : parts[0];
      suggestions();
    });
    text.addEventListener('blur', () => { const was = text.value; tidy(); if (text.value !== was) suggestions(); });
    let debounce;
    text.addEventListener('input', () => {
      if (!text.value.trim()) transcript = '';
      clearTimeout(debounce); debounce = setTimeout(suggestions, 120);
    });

    const dictation = window.createDictation({
      onText: (t, isFinal, rawPart) => {
        text.value = t;
        if (isFinal) tidy();
        if (isFinal && rawPart) transcript = transcript ? `${transcript} | ${rawPart}` : rawPart;
        suggestions();
      },
      onState: s => {
        mic.classList.toggle('listening', s === 'listening');
        mic.querySelector('.mic-label').textContent = s === 'listening' ? 'stop' : 'mic';
      },
      onError: msg => onFlash(ServTek.esc(msg)),
    });
    if (!dictation.supported) { mic.style.opacity = .35; if (note) note.textContent = 'voice isn’t available on this device. type instead.'; }
    mic.addEventListener('click', () => dictation.toggle(text.value));

    return {
      value: () => { tidy(); return text.value.trim(); },
      transcript: () => transcript || null,
      stop: () => { if (dictation.isListening()) dictation.stop(); },
      reset: () => { text.value = ''; transcript = ''; suggestions(); },
      setDrinks: d => { drinkList = d; suggestions(); },
      focus: () => text.focus(),
    };
  };

  // Bottom message bar: kind ok | bad | info; optional action button (UNDO / RETRY).
  let flashTimer;
  window.flashMsg = function (kind, html, action, ms) {
    const el = document.getElementById('flash');
    clearTimeout(flashTimer);
    el.className = `flash ${kind}`;
    el.innerHTML = `<span>${html}</span>` + (action ? '<button type="button" id="flash-act"></button>' : '');
    if (action) { const b = document.getElementById('flash-act'); b.textContent = action.label; b.onclick = action.run; }
    if (ms) flashTimer = setTimeout(() => el.classList.add('hidden'), ms);
  };
  window.hideFlash = () => { clearTimeout(flashTimer); document.getElementById('flash').classList.add('hidden'); };

  // Send with one retry path: keep everything on screen if it fails, retry with the same key.
  window.undoRequest = async function (ids) {
    try {
      for (const id of [].concat(ids)) await ServTek.rpc('st_cancel', { p_id: id });
      ServTek.notifyChanged();
      flashMsg('info', 'undone. request removed.', null, 2500);
    } catch (e) { flashMsg('bad', `couldn’t undo: ${ServTek.esc(e.message)}`, null, 4000); }
  };
})();
