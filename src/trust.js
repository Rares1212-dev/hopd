// "Yes, always" from the phone: a narrow rule made from one request, so the same kind of request
// no longer waits for an answer. Rules live in trust.json and are forgotten on the next move.
import fs from 'node:fs';
import path from 'node:path';

const MAX_RULES = 100;
// Programs whose second word says what they do ("npm test" and "npm publish" are not the same thing).
const TWO_WORDS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun', 'git', 'cargo', 'go', 'docker', 'make', 'pip', 'pip3',
  'uv', 'poetry', 'python', 'python3', 'node', 'deno', 'dotnet', 'mvn', 'gradle', 'kubectl', 'gh', 'composer', 'bundle', 'rails']);
// Anything the shell could turn into another command, or a write to a file, keeps asking.
const UNSAFE = /[`$<>(){}\\!\n\r]|(?<!&)&(?!&)/;

function commandPrefix(part) {
  const words = part.trim().split(/\s+/).filter(Boolean);
  if (!words.length || /[=/]/.test(words[0]) || ['sudo', 'su', 'env', 'eval', 'exec', 'xargs', 'sh', 'bash', 'zsh'].includes(words[0])) return null;
  if (!TWO_WORDS.has(words[0])) return words[0];
  return words[1] && !words[1].startsWith('-') ? `${words[0]} ${words[1]}` : null;
}

const parts = command => command.split(/&&|\|\||;|\|/).map(p => p.trim()).filter(Boolean);

// The rule "Yes, always" would add for this request, or null when there is no safe narrow one.
export function ruleFor(tool, input = {}) {
  if (tool === 'Bash') {
    const command = String(input.command ?? '');
    if (!command.trim() || UNSAFE.test(command)) return null;
    const prefixes = parts(command).map(commandPrefix);
    if (prefixes.some(p => !p)) return null;
    // A chain is trusted command by command, so "always" covers each of them.
    const unique = [...new Set(prefixes)];
    return { tool, match: unique, label: `${unique.map(p => `\`${p}\``).join(', ')} commands` };
  }
  if (tool === 'WebFetch') {
    try {
      const host = new URL(String(input.url)).hostname;
      return { tool, match: host, label: `fetching from ${host}` };
    } catch { return null; }
  }
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const file = String(input.file_path || input.notebook_path || '');
    if (!path.posix.isAbsolute(file)) return null;
    const dir = path.posix.dirname(path.posix.normalize(file));
    return { tool: 'edit', match: dir, label: `edits in ${dir}` };
  }
  // Questions and plans need an answer every time; everything else is trusted by tool name.
  if (!tool || ['AskUserQuestion', 'ExitPlanMode'].includes(tool)) return null;
  return { tool, match: tool, label: `${tool} every time` };
}

export function isTrusted(rules, tool, input = {}) {
  const has = (t, match) => rules.some(r => r.tool === t && r.match === match);
  if (tool === 'Bash') {
    const command = String(input.command ?? '');
    if (!command.trim() || UNSAFE.test(command)) return false;
    return parts(command).every(p => {
      const prefix = commandPrefix(p);
      return prefix !== null && has('Bash', prefix);
    });
  }
  const rule = ruleFor(tool, input);
  return Boolean(rule) && [rule.match].flat().every(m => has(rule.tool, m));
}

export function trustStore(home) {
  const file = path.join(home, 'trust.json');
  const rules = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).filter(r => r && typeof r.tool === 'string' && typeof r.match === 'string'); } catch { return []; }
  };
  const save = list => fs.writeFileSync(file, JSON.stringify(list.slice(-MAX_RULES), null, 1), { mode: 0o600 });
  return {
    rules,
    trusted: (tool, input) => isTrusted(rules(), tool, input),
    add(rule) {
      const list = rules();
      for (const match of [rule.match].flat()) {
        if (!list.some(r => r.tool === rule.tool && r.match === match)) list.push({ tool: rule.tool, match });
      }
      save(list);
    },
    clear: () => fs.rmSync(file, { force: true }),
  };
}
