import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { decide, quickDecision, readOnlyCommand } from '../src/hook.js';
import { approvals } from '../src/approvals.js';
import { activityLog, describe } from '../src/activity.js';
import { tempDir } from './helpers.js';

const HOOK = fileURLToPath(new URL('../bin/hopd-hook.js', import.meta.url));

function setup() {
  const root = tempDir('hopd-hook-');
  const project = path.join(root, 'app');
  fs.mkdirSync(project);
  return { home: path.join(root, 'hopd'), project };
}

const event = (project, tool, input = {}) => ({ tool_name: tool, tool_input: input, cwd: project });

test('reading and editing inside the project need no answer', () => {
  const { project } = setup();
  assert.equal(quickDecision(event(project, 'Read', { file_path: '/etc/passwd' }), false)[0], 'allow');
  assert.equal(quickDecision(event(project, 'Edit', { file_path: path.join(project, 'src', 'a.js') }), false)[0], 'allow');
  assert.equal(quickDecision(event(project, 'Write', { file_path: 'relative.txt' }), false)[0], 'allow');
});

test('edits outside the project, to .env, and everything else ask the phone', () => {
  const { project } = setup();
  // A symlink inside the project that leads out of it.
  const outside = path.join(project, '..', 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(project, 'escape'), 'junction');
  for (const e of [
    event(project, 'Edit', { file_path: path.join(project, '..', 'other', 'a.js') }),
    event(project, 'Write', { file_path: path.join(project, '.env') }),
    event(project, 'Write', { file_path: path.join(project, 'api', '.env.local') }),
    event(project, 'Write', { file_path: path.join(project, '.claude', 'settings.json') }),
    event(project, 'Edit', { file_path: path.join(project, '.git', 'hooks', 'pre-commit') }),
    event(project, 'Write', { file_path: path.join(project, '.mcp.json') }),
    event(project, 'Write', { file_path: path.join(project, 'escape', 'passwd') }),
    event(project, 'Write', { file_path: project }),
    event(project, 'Bash', { command: 'npm test' }),
    event(project, 'WebFetch', { url: 'https://example.com' }),
  ]) assert.equal(quickDecision(e, false), null, JSON.stringify(e.tool_input));
});

test('commands that only look pass on their own', () => {
  for (const command of [
    'ls -la && git status --short',
    'cat index.html && echo ---- && cat NOTE.md',
    'git log --oneline -5',
    'grep -rn "TODO" src | head -20',
    'find . -name "*.js" | wc -l',
    'cd src; ls',
    'uptime',
  ]) assert.ok(readOnlyCommand(command), command);
});

test('anything that could write or run something else asks', () => {
  for (const command of [
    'rm -rf /',
    'ls; rm -rf ~',
    'ls && rm x',
    'cat a | sh',
    'cat a | xargs rm',
    'echo hi > file',
    'cat < /etc/passwd',
    'ls 2>&1',
    'ls &',
    'echo $(rm x)',
    'echo `rm x`',
    'ls $HOME',
    'find . -delete',
    'find . -exec rm {} +',
    'sort -o out in',
    'rg --pre=./evil x',
    'git -c core.pager=evil log',
    'git diff --output=x',
    'git push',
    'git commit -m x',
    'git checkout .',
    'FOO=1 ls',
    'ls\nrm x',
    'node -e "x"',
    'tee x',
    '',
    undefined,
  ]) assert.ok(!readOnlyCommand(command), String(command));
});

test('the stop switch denies even reads', () => {
  const { project } = setup();
  assert.equal(quickDecision(event(project, 'Read'), true)[0], 'deny');
});

test('waits for the phone and follows its answer', async () => {
  const { home, project } = setup();
  const phone = approvals(home);
  const answer = async decision => {
    for (let i = 0; i < 50 && !phone.pending().length; i++) await sleep(20);
    const [request] = phone.pending();
    assert.equal(request.tool, 'Bash');
    assert.ok(phone.decide(request.id, decision));
  };

  const [yes] = await Promise.all([decide(event(project, 'Bash', { command: 'npm test' }), { home, poll: 20 }), answer('allow')]);
  assert.equal(yes[0], 'allow');
  const [no] = await Promise.all([decide(event(project, 'Bash', { command: 'rm -rf /' }), { home, poll: 20 }), answer('deny')]);
  assert.equal(no[0], 'deny');
  assert.deepEqual(phone.pending(), [], 'answered requests are cleaned up');
  const log = activityLog(home).recent().map(describe).map(l => l.slice(18));
  assert.deepEqual(log, ['Claude asked to use Bash: npm test', 'Bash allowed (phone)', 'Claude asked to use Bash: rm -rf /', 'Bash denied (phone)']);
});

