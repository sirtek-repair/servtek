// Floor editor: a restaurant's bar sides, sections and their tables / seats, bartender supplies, time zone and
// when a night starts. Used by the manager (Admin → floor, st_floor_save) and the owner (admin.html,
// st_owner_floor_save). Every screen picks the change up within 2 minutes, or at once when it reloads.
//   ServTekFloorEditor(el, { load: async () => floor, save: async floor => savedFloor, readOnly, onSaved })
(function () {
  const esc = ServTek.esc;
  const flash = (html, kind = 'bad', ms = 4000) => flashMsg(kind, html, null, ms);
  const ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles',
    'America/Anchorage', 'Pacific/Honolulu', 'America/Puerto_Rico', 'America/Toronto', 'America/Vancouver', 'Europe/London'];
  const hourLabel = h => (h === 0 ? 'midnight' : h === 12 ? 'noon' : `${h} a.m.`);

  // "T1-T10, B1–B3, 5" → T1 … T10, B1, B2, B3, 5
  function parseSeats(text) {
    const out = [];
    for (const part of String(text).split(/[,\n]+/).map(x => x.trim()).filter(Boolean)) {
      const m = part.match(/^([A-Za-z]*)\s*(\d+)\s*[-–—]\s*\1?\s*(\d+)$/);
      if (m && +m[3] >= +m[2] && +m[3] - +m[2] < 80) for (let i = +m[2]; i <= +m[3]; i++) out.push(`${m[1]}${i}`);
      else out.push(part);
    }
    return [...new Set(out)];
  }
  // T1 … T10 → "T1–T10" when the list is one simple run, else the list itself.
  function seatsText(list) {
    if (!list.length) return '';
    const m = list.map(x => String(x).match(/^([A-Za-z]*)(\d+)$/));
    if (list.length > 2 && m.every(Boolean) && m.every(x => x[1] === m[0][1]) && m.every((x, i) => +x[2] === +m[0][2] + i)) {
      return `${list[0]}–${list[list.length - 1]}`;
    }
    return list.join(', ');
  }
  const slug = (label, taken) => {
    const base = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'x';
    let id = base, n = 2;
    while (taken.includes(id)) id = `${base}_${n++}`;
    return id;
  };

  window.ServTekFloorEditor = function (el, opts) {
    let F = null; // floor being edited
    const readOnly = !!opts.readOnly;
    const q = sel => el.querySelector(sel);
    function render() {
      if (!F) { el.innerHTML = '<p class="note">loading…</p>'; return; }
      const sides = Object.entries(F.sides);
      const dis = readOnly ? 'disabled' : '';
      el.innerHTML = `
        <h2 class="sec">bar sides</h2>
        <p class="note">each bar side gets its own bartender ipad. one bar? keep one side.</p>
        <div class="floor-list">${sides.map(([id, s]) => `<div class="floor-row">
          <input data-side-label="${esc(id)}" value="${esc(s.label)}" maxlength="30" placeholder="side name" ${dis}>
          <button type="button" class="btn-small danger" data-del-side="${esc(id)}" ${dis || sides.length < 2 ? 'disabled' : ''}>remove</button></div>`).join('')}
        </div>
        <button type="button" class="btn-small" id="add-side" ${dis}>+ add bar side</button>

        <h2 class="sec">sections</h2>
        <p class="note">what runners and the host pick. tables / seats: a list or a range, e.g. <b>T1-T10</b> or <b>1-4, patio</b>.</p>
        <div class="floor-list">${F.sections.map((s, i) => `<div class="floor-card" data-i="${i}">
          <input data-f="label" value="${esc(s.label)}" maxlength="30" placeholder="section name" ${dis}>
          <select data-f="side" ${dis} aria-label="bar side">${sides.map(([id, sd]) => `<option value="${esc(id)}" ${id === s.side ? 'selected' : ''}>${esc(sd.label)}</option>`).join('')}</select>
          <input data-f="seats" value="${esc(seatsText(s.seat_list))}" placeholder="tables / seats" ${dis}>
          <span class="floor-btns">
            <button type="button" class="btn-small" data-up="${i}" ${dis || i === 0 ? 'disabled' : ''} aria-label="move up">↑</button>
            <button type="button" class="btn-small danger" data-del-sec="${i}" ${dis || F.sections.length < 2 ? 'disabled' : ''}>remove</button>
          </span></div>`).join('')}
        </div>
        <button type="button" class="btn-small" id="add-sec" ${dis}>+ add section</button>

        <h2 class="sec">bartender supplies</h2>
        <p class="note">the buttons on the bartender's "need from busser" panel, one per line, in order.</p>
        <textarea id="floor-supplies" rows="6" ${dis}>${esc(F.supplies.join('\n'))}</textarea>

        <h2 class="sec">time</h2>
        <div class="floor-row">
          <label class="note">time zone <select id="floor-tz" ${dis}>${[...new Set([F.timezone, ...ZONES])].map(z => `<option ${z === F.timezone ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select></label>
          <label class="note">a night ends at <select id="floor-roll" ${dis}>${Array.from({ length: 13 }, (_, h) => `<option value="${h}" ${h === F.night_rollover_hour ? 'selected' : ''}>${hourLabel(h)}</option>`).join('')}</select></label>
        </div>
        <p class="note">requests before this hour count toward the previous night in reports.</p>
        <div class="error" id="floor-error"></div>
        ${readOnly ? '<p class="note">the demo can’t change the floor.</p>' : '<button type="button" class="btn-primary" id="floor-save">save floor</button>'}`;
    }

    // Copies what is typed into F (so adding / removing rows keeps unsaved edits).
    function collect() {
      el.querySelectorAll('[data-side-label]').forEach(i => { F.sides[i.dataset.sideLabel].label = i.value; F.sides[i.dataset.sideLabel].header = i.value; });
      el.querySelectorAll('.floor-card').forEach(c => {
        const s = F.sections[+c.dataset.i];
        s.label = c.querySelector('[data-f=label]').value;
        s.side = c.querySelector('[data-f=side]').value;
        s.seat_list = parseSeats(c.querySelector('[data-f=seats]').value);
        s.seats = seatsText(s.seat_list);
      });
      F.supplies = q('#floor-supplies').value.split('\n').map(x => x.trim()).filter(Boolean);
      F.timezone = q('#floor-tz').value;
      F.night_rollover_hour = +q('#floor-roll').value;
    }

    async function save() {
      collect();
      q('#floor-error').textContent = '';
      const floor = {
        sides: Object.fromEntries(Object.entries(F.sides).map(([id, s]) => [id, { label: s.label.trim().toUpperCase(), header: s.label.trim() }])),
        sections: F.sections.map(s => ({ id: s.id, label: s.label.trim().toUpperCase(), side: s.side, seats: s.seats, seat_list: s.seat_list })),
        supplies: F.supplies, timezone: F.timezone, night_rollover_hour: F.night_rollover_hour, hour_blocks: F.hour_blocks,
      };
      try {
        const saved = await opts.save(floor);
        F = edit(saved);
        render();
        flash('floor saved — every screen updates within 2 minutes', 'ok', 3000);
        if (opts.onSaved) opts.onSaved(saved);
      } catch (x) { q('#floor-error').textContent = x.network ? 'no connection — not saved' : x.message; }
    }

    const edit = c => ({
      sides: Object.fromEntries(Object.entries(c.sides || {}).map(([id, s]) => [id, { label: s.label || '', header: s.header || s.label || '' }])),
      sections: (c.sections || []).map(s => ({ ...s, seat_list: (s.seat_list || []).map(String) })),
      supplies: (c.supplies || []).map(x => (typeof x === 'string' ? x : x.name)),
      timezone: c.timezone || 'America/New_York',
      night_rollover_hour: c.night_rollover_hour ?? 5,
      hour_blocks: c.hour_blocks || [],
    });

    el.addEventListener('click', e => {
      const t = e.target.closest('button'); if (!t || readOnly) return;
      if (t.id === 'floor-save') return save();
      collect();
      if (t.id === 'add-side') { const id = slug(`side ${Object.keys(F.sides).length + 1}`, Object.keys(F.sides)); F.sides[id] = { label: '', header: '' }; }
      else if (t.dataset.delSide) {
        const id = t.dataset.delSide, other = Object.keys(F.sides).find(x => x !== id);
        delete F.sides[id];
        F.sections.forEach(s => { if (s.side === id) s.side = other; });
      } else if (t.id === 'add-sec') {
        F.sections.push({ id: slug(`section ${F.sections.length + 1}`, F.sections.map(s => s.id)), label: '', side: Object.keys(F.sides)[0], seats: '', seat_list: [] });
      } else if (t.dataset.delSec) F.sections.splice(+t.dataset.delSec, 1);
      else if (t.dataset.up) { const i = +t.dataset.up; [F.sections[i - 1], F.sections[i]] = [F.sections[i], F.sections[i - 1]]; }
      else return;
      render();
    });
    return {
      async load() { F = null; render(); F = edit(await opts.load()); render(); },
    };
  };

  window.ServTekFloor = { parseSeats, seatsText, ZONES };
})();
