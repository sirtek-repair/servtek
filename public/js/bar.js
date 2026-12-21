// Bartender queue: this side's open requests, oldest first. One big DONE per row.
// No sound. Rows older than overdue_minutes turn red (plus a LATE tag, so it reads under red bar light).
// If the other side has no bartender logged in, its requests show here flagged COVERING.
(function () {
  const $ = id => document.getElementById(id);
  let snap = null, config = null, connected = false;
  const pending = new Set(); // ids with a DONE in flight
  let flashTimer;

  const sideLabel = id => config?.sides[id]?.label || id;
  const overdueMs = () => (config?.overdue_minutes || 3) * 60000;

  function flash(html, ms = 4000) {
    const el = $('flash'); clearTimeout(flashTimer);
    el.className = 'flash bad'; el.innerHTML = `<span>${html}</span>`;
    flashTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function render() {
    if (!snap || !config) return;
    $('side-header').textContent = config.sides[snap.side]?.header || sideLabel(snap.side);
    const cov = Object.keys(config.sides).filter(id => id !== snap.side && !snap.presence[id]);
    $('covering').classList.toggle('hidden', !cov.length);
    $('covering').textContent = cov.length ? `COVERING ${cov.map(sideLabel).join(' + ')} — no bartender logged in there` : '';

    const rows = snap.requests;
    $('count').textContent = rows.length ? `${rows.length} open` : '';
    $('empty').classList.toggle('hidden', rows.length > 0);
    $('queue').innerHTML = rows.map(r => {
      const late = ServTek.ageMs(r.created_at) > overdueMs();
      const cls = ['row', late && 'late', r.covering && 'covering', pending.has(r.id) && 'pending'].filter(Boolean).join(' ');
      return `<li class="${cls}" data-id="${r.id}">
        <div class="main">
          <div class="item">${ServTek.esc(r.item_text)}</div>
          <div class="meta">
            <span>${ServTek.esc(r.section_label)}</span>
            ${r.covering ? `<span class="tag cover">COVERING · ${ServTek.esc(r.side_label)}</span>` : ''}
            ${late ? '<span class="tag late">LATE</span>' : ''}
          </div>
        </div>
        <div class="time" data-created="${ServTek.esc(r.created_at)}">${ServTek.elapsed(r.created_at)}</div>
        <button class="done" type="button" data-done="${r.id}" ${connected && !pending.has(r.id) ? '' : 'disabled'}>DONE</button>
      </li>`;
    }).join('');
  }

  // Cheap 1 s tick: update elapsed times; full re-render only when a row crosses the overdue line.
  setInterval(() => {
    if (!snap) return;
    let crossed = false;
    document.querySelectorAll('.row').forEach(li => {
      const t = li.querySelector('.time'); t.textContent = ServTek.elapsed(t.dataset.created);
      if (!li.classList.contains('late') && ServTek.ageMs(t.dataset.created) > overdueMs()) crossed = true;
    });
    if (crossed) render();
  }, 1000);

  $('queue').addEventListener('click', async e => {
    const b = e.target.closest('[data-done]'); if (!b) return;
    const id = Number(b.dataset.done);
    if (pending.has(id) || !connected) return;
    pending.add(id); render();
    try {
      await ServTek.rpc('st_complete', { p_id: id });
      ServTek.notifyChanged();
      // Remove right away; the next snapshot confirms it.
      snap.requests = snap.requests.filter(r => r.id !== id);
    } catch (err) {
      if (err.status === 409) snap.requests = snap.requests.filter(r => r.id !== id); // already done elsewhere
      else flash(`DONE didn’t save — ${ServTek.esc(err.message)}. Tap again.`);
    } finally { pending.delete(id); render(); }
  });

  (async function init() {
    const me = await ServTek.requirePage(['bartender']);
    $('who').textContent = me.display_name;
    config = await ServTek.loadConfig();
    ServTek.watchConfig(c => { config = c; render(); });
    ServTek.connectLive({
      getConfig: () => config,
      onStatus: c => {
        connected = c;
        ServTek.renderConnBanner(c, 'Showing the last queue loaded. DONE is paused until it reconnects.');
        render();
      },
      onSnapshot: s => { snap = s; render(); },
    });
  })().catch(e => flash(`Couldn’t load: ${ServTek.esc(e.message)}`, 10000));
})();
