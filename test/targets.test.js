import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { isSessionId, parseTarget, serverDir, targetStore } from '../src/targets.js';
import { tempDir } from './helpers.js';

test('a server is user@host or an ssh alias, with an optional path', () => {
  assert.deepEqual(parseTarget('me@1.2.3.4'), { host: 'me@1.2.3.4', path: null });
  assert.deepEqual(parseTarget('box'), { host: 'box', path: null });
  assert.deepEqual(parseTarget('me@box:/srv/app'), { host: 'me@box', path: '/srv/app' });
  assert.deepEqual(parseTarget('me@box:code/app'), { host: 'me@box', path: 'code/app' });
  for (const bad of ['', 'me@', '@box', 'a b', 'me@box@x', '/srv/app']) assert.equal(parseTarget(bad), null, bad);
  assert.ok(isSessionId('0f8fad5b-d9cb-469f-a165-70867728950e'));
  assert.ok(!isSessionId('me@box'));
});

test('the folder on the server: absolute as given, otherwise from the server home', () => {
  const project = path.join('work', 'shop');
  assert.equal(serverDir({ host: 'h', path: '/srv/x/../app' }, '/home/me', project), '/srv/app');
  assert.equal(serverDir({ host: 'h', path: 'code/app' }, '/home/me', project), '/home/me/code/app');
  assert.equal(serverDir({ host: 'h', path: null }, '/home/me', project), '/home/me/shop', 'named like the project');
});

test('each project remembers where it went', () => {
  const store = targetStore(path.join(tempDir('hopd-targets-'), 'hopd', 'targets.json'));
  assert.equal(store.get('/a'), null);
  store.set('/a', { host: 'me@box', dir: '/home/me/a', key: null, port: 8788 });
  store.set('/b', { host: 'me@other', dir: '/srv/b', key: '/k', port: 8787 });
  assert.deepEqual(store.get('/a'), { host: 'me@box', dir: '/home/me/a', key: null, port: 8788 });
  assert.equal(store.get('/b').host, 'me@other');
});
