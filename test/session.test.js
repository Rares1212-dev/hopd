// End to end: remote.sh runs locally through bash with a temp HOME standing in for the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { move, back, undo } from '../src/session.js';
import { SCRIPT, check } from '../src/transport.js';
import { slugOf } from '../src/paths.js';
import { awayRecord } from '../src/lock.js';
import { tempDir } from './helpers.js';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const skip = process.platform === 'win32' && 'the server side is Linux; covered on Linux and macOS';

function localServer(home) {
  return {
    run: args => check(spawnSync('bash', ['-s', '--', ...args], { input: SCRIPT, encoding: 'utf8', env: { ...process.env, HOME: home, HOPD_NAME: `hopd-test-${process.pid}` } }), args[0]).stdout,
    put: (local, remote) => fs.copyFileSync(local, remote),
    get: (remote, local) => fs.copyFileSync(remote, local),
  };
}

// Lets one remote command finish, then reports the connection as lost.
function dropAfter(transport, command) {
  let dropped = false;
  return {
    ...transport,
    run(args) {
      const out = transport.run(args);
      if (args[0] === command && !dropped) { dropped = true; throw new Error('connection lost'); }
      return out;
    },
  };
}

function setup() {
  const root = tempDir('hopd-e2e-');
  const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const project = path.join(root, 'laptop', 'my app');
  write(path.join(project, 'a.txt'), 'one');
  write(path.join(project, 'src', 'b.js'), 'b');
  write(path.join(project, '-odd name.txt'), 'odd');
  write(path.join(project, '.env'), 'KEY=laptop');
  write(path.join(project, 'node_modules', 'x', 'i.js'), 'dep');
  write(path.join(root, 'laptop', 'notes', 'n.md'), 'note');
  write(path.join(project, 'hopd.json'), JSON.stringify({ take: ['../notes'] }));
  const configDir = path.join(root, 'laptop', '.claude');
  const transcript = path.join(configDir, 'projects', slugOf(project), `${ID}.jsonl`);
  write(transcript, JSON.stringify({ uuid: 'u1', cwd: project, file: `${project}/src/b.js` }) + '\n');
  const home = path.join(root, 'server');
  const dir = path.join(home, 'projects', 'my-app');
  fs.mkdirSync(home);
  const s = {
    root, write, project, configDir, transcript, home, dir,
    transport: localServer(home),
    backups: path.join(root, 'laptop', 'backups'),
    there: (...p) => path.join(dir, ...p),
    here: (...p) => path.join(project, ...p),
    read: p => fs.readFileSync(p, 'utf8'),
    serverConv: path.join(home, '.claude', 'projects', slugOf(dir), `${ID}.jsonl`),
  };
  s.move = (extra = {}) => move({ project, id: ID, host: 'box', dir, transport: s.transport, configDir, ...extra });
  s.back = (extra = {}) => back({ id: ID, transport: s.transport, configDir, backups: s.backups, ...extra });
  return s;
}

test('move, work on the server, back, undo', { skip }, () => {
  const s = setup();

  s.move();
  assert.equal(s.read(s.there('src', 'b.js')), 'b');
  assert.equal(s.read(s.there('-odd name.txt')), 'odd');
  assert.ok(!fs.existsSync(s.there('.env')));
  assert.ok(!fs.existsSync(s.there('node_modules')));
  assert.equal(s.read(path.join(s.home, 'hopd-extra', 'notes', 'n.md')), 'note');
  assert.equal(JSON.parse(s.read(s.serverConv)).file, `${s.dir}/src/b.js`);
  assert.ok(!fs.existsSync(s.transcript), 'local copy is parked');
  assert.throws(() => s.move(), /run "hopd back" first/);

  s.write(s.there('a.txt'), 'two');
  fs.rmSync(s.there('src'), { recursive: true });
  s.write(s.there('c.txt'), 'new');
  s.write(s.there('.env'), 'KEY=server');
  s.write(path.join(s.home, 'hopd-extra', 'notes', 'n.md'), 'note edited');
  fs.appendFileSync(s.serverConv, JSON.stringify({ uuid: 'u2', cwd: s.dir }) + '\n');

  const r = s.back();
  assert.deepEqual(r.send.sort(), ['[notes] n.md', 'a.txt', 'c.txt']);
  assert.deepEqual(r.remove, ['src/b.js']);
  assert.equal(s.read(s.here('a.txt')), 'two');
  assert.equal(s.read(s.here('c.txt')), 'new');
  assert.ok(!fs.existsSync(s.here('src')));
  assert.equal(s.read(s.here('.env')), 'KEY=laptop');
  assert.ok(fs.existsSync(s.here('node_modules', 'x', 'i.js')));
  assert.equal(s.read(path.join(s.root, 'laptop', 'notes', 'n.md')), 'note edited');
  assert.ok(!fs.existsSync(s.there('.env')), 'secrets are wiped on the server');
  const conv = s.read(s.transcript).trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(conv.map(l => l.cwd), [s.project, s.project]);
  assert.equal(awayRecord(s.configDir, ID), null);

  undo({ backups: s.backups });
  assert.equal(s.read(s.here('a.txt')), 'one');
  assert.equal(s.read(s.here('src', 'b.js')), 'b');
  assert.ok(!fs.existsSync(s.here('c.txt')));
  assert.equal(s.read(path.join(s.root, 'laptop', 'notes', 'n.md')), 'note');
  assert.ok(!fs.existsSync(s.transcript));
  assert.ok(fs.existsSync(`${s.transcript}.away`));
  assert.equal(awayRecord(s.configDir, ID).host, 'box');
  assert.throws(() => undo({ backups: s.backups }), /nothing to undo/);
});

