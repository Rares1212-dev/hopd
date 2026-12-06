// "See the app": the web servers Claude starts on the server, opened on the phone.
// Each preview gets its own quick tunnel in front of a small gate. The gate lets in only a browser
// that came through the link the paired phone was given, and passes everything else to the app
// at the root of its own address, so the app's absolute paths keep working.
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Resolver } from 'node:dns/promises';

const COOKIE = 'hopd_preview';
const IDLE = 2 * 60 * 60 * 1000;
const ENTRY_TTL = 15 * 60 * 1000;
const DENIED = 'This preview opens only from Hopd on your phone.';

// `ss -ltnpH` lines to { port, host, pids }. Only the user's own processes show their pids.
export function listening(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== 'LISTEN') continue;
    const local = cols[3] ?? '';
    const at = local.lastIndexOf(':');
    const port = Number(local.slice(at + 1));
    const address = local.slice(0, at).replace(/%.*$/, '');
    const pids = [...line.matchAll(/pid=(\d+)/g)].map(m => Number(m[1]));
    if (!port || !pids.length) continue;
    out.push({ port, host: /^\[?::/.test(address) && address !== '[::]' ? '::1' : '127.0.0.1', pids });
  }
  return out;
}

// A new tunnel's name takes a few seconds to appear in DNS. Anyone who looks it up before that is
// told it does not exist and keeps that answer for a while (the phone shows "DNS_PROBE_FINISHED_NXDOMAIN"),
// so the link is handed over only once public resolvers know the name. They are asked directly,
// so this machine's own cache never learns the early "no".
const PUBLIC_DNS = new Resolver({ timeout: 3000, tries: 1 });
PUBLIC_DNS.setServers(['1.1.1.1', '8.8.8.8']);
export async function published(host, lookup = name => PUBLIC_DNS.resolve4(name), tries = 30, pause = 1000) {
  for (let i = 0; i < tries; i++) {
    const found = await lookup(host).catch(() => []);
    if (found.length) return;
    await new Promise(r => setTimeout(r, pause));
  }
  throw new Error('the preview tunnel started but its address never showed up in DNS');
}

const cookieValue =(req, name) => (req.headers.cookie ?? '').split(';').map(p => p.trim().split('=')).find(([k]) => k === name)?.slice(1).join('=') ?? '';
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// The gate: one-time entry links, then a cookie; requests go to the app with the Host it expects
// (dev servers such as Vite refuse other hosts) and without hopd's own cookie.
export function gate({ host, port, secret, onUse = () => {} }) {
  const entries = new Map();
  const allowed = req => same(cookieValue(req, COOKIE), secret);
  const headersFor = req => {
    const headers = { ...req.headers, host: `localhost:${port}` };
    const rest = (req.headers.cookie ?? '').split(';').map(p => p.trim()).filter(p => p && !p.startsWith(`${COOKIE}=`));
    if (rest.length) headers.cookie = rest.join('; '); else delete headers.cookie;
    return headers;
  };
  const server = http.createServer((req, res) => {
    onUse();
    const entry = /^\/__hopd\/([0-9a-f]{32})$/.exec(req.url ?? '')?.[1];
    const expires = entry && entries.get(entry);
    if (expires && entries.delete(entry) && Date.now() < expires) {
      res.writeHead(303, { Location: '/', 'Set-Cookie': `${COOKIE}=${secret}; Path=/; HttpOnly; Secure; SameSite=Lax`, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (!allowed(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(DENIED);
    }
    const upstream = http.request({ host, port, method: req.method, path: req.url, headers: headersFor(req) }, answer => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`The app on port ${port} is not answering. Is it still running?`);
    });
    req.pipe(upstream);
  });
  // Live reload and other WebSockets: pass the upgrade through as raw bytes.
  server.on('upgrade', (req, socket, head) => {
    onUse();
    socket.on('error', () => socket.destroy());
    if (!allowed(req)) return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    const app = net.connect(port, host, () => {
      const headers = headersFor(req);
      const lines = Object.entries(headers).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map(x => `${k}: ${x}`));
      app.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (head.length) app.write(head);
      app.pipe(socket).pipe(app);
    });
    app.on('error', () => { app.destroy(); socket.destroy(); });
    socket.on('close', () => app.destroy());
  });
  // A fresh link for the phone; each one lets a browser in once, within 15 minutes.
  server.entry = () => {
    const token = randomBytes(16).toString('hex');
    for (const [old, until] of entries) if (until < Date.now()) entries.delete(old);
    entries.set(token, Date.now() + ENTRY_TTL);
    return token;
  };
  return server;
}

/**
 * processes: () => pids started under Claude. self: () => Claude's own pid (it listens on a port of its
 * own, which is not an app). cloudflared: its path, or null.
 */
export function previews({ project, processes, self = () => null, cloudflared, lookup = undefined, ss = () => spawnSync('ss', ['-ltnpH'], { encoding: 'utf8' }).stdout ?? '' }) {
  let active = null;
  const root = fs.realpathSync(project);
  const inProject = pid => {
    try {
      const rel = path.relative(root, fs.readlinkSync(`/proc/${pid}/cwd`));
      return !rel.startsWith('..') && !path.isAbsolute(rel);
    } catch { return false; }
  };

  // Servers Claude started, or that run from the project folder (a server started with `&` outlives
  // the shell that started it and is no longer under Claude).
  function ports() {
    const mine = new Set(processes());
    const claude = self();
    const found = new Map();
    for (const s of listening(ss())) {
      if (s.pids.some(p => p !== claude && (mine.has(p) || inProject(p))) && !found.has(s.port)) found.set(s.port, s);
    }
    return [...found.values()].sort((a, b) => a.port - b.port);
  }

  function stop() {
    if (!active) return;
    clearInterval(active.idle);
    active.tunnel.kill();
    active.server.close();
    active.server.closeAllConnections?.();
    active = null;
  }

  async function open(port) {
    const target = ports().find(s => s.port === Number(port));
    if (!target) throw new Error(`nothing that Claude started is listening on port ${port}`);
    if (!cloudflared) throw new Error('previews need cloudflared on the server');
    if (active?.port === target.port && active.tunnel.exitCode === null) return { port: target.port, url: `${active.url}/__hopd/${active.server.entry()}` };
    stop();
    const secret = randomBytes(32).toString('hex');
    let used = Date.now();
    const server = gate({ host: target.host, port: target.port, secret, onUse: () => { used = Date.now(); } });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const tunnel = spawn(cloudflared, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${server.address().port}`], { stdio: ['ignore', 'ignore', 'pipe'] });
    // Wait for the address and for the tunnel to be connected.
    const url = await new Promise((resolve, reject) => {
      let log = '';
      const timer = setTimeout(() => reject(new Error('the preview tunnel did not start in 40 seconds')), 40_000);
      tunnel.stderr.on('data', chunk => {
        log += chunk;
        const found = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(log);
        if (found && /Registered tunnel connection/.test(log)) { clearTimeout(timer); resolve(found[0]); }
      });
      tunnel.on('exit', () => { clearTimeout(timer); reject(new Error('the preview tunnel stopped')); });
    }).then(async found => {
      await published(new URL(found).hostname, lookup);
      return found;
    }).catch(e => { tunnel.kill(); server.close(); throw e; });
    const idle = setInterval(() => { if (Date.now() - used > IDLE) stop(); }, 60_000);
    idle.unref();
    active = { port: target.port, server, tunnel, idle, url };
    return { port: target.port, url: `${url}/__hopd/${server.entry()}` };
  }

  return { ports: () => ports().map(s => s.port), open, stop, active: () => active?.port ?? null };
}
