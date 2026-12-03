// move: laptop -> server. back: server -> laptop. undo: put the laptop back as it was before `back`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './config.js';
import { rewritePaths, rewriteSlug, slugOf } from './paths.js';
import { livePid, awayRecord, setAway, park, unpark, divergedLocally } from './lock.js';
import { makeFilter, notNodeModules, listFiles, copyFiles, staleFiles, parentDirs, mirror } from './files.js';
import { pack, unpack } from './archive.js';

export class HopdError extends Error {}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hopd-'));
const remoteArchive = () => `/tmp/hopd-${process.pid}-${Date.now()}.tgz`;
const lines = list => list.map(x => `${x}\n`).join('');

function checkId(id) {
  if (!SESSION_ID.test(id)) throw new HopdError(`not a session id: ${id}`);
}

function withTemp(fn) {
  const dir = tempDir();
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

export function move({ project, id, host, dir, key = null, transport, configDir, force = false }) {
  checkId(id);
  if (!dir.startsWith('/') || /[\n\r]/.test(dir)) throw new HopdError(`server folder must be an absolute Linux path: ${dir}`);
  project = path.resolve(project);
  const slug = slugOf(project);
  const convDir = path.join(configDir, 'projects', slug);
  const transcript = path.join(convDir, `${id}.jsonl`);
  if (!fs.existsSync(transcript)) {
    const away = awayRecord(configDir, id);
    throw new HopdError(away ? `session is already on ${away.host}:${away.dir}; run "hopd back" first` : `no session ${id} for ${project}`);
  }
  const pid = livePid(configDir, id);
  if (pid) throw new HopdError(`session is still open here (process ${pid}); exit Claude Code first`);

  const conf = loadConfig(project);
  const keep = makeFilter(conf);
  const remoteSlug = slugOf(dir);
  const remoteConv = `"$HOME/.claude/projects/${remoteSlug}/${id}.jsonl"`;

  const [home, seen = '', ...remoteFiles] = transport.run([
    'printf "%s\\n" "$HOME"',
    `if [ -f ${remoteConv} ]; then grep -o '"uuid":"[^"]*"' ${remoteConv} | tr '\\n' ' '; fi; echo`,
    `if [ -d ${q(dir)} ]; then cd ${q(dir)} && find . -name node_modules -prune -o \\( -type f -o -type l \\) -print | sed 's|^\\./||'; fi`,
  ].join('\n')).split('\n');

  const mappings = [
    { from: project, to: dir },
    { from: configDir, to: `${home}/.claude` },
    ...conf.take.map(t => ({ from: t.local, to: `${home}/hopd-extra/${t.name}` })),
  ];
  const rewritten = rewritePaths(fs.readFileSync(transcript, 'utf8'), mappings);
  const text = rewriteSlug(rewritten.text, project, dir).text;

  // Steps that exist only on the server would be lost by overwriting them.
  const unseen = seen.split(' ').filter(u => u && !text.includes(u));
  if (unseen.length && !force) {
    throw new HopdError(`the server copy has ${unseen.length} steps that never came back; run "hopd back" first (--force overwrites them; the server keeps a backup)`);
  }

  const files = listFiles(project, keep);
  const stale = staleFiles(remoteFiles.filter(f => f && keep(f)), files);
  const archive = remoteArchive();
  const work = archive.replace(/\.tgz$/, '');

  withTemp(tmp => {
    const stage = path.join(tmp, 'stage');
    copyFiles(project, path.join(stage, 'project'), files);
    for (const t of conf.take) copyFiles(t.local, path.join(stage, 'extra', t.name), listFiles(t.local, keep));
    const conv = path.join(stage, 'conversation');
    fs.mkdirSync(conv, { recursive: true });
    fs.writeFileSync(path.join(conv, `${id}.jsonl`), text);
    for (const name of [id, 'memory']) {
      const p = path.join(convDir, name);
      if (fs.existsSync(p)) fs.cpSync(p, path.join(conv, name), { recursive: true });
    }
    fs.writeFileSync(path.join(stage, 'stale'), lines(stale));
    fs.writeFileSync(path.join(stage, 'stale-dirs'), lines(parentDirs(stale)));
    const file = path.join(tmp, 'out.tgz');
    pack(stage, file);
    transport.put(file, archive);
  });

  transport.run([
    'set -euo pipefail',
    `W=${work}; rm -rf "$W"; mkdir -p "$W"; tar -xzf ${archive} -C "$W"; rm -f ${archive}`,
    `B="$HOME/.hopd/backups/${stamp()}"; mkdir -p "$B"`,
    `if [ -d ${q(dir)} ]; then tar -czf "$B/project.tgz" --exclude=node_modules -C ${q(dir)} .; fi`,
    `if [ -f ${remoteConv} ]; then cp ${remoteConv} "$B/"; fi`,
    `mkdir -p ${q(dir)} && cd ${q(dir)}`,
    'while IFS= read -r f; do if [ -n "$f" ]; then rm -f -- "$f"; fi; done < "$W/stale"',
    'while IFS= read -r d; do if [ -n "$d" ]; then rmdir -- "$d" 2>/dev/null || true; fi; done < "$W/stale-dirs"',
    `tar -C "$W/project" -cf - . | tar -C ${q(dir)} -xf -`,
    `C="$HOME/.claude/projects/${remoteSlug}"; mkdir -p "$C"; tar -C "$W/conversation" -cf - . | tar -C "$C" -xf -`,
    'if [ -d "$W/extra" ]; then mkdir -p "$HOME/hopd-extra"; tar -C "$W/extra" -cf - . | tar -C "$HOME/hopd-extra" -xf -; fi',
    'rm -rf "$W"',
  ].join('\n'));

  park(configDir, slug, id, { project, host, dir, key });
  return { files: files.length, removed: stale.length, paths: rewritten.count };
}

export function back({ id, transport, configDir, backups, force = false, keepEnv = false }) {
  checkId(id);
  const away = awayRecord(configDir, id);
  if (!away) throw new HopdError(`session ${id} is not away`);
  const { project, dir, slug } = away;
  if (divergedLocally(configDir, slug, id) && !force) {
    throw new HopdError('this session was also used here while it was away, so two histories exist; --force keeps the server one (the local one goes to the backup)');
  }
  const conf = loadConfig(project);
  const keep = makeFilter(conf);
  const remoteSlug = slugOf(dir);
  const archive = remoteArchive();
  const work = archive.replace(/\.tgz$/, '');

  const home = transport.run([
    'set -euo pipefail',
    'tmux kill-session -t hopd-claude 2>/dev/null || true',
    `C="$HOME/.claude/projects/${remoteSlug}"; test -f "$C/${id}.jsonl"`,
    `W=${work}; rm -rf "$W"; mkdir -p "$W/project" "$W/conversation" "$W/extra"`,
    `tar -C ${q(dir)} --exclude=node_modules -cf - . | tar -C "$W/project" -xf -`,
    `cp "$C/${id}.jsonl" "$W/conversation/"`,
    `for d in "$C/${id}" "$C/memory"; do if [ -d "$d" ]; then cp -R "$d" "$W/conversation/"; fi; done`,
    ...conf.take.map(t => `if [ -d "$HOME/hopd-extra/${t.name}" ]; then tar -C "$HOME/hopd-extra" --exclude=node_modules -cf - ${q(t.name)} | tar -C "$W/extra" -xf -; fi`),
    `tar -czf ${archive} -C "$W" . && rm -rf "$W"`,
    'printf "%s" "$HOME"',
  ].join('\n')).trim();

  const result = withTemp(tmp => {
    const file = path.join(tmp, 'in.tgz');
    transport.get(archive, file);
    transport.run(`rm -f ${archive}`);
    const inbox = path.join(tmp, 'in');
    fs.mkdirSync(inbox);
    unpack(file, inbox);

    const mappings = [
      { from: dir, to: project },
      { from: `${home}/.claude`, to: configDir },
      ...conf.take.map(t => ({ from: `${home}/hopd-extra/${t.name}`, to: t.local })),
    ];
    const convIn = path.join(inbox, 'conversation');
    const rewritten = rewritePaths(fs.readFileSync(path.join(convIn, `${id}.jsonl`), 'utf8'), mappings);
    const text = rewriteSlug(rewritten.text, dir, project).text;

    const backup = saveBackup({ backups, configDir, id, project, slug, conf, away });
    const changes = mirror(path.join(inbox, 'project'), project, keep);
    const convDir = path.join(configDir, 'projects', slug);
    fs.mkdirSync(convDir, { recursive: true });
    fs.writeFileSync(path.join(convDir, `${id}.jsonl`), text);
    for (const name of [id, 'memory']) {
      const p = path.join(convIn, name);
      if (fs.existsSync(p)) fs.cpSync(p, path.join(convDir, name), { recursive: true, force: true });
    }
    for (const t of conf.take) {
      const from = path.join(inbox, 'extra', t.name);
      if (fs.existsSync(from)) copyFiles(from, t.local, listFiles(from, keep));
    }
    return { ...changes, paths: rewritten.count, backup };
  });

  unpark(configDir, slug, id);
  // Secrets never stay on the server once the session is home.
  if (!keepEnv) {
    transport.run(`find ${q(dir)} "$HOME/hopd-extra" -name node_modules -prune -o -type f -name '.env*' ! -name '*.example' -exec rm -f {} + 2>/dev/null || true`);
  }
  return result;
}

// Everything `back` may change on this machine, so `undo` can restore it exactly.
function saveBackup({ backups, configDir, id, project, slug, conf, away }) {
  const dir = path.join(backups, stamp());
  const convDir = path.join(configDir, 'projects', slug);
  copyFiles(project, path.join(dir, 'project'), listFiles(project, notNodeModules));
  for (const t of conf.take) copyFiles(t.local, path.join(dir, 'extra', t.name), listFiles(t.local, notNodeModules));
  const saved = {};
  for (const name of [`${id}.jsonl`, `${id}.jsonl.away`, id, 'memory']) {
    const p = path.join(convDir, name);
    saved[name] = fs.existsSync(p);
    if (saved[name]) fs.cpSync(p, path.join(dir, 'conversation', name), { recursive: true });
  }
  fs.writeFileSync(path.join(dir, 'backup.json'), JSON.stringify({ id, project, slug, configDir, take: conf.take, saved, away }, null, 2));
  return dir;
}

export function latestBackup(backups) {
  const all = fs.existsSync(backups) ? fs.readdirSync(backups).filter(n => !n.endsWith('.undone') && fs.existsSync(path.join(backups, n, 'backup.json'))).sort() : [];
  return all.length ? path.join(backups, all[all.length - 1]) : null;
}

export function undo({ backups }) {
  const dir = latestBackup(backups);
  if (!dir) throw new HopdError('nothing to undo');
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8'));
  const changes = mirror(path.join(dir, 'project'), meta.project, notNodeModules);
  for (const t of meta.take) mirror(path.join(dir, 'extra', t.name), t.local, notNodeModules);

  const convDir = path.join(meta.configDir, 'projects', meta.slug);
  for (const [name, existed] of Object.entries(meta.saved)) {
    const target = path.join(convDir, name);
    fs.rmSync(target, { recursive: true, force: true });
    if (existed) fs.cpSync(path.join(dir, 'conversation', name), target, { recursive: true });
  }
  if (meta.away) setAway(meta.configDir, meta.id, meta.away);
  fs.renameSync(dir, `${dir}.undone`);
  return { ...changes, backup: dir };
}
