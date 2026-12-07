#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { move, back, undo, HopdError } from '../src/session.js';
import { sshTransport, CommandError } from '../src/transport.js';
import { slugOf } from '../src/paths.js';
import { serve } from '../src/serve.js';
import { launch, pairingLink, runningSession } from '../src/launch.js';
import { devices } from '../src/devices.js';
import { activityLog, describe } from '../src/activity.js';
import { awayNotice } from '../src/notice.js';
import { qrText } from '../src/qr.js';
import { published } from '../src/preview.js';
import { isSessionId, parseTarget, serverDir, targetStore } from '../src/targets.js';

const USAGE = `usage:
  hopd move [user@host[:path]] [session] [--key file] [--port 8787] [--no-start] [--dry-run] [--force]
                                             the server is remembered: next time, just "hopd move"
  hopd back [session] [--dry-run] [--force] [--keep-env]
  hopd undo [--force]
  hopd status
  hopd phone [--list | --revoke <id|all>]   pair another phone, or manage the paired ones
  hopd log                                   what happened on the server: Claude's requests, your answers
  hopd --version

on the server:
  hopd serve <session> --project /path [--port 8787]`;

const configDir = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
const backups = path.join(os.homedir(), '.hopd', 'backups');
const targets = targetStore(path.join(os.homedir(), '.hopd', 'targets.json'));
const awayDir = path.join(configDir, 'hopd-away');

const awaySessions = () => (fs.existsSync(awayDir) ? fs.readdirSync(awayDir) : [])
  .filter(n => n.endsWith('.json'))
  .map(n => ({ id: n.slice(0, -5), ...JSON.parse(fs.readFileSync(path.join(awayDir, n), 'utf8')) }));

