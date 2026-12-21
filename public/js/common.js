// Shared client code: API calls, live connection with "connection lost" detection,
// server clock offset (elapsed times use server time, not the device clock).
(function () {
  const ServTek = {};
  let clockOffset = 0; // serverNow - deviceNow, ms

  ServTek.serverNow = () => Date.now() + clockOffset;
  ServTek.syncClock = iso => { if (iso) clockOffset = Date.parse(iso) - Date.now(); };

  ServTek.api = async function (path, { method = 'GET', body, timeoutMs = 8000 } = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch('/api' + path, {
        method, signal: ctrl.signal, credentials: 'same-origin',
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) { location.href = '/'; throw Object.assign(new Error('Logged out'), { status: 401 }); }
      if (!res.ok) throw Object.assign(new Error(data.error || `Error ${res.status}`), { status: res.status, data });
      return data;
    } catch (e) {
      if (e.name === 'AbortError' || e instanceof TypeError) throw Object.assign(new Error('No connection to ServTek'), { network: true });
      throw e;
    } finally { clearTimeout(t); }
  };

  ServTek.elapsed = iso => {
    const s = Math.max(0, Math.floor((ServTek.serverNow() - Date.parse(iso)) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  ServTek.ageMs = iso => ServTek.serverNow() - Date.parse(iso);

  ServTek.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  ServTek.logout = async () => { try { await ServTek.api('/logout', { method: 'POST' }); } catch {} location.href = '/'; };

  // Live connection. onSnapshot(data) gets every snapshot; onStatus(connected) on changes.
  // Connection counts as lost on an EventSource error, on no message for STALE_MS
  // (heartbeat is every 5 s), or when the device reports it is offline.
  const STALE_MS = 12000;
  ServTek.connectLive = function ({ onSnapshot, onStatus }) {
    let es, connected = null, lastMsg = 0;
    const setStatus = c => { if (c !== connected) { connected = c; onStatus && onStatus(c); } };
    const open = () => {
      if (es) es.close();
      es = new EventSource('/api/stream');
      es.onmessage = ev => {
        lastMsg = Date.now();
        let data; try { data = JSON.parse(ev.data); } catch { return; }
        ServTek.syncClock(data.server_now);
        setStatus(true);
        if (data.type === 'snapshot') onSnapshot && onSnapshot(data);
      };
      es.onerror = () => {
        setStatus(false);
        // EventSource retries by itself; if it gave up (CLOSED), check login then reopen.
        if (es.readyState === EventSource.CLOSED) setTimeout(() => ServTek.api('/me').then(open, open), 2000);
      };
    };
    setInterval(() => {
      if (connected && Date.now() - lastMsg > STALE_MS) { setStatus(false); open(); }
    }, 2000);
    window.addEventListener('offline', () => setStatus(false));
    window.addEventListener('online', open);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastMsg > STALE_MS) open(); });
    setTimeout(() => { if (connected !== true) setStatus(false); }, 3000);
    open();
    return { isConnected: () => connected === true };
  };

  // Shows/hides the standard banner element (#conn-banner).
  ServTek.renderConnBanner = (connected, detail) => {
    const el = document.getElementById('conn-banner');
    if (!el) return;
    el.classList.toggle('hidden', !!connected);
    if (!connected) el.innerHTML = `CONNECTION LOST — reconnecting…<small>${ServTek.esc(detail || '')}</small>`;
  };

  window.ServTek = ServTek;
})();
