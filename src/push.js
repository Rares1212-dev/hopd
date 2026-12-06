// Web Push to the paired phones, with no service in between: the server signs each request with its
// own VAPID key and encrypts the message for the phone (RFC 8291), so the browser's push service
// only carries bytes it cannot read.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const b64 = buf => Buffer.from(buf).toString('base64url');
const unb64 = text => Buffer.from(String(text), 'base64url');

// Only the push services browsers actually use, so a stored endpoint can't point the server anywhere else.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];

export function validSubscription(sub) {
  let url;
  try { url = new URL(sub?.endpoint); } catch { return false; }
  const key = unb64(sub.keys?.p256dh ?? '');
  const auth = unb64(sub.keys?.auth ?? '');
  return url.protocol === 'https:' && PUSH_HOSTS.some(h => h.test(url.hostname))
    && key.length === 65 && key[0] === 4 && auth.length === 16;
}

// The aes128gcm body for one phone: salt, record size, our one-time public key, then the ciphertext.
export function encrypt(payload, { p256dh, auth }) {
  const phoneKey = unb64(p256dh);
  const ecdh = crypto.createECDH('prime256v1');
  const ownKey = ecdh.generateKeys();
  const shared = ecdh.computeSecret(phoneKey);
  const salt = crypto.randomBytes(16);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), phoneKey, ownKey]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, unb64(auth), info, 32));
  const derive = (label, size) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from(`Content-Encoding: ${label}\0`), size));
  const cipher = crypto.createCipheriv('aes-128-gcm', derive('aes128gcm', 16), derive('nonce', 12));
  // 0x02 marks the last (and only) record.
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header);
  header.writeUInt32BE(4096, 16);
  header[20] = ownKey.length;
  return Buffer.concat([header, ownKey, body]);
}

// `Authorization: vapid t=…, k=…`: a short-lived ES256 token for the push service's origin.
export function vapidAuth(endpoint, { privateKey, publicKey }, subject, now = Date.now()) {
  const head = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: privateKey, format: 'jwk' });
  const signature = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64(signature)}, k=${publicKey}`;
}

function newKeys() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    privateKey: privateKey.export({ format: 'jwk' }),
    publicKey: b64(Buffer.concat([Buffer.from([4]), unb64(jwk.x), unb64(jwk.y)])),
  };
}

export function pushStore(home, { post = fetch } = {}) {
  const keyFile = path.join(home, 'vapid.json');
  const subsFile = path.join(home, 'push.json');
  const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  const read = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };

  function keys() {
    let found = read(keyFile, null);
    if (!found) {
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      found = newKeys();
      write(keyFile, found);
    }
    return found;
  }

  // One subscription per endpoint. `origin` is the page's address; push services want it as the contact.
  function subscribe(sub, origin) {
    if (!validSubscription(sub)) return false;
    const subs = read(subsFile, []).filter(s => s.endpoint !== sub.endpoint);
    subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, origin: String(origin ?? '') });
    write(subsFile, subs.slice(-10));
    return true;
  }

  // Sends to every phone; subscriptions the push service says are gone are dropped.
  async function send(message) {
    const subs = read(subsFile, []);
    if (!subs.length) return 0;
    const vapid = keys();
    const gone = new Set();
    let delivered = 0;
    await Promise.all(subs.map(async sub => {
      const subject = /^https:\/\//.test(sub.origin) ? sub.origin : 'https://github.com/hopd';
      try {
        const res = await post(sub.endpoint, {
          method: 'POST',
          headers: {
            Authorization: vapidAuth(sub.endpoint, vapid, subject),
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: '3600',
            Urgency: 'high',
          },
          body: encrypt(JSON.stringify(message), sub.keys),
          signal: AbortSignal.timeout(10_000),
        });
        if (res.status === 404 || res.status === 410) gone.add(sub.endpoint);
        else if (res.ok) delivered++;
      } catch { /* the next notification tries again */ }
    }));
    if (gone.size) write(subsFile, read(subsFile, []).filter(s => !gone.has(s.endpoint)));
    return delivered;
  }

  // A phone that turned notifications off.
  const unsubscribe = endpoint => write(subsFile, read(subsFile, []).filter(s => s.endpoint !== endpoint));

  return { publicKey: () => keys().publicKey, subscribe, unsubscribe, send, count: () => read(subsFile, []).length };
}
