const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The push Edge Function is plain JavaScript in a .ts file (Supabase runs it with Deno). Load a copy as a module here.
async function load() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stpush-'));
  const f = path.join(dir, 'push.mjs');
  fs.copyFileSync(path.join(__dirname, '..', 'supabase', 'functions', 'push', 'index.ts'), f);
  return import(f);
}
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();

// Decrypt as a phone would (RFC 8291 / 8188), written separately from the sender.
function decrypt(body, ua, auth) {
  const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPub);
  const ikm = hmac(hmac(auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub, Buffer.from([1])])).subarray(0, 32);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(pt[pt.length - 1], 2, 'last-record marker');
  return pt.subarray(0, pt.length - 1).toString();
}

test('push sender: a phone can decrypt the alert, and the signature checks out', async () => {
  const { encrypt, makeKeys, vapidJwt, sendOne, b64u } = await load();
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const msg = JSON.stringify({ title: 'Host needs', body: 'Large side plates x4, Salt x2' });
  const body = Buffer.from(await encrypt(new TextEncoder().encode(msg), b64u(ua.getPublicKey()), b64u(auth)));
  assert.equal(decrypt(body, ua, auth), msg);

  const keys = await makeKeys();
  assert.equal(Buffer.from(keys.publicKey, 'base64url').length, 65);
  const jwt = await vapidJwt(keys.privateJwk, 'https://web.push.apple.com', 'https://example.org/');
  const [h, p, s] = jwt.split('.');
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: keys.privateJwk.x, y: keys.privateJwk.y }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).aud, 'https://web.push.apple.com');

  // what goes to the push service
  let seen;
  const st = await sendOne({ public_key: keys.publicKey, private_jwk: keys.privateJwk },
    { endpoint: 'https://web.push.apple.com/abc', p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) },
    { title: 'Nudge from Manager One', body: '2 × Ice' }, async (url, init) => { seen = { url, init }; return { status: 201 }; });
  assert.equal(st, 201);
  assert.equal(seen.url, 'https://web.push.apple.com/abc');
  assert.equal(seen.init.headers['Content-Encoding'], 'aes128gcm');
  assert.match(seen.init.headers.Authorization, new RegExp(`^vapid t=[^,]+, k=${keys.publicKey}$`));
  assert.equal(JSON.parse(decrypt(Buffer.from(seen.init.body), ua, auth)).body, '2 × Ice');
});
