import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { livePid, awayRecord, park, unpark, divergedLocally } from '../src/lock.js';

const ID = '11111111-2222-3333-4444-555555555555';
const SLUG = 'C--work-app';
let config, file;

beforeEach(() => {
  config = fs.mkdtempSync(path.join(os.tmpdir(), 'hopd-lock-'));
  file = path.join(config, 'projects', SLUG, `${ID}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"uuid":"a"}\n');
});

const register = (pid, sessionId = ID) => {
  fs.mkdirSync(path.join(config, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(config, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId }));
};

test('finds the live process that has the session open', () => {
  register(process.pid);
  assert.equal(livePid(config, ID), process.pid);
});

test('ignores other sessions, dead processes and broken entries', () => {
  register(process.pid, 'other');
  register(2 ** 22 + 7);
  fs.writeFileSync(path.join(config, 'sessions', '99.json'), '{not json');
  assert.equal(livePid(config, ID), null);
});

test('no sessions folder means nothing is live', () => {
  assert.equal(livePid(config, ID), null);
});

test('park hides the transcript and records where it went', () => {
  park(config, SLUG, ID, { host: 'me@box', dst: '/srv/app' });
  assert.ok(!fs.existsSync(file));
  assert.ok(fs.existsSync(`${file}.away`));
  const rec = awayRecord(config, ID);
  assert.equal(rec.host, 'me@box');
  assert.equal(rec.slug, SLUG);
  assert.ok(!Number.isNaN(Date.parse(rec.movedAt)));
  assert.equal(divergedLocally(config, SLUG, ID), false);
});

test('using the session here while away counts as a second history', () => {
  park(config, SLUG, ID, { host: 'me@box', dst: '/srv/app' });
  fs.writeFileSync(file, '{"uuid":"b"}\n');
  assert.equal(divergedLocally(config, SLUG, ID), true);
});

test('unpark clears the record and the parked copy', () => {
  park(config, SLUG, ID, { host: 'me@box', dst: '/srv/app' });
  unpark(config, SLUG, ID);
  assert.equal(awayRecord(config, ID), null);
  assert.ok(!fs.existsSync(`${file}.away`));
});
