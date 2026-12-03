// Content manifests and the plan of what has to travel.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const CHUNK = Buffer.allocUnsafe(1 << 20);

// Same digest as sha256sum on the server, which also follows symlinks.
export function hashFile(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return ''; }
  try {
    const hash = createHash('sha256');
    for (let n; (n = fs.readSync(fd, CHUNK)) > 0;) hash.update(CHUNK.subarray(0, n));
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

export const manifestOf = (root, files) => new Map(files.map(f => [f, hashFile(path.join(root, f))]));

export const only = (manifest, keep) => new Map([...manifest].filter(([f]) => keep(f)));

export function parseSurvey(output) {
  const [home, seen = '', ...rest] = output.split('\n');
  const trees = [];
  for (const line of rest) {
    if (line.startsWith('@@ ')) trees.push(new Map());
    else {
      const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
      if (m && trees.length) trees[trees.length - 1].set(m[2], m[1]);
    }
  }
  return { home, seen: seen.split(' ').filter(Boolean), trees };
}

// What to send so `target` matches `source`; `mirror` also removes what `source` no longer has.
export function plan(source, target, { mirror }) {
  const send = [...source].filter(([f, h]) => target.get(f) !== h).map(([f]) => f);
  const remove = mirror ? [...target.keys()].filter(f => !source.has(f)) : [];
  return { send, remove };
}
