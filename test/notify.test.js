import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watcher, askText } from '../src/notify.js';

const look = (over = {}) => ({ busy: false, pending: [], plan: null, lastReply: () => 'All tests pass.', ...over });

test('says nothing about what was already there when it starts', () => {
  const tick = watcher();
  assert.deepEqual(tick(look({ pending: [{ id: 'a', tool: 'Bash', input: { command: 'ls' } }] })), []);
});

test('a new request, question or plan buzzes once', () => {
  const tick = watcher();
  tick(look({ busy: true }));
  const ask = { id: 'b', tool: 'Bash', input: { command: 'npm publish' } };
  assert.deepEqual(tick(look({ busy: true, pending: [ask] })), [{ title: 'Claude wants to use Bash', body: 'npm publish', tag: 'ask-b' }]);
  assert.deepEqual(tick(look({ busy: true, pending: [ask] })), []);
  const plan = { options: [{ key: '1', label: 'Yes' }] };
  assert.equal(tick(look({ plan }))[0].title, 'Plan ready');
  assert.deepEqual(tick(look({ plan })), []);
});

test('"done" comes after Claude stops working, not during a short pause', () => {
  const tick = watcher();
  tick(look({ busy: true }));
  assert.deepEqual(tick(look()), [], 'one quiet look is not enough');
  tick(look({ busy: true }));
  assert.deepEqual(tick(look()), []);
  assert.deepEqual(tick(look()), [{ title: 'Claude is done', body: 'All tests pass.', tag: 'done' }]);
  assert.deepEqual(tick(look()), [], 'only once');
});

test('a plan waiting for approval is not "done"', () => {
  const tick = watcher();
  tick(look({ busy: true }));
  const plan = { options: [] };
  tick(look({ plan }));
  tick(look({ plan }));
  assert.deepEqual(tick(look()), []);
  assert.deepEqual(tick(look()), []);
});

test('questions show their text', () => {
  assert.deepEqual(askText({ tool: 'AskUserQuestion', input: { questions: [{ question: 'Which database?' }] } }), { title: 'Claude has a question', body: 'Which database?' });
});
