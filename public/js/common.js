// Shared client code for every ServTek screen.
// - rpc(): calls the st_* database functions in Supabase (the only way devices touch data)
// - session: the staff login token lives in this device's localStorage
// - config: the restaurant's floor (sides, sections, supplies, time zone, hour blocks) from its database,
//   which a manager edits in Admin → floor, plus the shared drink list in /config/drinks.json
// - connectLive(): keeps the screen's queue current. A device checks in with Supabase every few
//   seconds (this is also how the app knows a bar iPad is logged in, for COVERING) and refreshes
//   at once when another device pings the Realtime channel after a change.
// Elapsed times use the database clock, not the device clock.
(function () {
  const ServTek = {};
  const SB = window.SERVTEK_SUPABASE || {};
  // The version this page loaded (stamped on every publish). Used to reload screens left open when a new one is out.
  const BUILD = (() => { try { return new URL(document.currentScript.src).searchParams.get('v'); } catch { return null; } })();
  const TOKEN_KEY = 'servtek_token';
  const USER_KEY = 'servtek_user';
  let clockOffset = 0; // serverNow - deviceNow, ms

  ServTek.HOME = { busser: 'busser.html', runner: 'runner.html', bartender: 'bar.html', host: 'host.html', manager: 'manager.html' };
  ServTek.DASH_LABEL = { busser: 'Busser', runner: 'Runner', host: 'Host', bartender: 'Bartender', manager: 'Manager' };
  // dashboards are listed alphabetically, manager last
  ServTek.DASH_ORDER = ['bartender', 'busser', 'host', 'runner', 'manager'];
  ServTek.sortDash = d => [...(d || [])].sort((a, b) => ServTek.DASH_ORDER.indexOf(a) - ServTek.DASH_ORDER.indexOf(b));
  ServTek.home = u => (u && u.role ? ServTek.HOME[u.role] : 'index.html?pick=1');
  ServTek.serverNow = () => Date.now() + clockOffset;
  ServTek.syncClock = iso => { if (iso) clockOffset = Date.parse(iso) - Date.now(); };
  ServTek.configured = () => !!SB.url && !/YOUR-PROJECT/.test(SB.url) && !!SB.anonKey && !/YOUR-ANON/.test(SB.anonKey);

  // ---------- session ----------
  // The restaurant this device belongs to ({code, name}). Set by a link like index.html?r=millys, the restaurant code,
  // or the first login on the device. Kept when someone logs out.
  ServTek.restaurant = () => { try { return JSON.parse(localStorage.getItem('servtek_restaurant')); } catch { return null; } };
  ServTek.setRestaurant = r => { if (r && r.code) localStorage.setItem('servtek_restaurant', JSON.stringify({ code: r.code, name: r.name || r.code })); else localStorage.removeItem('servtek_restaurant'); };
  ServTek.token = () => localStorage.getItem(TOKEN_KEY);
  ServTek.user = () => { try { return JSON.parse(localStorage.getItem(USER_KEY)); } catch { return null; } };
  ServTek.setSession = (token, user) => { localStorage.setItem(TOKEN_KEY, token); localStorage.setItem(USER_KEY, JSON.stringify(user)); };
  ServTek.clearSession = () => { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); localStorage.removeItem(LAST_KEY); };
  // The app opens to the last dashboard used on this device (and the manager's last tab), until logging out.
  const LAST_KEY = 'servtek_last';
  const rememberPage = () => { try { localStorage.setItem(LAST_KEY, location.pathname.split('/').pop() + location.hash); } catch {} };
  ServTek.lastPage = u => {
    if (!u || !u.role || !ServTek.HOME[u.role]) return null;
    const last = localStorage.getItem(LAST_KEY) || '';
    return last.split('#')[0] === ServTek.HOME[u.role] ? last : ServTek.HOME[u.role];
  };
  const toLogin = () => { if (!/index\.html$|\/$/.test(location.pathname)) location.replace('index.html'); };

  // ---------- database calls ----------
  const STATUS = { ST400: 400, ST401: 401, ST403: 403, ST404: 404, ST409: 409, ST429: 429, ST_SIDE: 400, ST_RESTAURANT: 400 };
  // Phone alerts: the database wakes the alert sender itself, and as a backup the device that just sent a
  // request / nudge / test (or saw one go late) wakes it too. It only sends alerts already waiting, so extra
  // wake-ups are harmless; at most one every few seconds per device.
  const PING_AFTER = new Set(['st_create_request', 'st_create_supplies', 'st_nudge', 'st_push_test']);
  let lastPing = 0;
  ServTek.pushPing = function (force) {
    if (!SB || !SB.url || (!force && Date.now() - lastPing < 3000)) return;
    lastPing = Date.now();
    const go = () => fetch(`${SB.url.replace(/\/$/, '')}/functions/v1/${SB.pushFunction || 'push'}`, { method: 'POST', keepalive: true,
      headers: { apikey: SB.anonKey, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    go(); setTimeout(go, 4000); // a second try catches anything the first was too early for
  };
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
      throw Object.assign(new Error(data.message || 'Error'), { status: STATUS[data.error] || 400, code: data.error, data });
    }
    if (res.ok) { if (PING_AFTER.has(fn)) ServTek.pushPing(); return data; }
    if (data && data.code === 'PGRST202') {
      throw Object.assign(new Error('The ServTek database needs an update: a manager must run supabase/schema.sql in the Supabase SQL Editor.'), { status: 500, code: 'OUTDATED' });
    }
    const code = data && data.hint;
    const err = Object.assign(new Error((data && data.message) || `Error ${res.status}`), {
      status: STATUS[code] || res.status, code, network: res.status >= 500 || res.status === 0,
    });
    if (code === 'ST401' && auth) { ServTek.clearSession(); toLogin(); }
    throw err;
  };

  // Checks the login for this page (one dashboard). Someone allowed on this dashboard but using another
  // is switched over (bartender needs a side, so goes through the picker); anyone else goes to their own.
  ServTek.requirePage = async function (role) {
    if (!ServTek.token()) { toLogin(); throw new Error('Not logged in'); }
    let me;
    try { me = await ServTek.rpc('st_me'); localStorage.setItem(USER_KEY, JSON.stringify(me)); }
    catch (e) { if (!e.network) throw e; me = ServTek.user(); if (!me) throw e; } // offline: keep last known screen
    if (me.role !== role) {
      if ((me.dashboards || []).includes(role) && role !== 'bartender') {
        me = (await ServTek.rpc('st_switch', { p_role: role, p_side: null })).user;
        localStorage.setItem(USER_KEY, JSON.stringify(me));
      } else { location.replace(ServTek.home(me)); throw new Error('Wrong screen'); }
    }
    ServTek.me = me;
    rememberPage(); addEventListener('hashchange', rememberPage);
    mountSwitcher(me);
    if (me.role === 'bartender') ServTek.keepAwake();
    else ServTek.push.refresh();
    ServTek.setup.offer(me).catch(() => {});
    return me;
  };

  // iPad stray taps: when a tap re-draws the screen, the iPad can deliver that same tap again to whatever button now sits
  // under the finger (e.g. Bartender → the first bar side). A tapped button only counts if the press started on it
  // (or on an identical button that a live refresh just re-drew). Keyboard and code-triggered clicks are not affected.
  (function () {
    let down = null;
    const key = b => b && `${b.tagName}|${JSON.stringify(b.dataset)}|${b.textContent.trim()}`;
    document.addEventListener('pointerdown', e => { const b = e.target.closest && e.target.closest('button, [role=button]'); down = b ? { el: b, key: key(b) } : null; }, true);
    document.addEventListener('click', e => {
      if (!e.isTrusted || !e.detail) return;
      const t = e.target.closest && e.target.closest('button, [role=button]'); if (!t) return;
      if (down && (down.el === t || down.key === key(t))) return;
      e.preventDefault(); e.stopImmediatePropagation();
    }, true);
  })();

  // Login screens never scroll: if the card is taller or wider than the screen, scale it down to fit (never up).
  // Skipped while the on-screen keyboard is showing, so it doesn't shrink the card.
  (function () {
    const fit = () => {
      const b = document.body, el = b && b.classList.contains('login-page') && !b.classList.contains('owner-page') && b.querySelector(':scope > .login');
      if (!el) return;
      const vv = window.visualViewport; if (vv && vv.height < innerHeight * 0.75) return; // on-screen keyboard showing
      el.style.transform = '';
      const cs = getComputedStyle(b);
      const h = b.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom), w = b.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const s = Math.min(1, h / el.offsetHeight, w / el.offsetWidth);
      if (s < 0.999) el.style.transform = `scale(${s.toFixed(3)})`;
    };
    const start = () => {
      fit(); addEventListener('resize', fit); addEventListener('orientationchange', () => setTimeout(fit, 250));
      const el = document.querySelector('body > .login'); if (el && window.ResizeObserver) new ResizeObserver(fit).observe(el);
      document.addEventListener('focusout', () => setTimeout(fit, 300));
      if (document.fonts) document.fonts.ready.then(fit);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  })();

  // In a demo: "get ServTek for your restaurant". The owner sees it under requests and approves or denies it, even after the
  // demo room has deleted itself. Starts from the details given to open the room; can be changed while it's still waiting.
  ServTek.openDemoRequest = async function () {
    const esc = ServTek.esc;
    let cur = {}; try { cur = await ServTek.rpc('st_demo_request_get') || {}; } catch {}
    document.getElementById('demo-request')?.remove();
    const el = document.createElement('div'); el.className = 'overlay'; el.id = 'demo-request';
    const sent = cur.status === 'pending', done = cur.status === 'approved' || cur.status === 'denied';
    const inp = (n, ph, extra = '') => `<input name="${n}" placeholder="${ph}" value="${esc(cur[n] || '')}" aria-label="${ph}" ${extra}>`;
    el.innerHTML = `<div class="overlay-box"><h2 class="nt demo-req-title">Get <span class="st-word gold">ServTek</span> for <em>Your Restaurant</em>.</h2>
      ${done ? `<p class="note">your request was ${esc(cur.status)}. ${cur.status === 'approved' ? 'check your email or phone for your setup link.' : ''}</p>`
      : `<p class="note demo-tip">${sent ? 'your request is in. we’ll be in touch with your setup link. you can still change it below.' : 'send us your details and we’ll set your restaurant up. you’ll get a link to set up your tables, bar and manager login.'}</p>
      <form class="demo-lead" novalidate>
        ${inp('restaurant', 'restaurant name', 'maxlength="60" autocomplete="organization"')}
        ${inp('address', 'street address, city, state', 'maxlength="160" autocomplete="street-address"')}
        ${inp('zip', 'zip code', 'maxlength="5" inputmode="numeric" autocomplete="postal-code"')}
        ${inp('manager', 'manager name', 'maxlength="40" autocomplete="name"')}
        <p class="note demo-contact">phone or email: at least one</p>
        ${inp('phone', 'phone', 'type="tel" maxlength="30" autocomplete="tel"')}
        ${inp('email', 'email', 'type="email" maxlength="120" autocomplete="email"')}
        <textarea name="tables_note" rows="2" maxlength="300" placeholder="anything else? e.g. 25 tables, 2 bars, a patio (optional)" aria-label="notes">${esc(cur.tables_note || '')}</textarea>
        <div class="error" id="dr-error"></div>
        <button type="submit" class="btn-primary">${sent ? 'update my request' : 'send request'}</button>
      </form>`}
      <button type="button" class="btn-plain" data-close>close</button></div>`;
    document.body.appendChild(el);
    el.querySelector('[data-close]').onclick = () => el.remove();
    const f = el.querySelector('form'); if (!f) return;
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const v = n => f[n].value.trim(), err = m => { el.querySelector('#dr-error').textContent = m; };
      if (!v('restaurant')) return err('enter the restaurant name');
      if (!/^\d{5}$/.test(v('zip'))) return err('enter a 5-digit zip code');
      if (!v('manager')) return err('enter the manager’s name');
      if (!v('phone') && !v('email')) return err('enter a phone number or an email (or both)');
      try {
        await ServTek.rpc('st_demo_request', { p_restaurant: v('restaurant'), p_address: v('address'), p_zip: v('zip'), p_manager: v('manager'),
          p_phone: v('phone') || null, p_email: v('email') || null, p_tables_note: v('tables_note') || null });
        el.querySelector('.overlay-box').innerHTML = `<h2>request sent</h2><p class="note demo-tip">thanks! we’ll review it and send your setup link to ${esc(v('email') || v('phone'))}. keep exploring the demo in the meantime.</p>
          <button type="button" class="btn-primary" data-close>back to the demo</button>`;
        el.querySelector('[data-close]').onclick = () => el.remove();
      } catch (x) { err(x.network ? 'no connection to ServTek' : x.message); }
    });
  };

  // The name "ServTek" always shows in the logo's font (Georgia) and with its capitals, wherever it's written on screen,
  // including text drawn later. Typing boxes, lists and the logo itself are left as they are.
  (function () {
    const RX = /servtek/i, SKIP = 'INPUT,TEXTAREA,SELECT,OPTION,SCRIPT,STYLE,NOSCRIPT,svg,TITLE';
    const skip = el => !el || el.closest(`${SKIP},.brand,.st-word,[contenteditable]`);
    function wrap(root) {
      if (!root) return;
      if (root.nodeType === 3) { if (RX.test(root.nodeValue)) one(root); return; }
      if (root.nodeType !== 1 || skip(root)) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => (RX.test(n.nodeValue) && !skip(n.parentElement) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
      const found = []; let n; while ((n = walker.nextNode())) found.push(n);
      found.forEach(one);
    }
    function one(node) {
      if (!node.parentNode || skip(node.parentElement)) return;
      const parts = node.nodeValue.split(/(servtek)/i);
      if (parts.length < 2) return;
      const frag = document.createDocumentFragment();
      parts.forEach((t, i) => {
        if (i % 2) { const sp = document.createElement('span'); sp.className = 'st-word'; sp.textContent = 'ServTek'; frag.appendChild(sp); }
        else if (t) frag.appendChild(document.createTextNode(t));
      });
      node.parentNode.replaceChild(frag, node);
    }
    const start = () => {
      wrap(document.body);
      new MutationObserver(list => { for (const m of list) {
        if (m.type === 'characterData') wrap(m.target); else m.addedNodes.forEach(wrap);
      } }).observe(document.body, { childList: true, subtree: true, characterData: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  })();

  // Version at the bottom of every page, with the month and day it was published (from version.json, written on each
  // publish), e.g. "ServTek v1.131 · Dec 24". Only the owner, signed in on the owner screen, can tap it for the update history.
  (function () {
    let info = null;
    const load = async () => { if (info) return info; try { const r = await fetch('version.json', { cache: 'no-store' }); if (r.ok) info = await r.json(); } catch {} return info; };
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const day = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''; };
    ServTek.versionLabel = v => (v && v.n ? `ServTek v${v.n}${day(v.at) ? ' · ' + day(v.at) : ''}` : 'ServTek');
    const isOwner = () => document.body.classList.contains('owner-page') && !!localStorage.getItem('servtek_owner_token');
    const show = async () => {
      if (!isOwner()) return;
      let h = null; try { const r = await fetch('history.json', { cache: 'no-store' }); if (r.ok) h = (await r.json()).history; } catch {}
      const el = document.createElement('div'); el.className = 'overlay'; el.id = 'versions';
      el.innerHTML = `<div class="overlay-box versions-box"><h2>ServTek updates</h2>
        ${h && h.length ? `<ol class="versions">${h.map((x, i) => `<li class="${i === 0 ? 'current' : ''}"><b>v${esc(x.n)}</b><small>${esc(day(x.at || x.date) || x.date)}${i === 0 ? ' · this version' : ''}</small><span>${esc(x.title)}</span></li>`).join('')}</ol>`
          : '<p class="note">update history isn’t available here.</p>'}
        <button type="button" class="btn-plain" data-close>Close</button></div>`;
      document.body.appendChild(el);
      el.querySelector('[data-close]').onclick = () => el.remove();
    };
    const mount = async () => {
      const owner = document.body.classList.contains('owner-page');
      const f = document.createElement(owner ? 'button' : 'div'); f.className = 'st-version'; f.textContent = 'ServTek';
      if (owner) { f.type = 'button'; f.onclick = show; }
      const card = document.querySelector('body.login-page:not(.owner-page) > .login');
      (card || document.body).appendChild(f); // on login screens it sits inside the card, so it fits without scrolling
      f.textContent = ServTek.versionLabel(await load());
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  })();

  // Pop-up cards close with a tap or click outside the card, or Esc on a computer. Only cards that have a close /
  // cancel button do (the screen picker right after login has nothing behind it, so it stays).
  (function () {
    let downOn = null;
    const closer = ov => ov.querySelector(':scope > .overlay-box [data-act="close"], :scope > .overlay-box [data-close], :scope > .overlay-box [data-back]');
    const close = ov => { const b = closer(ov); if (b) b.click(); };
    document.addEventListener('pointerdown', e => { downOn = e.target; }, true);
    document.addEventListener('click', e => {
      const ov = e.target;
      if (!(ov instanceof Element) || !ov.classList.contains('overlay') || downOn !== ov) return; // started and ended on the dim area
      close(ov);
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      const open = [...document.querySelectorAll('.overlay')].filter(o => o.offsetParent !== null || getComputedStyle(o).display !== 'none');
      if (open.length) close(open[open.length - 1]);
    });
  })();

  // Switch this device to another dashboard (bartender: pass a side).
  // Switching dashboards: the screen fades to the ServTek icon with the dashboard's name, the next dashboard opens
  // under it (its page continues the same card, see the switch script in each page) and it fades away once ready.
  ServTek.LOGO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" ><defs><linearGradient id="spgs" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c4a262"/><stop offset=".45" stop-color="#a3823f"/><stop offset="1" stop-color="#7f6330"/></linearGradient><linearGradient id="spgh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff8e4" stop-opacity=".28"/><stop offset=".48" stop-color="#fff8e4" stop-opacity="0"/></linearGradient></defs><rect width="512" height="512" rx="115" fill="url(#spgs)"/><rect width="512" height="512" rx="115" fill="url(#spgh)"/><rect x="2" y="2" width="508" height="508" rx="113" fill="none" stroke="#fff3d0" stroke-opacity=".22" stroke-width="4"/><defs><clipPath id="spc"><circle cx="255.5" cy="255.5" r="185.5"/></clipPath><clipPath id="spt"><rect x="0" y="0" width="342.50" height="255.5"/><rect x="168.50" y="255.5" width="343.50" height="256.0"/></clipPath></defs><g fill="none" stroke="#0c0c0e" stroke-width="11" stroke-linejoin="miter" stroke-miterlimit="10"><circle cx="255.5" cy="255.5" r="180.0"/><g clip-path="url(#spc)"><g clip-path="url(#spt)"><path d="M85.53 196.25 L340.70 196.25 M168.04 98.18 L340.70 196.25 L170.30 314.75 L342.96 412.82 M170.30 314.75 L425.47 314.75"/></g></g></g></svg>';
  ServTek.switchCard = function (label) {
    document.getElementById('st-splash')?.remove();
    const d = document.createElement('div'); d.id = 'st-splash'; d.className = 'sw sw-in';
    d.innerHTML = ServTek.LOGO_SVG + `<div class="sw-label">${ServTek.esc(label)}</div>`;
    d.style.setProperty('--spz', Math.min(150, Math.round(Math.min(screen.width, screen.height) * 0.2)) + 'px');
    document.body.appendChild(d);
    return { el: d, ready: new Promise(ok => setTimeout(ok, 260)), cancel: () => { d.style.transition = 'opacity 200ms'; d.style.opacity = '0'; setTimeout(() => d.remove(), 220); } };
  };
  ServTek.switchTo = async function (role, side, hash) {
    if (role === 'bartender' && side) sessionStorage.setItem('st_side_pick', side);
    const label = role === 'bartender' && side ? (ServTek.sideLabelFor?.(side) || 'bar') : (ServTek.DASH_LABEL[role] || '');
    const card = ServTek.switchCard(label);
    let r;
    try { r = await ServTek.rpc('st_switch', { p_role: role, p_side: side || null }); }
    catch (x) { card.cancel(); throw x; }
    localStorage.setItem(USER_KEY, JSON.stringify(r.user));
    await card.ready;
    sessionStorage.setItem('st_sw', JSON.stringify({ t: Date.now(), l: label }));
    location.replace(ServTek.HOME[role] + (hash || ''));
  };

  // "Dashboards" button in the header for anyone with more than one dashboard (managers have all).
  function mountSwitcher(me) {
    const slot = document.querySelector('.dash-slot');
    if (!slot) return;
    const onManager = me.role === 'manager';
    const multi = (me.dashboards || []).length > 1;
    slot.innerHTML = `<button type="button" class="wifi-btn" aria-label="share wi-fi with a guest">wi-fi</button>`
      + (multi ? `<button type="button" class="dash-btn">${ServTek.esc(ServTek.DASH_LABEL[me.role] || 'dashboards')} ▾</button>` : '');
    slot.querySelector('.wifi-btn').onclick = () => ServTek.openWifi(me);
    // the dashboards button names the screen, so the title next to ServTek is only for single-dashboard staff (and the bar's side)
    const title = document.querySelector('.topbar .page-title');
    if (title) title.classList.toggle('hidden', multi && me.role !== 'bartender'); // the bar always names its side, even for managers
    if (me.demo && !document.querySelector('.demo-tag')) {
      document.querySelector('.topbar .brand')?.insertAdjacentHTML('afterend', '<span class="demo-tag">demo</span><button type="button" class="demo-get nt">Get ServTek</button>');
      document.querySelector('.topbar .demo-get')?.addEventListener('click', () => ServTek.openDemoRequest());
    }
    // Tapping your name opens a small menu: Admin (managers), Team, Settings, Log Out.
    const who = document.getElementById('who');
    if (who) {
      who.classList.add('who-btn'); who.setAttribute('role', 'button'); who.tabIndex = 0; who.setAttribute('aria-haspopup', 'menu');
      const open = () => ServTek.openNameMenu(me, who, onManager);
      who.onclick = open; who.onkeydown = e => { if (e.key === 'Enter') open(); };
    }
    const d = slot.querySelector('.dash-btn'); if (d) d.onclick = () => ServTek.openDashboardPicker(me, false);
  }
  // Wi-Fi share: a big QR code the guest scans with their phone camera to join the guest network.
  ServTek.wifiQr = function (w) {
    const esc = v => String(v).replace(/([\\;,:"])/g, '\\$1');
    const text = `WIFI:T:${w.security === 'nopass' ? 'nopass' : (w.security || 'WPA')};S:${esc(w.ssid)};${w.security === 'nopass' ? '' : `P:${esc(w.password)};`};`;
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    return q.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
  };
  ServTek.openWifi = async function (me) {
    document.getElementById('wifi')?.remove();
    const el = document.createElement('div'); el.className = 'overlay wifi-overlay'; el.id = 'wifi';
    el.innerHTML = '<div class="overlay-box"><p class="note">loading wi-fi…</p></div>';
    document.body.appendChild(el);
    el.onclick = e => { if (e.target.closest('[data-act="close"]')) el.remove(); };
    let w;
    try { w = ServTek.wifiCache = await ServTek.rpc('st_wifi'); }
    catch (e) { w = ServTek.wifiCache; if (!w) { el.querySelector('.overlay-box').innerHTML = `<p class="note">couldn’t load the wi-fi — ${ServTek.esc(e.message)}</p><button type="button" class="btn-plain" data-act="close">close</button>`; return; } }
    const box = el.querySelector('.overlay-box');
    if (!w || !w.ssid) {
      const isMgr = (me.dashboards || []).includes('manager');
      box.innerHTML = `<h2>guest wi-fi</h2><p class="note">${isMgr ? 'add the guest network in admin → wi-fi first.' : 'no guest wi-fi saved yet — ask a manager to add it.'}</p><button type="button" class="btn-plain" data-act="close">close</button>`;
      return;
    }
    if (typeof qrcode !== 'function') {
      await new Promise((ok, bad) => { const s = document.createElement('script'); s.src = 'js/qrcode.js'; s.onload = ok; s.onerror = bad; document.head.appendChild(s); }).catch(() => {});
    }
    box.innerHTML = `<h2>wi-fi</h2>
      <p class="note">point your phone camera here, then tap the wi-fi prompt.</p>
      <div class="qr">${typeof qrcode === 'function' ? ServTek.wifiQr(w) : ''}</div>
      <div class="wifi-text"><div><small>network</small><b>${ServTek.esc(w.ssid)}</b></div>
      ${w.security === 'nopass' ? '' : `<div><small>password</small><b>${ServTek.esc(w.password)}</b></div>`}</div>
      <button type="button" class="btn-plain" data-act="close">close</button>`;
  };

  // The menu under your name: Admin (managers), Team, Settings, Log Out.
  ServTek.openNameMenu = function (me, anchor, onManager) {
    const old = document.getElementById('name-menu'); if (old) { old.remove(); return; }
    const m = document.createElement('div'); m.id = 'name-menu'; m.className = 'name-menu'; m.setAttribute('role', 'menu');
    m.innerHTML = `<div class="nm-who"><b class="name">${ServTek.esc(me.display_name)}</b><small>${ServTek.esc(ServTek.DASH_LABEL[me.role] || '')}</small></div>
      ${(me.dashboards || []).includes('manager') ? '<button type="button" role="menuitem" data-nm="admin">Admin</button>' : ''}
      <button type="button" role="menuitem" data-nm="team">Team</button>
      <button type="button" role="menuitem" data-nm="settings">Settings</button>
      <button type="button" role="menuitem" class="danger" data-nm="logout">Log Out</button>`;
    document.body.appendChild(m);
    const r = anchor.getBoundingClientRect();
    m.style.top = `${Math.round(r.bottom + 6)}px`; m.style.right = `${Math.max(8, Math.round(innerWidth - r.right))}px`;
    const close = () => { m.remove(); document.removeEventListener('pointerdown', outside, true); };
    const outside = e => { if (!m.contains(e.target) && !anchor.contains(e.target)) close(); };
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
    m.onclick = e => {
      const a = e.target.closest('[data-nm]')?.dataset.nm; if (!a) return;
      close();
      if (a === 'logout') ServTek.logout();
      else if (a === 'team') ServTek.openTeam();
      else if (a === 'admin') { // managers: the admin tab of the manager dashboard
        if (onManager && window.ServTekShowTab) window.ServTekShowTab('admin');
        else ServTek.switchTo('manager', null, '#admin').catch(x => alert(x.message));
      }
      else if (onManager && window.ServTekShowTab) window.ServTekShowTab('settings');
      else ServTek.openSettings(me);
    };
  };

  // Team: everyone at this restaurant with their phone and email — tap to call, text, email or copy.
  // Copy text. Both copy methods start inside the tap (iPhone/iPad Safari ignores a copy that starts later), and "copied"
  // is only reported when one of them worked. If the device refuses both, a box opens with the text selected so it can be
  // copied by hand. Returns true when copied.
  // The classic copy, done the way iPad Safari needs it: a real (off-screen, read-only) text box whose text is selected
  // with select() + setSelectionRange, then execCommand('copy'), all straight from the tap.
  function legacyCopy(text) {
    const t = document.createElement('textarea');
    t.style.cssText = `font-size:12pt;border:0;padding:0;margin:0;position:absolute;left:-9999px;top:${window.pageYOffset || document.documentElement.scrollTop}px`;
    t.setAttribute('readonly', ''); t.value = text;
    const active = document.activeElement;
    document.body.appendChild(t);
    t.select(); t.setSelectionRange(0, t.value.length);
    let ok = false; try { ok = document.execCommand('copy'); } catch {}
    t.remove(); window.getSelection()?.removeAllRanges();
    if (active && active.focus && active !== document.body) try { active.focus({ preventScroll: true }); } catch {}
    return ok;
  }
  ServTek.copyBox = function (text) {
    document.getElementById('copy-box')?.remove();
    const el = document.createElement('div'); el.className = 'overlay'; el.id = 'copy-box';
    el.innerHTML = `<div class="overlay-box copy-box"><h2>copy</h2>
      <p class="note">this device blocked copying automatically. tap and hold in the box, choose <b>Select All</b>, then <b>Copy</b>.</p>
      <textarea readonly></textarea><button type="button" class="btn-plain" data-act="close">done</button></div>`;
    document.body.appendChild(el);
    const ta = el.querySelector('textarea'); ta.value = text;
    el.querySelector('[data-act="close"]').addEventListener('click', () => el.remove());
    setTimeout(() => { ta.focus(); ta.setSelectionRange(0, text.length); }, 50);
  };
  ServTek.copyText = async function (text, quiet) {
    // classic copy first: it runs synchronously inside the tap, which iPad Safari honours; the clipboard API only if it fails
    let ok = legacyCopy(text);
    if (!ok && navigator.clipboard?.writeText) { try { await navigator.clipboard.writeText(text); ok = true; } catch {} }
    if (!ok) { ServTek.copyBox(text); throw Object.assign(new Error('copy blocked'), { name: 'CopyBlocked' }); }
    if (!quiet) flashMsg('ok', `copied ${text}`, null, 2000);
    return true;
  };
  ServTek.openTeam = async function () {
    document.getElementById('team')?.remove();
    const esc = ServTek.esc;
    const el = document.createElement('div'); el.className = 'overlay'; el.id = 'team';
    el.innerHTML = '<div class="overlay-box team-box"><h2>team</h2><p class="note">loading…</p></div>';
    document.body.appendChild(el);
    const box = el.querySelector('.overlay-box');
    let list;
    try { list = await ServTek.rpc('st_team'); }
    catch (e) { box.innerHTML = `<h2>team</h2><p class="note">couldn’t load the team — ${esc(e.message)}</p><button type="button" class="btn-plain" data-close>Close</button>`; list = null; }
    if (list) {
      const tel = p => String(p).replace(/[^\d+]/g, '');
      box.innerHTML = `<h2>team</h2>
        <p class="note">add or change your own phone and email in settings → my profile.</p>
        <ul class="team-list">${list.map(m => `<li>
          <div class="tm-name"><b>${esc(m.display_name)}</b>${m.me ? ' <small>(you)</small>' : ''}<small>${esc(ServTek.sortDash(m.dashboards || []).map(d => ServTek.DASH_LABEL[d]).join(' · '))}</small></div>
          ${m.phone ? `<div class="tm-line"><span class="tm-val">${esc(m.phone)}</span>
            <a class="tm-btn" href="tel:${esc(tel(m.phone))}">Call</a><a class="tm-btn" href="sms:${esc(tel(m.phone))}">Text</a>
            <button type="button" class="tm-btn" data-copy="${esc(m.phone)}">Copy</button></div>` : ''}
          ${m.email ? `<div class="tm-line"><span class="tm-val">${esc(m.email)}</span>
            <a class="tm-btn" href="mailto:${esc(m.email)}">Email</a>
            <button type="button" class="tm-btn" data-copy="${esc(m.email)}">Copy</button></div>` : ''}
          ${!m.phone && !m.email ? '<div class="tm-line"><span class="tm-none">no phone or email added yet</span></div>' : ''}
        </li>`).join('')}</ul>
        <button type="button" class="btn-plain" data-close>Close</button>`;
    }
    el.onclick = e => {
      if (e.target.closest('[data-close]')) return el.remove();
      const c = e.target.closest('[data-copy]'); if (c) ServTek.copyText(c.dataset.copy).catch(() => {});
    };
  };

  // My profile: name, phone and email, saved with st_update_profile. Used in Settings (floor screens) and the manager's settings tab.
  ServTek.mountProfile = function (box, me, onSaved) {
    const esc = ServTek.esc;
    box.innerHTML = `<form class="profile-form" autocomplete="off">
      <div class="k-label">my profile</div>
      <label>name<input name="name" maxlength="40" value="${esc(me.display_name)}" required ${me.demo ? 'disabled' : ''}></label>
      <label>phone<input name="phone" type="tel" inputmode="tel" maxlength="30" value="${esc(me.phone || '')}" placeholder="optional" ${me.demo ? 'disabled' : ''}></label>
      <label>email<input name="email" type="email" inputmode="email" autocapitalize="none" maxlength="120" value="${esc(me.email || '')}" placeholder="optional" ${me.demo ? 'disabled' : ''}></label>
      <div class="error" data-err></div>
      ${me.demo ? '<p class="note">the demo can’t change its profile.</p>' : '<button type="submit" class="btn-small slate">Save Profile</button>'}
    </form>`;
    const f = box.querySelector('form'), err = f.querySelector('[data-err]');
    f.onsubmit = async e => {
      e.preventDefault(); err.textContent = '';
      try {
        const r = await ServTek.rpc('st_update_profile', { p_name: f.name.value, p_phone: f.phone.value, p_email: f.email.value });
        Object.assign(me, r.user); localStorage.setItem(USER_KEY, JSON.stringify(r.user));
        document.querySelectorAll('#who').forEach(w => { w.textContent = r.user.display_name; });
        flashMsg('ok', 'profile saved', null, 2500);
        onSaved && onSaved(r.user);
      } catch (x) { err.textContent = x.network ? 'no connection — not saved' : x.message; }
    };
  };

  // Settings (floor screens): my profile, my pin, phone alerts; managers also get staff and every dashboard. (Log out is in the name menu.)
  ServTek.openSettings = function (me) {
    const el = document.createElement('div'); el.className = 'overlay'; el.id = 'settings';
    const isMgr = (me.dashboards || []).includes('manager');
    el.innerHTML = `<div class="overlay-box">
      <h2>settings</h2>
      <p class="note">logged in as <b class="name">${ServTek.esc(me.display_name)}</b> · ${ServTek.esc(ServTek.DASH_LABEL[me.role] || '')}</p>
      ${isMgr ? '<button type="button" class="btn-big" data-act="staff">staff</button>' : ''}
      ${(me.dashboards || []).length > 1 ? `<div class="k-label">switch dashboard</div><div class="settings-row">${ServTek.sortDash(me.dashboards).map(d =>
        `<button type="button" class="btn-big ${d === me.role ? 'current' : ''}" data-switch="${d}">${ServTek.esc(ServTek.DASH_LABEL[d])}${d === me.role ? ' <small>(open now)</small>' : ''}</button>`).join('')}</div>` : ''}
      <div class="profile-box"></div>
      ${me.demo ? '' : '<div class="small-row"><button type="button" class="btn-small" data-act="pin">Change My PIN</button></div>'}
      ${me.role !== 'bartender' ? '<div class="push-box"></div>' : ''}
      <button type="button" class="btn-plain" data-act="close">close</button>
    </div>`;
    document.body.appendChild(el);
    const pb = el.querySelector('.push-box'); if (pb) ServTek.push.mount(pb).catch(() => {});
    ServTek.mountProfile(el.querySelector('.profile-box'), me, u => { const n = el.querySelector('.note .name'); if (n) n.textContent = u.display_name; });
    el.onclick = async e => {
      const sw = e.target.closest('[data-switch]')?.dataset.switch;
      if (sw) {
        if (sw === me.role) { el.remove(); return; }
        el.remove();
        if (sw === 'bartender') ServTek.openDashboardPicker(me, false, true);
        else ServTek.switchTo(sw).catch(x => alert(x.message));
        return;
      }
      const a = e.target.closest('[data-act]')?.dataset.act; if (!a) return;
      if (a === 'close') el.remove();
      else if (a === 'pin') { el.remove(); ServTek.openChangePin(me); }
      else if (a === 'dash') { el.remove(); ServTek.openDashboardPicker(me, false); }
      else if (a === 'logout') ServTek.logout();
      else if (a === 'staff') { try { await ServTek.rpc('st_switch', { p_role: 'manager', p_side: null }); location.href = 'manager.html#staff'; } catch (x) { alert(x.message); } }
    };
  };

  // Manager: edit an open request. Item and quantity always; section and seat for runner / host / run requests.
  ServTek.openEditRequest = async function (r, onSaved) {
    const esc = ServTek.esc, config = await ServTek.loadConfig().catch(() => null);
    const where = ['host', 'runner', 'run'].includes(r.target_role);
    const secs = (config && config.sections) || [];
    const secOpts = (r.target_role === 'run' ? `<option value="">host stand</option>` : '')
      + secs.map(s => `<option value="${esc(s.id)}" ${s.id === r.section ? 'selected' : ''}>${esc(s.label)}</option>`).join('')
      + (r.section && !secs.some(s => s.id === r.section) ? `<option value="${esc(r.section)}" selected>${esc(r.section_label || r.section)}</option>` : '');
    const el = document.createElement('div'); el.className = 'overlay'; el.id = 'edit-req';
    el.innerHTML = `<form class="overlay-box edit-form" autocomplete="off">
      <h2>Edit Request</h2>
      <p class="note">${esc(ServTek.flowLabel(r))}${r.created_by_name ? ` · from ${esc(r.created_by_name)}` : ''}. the change shows on every screen, marked edited.</p>
      <label>item<input name="item" maxlength="200" required value="${esc(r.item_text)}"></label>
      <label>how many<input name="qty" type="number" inputmode="numeric" min="1" max="99" required value="${r.quantity || 1}"></label>
      ${where ? `<label>section<select name="sec">${secOpts}</select></label>
      <label>seat or table<input name="seat" maxlength="20" value="${esc(r.seat || '')}" placeholder="optional"></label>` : ''}
      <div class="error" data-err></div>
      <button type="submit" class="btn-primary">Save Changes</button>
      <button type="button" class="btn-plain" data-close>Cancel</button>
    </form>`;
    document.body.appendChild(el);
    const f = el.querySelector('form'), err = el.querySelector('[data-err]');
    el.querySelector('[data-close]').onclick = () => el.remove();
    el.addEventListener('click', e => { if (e.target === el) el.remove(); });
    f.onsubmit = async e => {
      e.preventDefault(); err.textContent = '';
      const btn = f.querySelector('[type=submit]'); btn.disabled = true;
      try {
        const res = await ServTek.rpc('st_edit_request', { p_id: r.id, p_item_text: f.item.value, p_quantity: Number(f.qty.value) || 1,
          p_section: where ? f.sec.value : null, p_seat: where ? f.seat.value : null });
        ServTek.notifyChanged(); el.remove(); onSaved && onSaved(res.request);
      } catch (x) {
        btn.disabled = false;
        err.textContent = x.network ? 'no connection — try again' : x.status === 409 ? 'this request was already finished or deleted' : x.message;
      }
    };
    f.item.focus();
  };
  // Change my PIN: current PIN, then the new one twice. Other devices with this login are logged out.
  ServTek.openChangePin = function (me) {
    const el = document.createElement('div'); el.className = 'overlay'; el.id = 'pin-picker';
    const min = (me.dashboards || []).includes('manager') ? 6 : 4;
    el.innerHTML = `<form class="overlay-box pin-form" autocomplete="off">
      <h2>change my pin</h2>
      <p class="note">${ServTek.esc(me.display_name)} · ${min}–8 digits. your pin is how ServTek knows who sent and finished each request, so don’t share it.</p>
      <input name="new1" type="password" inputmode="numeric" pattern="[0-9]*" placeholder="new pin" required>
      <input name="new2" type="password" inputmode="numeric" pattern="[0-9]*" placeholder="new pin again" required>
      <div class="error" data-err></div>
      <button type="submit" class="btn-primary">save new pin</button>
      <button type="button" class="btn-plain" data-close>cancel</button>
    </form>`;
    document.body.appendChild(el);
    const f = el.querySelector('form'), err = el.querySelector('[data-err]');
    el.querySelector('[data-close]').onclick = () => el.remove();
    f.onsubmit = async e => {
      e.preventDefault(); err.textContent = '';
      if (f.new1.value !== f.new2.value) { err.textContent = 'the new pins don’t match'; return; }
      try {
        await ServTek.rpc('st_change_pin', { p_new: f.new1.value });
        f.innerHTML = '<h2>pin changed</h2><p class="note">use the new pin next time you log in. other devices using your login were logged out.</p><button type="button" class="btn-primary" data-close>ok</button>';
        f.querySelector('[data-close]').onclick = () => el.remove();
      } catch (x) { err.textContent = x.network ? 'no connection' : x.message; }
    };
    f.new1.focus();
  };
  // Full-screen picker: one big button per dashboard; bartender then asks for the bar side.
  ServTek.openDashboardPicker = async function (me, required, startAtSide) {
    const config = await ServTek.loadConfig().catch(() => null);
    let el = document.getElementById('dash-picker');
    if (!el) { el = document.createElement('div'); el.id = 'dash-picker'; el.className = 'overlay'; document.body.appendChild(el); }
    const sides = config ? Object.entries(config.sides) : [];
    let draw = (askSide) => {
      el.innerHTML = `<div class="overlay-box">
        <h2>${askSide ? 'which bar side is this ipad?' : 'open a dashboard'}</h2>
        ${askSide
          ? sides.map(([id, s]) => { const cur = me.role === 'bartender' && me.side === id; return `<button type="button" class="btn-big ${cur ? 'current' : ''}" data-side="${ServTek.esc(id)}">${ServTek.esc(s.label)}${cur ? ' <small>(this ipad now)</small>' : ''}</button>`; }).join('')
          : ServTek.sortDash(me.dashboards).map(d => `<button type="button" class="btn-big ${d === me.role ? 'current' : ''}" data-dash="${d}">${ServTek.esc(ServTek.DASH_LABEL[d])}${d === me.role ? ' <small>(open now)</small>' : ''}</button>`).join('')}
        ${!askSide && me.demo ? (() => {
          const room = (me.restaurant && /^demo-\d{4}$/.test(me.restaurant.code)) ? me.restaurant.code.slice(5) : null;
          return room
            ? `<div class="demo-room">demo room <b>${room}</b></div>
               <p class="note demo-tip">testing on several devices? on each one tap <b>try the demo</b> → join, enter <b>${room}</b>, and open a different screen:
               a runner on one phone, the bar on an ipad, the host on another. what one sends shows up on the others, just like a real shift.</p>`
            : `<p class="note demo-tip">testing on several devices? log in to the demo on each one and open a different screen.</p>`;
        })() + '<button type="button" class="btn-plain demo-get-big" data-demo-get><span class="nt">Get ServTek</span> for your restaurant</button>' : ''}
        <div class="error" id="dash-error"></div>
        ${askSide ? (startAtSide && !required ? '<button type="button" class="btn-plain" data-close>cancel</button>' : '<button type="button" class="btn-plain" data-back>back</button>')
          : required ? '<button type="button" class="btn-plain" data-logout>log out</button>' : '<button type="button" class="btn-plain" data-close>close</button>'}
      </div>`;
    };
    el.addEventListener('click', e => { if (e.target.closest('[data-demo-get]')) { e.stopPropagation(); ServTek.openDemoRequest(); } });
    let shownAt = 0;
    const drawn = draw; draw = askSide => { drawn(askSide); shownAt = Date.now(); };
    draw(!!startAtSide);
    let downBtn = null; // a button only counts if the finger went down on it (not a tap carried over from the list before)
    el.onpointerdown = e => { downBtn = e.target.closest('button'); };
    el.onclick = async e => {
      const t = e.target.closest('button'); if (!t) return;
      if (t !== downBtn && e.detail) return; // keyboard and the close-on-outside-tap helper (detail 0) still work
      if (Date.now() - shownAt < 500) return; // the tap that opened this list can't also press something on it (iPad stray tap)
      try {
        if (t.dataset.close !== undefined) el.remove();
        else if (t.dataset.logout !== undefined) ServTek.logout();
        else if (t.dataset.back !== undefined) draw(false);
        else if (t.dataset.dash === 'bartender') draw(true);
        else if (t.dataset.dash) await ServTek.switchTo(t.dataset.dash);
        else if (t.dataset.side) await ServTek.switchTo('bartender', t.dataset.side);
      } catch (err) { const m = el.querySelector('#dash-error'); if (m) m.textContent = err.message; }
    };
  };

  // ---------- get set up: alerts + microphone ----------
  // A card when a floor screen opens with a Turn On button for alerts and for the microphone (voice requests). It can't be
  // closed: it stays until both are on. Bartenders get no alerts, so they only see the microphone row. Devices that can't
  // do one of them ('unsupported') aren't held up; the demo isn't asked.
  const MIC_OK = 'servtek_mic_ok', SETUP_SKIP = 'servtek_setup_skip';
  // a desktop or laptop computer: no touch screen, not a phone or tablet (iPads report as Macs with touch)
  const isDesktop = () => !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1) && matchMedia('(pointer: fine)').matches;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  ServTek.mic = {
    async state() {
      if (!navigator.mediaDevices?.getUserMedia || !SR) return 'unsupported';
      try { const p = await navigator.permissions?.query({ name: 'microphone' }); if (p?.state === 'denied') return 'blocked'; if (p?.state === 'granted') return 'on'; } catch {}
      return localStorage.getItem(MIC_OK) ? 'on' : 'off';
    },
    async enable() {
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'The microphone is blocked for ServTek. Allow it in this device’s settings (Settings → Safari → Microphone, or the ServTek app’s settings).' : 'Couldn’t turn on the microphone on this device.'); }
      stream.getTracks().forEach(t => t.stop());
      localStorage.setItem(MIC_OK, '1');
      // also ask for speech recognition now (iPhone/iPad ask for it separately the first time voice is used)
      try { const r = new SR(); r.onstart = () => { try { r.abort(); } catch {} }; r.onerror = () => {}; r.start(); } catch {}
    },
  };
  ServTek.setup = {
    async items(me) {
      const wantAlerts = me && me.role !== 'bartender';
      const [alerts, mic] = await Promise.all([wantAlerts ? ServTek.push.state() : 'n/a', ServTek.mic.state()]);
      return { alerts, mic };
    },
    // what still has to be turned on ('unsupported' devices can't, so they aren't held up)
    needed: st => ['off', 'homescreen', 'blocked'].includes(st.alerts) || ['off', 'blocked'].includes(st.mic),
    async offer(me) {
      localStorage.removeItem('servtek_push_notnow'); document.getElementById('push-offer')?.remove(); // old banner
      if (!me || me.demo) return; // people trying the demo aren't made to grant anything
      if (isDesktop() && localStorage.getItem(SETUP_SKIP)) return; // skipped on this computer
      const st = await this.items(me);
      if (this.needed(st)) this.card(me, st);
    },
    // The card can't be closed: it goes away by itself once alerts and the microphone are both on.
    async card(me, st) {
      st = st || await this.items(me);
      if (!this.needed(st)) { document.getElementById('setup-card')?.remove(); return; }
      let ov = document.getElementById('setup-card');
      if (!ov) { ov = document.createElement('div'); ov.className = 'overlay'; ov.id = 'setup-card'; document.body.appendChild(ov); }
      const row = (key, title, desc, state) => {
        const right = state === 'on' ? '<span class="setup-ok">✓ on</span>'
          : state === 'off' ? `<button type="button" class="btn-small gold" data-turn="${key}">Turn On</button>`
          : state === 'blocked' ? '<button type="button" class="btn-small" data-recheck>Check Again</button>' : '';
        const extra = {
          blocked: key === 'alerts' ? 'blocked on this device. open Settings → Notifications → ServTek, allow them, then tap Check Again.' : 'blocked on this device. open Settings → Safari → Microphone (or the ServTek app’s settings), allow it, then tap Check Again.',
          homescreen: 'first add ServTek to your home screen: tap Share, then Add to Home Screen, and open it from there.',
          unsupported: key === 'alerts' ? 'this browser can’t get alerts.' : 'voice isn’t available on this device. you can still type or tap.',
        }[state];
        return `<div class="setup-row"><div><b>${title}</b><p class="note">${extra || desc}</p></div>${right}</div>`;
      };
      const two = st.alerts !== 'n/a';
      ov.innerHTML = `<div class="overlay-box setup-box"><h2>get set up for your team</h2>
        <p class="note">when the floor moves together, tables turn faster, guests are looked after and everyone does better. ${two ? 'turn both on to start your shift:' : 'turn it on to start your shift:'}</p>
        ${two ? row('alerts', 'alerts', 'know the moment a teammate needs you, even with ServTek closed.', st.alerts) : ''}
        ${row('mic', 'microphone', 'say your requests instead of typing them. tap the mic, talk, done.', st.mic)}
        ${isDesktop() ? '<button type="button" class="btn-plain setup-skip" data-skip>Skip on this computer</button><p class="note setup-skip-note">you can turn alerts on later in settings.</p>' : ''}</div>`;
      ov.onclick = async e => {
        if (e.target.closest('[data-skip]')) { localStorage.setItem(SETUP_SKIP, '1'); ov.remove(); return; }
        if (e.target.closest('[data-recheck]')) { await this.card(me); return; }
        const b = e.target.closest('[data-turn]'); if (!b) return;
        b.disabled = true;
        try {
          if (b.dataset.turn === 'alerts') await ServTek.push.enable(); else await ServTek.mic.enable();
        } catch (x) { flashMsg('bad', ServTek.esc(x.message), null, 6000); }
        const now = await this.items(me);
        if (!this.needed(now)) { ov.remove(); flashMsg('ok', 'all set. thanks for having your team’s back!', null, 3000); return; }
        await this.card(me, now);
      };
    },
  };


  // ---------- phone alerts (push notifications) ----------
  // Runner, host, busser and manager phones can turn on alerts: a notification when something needs them, even with
  // ServTek closed or the phone locked. Bartenders don't get them: the bar iPad stays on screen (keepAwake below).
  // On iPhone this works only from the home-screen app (iOS 16.4+), and the permission prompt needs a tap.
  const PUSH_DISMISS = 'servtek_push_notnow';
  const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const keyBytes = b64 => { const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4)); return Uint8Array.from(s, c => c.charCodeAt(0)); };
  const subJson = sub => { const j = sub.toJSON(); return { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth }; };
  ServTek.push = {
    // 'on' | 'off' | 'blocked' | 'homescreen' (iPhone: add to home screen first) | 'unsupported'
    async state() {
      const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
      if (!can) return isIOS() && !standalone() ? 'homescreen' : 'unsupported';
      if (Notification.permission === 'denied') return 'blocked';
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && await reg.pushManager.getSubscription();
      return sub && Notification.permission === 'granted' ? 'on' : 'off';
    },
    async publicKey() {
      let k = await ServTek.rpc('st_push_public_key', {}, { auth: false });
      if (!k) { // first phone ever: the push function makes the keys
        const r = await fetch(`${SB.url.replace(/\/$/, '')}/functions/v1/${SB.pushFunction || 'push'}`, { method: 'POST',
          headers: { apikey: SB.anonKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ init: true }) });
        k = (await r.json().catch(() => ({}))).public_key;
      }
      if (!k) throw new Error('Alerts aren’t set up on the server yet (the push function).');
      return k;
    },
    // Must run from a tap (iPhone).
    async enable() {
      const st = await ServTek.push.state();
      if (st === 'homescreen') throw new Error('On iPhone, add ServTek to your home screen first (Share → Add to Home Screen), then open it from there.');
      if (st === 'unsupported') throw new Error('This browser can’t get alerts.');
      if (st === 'blocked') throw new Error('Alerts are blocked for ServTek. Allow them in this device’s settings (Notifications → ServTek).');
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('Alerts weren’t allowed.');
      const reg = await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(await ServTek.push.publicKey()) });
      await ServTek.rpc('st_push_subscribe', subJson(sub));
      localStorage.removeItem(PUSH_DISMISS);
    },
    async disable() {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && await reg.pushManager.getSubscription();
      if (!sub) return;
      try { await ServTek.rpc('st_push_unsubscribe', { p_endpoint: sub.endpoint }); } catch {}
      await sub.unsubscribe();
    },
    test: () => ServTek.rpc('st_push_test'),
    // Each page load: tie this phone's alerts to whoever is logged in on it now.
    async refresh() {
      try {
        if (!('serviceWorker' in navigator) || !('PushManager' in window) || Notification.permission !== 'granted') return;
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = reg && await reg.pushManager.getSubscription();
        if (sub) await ServTek.rpc('st_push_subscribe', subJson(sub));
      } catch {}
    },
    // (the old alerts-only banner is now ServTek.setup: alerts + microphone)
    async offer() { return ServTek.setup.offer(ServTek.me); },
    // The "phone alerts" part of the settings card.
    async mount(box) {
      const draw = async () => {
        const st = await ServTek.push.state();
        box.innerHTML = `<div class="k-label">device alerts</div>` + ({
          on: `<p class="note">on for this device. you’ll know the moment a teammate needs you.</p><div class="small-row"><button type="button" class="btn-small" data-p="test">send a test</button><button type="button" class="btn-small" data-p="off">turn off</button></div>`,
          off: `<p class="note">get an alert the moment a teammate needs you, even with ServTek closed.</p><div class="small-row"><button type="button" class="btn-small gold" data-p="on">Turn On Alerts</button></div>`,
          blocked: `<p class="note">blocked. allow them in this device’s settings: Notifications → ServTek.</p>`,
          homescreen: `<p class="note">on iPhone or iPad: tap Share, then Add to Home Screen, and open ServTek from there to turn alerts on.</p>`,
          unsupported: `<p class="note">this browser can’t get alerts.</p>`,
        })[st];
      };
      box.onclick = async e => {
        const a = e.target.closest('[data-p]')?.dataset.p; if (!a) return;
        try {
          if (a === 'on') { await ServTek.push.enable(); flashMsg('ok', 'alerts are on for this device. thanks for having your team’s back!', null, 3500); ServTek.setup.offer(ServTek.me).catch(() => {}); }
          else if (a === 'off') { await ServTek.push.disable(); ServTek.setup.offer(ServTek.me).catch(() => {}); }
          else if (a === 'test') { await ServTek.push.test(); flashMsg('ok', 'test sent. it can take a few seconds.', null, 3000); }
        } catch (x) { flashMsg('bad', ServTek.esc(x.message), null, 6000); }
        draw();
      };
      await draw();
    },
  };

  // Bartender iPads: keep the screen on while ServTek is open (also set the iPad's Auto-Lock to Never).
  ServTek.keepAwake = function () {
    if (!('wakeLock' in navigator)) return;
    let lock = null;
    const grab = async () => { if (document.visibilityState !== 'visible' || (lock && !lock.released)) return; try { lock = await navigator.wakeLock.request('screen'); } catch {} };
    document.addEventListener('visibilitychange', grab);
    document.addEventListener('pointerdown', grab, { passive: true }); // some browsers need a tap first
    grab();
  };

  // Screens that stay open all shift (the bar iPad) pick up a new version by themselves: every 90 seconds check
  // version.json, and reload once nobody is typing or has a card open.
  (function () {
    if (!BUILD) return;
    let newer = false;
    // "someone is typing" = a box they typed in within the last 5 minutes that still has something in it (boxes the
    // screen filled in itself, like a manager's name or the wi-fi network, don't count, so those screens update too)
    const typed = new Map();
    document.addEventListener('input', e => { if (e.target.matches?.('textarea, input')) typed.set(e.target, Date.now()); }, true);
    const busy = () => [...typed].some(([el, t]) => el.isConnected && Date.now() - t < 300000 && el.value && el.value.trim())
      || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '');
    const safe = () => document.visibilityState === 'visible' && !document.querySelector('.overlay') && !busy()
      && !document.querySelector('.mic.listening');
    // reload to a fresh address so Safari can't hand back its cached copy of the old page
    const fresh = v => { const q = new URLSearchParams(location.search); q.set('_v', v); location.replace(location.pathname + '?' + q + location.hash); };
    let latest = null;
    const check = async () => {
      if (!newer) {
        try { const r = await fetch('version.json', { cache: 'no-store' }); if (r.ok) { const j = await r.json(); latest = j.v; newer = !!j.v && j.v !== BUILD; } } catch {}
      }
      // already reloaded once for this version and still old: don't loop
      if (newer && new URLSearchParams(location.search).get('_v') === latest) { newer = false; return; }
      if (newer && safe()) fresh(latest);
    };
    setInterval(check, 90000);
    setTimeout(check, 2000);   // also right after a screen opens (an old copy from the cache updates at once)
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  })();

  ServTek.logout = async () => { try { await ServTek.rpc('st_logout', {}, { timeoutMs: 3000 }); } catch {} ServTek.clearSession(); location.replace('index.html'); };

  // ---------- the restaurant's floor ----------
  let lastConfig = null;
  // Bar supplies can sit in categories: stored as "Fruit: Limes" (category: item). A category shows on the bar as one
  // button that opens to its items. Lists saved before categories existed: fruit goes under Fruit, with Limes and Lemons.
  ServTek.isFruit = name => /^(oranges?|limes?|lemons?|grapefruits?|cherry|cherries|pineapples?|strawberr(y|ies)|blackberr(y|ies)|raspberr(y|ies)|blueberr(y|ies)|apples?|peaches|peach|watermelons?|passion ?fruits?|blood oranges?)$/i.test(String(name).trim());
  ServTek.parseSupplies = list => {
    const raw = (list || []).map(x => String(typeof x === 'string' ? x : (x && x.name) || '').trim()).filter(Boolean);
    const items = raw.map(x => { const m = x.match(/^([^:]{1,30}):\s*(.+)$/); return m ? { name: m[2].trim(), group: m[1].trim() } : { name: x, group: null }; });
    if (!items.some(i => i.group)) { // before categories: group the fruit, and make sure limes and lemons are offered
      items.forEach(i => { if (ServTek.isFruit(i.name)) i.group = 'Fruit'; });
      const add = n => { const k = items.map(i => i.group === 'Fruit').lastIndexOf(true); items.splice(k < 0 ? items.length : k + 1, 0, { name: n, group: 'Fruit' }); };
      if (!items.some(i => /^limes?$/i.test(i.name))) add('Limes');
      if (!items.some(i => /^lemons?$/i.test(i.name))) add('Lemons');
    }
    const seen = new Set();
    return items.filter(i => { const k = i.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  };
  ServTek.supplyString = i => (i.group ? `${i.group}: ${i.name}` : i.name);
  // Quick-request buttons on the host and runner screens. Managers change them in admin → floor; these are the defaults.
  ServTek.DEFAULT_BUTTONS = {
    host: ['Large side plates', 'Boxes', 'Salt', 'Pepper', 'Ketchup', 'Hot sauce', 'Mayo', 'Aioli'],
    runner: ['Drinks', 'Food', 'Check', 'General question', 'Napkins', 'Utensils'],
  };
  // The request type kept for reports, from the button's words (anything else is "other").
  ServTek.buttonType = function (label, screen) {
    const t = String(label).toLowerCase();
    if (screen === 'host') {
      if (/plate/.test(t)) return 'plates';
      if (/\bbox/.test(t)) return 'boxes';
      if (/salt|pepper|ketchup|sauce|mayo|aioli|mustard|ranch|dressing|vinegar|sriracha|syrup|butter|lemon|honey|sugar|cream|condiment/.test(t)) return 'condiment';
    }
    if (/drink/.test(t)) return 'drink';
    if (/food|dish|entree|appetizer/.test(t)) return 'food';
    if (/check|bill/.test(t)) return screen === 'host' ? 'other' : 'check'; // runner errands have no check type
    if (/napkin/.test(t)) return 'napkins';
    if (/utensil|silverware|fork|knife|knives|spoon|cutlery/.test(t)) return 'utensils';
    return 'other';
  };
  ServTek.renderButtons = function (box, labels, screen) {
    if (!box || !labels) return;
    // "Large side plates" shows as "side plates" with a small "large" under it
    const face = l => { const m = String(l).match(/^(large|small|extra|big)\s+(.+)$/i); return m ? `${ServTek.esc(m[2])}<small>${ServTek.esc(m[1].toLowerCase())}</small>` : ServTek.esc(l); };
    const html = labels.map(l => `<button class="tap" type="button" data-type="${ServTek.buttonType(l, screen)}" data-fill="${ServTek.esc(l)}">${face(l)}</button>`).join('');
    if (box.dataset.labels !== JSON.stringify(labels)) { box.innerHTML = html; box.dataset.labels = JSON.stringify(labels); }
  };
  ServTek.normalizeFloor = function (c, d) {
    if (!c.sides || !Array.isArray(c.sections) || !Object.keys(c.sides).length) throw new Error('the floor has no bar sides or sections yet');
    return {
      restaurant: c.restaurant || null,
      sides: Object.fromEntries(Object.entries(c.sides).map(([id, s]) => [id, { label: s.label, header: s.header || s.label }])),
      sections: c.sections.map(s => ({ id: s.id, label: s.label, seats: s.seats || '', side: s.side,
        seat_list: Array.isArray(s.seat_list) ? s.seat_list.map(String) : [] })),
      supplies: ServTek.parseSupplies(c.supplies).map(i => i.name),
      supplyGroups: Object.fromEntries(ServTek.parseSupplies(c.supplies).filter(i => i.group).map(i => [i.name, i.group])),
      drinks: (d.drinks || []).map(x => ({ name: x.name, quick: !!x.quick, aliases: x.aliases || [] })),
      hostButtons: Array.isArray(c.host_buttons) && c.host_buttons.length ? c.host_buttons : ServTek.DEFAULT_BUTTONS.host,
      runnerButtons: Array.isArray(c.runner_buttons) && c.runner_buttons.length ? c.runner_buttons : ServTek.DEFAULT_BUTTONS.runner,
      timezone: c.timezone || 'America/New_York',
      hour_blocks: c.hour_blocks || [],
      night_rollover_hour: c.night_rollover_hour ?? 5,
      overdue_minutes: lastConfig?.overdue_minutes || 3,
    };
  };
  ServTek.sideLabelFor = id => { const sd = lastConfig?.sides?.[id]; return sd ? String(sd.header || sd.label || '').toLowerCase() : null; };
  let drinksCache = null;
  ServTek.loadConfig = async function () {
    try {
      const [c, d] = await Promise.all([
        ServTek.rpc('st_floor'),
        drinksCache || fetch('config/drinks.json', { cache: 'no-cache' }).then(r => (r.ok ? r.json() : { drinks: [] })).catch(() => ({ drinks: [] })),
      ]);
      drinksCache = d;
      lastConfig = ServTek.normalizeFloor(c, d);
      return lastConfig;
    } catch (e) {
      console.error('[floor]', e.message);
      if (!lastConfig) throw new Error(`Couldn’t read the floor setup: ${e.message}`);
    }
    return lastConfig;
  };
  // Re-reads the floor every 2 minutes; calls onChange when they changed.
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
    if (snap.overdue_minutes) { config.overdue_minutes = snap.overdue_minutes; ServTek.overdueMinutes = snap.overdue_minutes; }
    const sectionLabel = Object.fromEntries(config.sections.map(s => [s.id, s.label]));
    snap.requests = snap.requests.map(r => ({
      ...r, section_label: sectionLabel[r.section] || r.section, side_label: config.sides[r.side]?.label || r.side,
    }));
    snap.presence = Object.fromEntries(Object.keys(config.sides).map(id => [id, (snap.staffed_sides || []).includes(id)]));
    snap.covering_sides = (snap.covering_sides || []).filter(Boolean);
    return snap;
  };

  // ---------- request display ----------
  // "2 × Ice" for supplies (always with a count), "Margarita" otherwise unless quantity > 1.
  // A typed supply that already says how many ("2 bar mats") isn't shown as "1 × 2 bar mats".
  // Was it finished within 5 minutes of being sent? 'yes' / 'no', or '' while still open and under 5 minutes (or undone).
  ServTek.doneIn5 = r => {
    if (r.status === 'cancelled' || !r.created_at) return '';
    const sent = Date.parse(r.created_at);
    if (r.completed_at) return Date.parse(r.completed_at) - sent <= 300000 ? 'yes' : 'no';
    return ServTek.serverNow() - sent > 300000 ? 'no' : '';
  };
  ServTek.itemLabel = r => {
    const q = r.quantity || 1;
    if (r.item_type === 'bus') return r.item_text;
    const count = q > 1 || (r.target_role === 'busser' && !/\d/.test(r.item_text || ''));
    return (count ? `${q} × ` : '') + r.item_text;
  };
  // Where it is for: section + seat for runner requests, the bar side otherwise.
  ServTek.where = r => {
    if (r.target_role === 'run' && !r.section) return 'to host stand';
    if (r.target_role === 'host' || r.target_role === 'runner' || r.target_role === 'run' || r.item_type === 'bus') {
      const sec = r.section_label || r.section || '';
      if (!r.seat) return sec;
      return /^\d+$/.test(r.seat) ? `${sec} ${r.seat}` : `${sec} · ${r.seat}`;
    }
    if (r.target_role === 'busser' && !r.side) return 'bar';
    return r.side_label || r.side || '';
  };
  ServTek.FLOW_LABEL = { bartender: 'busser → bar', host: 'runner → host', busser: 'bar → busser', runner: 'runner handled', run: 'host → runner' };
  // Which dashboard a request is waiting on (nudges flash there).
  ServTek.flowLabel = r => r.item_type === 'bus' ? 'bus a table' : (ServTek.FLOW_LABEL[r.target_role] || '');
  ServTek.TARGET_SCREEN = { bartender: 'bartender', host: 'host', busser: 'busser', runner: 'runner', run: 'runner' };

  // One request row with a live timer. opts.done / opts.dispatch add those buttons.
  // "a coke · two diet cokes": each drink kept on one line, slate dot between (single items stay plain text)
  ServTek.orderHtml = t => { const p = ServTek.esc(t).split(' · '); return p.length < 2 ? p[0] : p.map(x => `<span class="part">${x}</span>`).join('<span class="dot"> · </span>'); };
  ServTek.rowHtml = (r, { done = true, dispatch = false, dispatchLabel = 'dispatch', nudge = false, meta = '', connected = true, pending = false, flow = false, del = false, edit = false } = {}) => {
    const lateOk = !((r.target_role === 'host' || r.target_role === 'run') && r.dispatched_at);
    const late = lateOk && ServTek.ageMs(r.created_at) > (ServTek.overdueMinutes || 3) * 60000;
    const dis = connected && !pending ? '' : 'disabled';
    const parts = [flow && `<span class="flow">${ServTek.esc(ServTek.flowLabel(r))}</span>`,
      ServTek.where(r) && `<span class="where">${ServTek.esc(ServTek.where(r))}</span>`,
      r.covering && `<span class="tag cover">other side</span>`,
      r.created_by_name && `<span>from ${ServTek.esc(r.created_by_name)}</span>`,
      r.target_role === 'host' && r.dispatched_at && `<span class="tag sent">dispatched</span>`,
      r.target_role === 'run' && r.dispatched_at && `<span class="tag sent">on the way${r.dispatched_by_name ? ` · ${ServTek.esc(r.dispatched_by_name)}` : ''}</span>`,
      r.nudged_at && `<span class="tag nudge">nudged${r.nudge_count > 1 ? ` ×${r.nudge_count}` : ''}${r.nudged_by_name ? ` by ${ServTek.esc(r.nudged_by_name)}` : ''}</span>`,
      r.edited_at && `<span class="tag edited">edited${r.edited_by_name ? ` by ${ServTek.esc(r.edited_by_name)}` : ''}</span>`,
      meta, `<span class="tag late">late</span>`].filter(Boolean).join('');
    const fresh = r.nudged_at && ServTek.ageMs(r.nudged_at) < 120000;
    return `<li class="req ${late ? 'late' : ''} ${pending ? 'pending' : ''} ${r.covering ? 'covering' : ''} ${fresh ? 'nudged' : ''}" data-id="${r.id}" data-created="${ServTek.esc(r.created_at)}" data-lateok="${lateOk ? 1 : 0}">
      <div class="main"><div class="item">${ServTek.orderHtml(ServTek.itemLabel(r))}</div><div class="meta">${parts}</div></div>
      <div class="time">${ServTek.elapsed(r.created_at)}</div>
      <div class="acts">
        ${nudge ? `<button type="button" class="act-nudge" data-nudge="${r.id}" ${dis}>nudge</button>` : ''}
        ${dispatch && !r.dispatched_at ? `<button type="button" class="act-dispatch" data-dispatch="${r.id}" ${dis}>${ServTek.esc(dispatchLabel)}</button>` : ''}
        ${done ? `<button type="button" class="act-done" data-done="${r.id}" ${dis}>done</button>` : ''}
        ${edit ? `<button type="button" class="act-edit" data-edit="${r.id}" ${dis}>edit</button>` : ''}
        ${del ? `<button type="button" class="act-delete" data-delete="${r.id}" ${dis} aria-label="delete">delete</button>` : ''}
      </div></li>`;
  };
  // Lists redraw from every live update (every few seconds). Redrawing identical buttons swaps them out from under a
  // finger and the tap is lost, so these lists only redraw when something in them changed. The running timers are
  // left out of the comparison: they tick in place (below) without replacing anything.
  (function () {
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    if (!desc || !desc.set) return;
    const key = v => String(v).replace(/<div class="time">[^<]*<\/div>/g, '');
    const stable = el => {
      if (!el || el.__stable) return; el.__stable = true;
      let k = null, first = null;
      Object.defineProperty(el, 'innerHTML', {
        configurable: true,
        get() { return desc.get.call(el); },
        set(v) {
          const nk = key(v);
          if (nk === k && el.firstChild === first) return;   // nothing changed: keep the buttons that are there
          desc.set.call(el, v); k = nk; first = el.firstChild;
        },
      });
    };
    const LISTS = '#queue, #runs, #mine, #bus-list, #supplies, #sent, #sections, #seats, #h-sections, #h-seats, #sides, #supply-grid, #escalated, #open, #presence';
    const apply = () => document.querySelectorAll(LISTS).forEach(stable);
    apply(); document.addEventListener('DOMContentLoaded', apply);
  })();
  // Every row on every screen: tick the timer each second and turn red once overdue.
  setInterval(() => {
    document.querySelectorAll('li.req[data-created]').forEach(li => {
      const t = li.querySelector('.time'); if (t) t.textContent = ServTek.elapsed(li.dataset.created);
      if (li.dataset.lateok === '1') li.classList.toggle('late', ServTek.ageMs(li.dataset.created) > (ServTek.overdueMinutes || 3) * 60000);
    });
  }, 1000);

  // DONE / DISPATCH buttons inside a container. onChange(id, result|null) after each attempt.
  ServTek.bindActions = (container, { isConnected, onFlash, onChange, getRow }) => {
    const pending = new Set();
    container.addEventListener('click', async e => {
      // managers: edit an open request (what, how many, where)
      const ed = e.target.closest('[data-edit]');
      if (ed) {
        const r = getRow && getRow(Number(ed.dataset.edit));
        if (r && isConnected()) ServTek.openEditRequest(r, req => onChange && onChange(r.id, 'edited', req));
        return;
      }
      // managers: delete takes a request off every screen (after a yes)
      const del = e.target.closest('[data-delete]');
      if (del) {
        const id = Number(del.dataset.delete);
        if (pending.has(id) || !isConnected()) return;
        const what = del.closest('li')?.querySelector('.item')?.textContent || 'this request';
        if (!confirm(`Delete “${what}”? It comes off every screen.`)) return;
        pending.add(id); del.disabled = true; del.closest('li')?.classList.add('pending');
        try {
          await ServTek.rpc('st_cancel', { p_id: id });
          ServTek.notifyChanged();
          onChange && onChange(id, 'deleted', null);
        } catch (err) {
          if (err.status === 409 || err.status === 404) onChange && onChange(id, 'gone', null);
          else { del.disabled = false; del.closest('li')?.classList.remove('pending'); onFlash && onFlash(`delete didn’t save — ${ServTek.esc(err.message)}. tap again.`); }
        } finally { pending.delete(id); }
        return;
      }
      const b = e.target.closest('[data-done],[data-dispatch],[data-nudge]'); if (!b) return;
      const isDone = b.dataset.done !== undefined, isNudge = b.dataset.nudge !== undefined;
      const id = Number(isDone ? b.dataset.done : isNudge ? b.dataset.nudge : b.dataset.dispatch);
      const fn = isDone ? 'st_complete' : isNudge ? 'st_nudge' : 'st_dispatch';
      const what = isDone ? 'done' : isNudge ? 'nudged' : 'dispatched';
      if (pending.has(id) || !isConnected()) return;
      pending.add(id); b.disabled = true; b.closest('li')?.classList.add('pending');
      try {
        const res = await ServTek.rpc(fn, { p_id: id });
        ServTek.notifyChanged();
        if (isNudge) { b.disabled = false; b.closest('li')?.classList.remove('pending'); }
        onChange && onChange(id, what, res.request);
      } catch (err) {
        if (err.status === 409) onChange && onChange(id, 'gone', null); // already done on another device
        else { b.disabled = false; b.closest('li')?.classList.remove('pending'); onFlash && onFlash(`${isDone ? 'done' : isNudge ? 'nudge' : 'dispatch'} didn’t save — ${ServTek.esc(err.message)}. tap again.`); }
      } finally { pending.delete(id); }
    });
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
        const s = ServTek.enrich(snap, getConfig());
        // a request just went late (3 minutes): make sure the managers' alert goes out
        if ((snap.requests || []).some(r => r.escalated_at && ServTek.ageMs(r.escalated_at) < 15000)) ServTek.pushPing();
        onSnapshot && onSnapshot(s);
        showNudges(s);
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

  // A manager nudge on a request sent to this screen: big banner until "got it", plus a buzz where supported.
  const SEEN_KEY = 'servtek_nudges_seen';
  function showNudges(snap) {
    const me = ServTek.me;
    if (!me || !me.role || me.role === 'manager') return;
    let seen = {}; try { seen = JSON.parse(localStorage.getItem(SEEN_KEY)) || {}; } catch {}
    const fresh = snap.requests.filter(r => r.nudged_at && ServTek.TARGET_SCREEN[r.target_role] === me.role && seen[r.id] !== r.nudged_at
      && ServTek.ageMs(r.nudged_at) < 10 * 60000);
    let el = document.getElementById('nudge-banner');
    if (!fresh.length) { if (el && !el.dataset.ids) el.remove(); return; }
    const ids = fresh.map(r => `${r.id}@${r.nudged_at}`).join(',');
    if (el && el.dataset.ids === ids) return;
    if (!el) { el = document.createElement('div'); el.id = 'nudge-banner'; el.className = 'nudge-banner'; document.body.appendChild(el); }
    el.dataset.ids = ids;
    el.innerHTML = `<div class="nudge-box"><div class="nudge-title">nudge from ${ServTek.esc(fresh[0].nudged_by_name || 'the manager')}</div>
      ${fresh.map(r => `<div class="nudge-item">${ServTek.esc(ServTek.itemLabel(r))} <small>${ServTek.esc(ServTek.where(r))}</small></div>`).join('')}
      <button type="button" class="btn-primary">got it</button></div>`;
    el.querySelector('button').onclick = () => {
      for (const r of fresh) seen[r.id] = r.nudged_at;
      const keep = Object.fromEntries(Object.entries(seen).slice(-200));
      localStorage.setItem(SEEN_KEY, JSON.stringify(keep));
      el.remove();
    };
    try { navigator.vibrate && navigator.vibrate([300, 150, 300]); } catch {}
  }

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
