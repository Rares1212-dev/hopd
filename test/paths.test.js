import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rewritePaths, rewriteSlug, slugOf, leftoverWindowsPaths } from '../src/paths.js';

const WIN = 'C:\\Users\\Ana\\Desktop\\my app';
const LINUX = '/home/ubuntu/projects/my-app';
const json = obj => JSON.stringify(obj);
const toLinux = text => rewritePaths(text, [{ from: WIN, to: LINUX }]);

test('slug matches Claude Code folder naming', () => {
  assert.equal(slugOf('C:\\Users\\Ana\\Desktop\\my app'), 'C--Users-Ana-Desktop-my-app');
  assert.equal(slugOf('/home/ubuntu/projects/my-app'), '-home-ubuntu-projects-my-app');
});

test('JSON-escaped Windows path and subpath become Linux', () => {
  const { text, count } = toLinux(json({ file: `${WIN}\\src\\index.js` }));
  assert.equal(JSON.parse(text).file, `${LINUX}/src/index.js`);
  assert.equal(count, 1);
});

test('forward-slash and Git Bash spellings are rewritten too', () => {
  const { text } = toLinux(json({ a: 'C:/Users/Ana/Desktop/my app/a.txt', b: '/c/Users/Ana/Desktop/my app/b.txt' }));
  assert.deepEqual(JSON.parse(text), { a: `${LINUX}/a.txt`, b: `${LINUX}/b.txt` });
});

test('subfolders with spaces keep their names', () => {
  const { text } = toLinux(json({ f: `${WIN}\\new folder\\x.md` }));
  assert.equal(JSON.parse(text).f, `${LINUX}/new folder/x.md`);
});

test('escape sequences after a path are not touched', () => {
  const original = json({ out: `${WIN}\\a.txt\nnext line\tend` });
  const parsed = JSON.parse(toLinux(original).text);
  assert.equal(parsed.out, `${LINUX}/a.txt\nnext line\tend`);
});

test('a sibling folder sharing a prefix is left alone', () => {
  const { text, count } = toLinux(json({ f: `${WIN}2\\x.js` }));
  assert.equal(JSON.parse(text).f, `${WIN}2\\x.js`);
  assert.equal(count, 0);
});

test('a second path in the same sentence is not swallowed', () => {
  const { text } = toLinux(json({ m: `see ${WIN}\\a.txt then D:\\other\\b.txt` }));
  assert.equal(JSON.parse(text).m, `see ${LINUX}/a.txt then D:\\other\\b.txt`);
});

test('nested mapping wins over its parent', () => {
  const { text } = rewritePaths(json({ a: `${WIN}\\x`, c: 'C:\\Users\\Ana\\.claude\\projects\\p' }), [
    { from: 'C:\\Users\\Ana', to: '/home/ubuntu' },
    { from: WIN, to: LINUX },
    { from: 'C:\\Users\\Ana\\.claude', to: '/home/ubuntu/.claude' },
  ]);
  assert.deepEqual(JSON.parse(text), { a: `${LINUX}/x`, c: '/home/ubuntu/.claude/projects/p' });
});

test('round trip Windows -> Linux -> Windows restores every path', () => {
  const original = json({
    a: `${WIN}\\src\\deep\\file name.ts`,
    b: 'C:/Users/Ana/Desktop/my app/README.md',
    c: `${WIN}`,
  });
  const there = toLinux(original).text;
  const back = rewritePaths(there, [{ from: LINUX, to: WIN }]).text;
  const p = JSON.parse(back);
  assert.equal(p.a, `${WIN}\\src\\deep\\file name.ts`);
  assert.equal(p.b, `${WIN}\\README.md`); // forward-slash spelling comes back canonical
  assert.equal(p.c, WIN);
  assert.equal(leftoverWindowsPaths(there), 0);
});

test('Linux to Linux keeps forward slashes', () => {
  const { text } = rewritePaths(json({ f: '/Users/ana/code/app/src/x.py' }), [{ from: '/Users/ana/code/app', to: LINUX }]);
  assert.equal(JSON.parse(text).f, `${LINUX}/src/x.py`);
});

test('slug rewrite counts occurrences', () => {
  const { text, count } = rewriteSlug('x C--Users-Ana-Desktop-my-app y C--Users-Ana-Desktop-my-app', WIN, LINUX);
  assert.equal(count, 2);
  assert.ok(text.includes('-home-ubuntu-projects-my-app'));
});
