import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';

let root, project;
const write = obj => fs.writeFileSync(path.join(project, 'hopd.json'), typeof obj === 'string' ? obj : JSON.stringify(obj));
const dir = name => { const p = path.join(root, name); fs.mkdirSync(p, { recursive: true }); return p; };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hopd-config-'));
  project = dir('app');
});

test('without hopd.json the safe defaults apply', () => {
  const c = loadConfig(project);
  assert.equal(c.env, 'no');
  assert.equal(c.approvals, 'normal');
  assert.deepEqual(c.take, []);
  assert.equal(c.skip.size, 0);
});

test('extra folders resolve relative to the project and get unique names', () => {
  dir('a/photos'); dir('b/photos'); dir('my notes');
  write({ take: ['../a/photos', '../b/photos', '../my notes'] });
  assert.deepEqual(loadConfig(project).take.map(t => t.name), ['photos', 'photos_2', 'my_notes']);
});

test('skip becomes a set', () => {
  write({ skip: ['big.zip', 'renders'] });
  assert.ok(loadConfig(project).skip.has('renders'));
});

for (const [label, body, message] of [
  ['broken JSON', '{ take: ', /not valid JSON/],
  ['an array', '[]', /must be an object/],
  ['a typo in a key', { evn: 'yes' }, /unknown key "evn"/],
  ['a bad env value', { env: 'maybe' }, /"env"/],
  ['a bad approvals value', { approvals: 'none' }, /"approvals"/],
  ['take as a string', { take: '../x' }, /"take"/],
  ['a missing folder', { take: ['../nope'] }, /folder not found/],
  ['the project itself', { take: ['.'] }, /project itself/],
  ['watch as a number', { watch: 5 }, /"watch"/],
]) {
  test(`rejects ${label}`, () => {
    write(body);
    assert.throws(() => loadConfig(project), message);
  });
}
