// After a move: install hopd on the "server", start it under tmux, reach the phone API, stop it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { launch, runningSession } from '../src/launch.js';
import { SCRIPT, check } from '../src/transport.js';
import { tempDir } from './helpers.js';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const hasTmux = process.platform !== 'win32' && spawnSync('tmux', ['-V']).status === 0;

test('installs hopd on the server and starts the phone link', { skip: !hasTmux && 'needs tmux' }, async () => {
  const root = tempDir('hopd-launch-');
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  const dir = path.join(home, 'projects', 'app');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), '#!/usr/bin/env bash\nwhile true; do printf "❯ "; IFS= read -r line; done\n', { mode: 0o755 });
  // Only our stand-in Claude and node: no real tunnel, no real Claude.
  const env = {
    HOME: home,
    PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOPD_NAME: `hopd-launch-${process.pid}`,
    HOPD_NO_SYSTEMD: '1',
  };
  const run = args => check(spawnSync('bash', ['-s', '--', ...args], { input: SCRIPT, encoding: 'utf8', env }), args[0]).stdout;
  const server = { run, put: (local, remote) => fs.copyFileSync(local, remote) };
  const port = 20000 + (process.pid % 20000);

  try {
    const link = launch(server, { id: ID, dir, port });
    assert.equal(link.how, 'tmux');
    assert.equal(link.url, null, 'no tunnel without cloudflared');
    assert.ok(fs.existsSync(path.join(home, '.hopd', 'app', 'bin', 'hopd.js')));
    assert.ok(!fs.existsSync(path.join(home, '.hopd', 'app', 'test')), 'only what runs is installed');

    const paired = await fetch(link.local, { redirect: 'manual' });
    assert.equal(paired.status, 303, 'the link pairs this phone');
    const headers = { cookie: paired.headers.get('set-cookie').split(';')[0] };
    assert.equal((await fetch(link.local, { redirect: 'manual' })).status, 403, 'and only this one');
    const origin = new URL(link.local).origin;
    let state;
    for (let i = 0; i < 40 && !state?.running; i++) {
      state = await (await fetch(`${origin}/api/state`, { headers })).json();
      if (!state.running) await sleep(250);
    }
    assert.equal(state.running, true, 'Claude runs on the server');

    assert.match(run(['phones', '--list']), /^[0-9a-f]{6} {2}browser /);
    assert.equal(run(['phones', '--revoke', 'all']).trim(), 'all phones removed');
    assert.equal((await fetch(`${origin}/api/state`, { headers })).status, 404, 'revoked from the laptop');
    const log = run(['activity']).trim().split('\n').map(l => l.slice(18));
    assert.deepEqual(log.slice(-3), ['a phone was paired (browser)', 'a spent or wrong pairing link was opened (from 127.0.0.1)', 'phone all was removed']);

    // Installing again swaps the app in place while it runs.
    launch(server, { id: ID, dir, port });
    assert.deepEqual(fs.readdirSync(path.join(home, '.hopd')).filter(f => f.startsWith('app')), ['app']);
  } finally {
    run(['stop_services']);
  }
  assert.notEqual(spawnSync('tmux', ['has-session', '-t', `hopd-launch-${process.pid}-serve`]).status, 0, 'stopped');
});

test('one session runs on a server: another waits for --force, and bringing one home leaves the other running', { skip: !hasTmux && 'needs tmux' }, () => {
  const root = tempDir('hopd-one-');
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  const dir = path.join(home, 'projects', 'app');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), '#!/usr/bin/env bash\nwhile true; do printf "❯ "; IFS= read -r line; done\n', { mode: 0o755 });
  const env = {
    HOME: home,
    PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOPD_NAME: `hopd-one-${process.pid}`,
    HOPD_NO_SYSTEMD: '1',
  };
  const call = args => spawnSync('bash', ['-s', '--', ...args], { input: SCRIPT, encoding: 'utf8', env });
  const run = args => check(call(args), args[0]).stdout;
  const server = { run, put: (local, remote) => fs.copyFileSync(local, remote) };
  const port = 20000 + ((process.pid + 7) % 20000);
  const other = '1b4e28ba-2fa1-11d2-883f-0016d3cca427';
  try {
    assert.equal(runningSession(server), null, 'nothing runs yet');
    launch(server, { id: ID, dir, port });
    assert.deepEqual(runningSession(server), { id: ID, dir });

    const refused = call(['start_services', other, dir, String(port + 1)]);
    assert.equal(refused.status, 6);
    assert.match(refused.stderr, new RegExp(`another session runs on the server: ${ID}`));
    assert.deepEqual(runningSession(server), { id: ID, dir }, 'the first one is untouched');

    // Bringing the other session home packs it without stopping the one that runs.
    const conv = path.join(home, '.claude', 'projects', 'slug');
    fs.mkdirSync(conv, { recursive: true });
    fs.writeFileSync(path.join(conv, `${other}.jsonl`), '{}\n');
    const work = fs.mkdtempSync(path.join(root, 'pack-'));
    fs.mkdirSync(path.join(work, 'trees', '0'), { recursive: true });
    fs.writeFileSync(path.join(work, 'trees', '0', 'dir'), dir);
    fs.writeFileSync(path.join(work, 'trees', '0', 'send'), '');
    const request = path.join(root, 'request.tar');
    check(spawnSync('tar', ['-cf', request, '-C', work, '.']), 'tar');
    run(['pack', request, path.join(root, 'reply.tar'), 'slug', other]);
    assert.deepEqual(runningSession(server), { id: ID, dir }, 'still running');

    launch(server, { id: other, dir, port: port + 1, force: true });
    assert.deepEqual(runningSession(server), { id: other, dir }, '--force takes over');
  } finally {
    run(['stop_services']);
  }
});
