// Host dispatch: every open request across all sides and sections, oldest first.
// DISPATCH records dispatched_at; the host then calls the server out verbally.
// A request over overdue_minutes with no DISPATCH (and not DONE) is red and escalated to the manager.
// Dispatched requests stay listed (dimmed) until the bartender taps DONE.
(function () {
  const $ = id => document.getElementById(id);
  let snap = null, config = null, connected = false;
  const pending = new Set();
  let flashTimer;

  const overdueMs = () => (config?.overdue_minutes || 3) * 60000;
  const isLate = r => !r.dispatched_at && ServTek.ageMs(r.created_at) > overdueMs();

  function flash(html, ms = 4000) {
    const el = $('flash'); clearTimeout(flashTimer);
    el.className = 'flash bad'; el.innerHTML = `<span>${html}</span>`;
    flashTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function render() {
    if (!snap || !config) return;
    const rows = snap.requests;
    const late = rows.filter(isLate).length;
    const waiting = rows.filter(r => !r.dispatched_at).length;
    $('counts').innerHTML = rows.length
      ? `${waiting} to dispatch` + (late ? ` · <span class="late">${late} LATE</span>` : '')
      : '';
    $('presence').innerHTML = Object.entries(snap.presence || {}).map(([id, on]) =>
      `<span class="${on ? '' : 'off'}">${ServTek.esc(config.sides[id]?.label || id)}: ${on ? 'bartender on' : 'NO BARTENDER'}</span>`).join('');
    $('empty').classList.toggle('hidden', rows.length > 0);
    $('queue').innerHTML = rows.map(r => {
      const lateRow = isLate(r);
      const cls = ['hrow', lateRow && 'late', r.dispatched_at && 'dispatched', pending.has(r.id) && 'pending'].filter(Boolean).join(' ');
      const action = r.dispatched_at
        ? `<div class="sent">DISPATCHED<br><span data-since="${ServTek.esc(r.dispatched_at)}">${ServTek.elapsed(r.dispatched_at)}</span> ago</div>`
        : `<button class="dispatch" type="button" data-dispatch="${r.id}" ${connected && !pending.has(r.id) ? '' : 'disabled'}>DISPATCH</button>`;
      return `<li class="${cls}" data-id="${r.id}">
        <div class="main">
          <div class="item">${ServTek.esc(r.item_text)}</div>
          <div class="meta">
            <span>${ServTek.esc(r.section_label)}</span>
            <span class="side">${ServTek.esc(r.side_label)}</span>
            <span>by ${ServTek.esc(r.created_by_name)}</span>
            ${lateRow ? '<span class="tag late">LATE</span>' : ''}
          </div>
        </div>
        <div class="time" data-created="${ServTek.esc(r.created_at)}">${ServTek.elapsed(r.created_at)}</div>
        ${action}
      </li>`;
    }).join('');
  }

  setInterval(() => {
    if (!snap) return;
    let crossed = false;
    document.querySelectorAll('.hrow').forEach(li => {
      const t = li.querySelector('.time'); t.textContent = ServTek.elapsed(t.dataset.created);
      const s = li.querySelector('[data-since]'); if (s) s.textContent = ServTek.elapsed(s.dataset.since);
      if (!li.classList.contains('late') && !li.classList.contains('dispatched') && ServTek.ageMs(t.dataset.created) > overdueMs()) crossed = true;
    });
    if (crossed) render();
  }, 1000);

  $('queue').addEventListener('click', async e => {
    const b = e.target.closest('[data-dispatch]'); if (!b) return;
    const id = Number(b.dataset.dispatch);
    if (pending.has(id) || !connected) return;
    pending.add(id); render();
    try {
      const res = await ServTek.api(`/requests/${id}/dispatch`, { method: 'POST' });
      const row = snap.requests.find(r => r.id === id);
      if (row) { row.dispatched_at = res.request.dispatched_at; row.status = res.request.status; }
    } catch (err) {
      if (err.status === 409) snap.requests = snap.requests.filter(r => r.id !== id); // already done
      else flash(`DISPATCH didn’t save — ${ServTek.esc(err.message)}. Tap again.`);
    } finally { pending.delete(id); render(); }
  });

  (async function init() {
    const me = await ServTek.api('/me');
    $('who').textContent = me.user.display_name;
    config = await ServTek.api('/config');
    ServTek.connectLive({
      onStatus: c => {
        connected = c;
        ServTek.renderConnBanner(c, 'Showing the last list loaded. DISPATCH is paused until it reconnects.');
        render();
      },
      onSnapshot: async s => {
        if (snap && s.config_version !== snap.config_version) { try { config = await ServTek.api('/config'); } catch {} }
        snap = s; render();
      },
    });
  })().catch(e => flash(`Couldn’t load: ${ServTek.esc(e.message)}`, 10000));
})();