test('only changed files travel, and a dry run changes nothing', { skip }, () => {
  const s = setup();
  s.move();
  s.back();
  assert.deepEqual(s.move({ dryRun: true }).send, []);

  s.write(s.here('a.txt'), 'changed');
  fs.rmSync(s.here('-odd name.txt'));
  const preview = s.move({ dryRun: true });
  assert.deepEqual(preview.send, ['a.txt']);
  assert.deepEqual(preview.remove, ['-odd name.txt']);
  assert.equal(s.read(s.there('a.txt')), 'one', 'dry run touched the server');
  assert.ok(fs.existsSync(s.transcript), 'dry run parked the session');

  const r = s.move();
  assert.deepEqual(r.send, ['a.txt']);
  assert.equal(s.read(s.there('a.txt')), 'changed');
  assert.ok(!fs.existsSync(s.there('-odd name.txt')));
});

test('a move interrupted after the server applied it can simply be rerun', { skip }, () => {
  const s = setup();
  assert.throws(() => s.move({ transport: dropAfter(s.transport, 'apply') }), /connection lost/);
  assert.ok(fs.existsSync(s.transcript), 'not parked yet');
  const r = s.move();
  assert.deepEqual(r.send, []);
  assert.ok(!fs.existsSync(s.transcript));
});

test('a back interrupted during download leaves the laptop untouched', { skip }, () => {
  const s = setup();
  s.move();
  s.write(s.there('a.txt'), 'two');
  // The reply never reaches the laptop; the server sweeps such files after a day, the test right away.
  const replies = [];
  const recording = { ...s.transport, run: args => { if (args[0] === 'pack') replies.push(args[2]); return s.transport.run(args); } };
  assert.throws(() => s.back({ transport: dropAfter(recording, 'pack') }), /connection lost/);
  for (const file of replies) fs.rmSync(file, { force: true });
  assert.equal(s.read(s.here('a.txt')), 'one');
  s.back();
  assert.equal(s.read(s.here('a.txt')), 'two');
});

test('a back interrupted at the end can be rerun, and undo still reaches the original', { skip }, () => {
  const s = setup();
  s.move();
  s.write(s.there('a.txt'), 'two');
  s.write(s.there('.env'), 'KEY=server');
  assert.throws(() => s.back({ transport: dropAfter(s.transport, 'wipe_env') }), /connection lost/);
  assert.ok(awayRecord(s.configDir, ID).returning, 'still marked as coming back');

  s.write(s.there('.env'), 'KEY=server');
  s.back();
  assert.ok(!fs.existsSync(s.there('.env')));
  assert.equal(awayRecord(s.configDir, ID), null);

  undo({ backups: s.backups });
  assert.equal(s.read(s.here('a.txt')), 'one');
  assert.ok(fs.existsSync(`${s.transcript}.away`));
});

test('a rerun after an interrupted back is not mistaken for a second history', { skip }, () => {
  const s = setup();
  s.move();
  s.write(s.there('a.txt'), 'two');
  const rec = awayRecord(s.configDir, ID);
  fs.writeFileSync(path.join(s.configDir, 'hopd-away', `${ID}.json`), JSON.stringify({ ...rec, returning: path.join(s.backups, 'gone') }));
  fs.writeFileSync(s.transcript, '{"uuid":"u1"}\n');
  s.back();
  assert.equal(s.read(s.here('a.txt')), 'two');
});

test('undo refuses to throw away work done after back', { skip }, () => {
  const s = setup();
  s.move();
  s.write(s.there('a.txt'), 'two');
  s.back();
  s.write(s.here('a.txt'), 'my later edit');
  assert.throws(() => undo({ backups: s.backups }), /changed after "hopd back"/);
  assert.equal(s.read(s.here('a.txt')), 'my later edit');
  undo({ backups: s.backups, force: true });
  assert.equal(s.read(s.here('a.txt')), 'one');
});

test('old backups are pruned', { skip }, () => {
  const s = setup();
  for (let i = 0; i < 4; i++) {
    s.move();
    s.write(s.there('a.txt'), `v${i}`);
    s.back({ keepBackups: 2 });
  }
  assert.equal(fs.readdirSync(s.backups).length, 2);
});

test('moving again refuses to overwrite steps that only exist on the server', { skip }, () => {
  const s = setup();
  s.move();
  s.back();
  fs.appendFileSync(s.serverConv, JSON.stringify({ uuid: 'only-there' }) + '\n');
  assert.throws(() => s.move(), /never came back/);
  s.move({ force: true });
});

test('back refuses when the session was also used here while away', { skip }, () => {
  const s = setup();
  s.move();
  fs.writeFileSync(s.transcript, '{"uuid":"local"}\n');
  assert.throws(() => s.back(), /two histories/);
});

test('rejects bad ids and relative server paths', () => {
  const opts = { project: '.', host: 'box', transport: null, configDir: os.tmpdir() };
  assert.throws(() => move({ ...opts, id: 'x; rm -rf /', dir: '/srv' }), /not a session id/);
  assert.throws(() => move({ ...opts, id: ID, dir: 'srv' }), /absolute Linux path/);
});
