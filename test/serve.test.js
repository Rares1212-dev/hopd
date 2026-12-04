// `hopd serve` end to end: real tmux, a stand-in for Claude, the phone API over HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { serve } from '../src/serve.js';
import { slugOf } from '../src/paths.js';
import { devices } from '../src/devices.js';
import { tempDir } from './helpers.js';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const hasTmux = process.platform !== 'win32' && spawnSync('tmux', ['-V']).status === 0;

test('serves the phone and drives Claude', { skip: !hasTmux && 'needs tmux' }, async () => {
  const root = tempDir('hopd-serve-');
  const project = path.join(root, 'app');
  const home = path.join(root, 'hopd');
  const configDir = path.join(root, 'claude-config');
  const fake = path.join(root, 'claude');
  fs.mkdirSync(project);
  fs.writeFileSync(fake, '#!/usr/bin/env bash\nwhile true; do printf "❯ "; IFS= read -r line; echo "got: $line"; done\n', { mode: 0o755 });
  const transcript = path.join(configDir, 'projects', slugOf(project), `${ID}.jsonl`);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { content: 'ready when you are' } }) + '\n');

  const server = await serve({ project, id: ID, port: 0, home, configDir, command: fake, name: `hopd-serve-test-${process.pid}` });
  const base = `http://127.0.0.1:${server.address().port}`;
  const paired = await fetch(`${base}/pair/${devices(home).newCode()}`, { redirect: 'manual' });
  const headers = { cookie: paired.headers.get('set-cookie').split(';')[0] };
  const get = async p => (await fetch(base + p, { headers })).json();
  const post = p => fetch(base + p, { method: 'POST', body: '{}', headers });
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
    assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /hopd-hook\.js"$/);

    const state = await get('/api/state');
    assert.equal(state.running, true, 'Claude starts with the server');
    assert.deepEqual(state.messages.map(m => m.text), ['ready when you are']);

    await fetch(`${base}/api/send`, { method: 'POST', body: JSON.stringify({ text: 'hello' }), headers });
    await sleep(300);
    assert.match((await get('/api/terminal')).text, /got: hello/);
    await fetch(`${base}/api/keys`, { method: 'POST', body: JSON.stringify({ keys: ['Escape'] }), headers });
    assert.equal((await get('/api/state')).running, true, 'a key press never stops Claude');
    await fetch(`${base}/api/resize`, { method: 'POST', body: JSON.stringify({ cols: 40, rows: 15 }), headers });
    const narrow = (await get('/api/terminal')).text.split('\n').map(l => l.replaceAll('\x1b', '').replace(/\[[\d;]*m/g, ''));
    assert.ok(narrow.every(l => l.length <= 40), 'the terminal takes the phone\'s width');

    await post('/api/kill');
    const stopped = await get('/api/state');
    assert.equal(stopped.running, false);
    assert.equal(stopped.killed, true);

    await post('/api/start');
    assert.equal((await get('/api/state')).running, true);
  } finally {
    await post('/api/kill');
    server.close();
  }
});