// The most recently used session of the current folder.
function latestSession(project) {
  const dir = path.join(configDir, 'projects', slugOf(project));
  const found = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter(n => n.endsWith('.jsonl'))
    .map(n => ({ id: n.slice(0, -6), mtime: fs.statSync(path.join(dir, n)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!found.length) throw new HopdError(`no Claude Code session for ${project}`);
  return found[0].id;
}

const size = bytes => (bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`);

function printLink(link) {
  if (!link.url) {
    return console.log(`No tunnel (cloudflared) on the server; reach the phone page through your own tunnel at ${link.local}`);
  }
  console.log(`Open this on your phone:\n\n  ${link.url}\n\n${qrText(link.url)}\n`);
  console.log('The link works once, for the first phone that opens it, and expires in 15 minutes.');
  console.log('If the phone says DNS_PROBE_FINISHED_NXDOMAIN, the address is still spreading: wait a minute and open it again.');
}

const when = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

// Runs on the server: the phones paired with this machine's hopd serve.
const serverHome = path.join(os.homedir(), '.hopd');

function phonesHere(opts) {
  const store = devices(serverHome);
  if (opts.new) return console.log(store.newCode());
  if (opts.revoke) {
    if (!store.revoke(opts.revoke)) throw new HopdError(`no paired phone "${opts.revoke}"`);
    activityLog(serverHome).add('revoked', { id: opts.revoke });
    return console.log(opts.revoke === 'all' ? 'all phones removed' : `phone ${opts.revoke} removed`);
  }
  const list = store.list();
  if (!list.length) return console.log('no phone is paired');
  for (const d of list) console.log(`${d.id}  ${d.label.padEnd(8)}  paired ${when(d.paired)}  last seen ${when(d.seen)}`);
}

function printPlan({ send, remove }, there) {
  const show = (verb, list) => {
    if (!list.length) return;
    console.log(`${verb} ${list.length}:`);
    for (const f of list.slice(0, 10)) console.log(`  ${f}`);
    if (list.length > 10) console.log(`  ...and ${list.length - 10} more`);
  };
  if (!send.length && !remove.length) return console.log('nothing to transfer, both sides match');
  show('would send', send);
  show(`would delete ${there}`, remove);
}

async function main(argv) {
  const { values: opts, positionals: [command, session, second] } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      to: { type: 'string' },
      key: { type: 'string' },
      project: { type: 'string' },
      port: { type: 'string' },
      name: { type: 'string' },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'keep-env': { type: 'boolean', default: false },
      'no-start': { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
      revoke: { type: 'string' },
      new: { type: 'boolean', default: false },
      here: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  const dryRun = opts['dry-run'];
  if (opts.version) return console.log(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  if (opts.help || !command) return console.log(USAGE);

  if (command === 'move') {
    const project = process.cwd();
    // "hopd move you@server [session]", or a session id alone; the server is remembered for next time.
    const [named, asked] = session && isSessionId(session) ? [opts.to ?? second, session] : [opts.to ?? session, second];
    const saved = targets.get(project);
    if (!named && !saved) throw new HopdError('the first time, name the server: hopd move you@your-server (or you@your-server:/path/there)');
    const target = named ? parseTarget(named) : { host: saved.host, path: saved.dir };
    if (!target) throw new HopdError(`"${named}" is not a server; it looks like you@your-server or you@your-server:/path`);
    const id = asked ?? latestSession(project);
    const host = target.host;
    const same = saved?.host === host;
    const key = opts.key ?? (same ? saved.key : null);
    const transport = sshTransport(host, key);
    const home = target.path?.startsWith('/') ? '' : transport.run(['home']).trim();
    const dir = serverDir(target, home, project);
    const port = Number(opts.port ?? (same ? saved.port : null) ?? 8787);
    // One session runs on a server at a time; starting this one would stop the other.
    const other = opts['no-start'] ? null : runningSession(transport);
    if (other && other.id !== id && !opts.force) {
      throw new HopdError(`the server is running another session (${other.id} in ${other.dir}); bring it home first with "hopd back ${other.id}", or move with --force to stop it (its files stay on the server)`);
    }
    const r = move({ project, id, host, dir, key, transport, configDir, force: opts.force, dryRun });
    if (dryRun) return printPlan(r, 'on the server');
    targets.set(project, { host, dir, key, port });
    console.log(`moved ${id} to ${host}:${dir}: sent ${r.send.length} files (${size(r.bytes)}), deleted ${r.remove.length} there`);
    if (opts['no-start']) return;
    console.log('\nClaude is running on the server.');
    return printLink(launch(transport, { id, dir, port, force: opts.force }));
  }

  const awaySession = () => {
    const away = awaySessions();
    const rec = session ? away.find(a => a.id === session) : away.length === 1 ? away[0] : null;
    if (!rec) throw new HopdError(away.length ? 'several sessions are away; name one (see "hopd status")' : 'no session is away');
    return rec;
  };

  if (command === 'phone') {
    if (opts.here) return phonesHere(opts);
    const rec = awaySession();
    const transport = sshTransport(rec.host, rec.key);
    if (opts.list || opts.revoke) {
      return process.stdout.write(transport.run(['phones', ...(opts.revoke ? ['--revoke', opts.revoke] : ['--list'])]));
    }
    const port = String(opts.port ?? targets.get(rec.project)?.port ?? 8787);
    return printLink(pairingLink(transport.run(['link', port]), port));
  }

  if (command === 'log') {
    if (opts.here) {
      const events = activityLog(serverHome).recent(50);
      return console.log(events.length ? events.map(describe).join('\n') : 'nothing happened yet');
    }
    const rec = awaySession();
    return process.stdout.write(sshTransport(rec.host, rec.key).run(['activity']));
  }

  if (command === 'back') {
    const rec = awaySession();
    const r = back({ id: rec.id, transport: sshTransport(rec.host, rec.key), configDir, backups, force: opts.force, keepEnv: opts['keep-env'], dryRun });
    if (dryRun) return printPlan(r, 'here');
    return console.log(`back in ${rec.project}: ${r.send.length} files updated, ${r.remove.length} deleted. "hopd undo" restores the previous state.`);
  }

  if (command === 'undo') {
    const r = undo({ backups, force: opts.force });
    return console.log(`restored ${r.restored} files to how they were before the last "hopd back"; the session is away again`);
  }

  // Run by Claude Code at session start (see README); stays silent unless the session is away.
  if (command === 'notice') {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    let cwd = process.cwd();
    try { cwd = JSON.parse(input).cwd || cwd; } catch { /* no input: use the current folder */ }
    const notice = awayNotice(awaySessions(), cwd);
    if (notice) process.stdout.write(JSON.stringify(notice));
    return;
  }

  if (command === 'status') {
    const away = awaySessions();
    if (!away.length) return console.log('no session is away');
    for (const a of away) {
      const note = a.returning ? '  (an interrupted "hopd back"; run it again)' : '';
      console.log(`${a.id}  ${a.project} -> ${a.host}:${a.dir}  since ${a.movedAt}${note}`);
    }
    return;
  }

  if (command === 'serve') {
    if (!session || !opts.project) throw new HopdError('serve needs a session id and --project');
    const port = Number(opts.port ?? 8787);
    await serve({ project: path.resolve(opts.project), id: session, port, name: opts.name });
    return console.log(`hopd is serving ${session} on 127.0.0.1:${port}`);
  }

  // Run on the server before the link is shown: a phone that looks the name up too early keeps "no such name".
  if (command === 'published') {
    if (!session) throw new HopdError('published needs a host name');
    return published(session);
  }

  throw new HopdError(`unknown command "${command}"\n${USAGE}`);
}

try {
  await main(process.argv.slice(2));
} catch (e) {
  const known = e instanceof HopdError || e instanceof CommandError || e.code?.startsWith?.('ERR_PARSE_ARGS');
  console.error(known ? `hopd: ${e.message}` : e);
  process.exit(1);
}
