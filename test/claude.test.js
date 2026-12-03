// Drives a real tmux session with a stand-in for Claude Code that echoes what it reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { claudeSession } from '../src/claude.js';
import { tempDir } from './helpers.js';

const hasTmux = process.platform !== 'win32' && spawnSync('tmux', ['-V']).status === 0;

test('start, send, stop', { skip: !hasTmux && 'needs tmux' }, async () => {
  const dir = tempDir('hopd-claude-');
  const fake = path.join(dir, 'claude');
  fs.writeFileSync(fake, '#!/usr/bin/env bash\necho "args: $*"\nwhile true; do printf "❯ "; IFS= read -r line; echo "got: $line"; done\n', { mode: 0o755 });
  const killed = path.join(dir, 'killed');
  fs.writeFileSync(killed, '');
  const claude = claudeSession({ project: dir, id: 'abc', killed, name: `hopd-test-${process.pid}`, command: fake });

  try {
    await claude.start();
    assert.ok(claude.running());
    assert.ok(!claude.killed(), 'starting clears the kill switch');
    assert.match(claude.screen(), /args: --resume abc/);

    await claude.send('hello\n  world');
    await sleep(300);
    assert.match(claude.screen(), /got: hello world/);
  } finally {
    claude.stop();
  }
  assert.ok(!claude.running());
  assert.ok(claude.killed());
});
