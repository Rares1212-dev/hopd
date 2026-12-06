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

test('wrappers, destructive commands and hidden files are never trusted for always', () => {
  for (const command of ['timeout 5 npm test', 'nohup npm start', 'nice make', 'rm -rf build', 'git push', 'git reset --hard',
    'npm publish', 'curl https://example.com', 'ssh host ls', 'chmod +x run', 'docker run x']) {
    assert.equal(ruleFor('Bash', { command }), null, command);
  }
  // A rule that somehow names one of them still does not let it through.
  assert.ok(!isTrusted([{ tool: 'Bash', match: 'rm' }, { tool: 'Bash', match: 'timeout' }], 'Bash', { command: 'timeout 5 rm -rf ~' }));
  for (const file of ['/srv/app/.env', '/srv/app/.git/hooks/pre-commit', '/srv/app/.claude/settings.json', '/srv/app/.mcp.json', '/home/u/.bashrc', '/home/u/.ssh/authorized_keys']) {
    assert.equal(ruleFor('Edit', { file_path: file }), null, file);
  }
  const rules = [{ tool: 'edit', match: '/srv/app' }];
  assert.ok(isTrusted(rules, 'Edit', { file_path: '/srv/app/index.html' }));
  assert.ok(!isTrusted(rules, 'Write', { file_path: '/srv/app/.env' }), 'trusting a folder does not cover its secrets');
});
