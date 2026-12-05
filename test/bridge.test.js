import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createBridge } from '../src/bridge.js';
import { modeOf, planPrompt } from '../src/claude.js';
import { approvals } from '../src/approvals.js';
import { devices } from '../src/devices.js';
import { activityLog } from '../src/activity.js';
import { tempDir } from './helpers.js';

const sent = [];
const pressed = [];
const home = tempDir('hopd-bridge-');
const store = devices(home);
const activity = activityLog(home);
const fakeClaude = {
  running: () => true,
  killed: () => false,
  screen: () => 'working... (esc to interrupt)',
  view: () => '\x1b[1mworking\x1b[0m',
  resize: (cols, rows) => { pressed.push(`size:${cols}x${rows}`); },
  send: async text => { sent.push(text); },
  press: keys => { pressed.push(...keys); },
  type: text => { pressed.push(`text:${text}`); },
  start: async () => {},
  stop: () => {},
};
const server = createBridge({
  devices: store,
  activity,
  claude: fakeClaude,
  transcript: () => JSON.stringify({ type: 'user', message: { content: 'hi' } }),
  approvals: approvals(home),
  page: '<h1>phone</h1>',
  files: { '/icon.png': { type: 'image/png', body: Buffer.from([0x89, 0x50, 0x4e, 0x47]) } },
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

// Pairs like a phone opening the link: the cookie from the redirect is what gets it in afterwards.
async function pair(code = store.newCode()) {
  const res = await fetch(`${base}/pair/${code}`, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14)' } });
  return { res, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const phone = await pair();
const get = (p, cookie = phone.cookie) => fetch(base + p, { headers: { cookie } });
const post = (p, body, cookie = phone.cookie) => fetch(base + p, { method: 'POST', body: JSON.stringify(body), headers: { cookie } });

test('pairing sets a private cookie and goes to the page', () => {
  assert.equal(phone.res.status, 303);
  assert.equal(phone.res.headers.get('location'), '/');
  const flags = phone.res.headers.get('set-cookie');
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(flags.includes(flag), flag);
  assert.deepEqual(store.list().map(d => d.label), ['Android']);
});

test('a phone that is already paired goes straight in, even with a spent link', async () => {
  const code = store.newCode();
  await pair(code);
  const again = await fetch(`${base}/pair/${code}`, { redirect: 'manual', headers: { cookie: phone.cookie } });
  assert.equal(again.status, 303);
  assert.equal(again.headers.get('location'), '/');
  assert.equal(again.headers.get('set-cookie'), null, 'keeps its key');
  const fresh = store.newCode();
  assert.equal((await fetch(`${base}/pair/${fresh}`, { redirect: 'manual', headers: { cookie: phone.cookie } })).status, 303);
  assert.equal((await pair(fresh)).res.status, 303, 'the code is still there for another phone');
});

test('a spent or made-up code is refused', async () => {
  const code = store.newCode();
  assert.equal((await pair(code)).res.status, 303);
  const again = await pair(code);
  assert.equal(again.res.status, 403);
  assert.equal(again.cookie, undefined);
  assert.equal((await pair('made-up')).res.status, 403);
  assert.equal((await pair('../../etc')).res.status, 404);
});

test('without a paired phone nothing works', async () => {
  for (const cookie of ['', 'hopd=guess', `${phone.cookie}x`]) {
    assert.equal((await get('/', cookie)).status, 403);
    assert.equal((await get('/api/state', cookie)).status, 404);
    assert.equal((await post('/api/send', { text: 'x' }, cookie)).status, 404);
  }
  assert.deepEqual(sent, []);
});

test('serves the page and the state', async () => {
  const page = await get('/');
  assert.equal(await page.text(), '<h1>phone</h1>');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const state = await (await get('/api/state')).json();
  assert.equal(state.busy, true);
  assert.equal(state.mode, 'normal');
  assert.deepEqual(state.messages, [{ role: 'user', text: 'hi', n: 0 }]);
});

test('reads the permission mode off the screen', () => {
  assert.equal(modeOf('❯ \n  ⏵⏵ auto mode on (shift+tab to cycle)'), 'auto');
  assert.equal(modeOf('  ⏸ plan mode on (shift+tab to cycle)'), 'plan');
  assert.equal(modeOf('  ⏵⏵ accept edits on (shift+tab to cycle)'), 'accept');
  assert.equal(modeOf('  ⏸ manual mode on · ? for shortcuts'), 'normal');
  assert.equal(modeOf('  ? for shortcuts'), 'normal');
});

test('presses only safe keys in the terminal', async () => {
  assert.equal((await post('/api/keys', { keys: ['Down', 'Enter'] })).status, 200);
  for (const keys of [['C-c'], ['C-d'], ['Enter', 'q'], [], 'Enter', Array(21).fill('Up')]) {
    assert.equal((await post('/api/keys', { keys })).status, 400, JSON.stringify(keys));
  }
  assert.deepEqual(pressed, ['Down', 'Enter']);
  assert.equal((await post('/api/type', { text: 'my answer' })).status, 200);
  assert.equal((await post('/api/type', { text: '' })).status, 400);
  assert.equal(pressed.at(-1), 'text:my answer');
  assert.equal((await post('/api/type', { text: 'and send', enter: true })).status, 200);
  assert.deepEqual(pressed.slice(-2), ['text:and send', 'Enter']);
});

test('the phone sets the terminal size and gets the screen in colour', async () => {
  assert.equal((await post('/api/resize', { cols: 48, rows: 30 })).status, 200);
  assert.equal(pressed.at(-1), 'size:48x30');
  assert.equal((await post('/api/resize', { cols: 'wide' })).status, 400);
  assert.equal((await (await get('/api/terminal')).json()).text, '\x1b[1mworking\x1b[0m');
});

test('sends a message', async () => {
  assert.equal((await post('/api/send', { text: 'build it' })).status, 200);
  assert.deepEqual(sent, ['build it']);
});

test('rejects oversized and broken bodies', async () => {
  assert.equal((await post('/api/send', { text: 'x'.repeat(20_000) })).status, 400);
  const broken = await fetch(`${base}/api/send`, { method: 'POST', body: '{nope', headers: { cookie: phone.cookie } });
  assert.equal(broken.status, 400);
});

test('decisions only for requests that are waiting', async () => {
  fs.mkdirSync(path.join(home, 'pending'), { recursive: true });
  fs.writeFileSync(path.join(home, 'pending', '0123456789ab.json'), JSON.stringify({ id: '0123456789ab', tool: 'Bash', ts: 1 }));
  const state = await (await get('/api/state')).json();
  assert.equal(state.pending[0].tool, 'Bash');

  assert.equal((await post('/api/decide', { id: 'ffffffffffff', decision: 'allow' })).status, 400);
  assert.equal((await post('/api/decide', { id: '../../etc/x', decision: 'allow' })).status, 400);
  assert.equal((await post('/api/decide', { id: '0123456789ab', decision: 'maybe' })).status, 400);
  assert.equal((await post('/api/decide', { id: '0123456789ab', decision: 'allow' })).status, 200);
  assert.equal(fs.readFileSync(path.join(home, 'decided', '0123456789ab'), 'utf8'), 'allow');
});

test('answers only to the questions Claude asked', async () => {
  const id = 'abcdef012345';
  const questions = [{ question: 'Which color?', options: [{ label: 'Red' }, { label: 'Blue' }] }];
  fs.writeFileSync(path.join(home, 'pending', `${id}.json`), JSON.stringify({ id, tool: 'AskUserQuestion', input: { questions }, ts: 2 }));
  for (const answers of [{}, { 'Another question?': 'x' }, { 'Which color?': '' }, { 'Which color?': 5 }, ['Blue'], 'Blue', null]) {
    assert.equal((await post('/api/decide', { id, answers })).status, 400, JSON.stringify(answers));
  }
  assert.equal((await post('/api/decide', { id: '0123456789ab', answers: { 'Which color?': 'Blue' } })).status, 400, 'not a question');
  assert.equal((await post('/api/decide', { id, answers: { 'Which color?': 'Blue' } })).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'decided', id), 'utf8')), { answers: { 'Which color?': 'Blue' } });
});

test('everything done from a phone is in the activity log', () => {
  const events = activity.recent().map(e => e.event);
  for (const e of ['paired', 'pair refused', 'message', 'answer']) assert.ok(events.includes(e), e);
  assert.equal(activity.recent().find(e => e.event === 'message').text, 'build it');
});

test('a revoked phone is locked out at once', async () => {
  const other = await pair();
  assert.equal((await get('/api/state', other.cookie)).status, 200);
  const id = store.list().at(-1).id;
  assert.ok(store.revoke(id));
  assert.equal((await get('/api/state', other.cookie)).status, 404);
  assert.equal((await get('/api/state')).status, 200, 'the other phone keeps working');
});

test('reads the plan approval screen', () => {
  const screen = [
    '   Ready to code?',
    "   Here is Claude's plan:",
    '   Plan: create hello.txt',
    '   1. Write hello.txt containing hi.',
    '   Would you like to proceed?',
    '   ❯ 1. Yes, and use auto mode',
    '     2. Yes, manually approve edits',
    '     3. Tell Claude what to change',
    '        shift+tab to approve with this feedback',
  ].join('\n');
  assert.deepEqual(planPrompt(screen).options, [
    { key: '1', label: 'Yes, and use auto mode', feedback: false },
    { key: '2', label: 'Yes, manually approve edits', feedback: false },
    { key: '3', label: 'Tell Claude what to change', feedback: true },
  ]);
  assert.equal(planPrompt('❯ \n  ? for shortcuts'), null);
  assert.equal(planPrompt('Would you like to proceed?\n 1. Yes'), null, 'only the plan screen');
});

test('the state has no plan when none is waiting', async () => {
  assert.equal((await (await get('/api/state')).json()).plan, null);
});

test('the manifest and icons are public; push needs a pairing and a real subscription', async () => {
  const manifest = await fetch(`${base}/manifest.json`);
  assert.equal(manifest.status, 200);
  assert.equal((await manifest.json()).display, 'standalone');
  const icon = await fetch(`${base}/icon.png`);
  assert.equal(icon.headers.get('content-type'), 'image/png');
  assert.deepEqual([...new Uint8Array(await icon.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal((await fetch(`${base}/sw.js`)).status, 404, 'only the files it was given');
  assert.equal((await fetch(`${base}/api/push`)).status, 404);
  assert.equal((await get('/api/push')).status, 400, 'this bridge has no push store');
  assert.equal((await post('/api/push', { subscription: { endpoint: 'https://evil.example' } })).status, 400);
});
