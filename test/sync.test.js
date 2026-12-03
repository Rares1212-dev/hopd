import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hashFile, parseSurvey, plan } from '../src/sync.js';
import { tempDir } from './helpers.js';

const H = c => c.repeat(64);

test('hash matches sha256sum', () => {
  const file = path.join(tempDir('hopd-sync-'), 'x');
  fs.writeFileSync(file, 'hello\n');
  assert.equal(hashFile(file), '5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03');
  assert.equal(hashFile(`${file}-missing`), '');
});

test('survey output splits into home, step ids and one manifest per folder', () => {
  const out = [
    '/home/ana',
    '"uuid":"a" "uuid":"b" ',
    '@@ /srv/app',
    `${H('1')}  src/a.js`,
    `${H('2')}  dir with space/b.txt`,
    '@@ hopd-extra/notes',
    '',
  ].join('\n');
  const { home, seen, trees } = parseSurvey(out);
  assert.equal(home, '/home/ana');
  assert.deepEqual(seen, ['"uuid":"a"', '"uuid":"b"']);
  assert.equal(trees.length, 2);
  assert.equal(trees[0].get('dir with space/b.txt'), H('2'));
  assert.equal(trees[1].size, 0);
});

test('plan sends new and changed files and mirrors deletions', () => {
  const source = new Map([['same', H('a')], ['changed', H('b')], ['new', H('c')]]);
  const target = new Map([['same', H('a')], ['changed', H('x')], ['gone', H('d')]]);
  assert.deepEqual(plan(source, target, { mirror: true }), { send: ['changed', 'new'], remove: ['gone'] });
  assert.deepEqual(plan(source, target, { mirror: false }).remove, []);
});
