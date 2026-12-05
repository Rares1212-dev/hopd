// The phone's way in: a small HTTP API bound to localhost and reached through a tunnel.
// Only paired phones get in; see devices.js.
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseMessages, signInPrompt, lastPlan } from './transcript.js';
import { deviceLabel } from './devices.js';
import { KEYS, modeOf, planPrompt } from './claude.js';

const MAX_BODY = 16_000;
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// The page talks only to this server and can't be framed or load anything from elsewhere.
const PAGE_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

// Served to anyone: they hold nothing private, and browsers fetch them without the pairing cookie.
const MANIFEST = JSON.stringify({
  name: 'Hopd', short_name: 'Hopd', start_url: '/', display: 'standalone', background_color: '#0d1117', theme_color: '#0d1117',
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

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    // Oversized bodies are drained, not cut off, so the client still gets its 400.
    req.on('data', c => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return reject(new BadRequest('too large'));
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { reject(new BadRequest('bad JSON')); }
    });
    req.on('error', reject);
  });
}

/**
 * claude: the session from claude.js. transcript: () => the transcript text or null.
 * approvals: { pending(), decide(id, decision) }. devices: from devices.js. activity: from activity.js.
 * page: the phone page's HTML. files: { path: { type, body } } served without pairing (service worker,
 * icons). push: from push.js, for notifications.
 */
export function createBridge({ devices, activity, claude, transcript, approvals, page, files = {}, push = null }) {
  const state = () => {
    const screen = claude.screen();
    const text = transcript();
    const plan = planPrompt(screen);
    return {
      plan: plan && { ...plan, text: (text && lastPlan(text)) ?? '' },
      running: claude.running(),
      busy: /esc to interrupt/i.test(screen),
      mode: modeOf(screen),
      killed: claude.killed(),
      pending: approvals.pending(),
      signIn: signInPrompt(screen),
      messages: text ? parseMessages(text) : [],
    };
  };

  const routes = {
    'GET /': () => ({ type: 'text/html; charset=utf-8', body: page, headers: PAGE_HEADERS }),
    'GET /api/state': () => state(),
    'GET /api/terminal': () => ({ text: claude.view() }),
    'POST /api/send': async body => {
      const text = String(body.text ?? '').slice(0, 8000);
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
      if (!push?.subscribe(body.subscription, body.origin)) throw new BadRequest('bad subscription');
      activity.add('notifications on');
    },
    'POST /api/decide': body => {
      const id = String(body.id ?? '');
      if (body.answers !== undefined) {
        if (!approvals.answer(id, body.answers)) throw new BadRequest('no such question');
        return;
      }
      const decision = String(body.decision ?? '');
      if (!approvals.decide(id, decision)) throw new BadRequest('no such request');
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
      // A phone that is already paired just goes in, and leaves the code for another phone.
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
    if (!devices.check(cookie(req, COOKIE))) {
      return url === '/' ? send(403, NOT_PAIRED, 'text/plain; charset=utf-8') : send(404, 'not found', 'text/plain');
    }
    const handler = routes[`${req.method} ${url}`];
    if (!handler) return send(404, 'not found', 'text/plain');
    try {
      const result = await handler(req.method === 'POST' ? await readJson(req) : {});
      if (result?.type) return send(200, result.body, result.type, result.headers);
      send(200, result ?? { ok: true });
    } catch (e) {
      send(e instanceof BadRequest ? 400 : 500, { error: e.message });
    }
  });
}
