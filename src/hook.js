// PreToolUse hook: reading and editing inside the project are free, the rest waits for the phone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { activityLog } from './activity.js';
import { realPath, trustStore } from './trust.js';

const SAFE = new Set(['Read', 'Glob', 'Grep', 'LS', 'TodoWrite', 'NotebookRead']);
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const KILLED_REASON = 'The hopd stop switch is on. Stop and wait for the user.';

const inside = (file, root) => {
  const rel = path.relative(fs.realpathSync(root), realPath(path.resolve(root, file)));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// Secrets, and what Claude Code, git or MCP run later: an edit there could switch this hook off.
const guarded = file => {
  const parts = file.split(/[\\/]/);
  const name = parts.at(-1);
  return parts.includes('.claude') || parts.includes('.git') || name.startsWith('.env') || name === '.mcp.json';
};

// Plan mode writes the plan to a markdown file of its own.
function planFile(file) {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'plans');
  const root = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
  const rel = path.relative(root, realPath(path.resolve(file)));
  return file.endsWith('.md') && rel !== '' && !rel.startsWith('..') && !rel.includes(path.sep) && !path.isAbsolute(rel);
}

const LOOK = new Set(['ls', 'pwd', 'cd', 'cat', 'head', 'tail', 'wc', 'echo', 'grep', 'rg', 'find', 'tree', 'stat',
  'file', 'du', 'df', 'date', 'uptime', 'whoami', 'uname', 'which', 'basename', 'dirname', 'realpath', 'diff', 'sort']);
const GIT_LOOK = new Set(['status', 'diff', 'log', 'show', 'ls-files', 'rev-parse', 'blame']);
const WRITES = /^(-exec|-ok|-delete|-fprint|-fls|-o$|--output|--pre|--ext-diff|--exec-path|--upload-pack)/;

export function readOnlyCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return false;
  if (/[`$<>(){}\\!\n\r]|(?<!&)&(?!&)/.test(command)) return false;
  return command.split(/&&|\|\||;|\|/).every(part => {
    const words = part.trim().split(/\s+/).map(w => w.replace(/^(["'])(.*)\1$/, '$2'));
    const [name, sub] = words;
    if (words.some(w => WRITES.test(w))) return false;
    if (name === 'git') return GIT_LOOK.has(sub);
    return LOOK.has(name);
  });
}

export function quickDecision(event, killed) {
  if (killed) return ['deny', KILLED_REASON];
  const tool = event.tool_name ?? '';
  const input = event.tool_input ?? {};
  if (SAFE.has(tool)) return ['allow', 'read-only'];
  if (tool === 'Bash' && readOnlyCommand(input.command)) return ['allow', 'read-only command'];
  // Claude Code asks about a plan on its own screen whatever a hook says.
  if (tool === 'ExitPlanMode') return ['allow', 'plan goes to its approval screen'];
  if (EDITS.has(tool)) {
    const file = input.file_path || input.notebook_path || '';
    if (file && !guarded(file) && inside(file, event.cwd || process.cwd())) return ['allow', 'edit inside the project'];
    if (file && planFile(file)) return ['allow', 'plan file'];
  }
  return null;
}

export async function decide(event, { home, wait = 540_000, poll = 500 }) {
  const pending = path.join(home, 'pending');
  const decided = path.join(home, 'decided');
  const killedFile = path.join(home, 'killed');
  const activity = activityLog(home);
  const tool = event.tool_name;
  const outcome = (decision, by, details) => activity.add(decision === 'allow' ? 'allowed' : 'denied', { tool, by, ...details });
  fs.mkdirSync(pending, { recursive: true });
  fs.mkdirSync(decided, { recursive: true });

  const quick = quickDecision(event, fs.existsSync(killedFile));
  if (quick) {
    const file = event.tool_input?.file_path;
    if (quick[0] === 'deny') outcome('deny', 'stop switch');
    else if (EDITS.has(tool)) outcome('allow', quick[1], { file });
    else if (tool === 'Bash') outcome('allow', quick[1], { command: event.tool_input.command });
    return quick;
  }

  if (trustStore(home).trusted(tool, event.tool_input)) {
    outcome('allow', 'trusted on the phone', tool === 'Bash' ? { command: event.tool_input.command } : {});
    return ['allow', 'trusted on the phone'];
  }

  const id = randomBytes(6).toString('hex');
  const request = path.join(pending, `${id}.json`);
  fs.writeFileSync(request, JSON.stringify({ id, tool: event.tool_name, input: event.tool_input ?? {}, cwd: event.cwd, ts: Date.now() }));
  activity.add('asked', { id, tool, input: event.tool_input });
  try {
    for (const end = Date.now() + wait; Date.now() < end; await sleep(poll)) {
      if (fs.existsSync(killedFile)) {
        outcome('deny', 'stop switch', { id });
        return ['deny', KILLED_REASON];
      }
      const answerFile = path.join(decided, id);
      if (fs.existsSync(answerFile)) {
        const answer = fs.readFileSync(answerFile, 'utf8').trim();
        fs.rmSync(answerFile, { force: true });
        if (answer.startsWith('{')) {
          const { answers } = JSON.parse(answer);
          activity.add('answered', { id, answers });
          return ['allow', 'answered on the phone', { ...event.tool_input, answers }];
        }
        outcome(answer, 'phone', { id });
        return answer === 'allow'
          ? ['allow', 'approved on the phone']
          : ['deny', 'The user said no on the phone. Ask what they want instead.'];
      }
    }
    outcome('deny', 'no answer in time', { id });
    return ['deny', 'No answer from the phone in time. Ask again later.'];
  } finally {
    fs.rmSync(request, { force: true });
  }
}
