// Host: requests from food runners only, oldest first.
// DISPATCH records the time the host called a server over; DONE closes it.
// Not dispatched after the overdue time → red, and it shows as escalated for the manager.
(function () {
  const $ = id => document.getElementById(id);
  let snap = null, config = null, connected = false;
  const flash = (html, ms = 4000) => { const el = $('flash'); el.className = 'flash bad'; el.innerHTML = `<span>${html}</span>`; setTimeout(() => el.classList.add('hidden'), ms); };
  const overdueMs = () => (config?.overdue_minutes || 3) * 60000;
  const isLate = r => !r.dispatched_at && ServTek.ageMs(r.created_at) > overdueMs();

  function render() {
    if (!snap || !config) return;
    const rows = snap.requests;
    const late = rows.filter(isLate).length, waiting = rows.filter(r => !r.dispatched_at).length;
    $('counts').innerHTML = rows.length ? `· ${waiting} to dispatch` + (late ? ` · <span class="late-txt">${late} late</span>` : '') : '';
    $('empty').classList.toggle('hidden', rows.length > 0);
    $('queue').innerHTML = rows.map(r => ServTek.rowHtml(r, { dispatch: true, done: true, connected })).join('');
  }
  setInterval(() => { if (snap) { const n = snap.requests.filter(isLate).length; if (!$('counts').innerHTML.includes(`${n} late`) && n) render(); } }, 1000);

  ServTek.bindActions($('queue'), { isConnected: () => connected, onFlash: flash, onChange: (id, what, req) => {
    if (what === 'dispatched' && req) { const r = snap.requests.find(x => x.id === id); if (r) { r.dispatched_at = req.dispatched_at; r.status = req.status; } }
    else snap.requests = snap.requests.filter(r => r.id !== id);
    render();
  } });

  (async function init() {
    const me = await ServTek.requirePage('host');
    $('who').textContent = me.display_name;
    config = await ServTek.loadConfig();
    ServTek.watchConfig(c => { config = c; render(); });
    ServTek.connectLive({
      getConfig: () => config,
      onStatus: c => { connected = c; ServTek.renderConnBanner(c, 'showing the last list loaded. dispatch and done are paused until it reconnects.'); render(); },
      onSnapshot: s => { snap = s; render(); },
    });
  })().catch(e => flash(`couldn’t load: ${ServTek.esc(e.message)}`, 10000));
})();
