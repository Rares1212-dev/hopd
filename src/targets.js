// Where each project goes: "hopd move you@server" once, then "hopd move" alone.
import fs from 'node:fs';
import path from 'node:path';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isSessionId = text => UUID.test(String(text));

// "user@host", "host" (an ssh alias), with an optional ":path". null when it isn't one.
export function parseTarget(text) {
  const found = /^((?:[^@\s:/]+@)?[^@\s:/]+)(?::(\S*))?$/.exec(String(text ?? '').trim());
  return found ? { host: found[1], path: found[2] || null } : null;
}

// A path that isn't absolute is taken from the server's home; none means a folder named like the project.
export function serverDir(target, home, project) {
  if (target.path?.startsWith('/')) return path.posix.normalize(target.path);
  return path.posix.join(home, target.path || path.basename(project));
}

export function targetStore(file) {
  const all = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
  };
  return {
    get: project => all()[project] ?? null,
    set(project, target) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...all(), [project]: target }, null, 1));
    },
  };
}
