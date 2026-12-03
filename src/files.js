// File lists and copies keyed by project-relative paths with forward slashes.
import fs from 'node:fs';
import path from 'node:path';

// Which project files travel. node_modules is rebuilt on the other side, never shipped.
export function makeFilter({ skip = new Set(), env = 'no' } = {}) {
  return rel => {
    const parts = rel.split('/');
    const base = parts[parts.length - 1];
    if (parts.some(p => p === 'node_modules' || skip.has(p))) return false;
    if (env === 'no' && base.startsWith('.env') && !base.endsWith('.example')) return false;
    return true;
  };
}

export const notNodeModules = rel => !rel.split('/').includes('node_modules');

export function listFiles(root, filter = () => true) {
  const out = [];
  const walk = rel => {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      if (!filter(r)) continue;
      if (entry.isDirectory()) walk(r);
      else out.push(r);
    }
  };
  if (fs.existsSync(root)) walk('');
  return out.sort();
}

// Git marks its objects read-only; on Windows they can't be unlinked until made writable.
export function removeFile(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch (e) {
    if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
    fs.chmodSync(file, 0o666);
    fs.rmSync(file, { force: true });
  }
}

export function copyFiles(from, to, list) {
  fs.mkdirSync(to, { recursive: true });
  for (const rel of list) {
    const dst = path.join(to, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (fs.lstatSync(dst, { throwIfNoEntry: false })) removeFile(dst);
    fs.cpSync(path.join(from, rel), dst, { verbatimSymlinks: true });
  }
}

export function staleFiles(before, after) {
  const keep = new Set(after);
  return before.filter(f => !keep.has(f));
}

// Every folder above the given files, deepest first, so they can be removed once empty.
export function parentDirs(files) {
  const dirs = new Set();
  for (const f of files) {
    const parts = f.split('/');
    for (let i = parts.length - 1; i > 0; i--) dirs.add(parts.slice(0, i).join('/'));
  }
  return [...dirs].sort((a, b) => b.split('/').length - a.split('/').length || a.localeCompare(b));
}

export function removeFiles(root, files) {
  for (const f of files) removeFile(path.join(root, f));
  for (const d of parentDirs(files)) {
    const full = path.join(root, d);
    try { if (fs.readdirSync(full).length === 0) fs.rmdirSync(full); } catch { /* already gone */ }
  }
}

// Make `to` hold exactly the files listed from `from` (within what `filter` manages).
export function mirror(from, to, filter) {
  const incoming = listFiles(from, filter);
  const stale = staleFiles(listFiles(to, filter), incoming);
  removeFiles(to, stale);
  copyFiles(from, to, incoming);
  return { copied: incoming.length, removed: stale.length };
}
