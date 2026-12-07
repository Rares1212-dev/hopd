import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { listening, gate, previews } from '../src/preview.js';
import { tempDir } from './helpers.js';

const SS = [
  'LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=4100,fd=20))',
  'LISTEN 0 511 [::1]:3000 [::]:* users:(("node",pid=4200,fd=21))',
  'LISTEN 0 4096 0.0.0.0:22 0.0.0.0:*',
  'LISTEN 0 511 127.0.0.1:8787 0.0.0.0:* users:(("node",pid=900,fd=3))',
].join('\n');

test('reads the listening ports and who owns them', () => {
  assert.deepEqual(listening(SS), [
    { port: 5173, host: '127.0.0.1', pids: [4100] },
    { port: 3000, host: '::1', pids: [4200] },
    { port: 8787, host: '127.0.0.1', pids: [900] },
  ]);
});

test('only servers Claude started are offered', async () => {
  const withClaude = SS + '\nLISTEN 0 512 127.0.0.1:33361 0.0.0.0:* users:(("claude",pid=10,fd=23))';
  const p = previews({ project: tempDir('hopd-prev-'), processes: () => [4100], self: () => 10, cloudflared: null, ss: () => withClaude });
  assert.deepEqual(p.ports(), [5173], "Claude's own port is not an app");
  await assert.rejects(p.open(8787), /nothing that Claude started/);
  await assert.rejects(p.open(5173), /cloudflared/);
});

const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));

test('the gate lets in the phone once, then passes requests to the app', async () => {
  const seen = [];
  const app = http.createServer((req, res) => { seen.push({ url: req.url, host: req.headers.host, cookie: req.headers.cookie }); res.end('app says hi'); });
  const appPort = await listen(app);
  const secret = 'b'.repeat(64);
  const door = gate({ host: '127.0.0.1', port: appPort, secret });
  const base = `http://127.0.0.1:${await listen(door)}`;
  try {
    assert.equal((await fetch(`${base}/`)).status, 403);
    assert.equal((await fetch(`${base}/__hopd/${'a'.repeat(32)}`, { redirect: 'manual' })).status, 403, 'a made-up link');
    const entry = door.entry();
    const first = await fetch(`${base}/__hopd/${entry}`, { redirect: 'manual' });
    assert.equal(first.status, 303);
    const cookie = first.headers.get('set-cookie').split(';')[0];
    assert.equal(cookie, `hopd_preview=${secret}`);
    assert.equal((await fetch(`${base}/__hopd/${entry}`, { redirect: 'manual' })).status, 403, 'each link works once');
    const page = await fetch(`${base}/assets/app.js?v=1`, { headers: { cookie: `${cookie}; theme=dark` } });
    assert.equal(await page.text(), 'app says hi');
    assert.deepEqual(seen, [{ url: '/assets/app.js?v=1', host: `localhost:${appPort}`, cookie: 'theme=dark' }]);
    assert.equal((await fetch(`${base}/`, { headers: { cookie: `hopd_preview=${'c'.repeat(64)}` } })).status, 403);
  } finally { door.close(); app.close(); }
});

test('live reload sockets go through the gate too', async () => {
  const app = net.createServer(socket => socket.on('error', () => {}).once('data', d => socket.end(`HTTP/1.1 101 Switching Protocols\r\n\r\necho:${/^Host: (.+)$/mi.exec(d.toString())[1].trim()}`)));
  const appPort = await listen(app);
  const door = gate({ host: '127.0.0.1', port: appPort, secret: 'd'.repeat(64) });
  const port = await listen(door);
  const upgrade = cookie => new Promise(resolve => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`GET /hmr HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${cookie}\r\n`));
    let got = '';
    s.on('error', () => {});
    s.on('data', d => { got += d; });
    s.on('close', () => resolve(got));
  });
  try {
    assert.match(await upgrade(''), /403/);
    const answer = await upgrade(`Cookie: hopd_preview=${'d'.repeat(64)}\r\n`);
    assert.match(answer, /^HTTP\/1\.1 101/);
    assert.ok(answer.endsWith(`echo:localhost:${appPort}`), 'the app saw its own host name');
  } finally { door.close(); app.close(); }
});

test('the link waits until the tunnel name is in DNS', async () => {
  const { published } = await import('../src/preview.js');
  let asked = 0;
  await published('x.trycloudflare.com', async () => (++asked < 3 ? [] : ['104.16.0.1']), 10, 1, 0);
  assert.equal(asked, 3);
  await assert.rejects(published('x.trycloudflare.com', async () => { throw new Error('ENOTFOUND'); }, 3, 1), /never showed up/);
});
