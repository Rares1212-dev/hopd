import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { devices, deviceLabel } from '../src/devices.js';
import { tempDir } from './helpers.js';

function clock() {
  let t = 1_000_000;
  const now = () => t;
  now.add = ms => { t += ms; };
  return now;
}

test('a code pairs one phone, once', () => {
  const home = tempDir('hopd-devices-');
  const store = devices(home, clock());
  const code = store.newCode();
  const key = store.pair(code, 'Android');
  assert.ok(key);
  assert.equal(store.pair(code), null, 'spent');
  assert.ok(store.check(key));
  assert.ok(!store.check('guess'));
  assert.ok(!store.check(''));
  assert.deepEqual(store.list().map(d => d.label), ['Android']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(home, 'devices.json')).mode & 0o077, 0, 'private file');
  assert.ok(!fs.readFileSync(path.join(home, 'devices.json'), 'utf8').includes(key), 'only hashes are stored');
});

test('codes expire, and only the newest works', () => {
  const now = clock();
  const store = devices(tempDir('hopd-devices-'), now);
  const old = store.newCode();
  const code = store.newCode();
  assert.equal(store.pair(old), null);
  now.add(16 * 60_000);
  assert.equal(store.pair(code), null);
});

test('revoking locks a phone out', () => {
  const store = devices(tempDir('hopd-devices-'), clock());
  const a = store.pair(store.newCode(), 'iPhone');
  const b = store.pair(store.newCode(), 'Android');
  const [first] = store.list();
  assert.ok(store.revoke(first.id));
  assert.ok(!store.check(a));
  assert.ok(store.check(b));
  assert.ok(!store.revoke(first.id), 'already gone');
  assert.ok(store.revoke('all'));
  assert.ok(!store.check(b));
});

test('last seen is kept without a write on every request', () => {
  const now = clock();
  const home = tempDir('hopd-devices-');
  const store = devices(home, now);
  const key = store.pair(store.newCode());
  const file = path.join(home, 'devices.json');
  const before = fs.readFileSync(file, 'utf8');
  now.add(10_000);
  store.check(key);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  now.add(60_000);
  store.check(key);
  assert.equal(store.list()[0].seen, now());
});

test('labels phones by their browser', () => {
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8)'), 'Android');
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'iPhone');
  assert.equal(deviceLabel(undefined), 'browser');
});
