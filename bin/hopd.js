#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { move, back, undo, HopdError } from '../src/session.js';
import { sshTransport } from '../src/transport.js';
import { slugOf } from '../src/paths.js';
import { serve } from '../src/serve.js';
import { launch } from '../src/launch.js';
import { qrText } from '../src/qr.js';

const USAGE = `usage:
  hopd move [session] --to user@host:/path [--key file] [--port 8787] [--no-start] [--dry-run] [--force]
  hopd back [session] [--dry-run] [--force] [--keep-env]
  hopd undo [--force]
  hopd status

on the server:
  hopd serve <session> --project /path [--port 8787]`;

const configDir = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
const backups = path.join(os.homedir(), '.hopd', 'backups');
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
  const { values: opts, positionals: [command, session] } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      to: { type: 'string' },
      key: { type: 'string' },
      project: { type: 'string' },
      port: { type: 'string', default: '8787' },
      name: { type: 'string' },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'keep-env': { type: 'boolean', default: false },
      'no-start': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const dryRun = opts['dry-run'];
  if (opts.help || !command) return console.log(USAGE);

  if (command === 'move') {
    const target = /^([^:]+):(\/.*)$/.exec(opts.to || '');
    if (!target) throw new HopdError('--to must look like user@host:/absolute/path');
    const [, host, dir] = target;
    const project = process.cwd();
    const id = session || latestSession(project);
    const transport = sshTransport(host, opts.key);
    const r = move({ project, id, host, dir, key: opts.key ?? null, transport, configDir, force: opts.force, dryRun });
    if (dryRun) return printPlan(r, 'on the server');
    console.log(`moved ${id} to ${host}:${dir}: sent ${r.send.length} files (${size(r.bytes)}), deleted ${r.remove.length} there`);
    if (opts['no-start']) return;
    const link = launch(transport, { id, dir, port: Number(opts.port) });
    if (!link.url) {
      return console.log(`Claude is running on the server. No tunnel (cloudflared) found; reach the phone page through your own tunnel at ${link.local}`);
    }
    console.log(`\nClaude is running on the server. Open this on your phone:\n\n  ${link.url}\n\n${qrText(link.url)}`);
    return console.log('Anyone with this link can talk to your Claude. Keep it private.');
  }

  if (command === 'back') {
    const away = awaySessions();
    const rec = session ? away.find(a => a.id === session) : away.length === 1 ? away[0] : null;
    if (!rec) throw new HopdError(away.length ? 'several sessions are away; name one (see "hopd status")' : 'no session is away');
    const r = back({ id: rec.id, transport: sshTransport(rec.host, rec.key), configDir, backups, force: opts.force, keepEnv: opts['keep-env'], dryRun });
    if (dryRun) return printPlan(r, 'here');
    return console.log(`back in ${rec.project}: ${r.send.length} files updated, ${r.remove.length} deleted. "hopd undo" restores the previous state.`);
  }

  if (command === 'undo') {
    const r = undo({ backups, force: opts.force });
    return console.log(`restored ${r.restored} files to how they were before the last "hopd back"; the session is away again`);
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
    const port = Number(opts.port);
    await serve({ project: path.resolve(opts.project), id: session, port, name: opts.name });
    return console.log(`hopd is serving ${session} on 127.0.0.1:${port}`);
  }

  throw new HopdError(`unknown command "${command}"\n${USAGE}`);
}

try {
  await main(process.argv.slice(2));
} catch (e) {
  const known = e instanceof HopdError || e.code?.startsWith?.('ERR_PARSE_ARGS');
  console.error(known ? `hopd: ${e.message}` : e);
  process.exit(1);
}
