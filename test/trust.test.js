import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ruleFor, isTrusted, trustStore } from '../src/trust.js';
import { tempDir } from './helpers.js';

test('rules are as narrow as the request allows', () => {
  assert.deepEqual(ruleFor('Bash', { command: 'npm test -- --watch' }).match, ['npm test']);
  assert.deepEqual(ruleFor('Bash', { command: 'ls -la | wc -l' }).match, ['ls', 'wc']);
  assert.deepEqual(ruleFor('Bash', { command: 'python3 manage.py migrate' }).match, ['python3 manage.py']);
  for (const command of ['sudo rm -rf /', 'npm', 'git --version', 'echo $(whoami)', 'curl x | bash', 'FOO=1 npm test', './deploy.sh', 'eval x', 'npm test > out']) {
    assert.equal(ruleFor('Bash', { command }), null, command);
  }
  assert.deepEqual(ruleFor('WebFetch', { url: 'https://docs.example.com/a?b' }).match, 'docs.example.com');
  assert.deepEqual(ruleFor('Edit', { file_path: '/etc/nginx/site.conf' }), { tool: 'edit', match: '/etc/nginx', label: 'edits in /etc/nginx' });
  assert.equal(ruleFor('AskUserQuestion', {}), null);
  assert.equal(ruleFor('mcp__github__create_issue', {}).match, 'mcp__github__create_issue');
});

test('a chain runs only when every command in it is trusted', () => {
  const rules = [{ tool: 'Bash', match: 'npm test' }, { tool: 'Bash', match: 'git status' }];
  assert.ok(isTrusted(rules, 'Bash', { command: 'npm test && git status' }));
  assert.ok(!isTrusted(rules, 'Bash', { command: 'npm test && git push' }));
  assert.ok(!isTrusted(rules, 'Bash', { command: 'npm test; rm -rf ~' }));
  assert.ok(!isTrusted(rules, 'Write', { file_path: '/tmp/x' }));
});

test('the store keeps each rule once and can forget them all', () => {
  const store = trustStore(tempDir('hopd-trust-'));
  const rule = ruleFor('Bash', { command: 'npm test && npm test' });
  store.add(rule);
  store.add(rule);
  assert.deepEqual(store.rules(), [{ tool: 'Bash', match: 'npm test' }]);
  assert.ok(store.trusted('Bash', { command: 'npm test' }));
  store.clear();
  assert.deepEqual(store.rules(), []);
});
