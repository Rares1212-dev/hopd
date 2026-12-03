import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createBridge } from '../src/bridge.js';
import { approvals } from '../src/approvals.js';
import { tempDir } from './helpers.js';

const TOKEN = 'a'.repeat(32);
const sent = [];
const home = tempDir('hopd-bridge-');
const fakeClaude = {
  running: () => true,
  killed: () => false,
  screen: () => 'working... (esc to interrupt)',
  send: async text => { sent.push(text); },
  start: async () => {},
  stop: () => {},
};
const server = createBridge({
  token: TOKEN,
  claude: fakeClaude,
  transcript: () => JSON.stringify({ type: 'user', message: { content: 'hi' } }),
  approvals: approvals(home),
  page: '<h1>phone</h1>',
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const post = (p, body) => fetch(base + p, { method: 'POST', body: JSON.stringify(body) });

test('without the token everything is a 404', async () => {
  for (const p of ['/', '/api/state', `/${'b'.repeat(32)}/api/state`, `/${TOKEN.slice(1)}/api/state`]) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
  assert.equal((await post('/api/send', { text: 'x' })).status, 404);
  assert.deepEqual(sent, []);
});

test('serves the page and the state', async () => {
  const page = await fetch(`${base}/${TOKEN}/`);
  assert.equal(await page.text(), '<h1>phone</h1>');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const state = await (await fetch(`${base}/${TOKEN}/api/state`)).json();
  assert.equal(state.busy, true);
  assert.deepEqual(state.messages, [{ role: 'user', text: 'hi', n: 0 }]);
});

test('sends a message', async () => {
  assert.equal((await post(`/${TOKEN}/api/send`, { text: 'build it' })).status, 200);
  assert.deepEqual(sent, ['build it']);
});

test('rejects oversized and broken bodies', async () => {
  assert.equal((await post(`/${TOKEN}/api/send`, { text: 'x'.repeat(20_000) })).status, 400);
  const broken = await fetch(`${base}/${TOKEN}/api/send`, { method: 'POST', body: '{nope' });
  assert.equal(broken.status, 400);
});

test('decisions only for requests that are waiting', async () => {
  fs.mkdirSync(path.join(home, 'pending'), { recursive: true });
  fs.writeFileSync(path.join(home, 'pending', '0123456789ab.json'), JSON.stringify({ id: '0123456789ab', tool: 'Bash', ts: 1 }));
  const state = await (await fetch(`${base}/${TOKEN}/api/state`)).json();
  assert.equal(state.pending[0].tool, 'Bash');

  assert.equal((await post(`/${TOKEN}/api/decide`, { id: 'ffffffffffff', decision: 'allow' })).status, 400);
  assert.equal((await post(`/${TOKEN}/api/decide`, { id: '../../etc/x', decision: 'allow' })).status, 400);
  assert.equal((await post(`/${TOKEN}/api/decide`, { id: '0123456789ab', decision: 'maybe' })).status, 400);
  assert.equal((await post(`/${TOKEN}/api/decide`, { id: '0123456789ab', decision: 'allow' })).status, 200);
  assert.equal(fs.readFileSync(path.join(home, 'decided', '0123456789ab'), 'utf8'), 'allow');
});
