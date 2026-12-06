import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMessages, signInPrompt, lastPlan, lastReply } from '../src/transcript.js';

const line = obj => JSON.stringify(obj);

test('turns a transcript into phone messages', () => {
  const text = [
    line({ type: 'user', message: { content: 'build the login page' } }),
    line({ type: 'assistant', message: { content: [
      { type: 'text', text: 'On it.' },
      { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } },
    ] } }),
    line({ type: 'user', message: { content: '<system-reminder>hidden</system-reminder>' } }),
    line({ type: 'user', isMeta: true, message: { content: 'meta' } }),
    line({ type: 'assistant', isSidechain: true, message: { content: 'subagent chatter' } }),
    line({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'No response requested.' }] } }),
    line({ type: 'summary', summary: 'x' }),
    'not json',
  ].join('\n');
  assert.deepEqual(parseMessages(text), [
    { role: 'user', text: 'build the login page', n: 0 },
    { role: 'assistant', text: 'On it.', n: 1 },
    { role: 'tool', text: 'Bash: npm test', n: 2 },
    { role: 'note', text: 'interrupted', n: 3 },
  ]);
});

test('only the tail is sent but numbers stay absolute', () => {
  const text = Array.from({ length: 5 }, (_, i) => line({ type: 'user', message: { content: `m${i}` } })).join('\n');
  assert.deepEqual(parseMessages(text, 2).map(m => m.n), [3, 4]);
});

test('reads the MCP sign-in screen, joining a wrapped URL', () => {
  const screen = [
    ' Authenticate with supabase',
    '  Open this URL: https://example.com/oauth?client=abc&redirect=',
    'http%3A%2F%2Flocalhost',
    '  If the redirect page fails, paste the URL from your browser below',
  ].join('\n');
  assert.deepEqual(signInPrompt(screen), {
    service: 'supabase',
    url: 'https://example.com/oauth?client=abc&redirect=http%3A%2F%2Flocalhost',
  });
  assert.equal(signInPrompt('just the normal prompt ❯'), null);
});

test('finds the latest plan and the last reply', () => {
  const plan = text => line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'ExitPlanMode', input: { plan: text } }] } });
  const text = [plan('# First'), line({ type: 'assistant', message: { content: 'Changed it.' } }), plan('# Second'), 'not json'].join('\n');
  assert.equal(lastPlan(text), '# Second');
  assert.equal(lastPlan(line({ type: 'user', message: { content: 'hi' } })), null);
  assert.equal(lastReply(text), 'Changed it.');
  assert.equal(lastReply(''), '');
});

test('after a rewind only the branch Claude went on with is shown', () => {
  const text = [
    line({ type: 'user', uuid: 'a', parentUuid: null, message: { content: 'say apple' } }),
    line({ type: 'assistant', uuid: 'b', parentUuid: 'a', message: { content: 'APPLE' } }),
    line({ type: 'user', uuid: 'c', parentUuid: 'b', message: { content: 'say banana' } }),
    line({ type: 'assistant', uuid: 'd', parentUuid: 'c', message: { content: 'BANANA' } }),
    line({ type: 'user', uuid: 'e', parentUuid: 'b', message: { content: 'say cherry' } }),
    line({ type: 'assistant', uuid: 'f', parentUuid: 'e', message: { content: 'CHERRY' } }),
  ].join('\n');
  assert.deepEqual(parseMessages(text).map(m => m.text), ['say apple', 'APPLE', 'say cherry', 'CHERRY']);
});

test('slash commands, their output and compaction read like the terminal', () => {
  const text = [
    line({ type: 'user', uuid: 'a', parentUuid: null, message: { content: 'hello' } }),
    line({ type: 'system', subtype: 'compact_boundary', uuid: 'b', parentUuid: null, logicalParentUuid: 'a' }),
    line({ type: 'user', uuid: 'c', parentUuid: 'b', isCompactSummary: true, message: { content: 'This session is being continued…' } }),
    line({ type: 'user', uuid: 'd', parentUuid: 'c', message: { content: '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>keep the API notes</command-args>' } }),
    line({ type: 'user', uuid: 'e', parentUuid: 'd', message: { content: '<local-command-stdout>\x1b[2mCompacted\x1b[22m</local-command-stdout>' } }),
  ].join('\n');
  assert.deepEqual(parseMessages(text).map(({ role, text: t }) => [role, t]), [
    ['user', 'hello'],
    ['note', 'conversation compacted'],
    ['user', '/compact keep the API notes'],
    ['output', 'Compacted'],
  ]);
});

test('commands that only show something are read from their system entries', () => {
  const text = [
    line({ type: 'user', uuid: 'a', parentUuid: null, message: { content: 'hi' } }),
    line({ type: 'system', subtype: 'local_command', uuid: 'b', parentUuid: 'a', isMeta: true, content: '<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>' }),
    line({ type: 'system', subtype: 'local_command', uuid: 'c', parentUuid: 'b', isMeta: true, content: '<local-command-stdout> \x1b[1mContext usage\x1b[22m 7%</local-command-stdout>' }),
    line({ type: 'user', uuid: 'd', parentUuid: 'c', isMeta: true, message: { content: '## Context Usage' } }),
  ].join('\n');
  assert.deepEqual(parseMessages(text).map(({ role, text: t }) => [role, t]), [['user', 'hi'], ['user', '/context'], ['output', 'Context usage 7%']]);
});
