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
