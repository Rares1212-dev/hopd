// move: laptop -> server. back: server -> laptop. undo: the laptop as it was before `back`.
// Only changed files travel. Every step can be rerun after a dropped connection.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadConfig } from './config.js';
import { rewritePaths, rewriteSlug, slugOf } from './paths.js';
import { livePid, awayRecord, setAway, park, unpark, divergedLocally } from './lock.js';
import { makeFilter, listFiles, copyFiles, removeFiles } from './files.js';
import { hashFile, manifestOf, only, parseSurvey, plan } from './sync.js';
import { create, extract } from './archive.js';

export class HopdError extends Error {}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const lines = list => list.map(x => `${x}\n`).join('');
const remoteTemp = () => `/tmp/hopd-${randomUUID()}.tar`;

function withTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hopd-'));
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function checkId(id) {
  if (!SESSION_ID.test(id)) throw new HopdError(`not a session id: ${id}`);
}

// The project is mirrored exactly. Extra folders only gain files: nothing outside the project is ever deleted.
function treesOf(project, dir, conf) {
  return [
    { local: project, remote: dir, mirror: true },
    ...conf.take.map(t => ({ local: t.local, remote: `hopd-extra/${t.name}`, mirror: false, name: t.name })),
  ];
}

function survey(transport, slug, id, trees) {
  return parseSurvey(transport.run(['survey', slug, id, ...trees.map(t => t.remote)]));
}

function summarize(trees, plans) {
  const label = (t, f) => (t.name ? `[${t.name}] ${f}` : f);
  return {
    send: trees.flatMap((t, i) => plans[i].send.map(f => label(t, f))),
    remove: trees.flatMap((t, i) => plans[i].remove.map(f => label(t, f))),
  };
}

function copyConversation(from, to, id) {
  for (const name of [id, 'memory']) {
    const p = path.join(from, name);
    if (fs.existsSync(p)) fs.cpSync(p, path.join(to, name), { recursive: true, force: true });
  }
}

export function move({ project, id, host, dir, key = null, transport, configDir, force = false, dryRun = false }) {
  checkId(id);
  if (!dir.startsWith('/') || /[\n\r]/.test(dir)) throw new HopdError(`server folder must be an absolute Linux path: ${dir}`);
  project = path.resolve(project);
  const slug = slugOf(project);
  const convDir = path.join(configDir, 'projects', slug);
  const transcript = path.join(convDir, `${id}.jsonl`);
  const away = awayRecord(configDir, id);
  if (away) throw new HopdError(`session is on ${away.host}:${away.dir}; run "hopd back" first`);
  if (!fs.existsSync(transcript)) throw new HopdError(`no session ${id} for ${project}`);
  const pid = livePid(configDir, id);
  if (pid) throw new HopdError(`session is still open here (process ${pid}); exit Claude Code first`);

  const conf = loadConfig(project);
  const keep = makeFilter(conf);
  const trees = treesOf(project, dir, conf);
  const remoteSlug = slugOf(dir);
  const { home, seen, trees: there } = survey(transport, remoteSlug, id, trees);

  const rewritten = rewritePaths(fs.readFileSync(transcript, 'utf8'), [
    { from: project, to: dir },
    { from: configDir, to: `${home}/.claude` },
    ...conf.take.map(t => ({ from: t.local, to: `${home}/hopd-extra/${t.name}` })),
  ]);
  const text = rewriteSlug(rewritten.text, project, dir).text;

  // Steps that exist only on the server would be lost by overwriting them.
  const unseen = seen.filter(u => !text.includes(u));
  if (unseen.length && !force) {
    throw new HopdError(`the server copy has ${unseen.length} steps that never came back; run "hopd back" first (--force overwrites them; the server keeps a backup)`);
  }

  const plans = trees.map((t, i) => plan(manifestOf(t.local, listFiles(t.local, keep)), only(there[i], keep), t));
  const bytes = trees.reduce((sum, t, i) => sum + plans[i].send.reduce((s, f) => s + fs.statSync(path.join(t.local, f)).size, 0), 0);
  const summary = { ...summarize(trees, plans), bytes };
  if (dryRun) return summary;

  const bundle = remoteTemp();
  withTemp(tmp => {
    const stage = path.join(tmp, 'bundle');
    trees.forEach((t, i) => {
      const at = path.join(stage, 'trees', String(i));
      fs.mkdirSync(at, { recursive: true });
      fs.writeFileSync(path.join(at, 'dir'), t.remote);
      fs.writeFileSync(path.join(at, 'send'), lines(plans[i].send));
      fs.writeFileSync(path.join(at, 'delete'), lines(plans[i].remove));
      if (plans[i].send.length) create(path.join(at, 'files.tgz'), t.local, { list: path.join(at, 'send') });
    });
    const conv = path.join(stage, 'conversation');
    fs.mkdirSync(conv);
    fs.writeFileSync(path.join(conv, `${id}.jsonl`), text);
    copyConversation(convDir, conv, id);
    const file = path.join(tmp, 'bundle.tar');
    create(file, stage, { gzip: false });
    transport.put(file, bundle);
  });
  transport.run(['apply', bundle, remoteSlug, stamp()]);

  park(configDir, slug, id, { project, host, dir, key });
  return summary;
}

