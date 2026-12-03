// End to end: a local "server" (a temp HOME driven through bash) stands in for ssh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { move, back, undo } from '../src/session.js';
import { slugOf } from '../src/paths.js';
import { awayRecord } from '../src/lock.js';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

function localServer(home) {
  return {
    run(script) {
      const r = spawnSync('bash', ['-s'], { input: script, encoding: 'utf8', env: { ...process.env, HOME: home } });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout;
    },
    put: (local, remote) => fs.copyFileSync(local, remote),
    get: (remote, local) => fs.copyFileSync(remote, local),
  };
}

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hopd-e2e-')));
  const at = (...p) => path.join(root, ...p);
  const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const project = at('laptop', 'my app');
  write(path.join(project, 'a.txt'), 'one');
  write(path.join(project, 'src', 'b.js'), 'b');
  write(path.join(project, '.env'), 'KEY=laptop');
  write(path.join(project, 'node_modules', 'x', 'i.js'), 'dep');
  write(at('laptop', 'notes', 'n.md'), 'note');
  write(path.join(project, 'hopd.json'), JSON.stringify({ take: ['../notes'] }));
  const configDir = at('laptop', '.claude');
  const transcript = path.join(configDir, 'projects', slugOf(project), `${ID}.jsonl`);
  write(transcript, JSON.stringify({ uuid: 'u1', cwd: project, file: `${project}/src/b.js` }) + '\n');
  const home = at('server');
  fs.mkdirSync(home);
  return {
    at, write, project, configDir, transcript, home,
    dir: path.join(home, 'projects', 'my-app'),
    transport: localServer(home),
    backups: at('laptop', 'backups'),
  };
}

const skipOnWindows = { skip: process.platform === 'win32' && 'the server side is Linux; covered on Linux and macOS' };

test('move, work on the server, back, undo', skipOnWindows, () => {
  const s = setup();
  const read = p => fs.readFileSync(p, 'utf8');
  const there = (...p) => path.join(s.dir, ...p);
  const serverConv = path.join(s.home, '.claude', 'projects', slugOf(s.dir), `${ID}.jsonl`);

  // 1. move: files travel, secrets and node_modules stay, paths point at the server
  move({ project: s.project, id: ID, host: 'box', dir: s.dir, transport: s.transport, configDir: s.configDir });
  assert.equal(read(there('src', 'b.js')), 'b');
  assert.ok(!fs.existsSync(there('.env')));
  assert.ok(!fs.existsSync(there('node_modules')));
  assert.equal(read(path.join(s.home, 'hopd-extra', 'notes', 'n.md')), 'note');
  assert.equal(JSON.parse(read(serverConv)).file, `${s.dir}/src/b.js`);
  assert.ok(!fs.existsSync(s.transcript), 'local copy is parked');
  assert.throws(() => move({ project: s.project, id: ID, host: 'box', dir: s.dir, transport: s.transport, configDir: s.configDir }), /already on box/);

  // 2. work on the server
  s.write(there('a.txt'), 'two');
  fs.rmSync(there('src'), { recursive: true });
  s.write(there('c.txt'), 'new');
  s.write(there('.env'), 'KEY=server');
  s.write(path.join(s.home, 'hopd-extra', 'notes', 'n.md'), 'note edited');
  fs.appendFileSync(serverConv, JSON.stringify({ uuid: 'u2', cwd: s.dir }) + '\n');

  // 3. back: exact mirror, local secrets and deps untouched, server secrets wiped
  const r = back({ id: ID, transport: s.transport, configDir: s.configDir, backups: s.backups });
  assert.equal(read(path.join(s.project, 'a.txt')), 'two');
  assert.equal(read(path.join(s.project, 'c.txt')), 'new');
  assert.ok(!fs.existsSync(path.join(s.project, 'src')));
  assert.equal(read(path.join(s.project, '.env')), 'KEY=laptop');
  assert.ok(fs.existsSync(path.join(s.project, 'node_modules', 'x', 'i.js')));
  assert.equal(read(s.at('laptop', 'notes', 'n.md')), 'note edited');
  assert.ok(!fs.existsSync(there('.env')));
  const conv = read(s.transcript).trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(conv.map(l => l.cwd), [s.project, s.project]);
  assert.equal(awayRecord(s.configDir, ID), null);
  assert.equal(r.removed, 1);

  // 4. undo: the laptop is exactly as before `back`, and the session counts as away again
  undo({ backups: s.backups });
  assert.equal(read(path.join(s.project, 'a.txt')), 'one');
  assert.equal(read(path.join(s.project, 'src', 'b.js')), 'b');
  assert.ok(!fs.existsSync(path.join(s.project, 'c.txt')));
  assert.equal(read(s.at('laptop', 'notes', 'n.md')), 'note');
  assert.ok(!fs.existsSync(s.transcript));
  assert.ok(fs.existsSync(`${s.transcript}.away`));
  assert.equal(awayRecord(s.configDir, ID).host, 'box');
  assert.throws(() => undo({ backups: s.backups }), /nothing to undo/);
});

test('moving again refuses to overwrite steps that only exist on the server', skipOnWindows, () => {
  const s = setup();
  const opts = { project: s.project, id: ID, host: 'box', dir: s.dir, transport: s.transport, configDir: s.configDir };
  move(opts);
  back({ id: ID, transport: s.transport, configDir: s.configDir, backups: s.backups });
  const serverConv = path.join(s.home, '.claude', 'projects', slugOf(s.dir), `${ID}.jsonl`);
  fs.appendFileSync(serverConv, JSON.stringify({ uuid: 'only-there' }) + '\n');
  assert.throws(() => move(opts), /never came back/);
  move({ ...opts, force: true });
});

test('back refuses when the session was also used here while away', skipOnWindows, () => {
  const s = setup();
  move({ project: s.project, id: ID, host: 'box', dir: s.dir, transport: s.transport, configDir: s.configDir });
  fs.writeFileSync(s.transcript, '{"uuid":"local"}\n');
  assert.throws(() => back({ id: ID, transport: s.transport, configDir: s.configDir, backups: s.backups }), /two histories/);
});

test('rejects bad ids and relative server paths', () => {
  const opts = { project: '.', host: 'box', transport: null, configDir: os.tmpdir() };
  assert.throws(() => move({ ...opts, id: 'x; rm -rf /', dir: '/srv' }), /not a session id/);
  assert.throws(() => move({ ...opts, id: ID, dir: 'srv' }), /absolute Linux path/);
});
