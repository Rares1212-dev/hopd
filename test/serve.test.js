// `hopd serve` end to end: real tmux, a stand-in for Claude, the phone API over HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { serve } from '../src/serve.js';
import { slugOf } from '../src/paths.js';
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
  const token = fs.readFileSync(path.join(home, 'token'), 'utf8');
  const base = `http://127.0.0.1:${server.address().port}/${token}`;
  try {
    assert.equal(fs.statSync(path.join(home, 'token')).mode & 0o077, 0, 'token is private');
    const settings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
    assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /hopd-hook\.js"$/);

    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.running, true, 'Claude starts with the server');
    assert.deepEqual(state.messages.map(m => m.text), ['ready when you are']);

    await fetch(`${base}/api/send`, { method: 'POST', body: JSON.stringify({ text: 'hello' }) });
    await sleep(300);
    assert.match((await (await fetch(`${base}/api/terminal`)).json()).text, /got: hello/);

    await fetch(`${base}/api/kill`, { method: 'POST', body: '{}' });
    const stopped = await (await fetch(`${base}/api/state`)).json();
    assert.equal(stopped.running, false);
    assert.equal(stopped.killed, true);

    await fetch(`${base}/api/start`, { method: 'POST', body: '{}' });
    assert.equal((await (await fetch(`${base}/api/state`)).json()).running, true);
  } finally {
    await fetch(`${base}/api/kill`, { method: 'POST', body: '{}' });
    server.close();
  }
});
