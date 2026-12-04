import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { awayNotice } from '../src/notice.js';
import { tempDir } from './helpers.js';

const HOPD = fileURLToPath(new URL('../bin/hopd.js', import.meta.url));
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

test('speaks up only in the folder whose session is away', () => {
  const root = tempDir('hopd-notice-');
  const away = [{ id: ID, project: path.join(root, 'app'), host: 'me@box', dir: '/home/me/app' }];
  const notice = awayNotice(away, path.join(root, 'app'));
  assert.match(notice.systemMessage, /me@box:\/home\/me\/app/);
  assert.equal(notice.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.equal(awayNotice(away, path.join(root, 'other')), null);
  assert.equal(awayNotice([], root), null);
});

test('the hook command reads Claude Code\'s input and never fails', () => {
  const root = tempDir('hopd-notice-');
  const configDir = path.join(root, 'claude');
  const project = path.join(root, 'app');
  fs.mkdirSync(path.join(configDir, 'hopd-away'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'hopd-away', `${ID}.json`), JSON.stringify({ project, host: 'me@box', dir: '/srv/app' }));
  const run = input => spawnSync(process.execPath, [HOPD, 'notice'], { input, encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: configDir } });

  const here = run(JSON.stringify({ hook_event_name: 'SessionStart', cwd: project }));
  assert.equal(here.status, 0);
  assert.match(JSON.parse(here.stdout).systemMessage, /hopd back/);
  const elsewhere = run(JSON.stringify({ cwd: root }));
  assert.equal(elsewhere.status, 0);
  assert.equal(elsewhere.stdout, '');
  assert.equal(run('not json').status, 0);
});
