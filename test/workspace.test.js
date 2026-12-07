import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { workspace, leavesSession } from '../src/workspace.js';
import { tempDir } from './helpers.js';

const hasGit = spawnSync('git', ['--version']).status === 0;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function setup() {
  const root = tempDir('hopd-ws-');
  const project = path.join(root, 'app');
  const configDir = path.join(root, 'config');
  const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  write(path.join(project, 'src', 'login.ts'), 'export const login = 1;\n');
  write(path.join(project, 'src', 'pages', 'Home.tsx'), 'home\n');
  write(path.join(project, 'node_modules', 'x', 'login.js'), 'dependency\n');
  write(path.join(project, '.claude', 'commands', 'deploy.md'), '---\ndescription: Ship to production\n---\nDeploy it.');
  write(path.join(project, '.claude', 'commands', 'db', 'reset.md'), 'Reset the local database.');
  write(path.join(configDir, 'skills', 'brand', 'SKILL.md'), '---\nname: brand\ndescription: "Use our brand colours"\n---\n');
  return { ws: workspace({ project, configDir, home: path.join(root, 'hopd') }), project, root };
}

test('commands: the project and user ones, then the built-in ones', () => {
  const { ws } = setup();
  const list = ws.commands();
  assert.deepEqual(list.slice(0, 3), [
    { name: 'brand', description: 'Use our brand colours', screen: false },
    { name: 'db:reset', description: 'Reset the local database.', screen: false },
    { name: 'deploy', description: 'Ship to production', screen: false },
  ]);
  assert.ok(list.find(c => c.name === 'rewind').screen, 'rewind opens a menu');
  assert.ok(!list.some(c => c.name === 'clear'));
});

test('commands that would leave the session are recognised', () => {
  for (const t of ['/clear', ' /resume abc', '/EXIT']) assert.ok(leavesSession(t), t);
  for (const t of ['/compact', 'clear the cache', 'please /clear']) assert.ok(!leavesSession(t), t);
});

test('files: best match first, dependencies left out', () => {
  const { ws } = setup();
  assert.deepEqual(ws.files('login'), ['src/login.ts']);
  assert.equal(ws.files('home')[0], 'src/pages/Home.tsx');
  assert.deepEqual(ws.files('spH'), ['src/pages/Home.tsx'], 'letters in order');
});

test('changes: the diff since the last commit, new files included', { skip: !hasGit && 'needs git' }, () => {
  const { ws, project } = setup();
  assert.deepEqual(ws.changes(), { git: false, files: [] });
  const run = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project });
  run('init', '-q');
  fs.writeFileSync(path.join(project, '.gitignore'), 'node_modules\n');
  run('add', '.');
  run('commit', '-qm', 'start');
  fs.writeFileSync(path.join(project, 'src', 'login.ts'), 'export const login = 2;\n');
  fs.writeFileSync(path.join(project, 'NEW.md'), 'hello\n');
  const { git, files } = ws.changes();
  assert.ok(git);
  const login = files.find(f => f.file === 'src/login.ts');
  assert.deepEqual([login.status, login.added, login.removed], ['modified', 1, 1]);
  assert.match(login.diff, /^@@/);
  assert.deepEqual(files.find(f => f.file === 'NEW.md'), { file: 'NEW.md', status: 'added', added: 1, removed: 0, diff: '+hello' });
});

test('photos: only real pictures are kept, and read back by name', () => {
  const { ws, root } = setup();
  assert.equal(ws.saveImage(Buffer.from('<script>')), null);
  const file = ws.saveImage(PNG);
  assert.equal(path.dirname(file), path.join(root, 'hopd', 'uploads'));
  assert.match(path.basename(file), /^\d{14}-[0-9a-f]{8}\.png$/);
  assert.deepEqual(ws.image(path.basename(file)), { type: 'image/png', body: PNG });
  for (const bad of ['../hopd/settings.json', 'x.png/..', 'nope.png']) assert.equal(ws.image(bad), null, bad);
});

test('files from the phone: documents and text only, named safely', () => {
  const root = tempDir('hopd-ws-files-');
  const ws = workspace({ project: root, configDir: root, home: path.join(root, 'hopd') });
  const pdf = ws.saveFile(Buffer.from('%PDF-1.7 body'), 'Quote for client (final).pdf');
  assert.match(path.basename(pdf), /^\d{14}-[0-9a-f]{8}-Quote-for-client-final\.pdf$/);
  assert.equal(ws.saveFile(Buffer.from('MZ binary'), 'notes.pdf'), null, 'not really a PDF');
  assert.equal(ws.saveFile(Buffer.from([0x41, 0x00, 0x42]), 'data.txt'), null, 'binary behind a text name');
  assert.equal(ws.saveFile(Buffer.from('echo hi'), 'run.exe'), null);
  assert.equal(ws.saveFile(Buffer.from('x'), '../../.bashrc'), null);
  assert.ok(ws.saveFile(Buffer.from('a,b\n1,2\n'), '../../evil/data.csv').endsWith('-data.csv'), 'only the name is kept');
});