test('a question answered on the phone reaches Claude as its answer', async () => {
  const { home, project } = setup();
  const phone = approvals(home);
  const input = { questions: [{ question: 'Which color?', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }] };
  const answer = async () => {
    for (let i = 0; i < 50 && !phone.pending().length; i++) await sleep(20);
    assert.ok(phone.answer(phone.pending()[0].id, { 'Which color?': 'Blue' }));
  };
  const [result] = await Promise.all([decide(event(project, 'AskUserQuestion', input), { home, poll: 20 }), answer()]);
  assert.deepEqual(result, ['allow', 'answered on the phone', { ...input, answers: { 'Which color?': 'Blue' } }]);
  assert.match(describe(activityLog(home).recent().at(-1)), /answered Claude's question: Blue$/);
});

test('no answer in time means no', async () => {
  const { home, project } = setup();
  const [decision] = await decide(event(project, 'Bash'), { home, wait: 100, poll: 20 });
  assert.equal(decision, 'deny');
  assert.deepEqual(approvals(home).pending(), []);
});

test('pressing stop while a request waits denies it', async () => {
  const { home, project } = setup();
  const waiting = decide(event(project, 'Bash'), { home, poll: 20 });
  await sleep(60);
  fs.writeFileSync(path.join(home, 'killed'), '');
  assert.equal((await waiting)[0], 'deny');
});

function runHook(stdin, home) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK], { env: { ...process.env, HOPD_HOME: home } });
    let out = '';
    child.stdout.on('data', c => { out += c; });
    child.on('error', reject);
    child.on('close', () => resolve(JSON.parse(out).hookSpecificOutput));
    child.stdin.end(stdin);
  });
}

test('the hook speaks Claude Code\'s format and fails closed on garbage', async () => {
  const { home, project } = setup();
  const ok = await runHook(JSON.stringify(event(project, 'Read')), home);
  assert.deepEqual(ok, { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'read-only' });
  const broken = await runHook('{not json', home);
  assert.equal(broken.permissionDecision, 'deny');
});

test('plans go to their approval screen, and plan files need no answer', () => {
  const { project } = setup();
  const config = path.join(project, '..', 'config');
  fs.mkdirSync(path.join(config, 'plans'), { recursive: true });
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  try {
    assert.equal(quickDecision(event(project, 'ExitPlanMode', { plan: '# Plan' }), false)[0], 'allow');
    assert.equal(quickDecision(event(project, 'ExitPlanMode'), true)[0], 'deny', 'the stop switch still wins');
    assert.equal(quickDecision(event(project, 'Write', { file_path: path.join(config, 'plans', 'neat-plan.md') }), false)[0], 'allow');
    for (const file of [path.join(config, 'plans', 'x.sh'), path.join(config, 'plans', 'deep', 'x.md'), path.join(config, 'settings.md'), path.join(config, 'plans', '..', 'settings.json')]) {
      assert.equal(quickDecision(event(project, 'Write', { file_path: file }), false), null, file);
    }
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test('"yes, always" lets the same kind of request through without asking', async () => {
  const { home, project } = setup();
  const phone = approvals(home);
  const answerAlways = async () => {
    for (let i = 0; i < 50 && !phone.pending().length; i++) await sleep(20);
    const [request] = phone.pending();
    assert.equal(request.always, '`npm run`, `git commit` commands');
    assert.ok(phone.decide(request.id, 'always'));
  };
  const first = event(project, 'Bash', { command: 'npm run build && git commit -m wip' });
  const [yes] = await Promise.all([decide(first, { home, poll: 20 }), answerAlways()]);
  assert.equal(yes[0], 'allow');
  assert.deepEqual(await decide(event(project, 'Bash', { command: 'npm run lint' }), { home, wait: 50, poll: 10 }), ['allow', 'trusted on the phone']);
  assert.equal((await decide(event(project, 'Bash', { command: 'npm publish' }), { home, wait: 50, poll: 10 }))[0], 'deny', 'another npm command still asks');
  assert.equal((await decide(event(project, 'Bash', { command: 'npm run x > /etc/passwd' }), { home, wait: 50, poll: 10 }))[0], 'deny', 'a redirect still asks');
  phone.trust.clear();
  assert.equal((await decide(event(project, 'Bash', { command: 'npm run lint' }), { home, wait: 50, poll: 10 }))[0], 'deny', 'forgotten');
});
