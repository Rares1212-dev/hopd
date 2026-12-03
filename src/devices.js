// Phones allowed to use the bridge. The link from `hopd move` carries a one-time code; opening it
// gives that phone its own key (kept in a cookie) and spends the code, so a leaked link is useless.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const CODE_LIFETIME = 15 * 60_000;
const SEEN_EVERY = 60_000;

const hash = secret => createHash('sha256').update(String(secret)).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function devices(home, now = Date.now) {
  const file = path.join(home, 'devices.json');
  const load = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { codes: [], devices: [] }; }
  };
  const save = data => {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  const find = (data, key) => data.devices.find(d => same(d.key, hash(key)));

  return {
    // Only the newest code works.
    newCode() {
      const data = load();
      const code = randomBytes(18).toString('base64url');
      data.codes = [{ hash: hash(code), expires: now() + CODE_LIFETIME }];
      save(data);
      return code;
    },

    pair(code, label = 'phone') {
      const data = load();
      const i = data.codes.findIndex(c => c.expires > now() && same(c.hash, hash(code)));
      if (i === -1) return null;
      data.codes.splice(i, 1);
      const key = randomBytes(24).toString('base64url');
      const id = randomBytes(3).toString('hex');
      data.devices.push({ id, label: String(label).slice(0, 80), key: hash(key), paired: now(), seen: now() });
      save(data);
      return key;
    },

    check(key) {
      if (!key) return false;
      const data = load();
      const device = find(data, key);
      if (!device) return false;
      if (now() - device.seen > SEEN_EVERY) {
        device.seen = now();
        save(data);
      }
      return true;
    },

    list: () => load().devices.map(({ id, label, paired, seen }) => ({ id, label, paired, seen })),

    revoke(id) {
      const data = load();
      const keep = id === 'all' ? [] : data.devices.filter(d => d.id !== id);
      if (keep.length === data.devices.length) return false;
      data.devices = keep;
      save(data);
      return true;
    },
  };
}

// A short name for the list, e.g. "Android" or "iPhone", from the browser's user agent.
export function deviceLabel(userAgent = '') {
  const known = ['iPhone', 'iPad', 'Android', 'Windows', 'Macintosh', 'Linux'].find(name => userAgent.includes(name));
  return known === 'Macintosh' ? 'Mac' : known ?? 'browser';
}
