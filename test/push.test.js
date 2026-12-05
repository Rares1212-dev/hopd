import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { encrypt, vapidAuth, validSubscription, pushStore } from '../src/push.js';
import { tempDir } from './helpers.js';

// A phone's side of Web Push: its key pair and auth secret, and how it opens a message (RFC 8291).
function phone() {
  const ecdh = crypto.createECDH('prime256v1');
  const key = ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: key.toString('base64url'), auth: auth.toString('base64url') } };
  const open = body => {
    const salt = body.subarray(0, 16);
    const idLength = body[20];
    const serverKey = body.subarray(21, 21 + idLength);
    const shared = ecdh.computeSecret(serverKey);
    const info = Buffer.concat([Buffer.from('WebPush: info\0'), key, serverKey]);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, info, 32));
    const derive = (label, size) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from(`Content-Encoding: ${label}\0`), size));
    const data = body.subarray(21 + idLength);
    const decipher = crypto.createDecipheriv('aes-128-gcm', derive('aes128gcm', 16), derive('nonce', 12));
    decipher.setAuthTag(data.subarray(-16));
    const plain = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
    assert.equal(plain.at(-1), 2, 'last-record delimiter');
    return plain.subarray(0, -1).toString();
  };
  return { sub, open };
}

test('a message is encrypted so only the phone can read it', () => {
  const { sub, open } = phone();
  const body = encrypt('{"title":"Claude is done"}', sub.keys);
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(open(body), '{"title":"Claude is done"}');
  assert.ok(!body.includes(Buffer.from('Claude')), 'no plaintext on the wire');
});

test('the VAPID token is signed by the server key for the push service', () => {
  const home = tempDir('hopd-push-');
  const store = pushStore(home);
  store.publicKey();
  const keys = JSON.parse(fs.readFileSync(path.join(home, 'vapid.json'), 'utf8'));
  const header = vapidAuth('https://fcm.googleapis.com/fcm/send/abc', keys, 'https://hopd.example', 0);
  const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  assert.equal(k, store.publicKey());
  const [head, claims, signature] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url')), { aud: 'https://fcm.googleapis.com', exp: 12 * 3600, sub: 'https://hopd.example' });
  const raw = Buffer.from(k, 'base64url');
  const publicKey = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
});

test('only real push services and well-formed keys are accepted', () => {
  const { sub } = phone();
  assert.ok(validSubscription(sub));
  assert.ok(validSubscription({ ...sub, endpoint: 'https://web.push.apple.com/QO' }));
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evil.example/fcm.googleapis.com', 'https://169.254.169.254/', 'not a url']) {
    assert.ok(!validSubscription({ ...sub, endpoint }), endpoint);
  }
  assert.ok(!validSubscription({ ...sub, keys: { ...sub.keys, auth: 'short' } }));
  assert.ok(!validSubscription(null));
});

test('sends to every phone and forgets the ones the push service says are gone', async () => {
  const home = tempDir('hopd-push-');
  const calls = [];
  const store = pushStore(home, { post: async (url, init) => { calls.push({ url, init }); return { ok: !url.endsWith('gone'), status: url.endsWith('gone') ? 410 : 201 }; } });
  const a = phone();
  const b = phone();
  b.sub.endpoint = 'https://fcm.googleapis.com/fcm/send/gone';
  assert.ok(store.subscribe(a.sub, 'https://x.trycloudflare.com'));
  assert.ok(store.subscribe(b.sub, 'https://x.trycloudflare.com'));
  assert.ok(store.subscribe(a.sub, 'https://x.trycloudflare.com'), 'the same phone twice is one subscription');
  assert.equal(store.count(), 2);
  assert.equal(await store.send({ title: 'Plan ready' }), 1);
  assert.equal(calls.length, 2);
  const sent = calls.find(c => c.url === a.sub.endpoint).init;
  assert.equal(sent.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(JSON.parse(a.open(sent.body)).title, 'Plan ready');
  assert.equal(store.count(), 1);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(home, 'push.json')).mode & 0o777, 0o600);
});

test('with no phone subscribed nothing is sent', async () => {
  const store = pushStore(tempDir('hopd-push-'), { post: async () => assert.fail('no request expected') });
  assert.equal(await store.send({ title: 'x' }), 0);
});