export function back({ id, transport, configDir, backups, force = false, keepEnv = false, dryRun = false, keepBackups = 10 }) {
  checkId(id);
  const away = awayRecord(configDir, id);
  if (!away) throw new HopdError(`session ${id} is not away`);
  const { returning, ...original } = away;
  const { project, dir, slug } = original;
  if (divergedLocally(configDir, slug, id) && !force) {
    throw new HopdError('this session was also used here while it was away, so two histories exist; --force keeps the server one (the local one goes to the backup)');
  }
  const conf = loadConfig(project);
  const keep = makeFilter(conf);
  const trees = treesOf(project, dir, conf);
  const remoteSlug = slugOf(dir);
  const { home, trees: there } = survey(transport, remoteSlug, id, trees);
  const plans = trees.map((t, i) => {
    const source = only(there[i], keep);
    return { ...plan(source, manifestOf(t.local, listFiles(t.local, keep)), t), source };
  });
  if (dryRun) return summarize(trees, plans);

  const request = remoteTemp();
  const reply = remoteTemp();
  return withTemp(tmp => {
    const req = path.join(tmp, 'request');
    trees.forEach((t, i) => {
      const at = path.join(req, 'trees', String(i));
      fs.mkdirSync(at, { recursive: true });
      fs.writeFileSync(path.join(at, 'dir'), t.remote);
      fs.writeFileSync(path.join(at, 'send'), lines(plans[i].send));
    });
    create(path.join(tmp, 'request.tar'), req, { gzip: false });
    transport.put(path.join(tmp, 'request.tar'), request);
    transport.run(['pack', request, reply, remoteSlug, id]);
    transport.get(reply, path.join(tmp, 'reply.tar'));
    transport.run(['cleanup', reply]);

    const inbox = path.join(tmp, 'in');
    fs.mkdirSync(inbox);
    extract(path.join(tmp, 'reply.tar'), inbox);
    const incoming = trees.map((_, i) => {
      const out = path.join(inbox, 'files', String(i));
      fs.mkdirSync(out, { recursive: true });
      const tgz = path.join(inbox, 'trees', String(i), 'files.tgz');
      if (fs.existsSync(tgz)) extract(tgz, out);
      return out;
    });
    const convIn = path.join(inbox, 'conversation');
    const rewritten = rewritePaths(fs.readFileSync(path.join(convIn, `${id}.jsonl`), 'utf8'), [
      { from: dir, to: project },
      { from: `${home}/.claude`, to: configDir },
      ...conf.take.map(t => ({ from: `${home}/hopd-extra/${t.name}`, to: t.local })),
    ]);
    const text = rewriteSlug(rewritten.text, dir, project).text;

    // A rerun after an interruption keeps adding to the same backup, so undo still reaches the original state.
    const backup = returning && fs.existsSync(returning) ? returning : path.join(backups, stamp());
    saveBackup({ dir: backup, id, configDir, original, trees, plans });
    setAway(configDir, id, { ...original, returning: backup });

    trees.forEach((t, i) => {
      removeFiles(t.local, plans[i].remove);
      copyFiles(incoming[i], t.local, plans[i].send);
    });
    const convDir = path.join(configDir, 'projects', slug);
    fs.mkdirSync(convDir, { recursive: true });
    fs.writeFileSync(path.join(convDir, `${id}.jsonl`), text);
    copyConversation(convIn, convDir, id);

    // Secrets never stay on the server once the session is home, so this comes before unparking.
    if (!keepEnv) transport.run(['wipe_env', ...trees.map(t => t.remote)]);
    unpark(configDir, slug, id);
    pruneBackups(backups, keepBackups);
    return { ...summarize(trees, plans), backup };
  });
}

