import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeFilter, staleFiles, parentDirs } from '../src/files.js';

test('filter leaves node_modules, skipped names and secrets at home', () => {
  const keep = makeFilter({ skip: new Set(['big.zip']), env: 'no' });
  assert.equal(keep('src/a.js'), true);
  assert.equal(keep('web/node_modules/x/i.js'), false);
  assert.equal(keep('assets/big.zip'), false);
  assert.equal(keep('.env'), false);
  assert.equal(keep('api/.env.local'), false);
  assert.equal(keep('.env.example'), true);
});

test('env "yes" carries secrets', () => {
  assert.equal(makeFilter({ env: 'yes' })('.env'), true);
});

test('stale files are those that disappeared', () => {
  assert.deepEqual(staleFiles(['a', 'b/c', 'd'], ['a', 'd']), ['b/c']);
});

test('parent folders come deepest first', () => {
  assert.deepEqual(parentDirs(['a/b/c.txt', 'a/d.txt', 'e.txt']), ['a/b', 'a']);
});
