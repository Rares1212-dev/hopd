#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { move, back, undo, HopdError } from '../src/session.js';
import { sshTransport } from '../src/transport.js';
import { slugOf } from '../src/paths.js';

const USAGE = `usage:
  hopd move [session] --to user@host:/path [--key file] [--force]
  hopd back [session] [--force] [--keep-env]
  hopd undo
  hopd status`;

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

function main(argv) {
  const { values: opts, positionals: [command, session] } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      to: { type: 'string' },
      key: { type: 'string' },
      force: { type: 'boolean', default: false },
      'keep-env': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (opts.help || !command) return console.log(USAGE);

  if (command === 'move') {
    const target = /^([^:]+):(\/.*)$/.exec(opts.to || '');
    if (!target) throw new HopdError('--to must look like user@host:/absolute/path');
    const [, host, dir] = target;
    const project = process.cwd();
    const id = session || latestSession(project);
    const r = move({ project, id, host, dir, key: opts.key ?? null, transport: sshTransport(host, opts.key), configDir, force: opts.force });
    return console.log(`moved ${id} to ${host}:${dir} (${r.files} files, ${r.removed} removed there)`);
  }

  if (command === 'back') {
    const away = awaySessions();
    const rec = session ? away.find(a => a.id === session) : away.length === 1 ? away[0] : null;
    if (!rec) throw new HopdError(away.length ? 'several sessions are away; name one (see "hopd status")' : 'no session is away');
    const r = back({ id: rec.id, transport: sshTransport(rec.host, rec.key), configDir, backups, force: opts.force, keepEnv: opts['keep-env'] });
    return console.log(`back in ${rec.project} (${r.copied} files, ${r.removed} removed here). "hopd undo" restores the previous state.`);
  }

  if (command === 'undo') {
    const r = undo({ backups });
    return console.log(`restored the state from before the last "hopd back" (${r.copied} files)`);
  }

  if (command === 'status') {
    const away = awaySessions();
    if (!away.length) return console.log('no session is away');
    for (const a of away) console.log(`${a.id}  ${a.project} -> ${a.host}:${a.dir}  since ${a.movedAt}`);
    return;
  }

  throw new HopdError(`unknown command "${command}"\n${USAGE}`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof HopdError || e.code?.startsWith?.('ERR_PARSE_ARGS') ? `hopd: ${e.message}` : e);
  process.exit(1);
}
