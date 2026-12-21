// Shared client code for every ServTek screen.
// - rpc(): calls the st_* database functions in Supabase (the only way devices touch data)
// - session: the staff login token lives in this device's localStorage
// - config: the editable files in /config (sides, sections, drink menu, hour blocks)
// - connectLive(): keeps the screen's queue current. A device checks in with Supabase every few
//   seconds (this is also how the app knows a bar iPad is logged in, for COVERING) and refreshes
//   at once when another device pings the Realtime channel after a change.
// Elapsed times use the database clock, not the device clock.
(function () {
  const ServTek = {};
  const SB = window.SERVTEK_SUPABASE || {};
  const TOKEN_KEY = 'servtek_token';
  const USER_KEY = 'servtek_user';
  let clockOffset = 0; // serverNow - deviceNow, ms

  ServTek.HOME = { busser: 'entry.html', runner: 'entry.html', bartender: 'bar.html', host: 'host.html', manager: 'manager.html' };
  ServTek.serverNow = () => Date.now() + clockOffset;
  ServTek.syncClock = iso => { if (iso) clockOffset = Date.parse(iso) - Date.now(); };
  ServTek.configured = () => !!SB.url && !/YOUR-PROJECT/.test(SB.url) && !!SB.anonKey && !/YOUR-ANON/.test(SB.anonKey);

  // ---------- session ----------
  ServTek.token = () => localStorage.getItem(TOKEN_KEY);
  ServTek.user = () => { try { return JSON.parse(localStorage.getItem(USER_KEY)); } catch { return null; } };
  ServTek.setSession = (token, user) => { localStorage.setItem(TOKEN_KEY, token); localStorage.setItem(USER_KEY, JSON.stringify(user)); };
  ServTek.clearSession = () => { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); };
  const toLogin = () => { if (!/index\.html$|\/$/.test(location.pathname)) location.replace('index.html'); };

  // ---------- database calls ----------
  const STATUS = { ST400: 400, ST401: 401, ST403: 403, ST404: 404, ST409: 409, ST429: 429, ST_SIDE: 400 };
  ServTek.rpc = async function (fn, args = {}, { timeoutMs = 8000, auth = true } = {}) {
    if (!ServTek.configured()) throw Object.assign(new Error('ServTek is not connected to Supabase yet (supabase-config.js).'), { status: 0 });
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    let res, data;
    try {
      res = await fetch(`${SB.url.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, {
        method: 'POST', signal: ctrl.signal, cache: 'no-store',
        // New sb_publishable_ keys go in the apikey header only; older anon JWT keys also as a Bearer token.
        headers: /^sb_/.test(SB.anonKey)
          ? { apikey: SB.anonKey, 'Content-Type': 'application/json' }
          : { apikey: SB.anonKey, Authorization: `Bearer ${SB.anonKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(auth ? { p_token: ServTek.token() || '', ...args } : args),
      });
      data = await res.json().catch(() => null);
    } catch (e) {
      throw Object.assign(new Error('No connection to ServTek'), { network: true });
    } finally { clearTimeout(t); }
    if (res.ok && data && data.error && /^ST/.test(data.error)) {
      throw Object.assign(new Error(data.message || 'Error'), { status: STATUS[data.error] || 400, code: data.error });
    }
    if (res.ok) return data;
    const code = data && data.hint;
    const err = Object.assign(new Error((data && data.message) || `Error ${res.status}`), {
      status: STATUS[code] || res.status, code, network: res.status >= 500 || res.status === 0,
    });
    if (code === 'ST401' && auth) { ServTek.clearSession(); toLogin(); }
    throw err;
  };

  // Checks the login for this page; sends the person to their own screen if the role doesn't match.
  ServTek.requirePage = async function (roles) {
    if (!ServTek.token()) { toLogin(); throw new Error('Not logged in'); }
    let me;
    try { me = await ServTek.rpc('st_me'); localStorage.setItem(USER_KEY, JSON.stringify(me)); }
    catch (e) { if (!e.network) throw e; me = ServTek.user(); if (!me) throw e; } // offline: keep last known screen
    if (roles && !roles.includes(me.role)) { location.replace(ServTek.HOME[me.role]); throw new Error('Wrong screen'); }
    return me;
  };

  ServTek.logout = async () => { try { await ServTek.rpc('st_logout', {}, { timeoutMs: 3000 }); } catch {} ServTek.clearSession(); location.replace('index.html'); };

  // ---------- editable config files ----------
  let lastConfig = null;
  ServTek.loadConfig = async function () {
    const get = async f => { const r = await fetch(`config/${f}`, { cache: 'no-cache' }); if (!r.ok) throw new Error(`config/${f}: ${r.status}`); return r.json(); };
    try {
      const [c, d] = await Promise.all([get('servtek.config.json'), get('drinks.json')]);
      if (!c.sides || !Array.isArray(c.sections) || !Array.isArray(d.drinks)) throw new Error('config is missing sides, sections or drinks');
      for (const s of c.sections) if (!c.sides[s.side]) throw new Error(`section "${s.id}" maps to unknown side "${s.side}"`);
      lastConfig = {
        sides: Object.fromEntries(Object.entries(c.sides).map(([id, s]) => [id, { label: s.label, header: s.header || s.label }])),
        sections: c.sections.map(s => ({ id: s.id, label: s.label, seats: s.seats || '', side: s.side })),
        drinks: d.drinks.map(x => ({ name: x.name, quick: !!x.quick, aliases: x.aliases || [] })),
        timezone: c.timezone || 'America/New_York',
        hour_blocks: c.hour_blocks || [],
        night_rollover_hour: c.night_rollover_hour ?? 5,
        overdue_minutes: lastConfig?.overdue_minutes || 3,
      };
    } catch (e) {
      console.error('[config]', e.message);
      if (!lastConfig) throw new Error(`Couldn’t read the config files: ${e.message}`);
    }
    return lastConfig;
  };
  // Re-reads the config files every 2 minutes; calls onChange when they changed.
  ServTek.watchConfig = function (onChange) {
    let sig = JSON.stringify(lastConfig);
    setInterval(async () => {
      const c = await ServTek.loadConfig().catch(() => null);
      const s = JSON.stringify(c);
      if (c && s !== sig) { sig = s; onChange(c); }
    }, 120000);
  };

  // Adds display labels and presence to a snapshot from st_queue.
  ServTek.enrich = function (snap, config) {
    if (snap.overdue_minutes) config.overdue_minutes = snap.overdue_minutes;
    const sectionLabel = Object.fromEntries(config.sections.map(s => [s.id, s.label]));
    snap.requests = snap.requests.map(r => ({
      ...r, section_label: sectionLabel[r.section] || r.section, side_label: config.sides[r.side]?.label || r.side,
    }));
    snap.presence = Object.fromEntries(Object.keys(config.sides).map(id => [id, (snap.staffed_sides || []).includes(id)]));
    snap.covering_sides = (snap.covering_sides || []).filter(Boolean);
    return snap;
  };

  // ---------- helpers ----------
  ServTek.elapsed = iso => {
    const s = Math.max(0, Math.floor((ServTek.serverNow() - Date.parse(iso)) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  ServTek.ageMs = iso => ServTek.serverNow() - Date.parse(iso);
  ServTek.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  ServTek.newKey = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2));

  // ---------- live connection ----------
  let channel = null, realtimeOk = false;
  const FAST_MS = 3000;   // check-in interval when Realtime is unavailable
  const SLOW_MS = 8000;   // check-in interval when Realtime pings are arriving
  ServTek.connectLive = function ({ onSnapshot, onStatus, getConfig }) {
    let connected = null, inFlight = false, again = false, timer = null;
    const setStatus = c => { if (c !== connected) { connected = c; onStatus && onStatus(c); } };
    async function tick() {
      if (inFlight) { again = true; return; }
      inFlight = true; clearTimeout(timer);
      try {
        const snap = await ServTek.rpc('st_queue', {}, { timeoutMs: 7000 });
        ServTek.syncClock(snap.server_now);
        setStatus(true);
        onSnapshot && onSnapshot(ServTek.enrich(snap, getConfig()));
      } catch (e) {
        if (e.status === 401) return;
        setStatus(false);
      } finally {
        inFlight = false;
        if (again) { again = false; tick(); }
        else timer = setTimeout(tick, connected && realtimeOk ? SLOW_MS : connected ? FAST_MS : 2000);
      }
    }
    ServTek.refreshNow = tick;
    if (window.supabase && ServTek.configured()) {
      try {
        const client = window.supabase.createClient(SB.url, SB.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
        channel = client.channel('servtek-live', { config: { broadcast: { self: false } } });
        channel.on('broadcast', { event: 'changed' }, () => tick())
          .subscribe(status => { realtimeOk = status === 'SUBSCRIBED'; });
      } catch (e) { console.warn('[realtime] unavailable, using check-ins only', e); }
    }
    window.addEventListener('offline', () => setStatus(false));
    window.addEventListener('online', tick);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
    tick();
    return { isConnected: () => connected === true };
  };

  // Call after any change so other screens refresh immediately.
  ServTek.notifyChanged = function () {
    if (channel && realtimeOk) channel.send({ type: 'broadcast', event: 'changed', payload: {} }).catch(() => {});
    if (ServTek.refreshNow) ServTek.refreshNow();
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
