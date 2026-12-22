// ServTek push sender — Supabase Edge Function named "push".
// The database wakes it (pg_net) whenever an alert is waiting in st_push_outbox; it sends each alert to the phones
// logged in on that dashboard, using the Web Push standard (VAPID + aes128gcm). Plain JavaScript, no packages.
// The signing keys are made on the first run and kept in the database (st_push_keys); nothing secret is in this file.
// Deploy: Supabase → Edge Functions → Deploy a new function → name it "push" → paste this file → turn OFF
// "Enforce JWT verification" (the database calls it without a login; all it can do is send alerts already queued).

const env = (k) => (typeof Deno !== 'undefined' ? Deno.env.get(k) : undefined);
const CONTACT = env('PUSH_CONTACT') || 'https://sirtek-repair.github.io/servtek/';
// only real push services (the database checks this too)
const ALLOWED = /^https:\/\/([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)\//;
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const enc = new TextEncoder();

export const b64u = (buf) => {
  const b = new Uint8Array(buf); let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const fromB64u = (s) => {
  const t = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(t); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const hmac = async (key, data) => {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
};

// A new VAPID key pair: public key as base64url (65-byte point), private key as a JWK.
export async function makeKeys() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return { publicKey: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), privateJwk: await crypto.subtle.exportKey('jwk', kp.privateKey) };
}

// VAPID: a JWT signed with the private key (ES256), for the push service at `aud`.
export async function vapidJwt(privateJwk, aud, sub, exp = Math.floor(Date.now() / 1000) + 12 * 3600) {
  const key = await crypto.subtle.importKey('jwk', { ...privateJwk, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp, sub })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64u(sig)}`;
}

// The message, encrypted for one phone (RFC 8291, aes128gcm, one record).
export async function encrypt(plaintext, p256dh, auth) {
  const uaPublic = fromB64u(p256dh), authSecret = fromB64u(auth);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const prkKey = await hmac(authSecret, shared);
  const ikm = (await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])))).slice(0, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const data = concat(plaintext, new Uint8Array([2]));   // 0x02 = last (only) record, no padding
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aes, data));
  const rs = new Uint8Array([0, 0, 0x10, 0]);              // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

// Send one alert to one phone. Returns the push service's HTTP status.
export async function sendOne(keys, sub, payload, fetchFn = fetch) {
  const aud = new URL(sub.endpoint).origin;
  const jwt = await vapidJwt(keys.private_jwk, aud, CONTACT);
  const body = await encrypt(enc.encode(JSON.stringify(payload)), sub.p256dh, sub.auth);
  const res = await fetchFn(sub.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: '300', Urgency: 'high',
      Authorization: `vapid t=${jwt}, k=${keys.public_key}` },
    body,
  });
  return res.status;
}

// ---- database (service role, available only inside Supabase) ----
async function rpc(fn, args = {}) {
  const url = env('SUPABASE_URL'), key = env('SUPABASE_SERVICE_ROLE_KEY') || env('SUPABASE_SECRET_KEY');
  if (!url || !key) throw new Error('missing Supabase settings');
  const headers = { 'Content-Type': 'application/json', apikey: key };
  if (key.startsWith('ey')) headers.Authorization = `Bearer ${key}`;
  const r = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${await r.text()}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
async function getKeys() {
  let k = await rpc('st_push_keys_get');
  if (!k) { const g = await makeKeys(); k = await rpc('st_push_keys_set', { p_public: g.publicKey, p_private: g.privateJwk }); }
  return k;
}
async function drain() {
  const keys = await getKeys();
  let sent = 0, failed = 0; const gone = [];
  for (let round = 0; round < 5; round++) {
    const jobs = await rpc('st_push_claim', { p_limit: 50 });
    if (!jobs || !jobs.length) break;
    for (const job of jobs) {
      await Promise.all((job.subs || []).map(async (s) => {
        if (!ALLOWED.test(s.endpoint)) return;
        try {
          const st = await sendOne(keys, s, job.payload);
          if (st === 404 || st === 410) gone.push(s.endpoint); else if (st >= 200 && st < 300) sent++; else failed++;
        } catch { failed++; }
      }));
    }
  }
  if (gone.length) await rpc('st_push_gone', { p_endpoints: gone });
  return { sent, failed, gone: gone.length };
}

if (typeof Deno !== 'undefined' && Deno.serve) {
  Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
    const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    try {
      let body = {};
      try { body = await req.json(); } catch { /* empty wake-up */ }
      if (body && body.init) return reply({ public_key: (await getKeys()).public_key });
      return reply(await drain());
    } catch (e) {
      return reply({ error: String((e && e.message) || e) }, 500);
    }
  });
}
