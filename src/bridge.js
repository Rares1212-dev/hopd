// The phone's way in: a small HTTP API under a secret path, bound to localhost and reached through a tunnel.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { parseMessages, signInPrompt } from './transcript.js';

const MAX_BODY = 16_000;
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// The page talks only to this server and can't be framed or load anything from elsewhere.
const PAGE_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

class BadRequest extends Error {}

const sameToken = (a, b) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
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
 * approvals: { pending(), decide(id, decision) }. page: the phone page's HTML.
 */
export function createBridge({ token, claude, transcript, approvals, page }) {
  const state = () => {
    const screen = claude.screen();
    const text = transcript();
    return {
      running: claude.running(),
      busy: /esc to interrupt/i.test(screen),
      killed: claude.killed(),
      pending: approvals.pending(),
      signIn: signInPrompt(screen),
      messages: text ? parseMessages(text) : [],
    };
  };

  const routes = {
    'GET /': () => ({ type: 'text/html; charset=utf-8', body: page, headers: PAGE_HEADERS }),
    'GET /api/state': () => state(),
    'GET /api/terminal': () => ({ text: claude.screen() }),
    'POST /api/send': async body => { await claude.send(String(body.text ?? '').slice(0, 8000)); },
    'POST /api/start': () => claude.start(),
    'POST /api/kill': () => claude.stop(),
    'POST /api/decide': body => {
      if (!approvals.decide(String(body.id ?? ''), String(body.decision ?? ''))) throw new BadRequest('no such request');
    },
  };

  return http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json', extra = {}) => {
      res.writeHead(code, { ...HEADERS, ...extra, 'Content-Type': type });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    const [secret = '', ...rest] = (req.url ?? '').split('?')[0].replace(/^\/+/, '').split('/');
    const handler = sameToken(secret, token) && routes[`${req.method} /${rest.join('/')}`];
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
