// The phone's API, on localhost behind the tunnel. Only paired phones get in.
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseMessages, signInPrompt, lastPlan } from './transcript.js';
import { deviceLabel } from './devices.js';
import { KEYS, isBusy, menuPrompt, modeOf, planPrompt } from './claude.js';
import { leavesSession } from './workspace.js';

const MAX_BODY = 16_000;
const MAX_IMAGE = 10 * 1024 * 1024;
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const PAGE_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

// Browsers fetch these without the cookie.
const MANIFEST = JSON.stringify({
  name: 'Hopd', short_name: 'Hopd', start_url: '/', display: 'standalone', background_color: '#1A1A19', theme_color: '#1A1A19',
  icons: [{ src: 'icon.png', sizes: '192x192', type: 'image/png' }],
});

const COOKIE = 'hopd';
const NOT_PAIRED = 'This phone is not paired. Run "hopd phone" on your laptop and open the new link.';
const SPENT = 'This link was already used or has expired. Run "hopd phone" on your laptop for a new one.';

class BadRequest extends Error {}

const cookie = (req, name) => {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return '';
};

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    // Drained, not cut off, so the client still gets its 400.
    req.on('data', c => {
      size += c.length;
      if (size <= limit) chunks.push(c);
    });
    req.on('end', () => {
      if (size > limit) return reject(new BadRequest('too large'));
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function readJson(req) {
  const body = await readBody(req, MAX_BODY);
  try { return body.length ? JSON.parse(body) : {}; } catch { throw new BadRequest('bad JSON'); }
}

/**
 * claude: the session from claude.js. transcript: () => the transcript text or null.
 * approvals: { pending(), decide(id, decision) }. devices: from devices.js. activity: from activity.js.
 * name, host: the project's folder and the server, shown on the phone. since: when serving began. page: the phone page's HTML. files: { path: { type, body } } served without pairing (service worker,
 * icons). push: from push.js, for notifications. presence: { seen() }, told when the page is on screen. workspace: from workspace.js. previews: from preview.js.
 */
export function createBridge({ devices, activity, claude, transcript, approvals, page, name = '', host = '', since = Date.now(), files = {}, push = null, workspace = null, previews = null, presence = { seen() {} } }) {
  const need = (thing, what) => {
    if (!thing) throw new BadRequest(`${what} is not available here`);
    return thing;
  };
  const state = () => {
    const screen = claude.screen();
    const text = transcript();
    const plan = planPrompt(screen);
    return {
      project: name,
      host,
      since,
      plan: plan && { ...plan, text: (text && lastPlan(text)) ?? '' },
      menu: plan ? null : menuPrompt(screen),
      running: claude.running(),
      busy: isBusy(screen),
      mode: modeOf(screen),
      killed: claude.killed(),
      pending: approvals.pending(),
      trusted: approvals.trust?.rules().length ?? 0,
      signIn: signInPrompt(screen),
      messages: text ? parseMessages(text) : [],
    };
  };

  const routes = {
    'GET /': () => ({ type: 'text/html; charset=utf-8', body: page, headers: PAGE_HEADERS }),
    'GET /api/state': query => {
      if (query.looking) presence.seen();
      return state();
    },
    'GET /api/terminal': () => ({ text: claude.view() }),
    'POST /api/send': async body => {
      const text = String(body.text ?? '').slice(0, 8000);
      if (leavesSession(text)) throw new BadRequest('That command would leave this session, so the phone would lose it. Use it on the laptop after "hopd back".');
      activity.add('message', { text: text.slice(0, 500) });
      await claude.send(text);
    },
    'POST /api/keys': body => {
      const keys = Array.isArray(body.keys) ? body.keys.map(String) : [];
      if (!keys.length || keys.length > 20 || !keys.every(k => KEYS.has(k))) throw new BadRequest('unknown key');
      activity.add('keys', { keys });
      claude.press(keys);
    },
    'POST /api/type': async body => {
      const text = String(body.text ?? '');
      if (!text || text.length > 2000) throw new BadRequest('nothing to type');
      activity.add('typed', { text: text.slice(0, 500) });
      claude.type(text);
      if (body.enter) {
        // Straight after typed text the TUI can take Enter as part of a paste.
        await sleep(500);
        claude.press(['Enter']);
      }
    },
    'POST /api/resize': body => {
      const cols = Number(body.cols);
      const rows = Number(body.rows);
      if (!Number.isFinite(cols) || !Number.isFinite(rows)) throw new BadRequest('bad size');
      claude.resize(cols, rows);
    },
    'POST /api/start': () => {
      activity.add('start');
      return claude.start();
    },
    'POST /api/kill': () => {
      activity.add('stop');
      return claude.stop();
    },
    'GET /api/push': () => {
      if (!push) throw new BadRequest('notifications are not set up');
      return { key: push.publicKey() };
    },
    'POST /api/push': body => {
      if (body.off) {
        push?.unsubscribe(String(body.endpoint ?? ''));
        return activity.add('notifications off');
      }
      if (!push?.subscribe(body.subscription, body.origin)) throw new BadRequest('bad subscription');
      activity.add('notifications on');
    },
    'GET /api/trust': () => ({ rules: approvals.trust?.rules() ?? [] }),
    'POST /api/trust': () => {
      approvals.trust?.clear();
      activity.add('trust cleared');
    },
    'GET /api/commands': () => ({ commands: need(workspace, 'Commands').commands() }),
    'GET /api/files': query => ({ files: need(workspace, 'File search').files(String(query.q ?? '').slice(0, 200)) }),
    'GET /api/changes': () => need(workspace, 'Changes').changes(),
    'POST /api/upload': data => {
      const file = need(workspace, 'Photos').saveImage(data);
      if (!file) throw new BadRequest('send a JPEG, PNG, GIF or WebP picture');
      activity.add('photo', { file });
      return { path: file };
    },
    'POST /api/file': ({ data, name }) => {
      const file = need(workspace, 'Files').saveFile(data, name);
      if (!file) throw new BadRequest('send a PDF or a text file (code, notes, CSV, JSON…)');
      activity.add('file', { file });
      return { path: file };
    },
    'GET /api/image': query => {
      const image = need(workspace, 'Photos').image(String(query.name ?? ''));
      if (!image) throw new BadRequest('no such picture');
      return image;
    },
    'GET /api/ports': () => ({ ports: need(previews, 'Previews').ports(), active: previews.active() }),
    'POST /api/preview': async body => {
      const opened = await need(previews, 'Previews').open(Number(body.port)).catch(e => { throw new BadRequest(e.message); });
      activity.add('preview', { port: opened.port });
      return opened;
    },
    'POST /api/decide': body => {
      const id = String(body.id ?? '');
      if (body.answers !== undefined) {
        if (!approvals.answer(id, body.answers)) throw new BadRequest('no such question');
        return;
      }
      const decision = String(body.decision ?? '');
      if (!approvals.decide(id, decision)) throw new BadRequest(decision === 'always' ? 'this request cannot be trusted for always' : 'no such request');
      activity.add('answer', { id, decision });
    },
  };

  return http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json', extra = {}) => {
      res.writeHead(code, { ...HEADERS, ...extra, 'Content-Type': type });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    const url = (req.url ?? '').split('?')[0];
    if (req.method === 'GET' && url === '/manifest.json') return send(200, MANIFEST, 'application/manifest+json');
    const file = req.method === 'GET' && Object.hasOwn(files, url) && files[url];
    if (file) return send(200, file.body, file.type);
    const pairing = /^\/pair\/([\w-]{1,64})$/.exec(url);
    if (pairing && req.method === 'GET') {
      // Already paired: straight in, and the code stays free for another phone.
      if (devices.check(cookie(req, COOKIE))) {
        res.writeHead(303, { ...HEADERS, Location: '/' });
        return res.end();
      }
      const label = deviceLabel(req.headers['user-agent']);
      const key = devices.pair(pairing[1], label);
      if (!key) {
        activity.add('pair refused', { from: req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress });
        return send(403, SPENT, 'text/plain; charset=utf-8');
      }
      activity.add('paired', { label });
      res.writeHead(303, {
        ...HEADERS,
        Location: '/',
        'Set-Cookie': `${COOKIE}=${key}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`,
      });
      return res.end();
    }
    // A sibling *.trycloudflare.com page, such as a preview, would get the cookie attached.
    const from = req.headers['sec-fetch-site'];
    if (url.startsWith('/api/') && from && from !== 'same-origin') return send(403, 'not from the Hopd page', 'text/plain');
    if (!devices.check(cookie(req, COOKIE))) {
      return url === '/' ? send(403, NOT_PAIRED, 'text/plain; charset=utf-8') : send(404, 'not found', 'text/plain');
    }
    const handler = routes[`${req.method} ${url}`];
    if (!handler) return send(404, 'not found', 'text/plain');
    try {
      const input = req.method === 'GET' ? Object.fromEntries(new URL(req.url, 'http://phone').searchParams)
        : url === '/api/upload' ? await readBody(req, MAX_IMAGE)
        : url === '/api/file' ? { data: await readBody(req, MAX_IMAGE), name: new URL(req.url, 'http://phone').searchParams.get('name') ?? '' }
        : await readJson(req);
      const result = await handler(input);
      if (result?.type) return send(200, result.body, result.type, result.headers);
      send(200, result ?? { ok: true });
    } catch (e) {
      send(e instanceof BadRequest ? 400 : 500, { error: e.message });
    }
  });
}