// Saves only what `back` is about to overwrite or delete, and remembers what it creates.
function saveBackup({ dir, id, configDir, original, trees, plans }) {
  const metaFile = path.join(dir, 'backup.json');
  const meta = fs.existsSync(metaFile)
    ? JSON.parse(fs.readFileSync(metaFile, 'utf8'))
    : { id, configDir, slug: original.slug, away: original, trees: [], conversation: null };

  trees.forEach((t, i) => {
    let entry = meta.trees.find(e => e.local === t.local);
    if (!entry) meta.trees.push(entry = { local: t.local, saved: [], created: [], written: {} });
    const known = new Set([...entry.saved, ...entry.created]);
    const { send, remove, source } = plans[i];
    const toSave = [];
    for (const f of [...send, ...remove]) {
      if (known.has(f)) continue;
      if (fs.existsSync(path.join(t.local, f))) toSave.push(f);
      else entry.created.push(f);
    }
    copyFiles(t.local, path.join(dir, 'trees', String(meta.trees.indexOf(entry))), toSave);
    entry.saved.push(...toSave);
    for (const f of send) entry.written[f] = source.get(f);
    for (const f of remove) entry.written[f] = null;
  });

  if (!meta.conversation) {
    const convDir = path.join(configDir, 'projects', original.slug);
    meta.conversation = {};
    for (const name of [`${id}.jsonl`, `${id}.jsonl.away`, id, 'memory']) {
      const p = path.join(convDir, name);
      meta.conversation[name] = fs.existsSync(p);
      if (meta.conversation[name]) fs.cpSync(p, path.join(dir, 'conversation', name), { recursive: true });
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
}

function pruneBackups(backups, keep) {
  const all = fs.existsSync(backups) ? fs.readdirSync(backups).sort() : [];
  for (const name of all.slice(0, Math.max(0, all.length - keep))) {
    fs.rmSync(path.join(backups, name), { recursive: true, force: true });
  }
}

function latestBackup(backups) {
  const all = fs.existsSync(backups)
    ? fs.readdirSync(backups).filter(n => !n.endsWith('.undone') && fs.existsSync(path.join(backups, n, 'backup.json'))).sort()
    : [];
  return all.length ? path.join(backups, all[all.length - 1]) : null;
}

export function undo({ backups, force = false }) {
  const dir = latestBackup(backups);
  if (!dir) throw new HopdError('nothing to undo');
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8'));

  // Work done after `back` would be silently thrown away.
  const touched = meta.trees.flatMap(e => Object.entries(e.written)
    .filter(([f, h]) => {
      const p = path.join(e.local, f);
      return (fs.existsSync(p) ? hashFile(p) : null) !== h;
    })
    .map(([f]) => path.join(e.local, f)));
  if (touched.length && !force) {
    const shown = touched.slice(0, 5).join('\n  ');
    const more = touched.length > 5 ? `\n  ...and ${touched.length - 5} more` : '';
    throw new HopdError(`these files changed after "hopd back" and undo would lose the changes:\n  ${shown}${more}\n--force undoes anyway`);
  }

  meta.trees.forEach((e, i) => {
    removeFiles(e.local, e.created);
    copyFiles(path.join(dir, 'trees', String(i)), e.local, e.saved);
  });
  const convDir = path.join(meta.configDir, 'projects', meta.slug);
  for (const [name, existed] of Object.entries(meta.conversation)) {
    const target = path.join(convDir, name);
    fs.rmSync(target, { recursive: true, force: true });
    if (existed) fs.cpSync(path.join(dir, 'conversation', name), target, { recursive: true });
  }
  setAway(meta.configDir, meta.id, meta.away);
  fs.renameSync(dir, `${dir}.undone`);
  return { restored: meta.trees.reduce((n, e) => n + e.saved.length + e.created.length, 0) };
}
