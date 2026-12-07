import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';

// `screen`: opens a menu.
const BUILT_IN = [
  ['compact', 'Free up context by summarizing the conversation so far'],
  ['context', 'Show what fills the context'],
  ['usage', 'Session cost, plan usage and activity'],
  ['rewind', 'Go back to an earlier message, code or both', true],
  ['model', 'Switch the model', true],
  ['effort', "Set the model's effort level", true],
  ['fast', 'Toggle fast mode'],
  ['init', 'Write a CLAUDE.md for this project'],
  ['review', 'Review a pull request'],
  ['security-review', 'Security review of the pending changes'],
  ['goal', 'Set a goal Claude checks before stopping'],
  ['mcp', 'Manage MCP servers', true],
  ['tasks', 'Background work in this session', true],
  ['skills', 'List available skills', true],
  ['permissions', 'Allow and deny rules', true],
  ['status', 'Version, account, model and warnings', true],
  ['help', 'Help and all commands', true],
];

// These leave the session, and the phone would lose it.
const LEAVES = new Set(['clear', 'resume', 'branch', 'exit', 'quit', 'cd', 'background', 'new', 'reset']);
export const leavesSession = text => {
  const found = /^\s*\/([\w:-]+)/.exec(text);
  return Boolean(found && LEAVES.has(found[1].toLowerCase()));
};

const IMAGE_TYPES = [
  ['jpg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['png', b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['gif', b => b.subarray(0, 4).toString('latin1') === 'GIF8'],
  ['webp', b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
];
export const IMAGE_NAME = /^[\w-]{1,80}\.(jpg|png|gif|webp)$/;
const FILE_TYPES = new Set(['pdf', 'txt', 'md', 'csv', 'json', 'log', 'yaml', 'yml', 'xml', 'html', 'css', 'js', 'ts', 'tsx', 'jsx',
  'py', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'sh', 'sql', 'toml']);
const KEEP_UPLOADS = 50;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '.venv', 'venv', '__pycache__', '.cache']);
const MAX_FILES = 20_000;
const MAX_DIFF = 200_000;

function description(file) {
  const head = fs.readFileSync(file, 'utf8').slice(0, 2000);
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head)?.[1] ?? '';
  const line = /^description:\s*(.+)$/m.exec(front)?.[1] ?? head.replace(/^---[\s\S]*?---/, '').trim().split('\n')[0] ?? '';
  return line.replace(/^["']|["']$/g, '').trim().slice(0, 120);
}

// commands/**/*.md (folders become name:parts) and skills.
function customCommands(dirs) {
  const found = new Map();
  for (const root of dirs) {
    const commands = path.join(root, 'commands');
    const walk = (dir, prefix) => {
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        if (d.isDirectory()) walk(path.join(dir, d.name), `${prefix}${d.name}:`);
        else if (d.name.endsWith('.md')) found.set(prefix + d.name.slice(0, -3), path.join(dir, d.name));
      }
    };
    if (fs.existsSync(commands)) walk(commands, '');
    const skills = path.join(root, 'skills');
    if (fs.existsSync(skills)) {
      for (const d of fs.readdirSync(skills, { withFileTypes: true })) {
        const file = path.join(skills, d.name, 'SKILL.md');
        if (d.isDirectory() && fs.existsSync(file)) found.set(d.name, file);
      }
    }
  }
  return [...found].map(([name, file]) => {
    let about = '';
    try { about = description(file); } catch { /* unreadable: list it without one */ }
    return { name, description: about, screen: false };
  });
}

const git = (cwd, args, max = MAX_DIFF * 2) => {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8', maxBuffer: max });
  return r.status === 0 ? r.stdout : null;
};

function fileChange(file, status, diff) {
  const lines = diff.split('\n');
  const added = lines.filter(l => l.startsWith('+') && !l.startsWith('+++')).length;
  const removed = lines.filter(l => l.startsWith('-') && !l.startsWith('---')).length;
  return { file, status, added, removed, diff };
}

export function workspace({ project, configDir, home }) {
  const uploads = path.join(home, 'uploads');
  let fileCache = { at: 0, list: [] };

  function store(data, ext, stem = '') {
    fs.mkdirSync(uploads, { recursive: true, mode: 0o700 });
    const stamp = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomBytes(4).toString('hex')}`;
    const file = path.join(uploads, `${stamp}${stem && `-${stem}`}.${ext}`);
    fs.writeFileSync(file, data, { mode: 0o600 });
    const old = fs.readdirSync(uploads).filter(n => /^\d{14}-[0-9a-f]{8}/.test(n)).sort();
    for (const n of old.slice(0, Math.max(old.length - KEEP_UPLOADS, 0))) fs.rmSync(path.join(uploads, n), { force: true });
    return file;
  }

  function listFiles() {
    if (Date.now() - fileCache.at < 10_000) return fileCache.list;
    let list = git(project, ['ls-files', '-co', '--exclude-standard'], 32 * 1024 * 1024)?.split('\n').filter(Boolean);
    if (!list) {
      list = [];
      const walk = dir => {
        for (const d of fs.readdirSync(path.join(project, dir), { withFileTypes: true })) {
          if (list.length >= MAX_FILES) return;
          const rel = dir ? `${dir}/${d.name}` : d.name;
          if (d.isDirectory()) { if (!SKIP_DIRS.has(d.name)) walk(rel); } else list.push(rel);
        }
      };
      walk('');
    }
    fileCache = { at: Date.now(), list: list.slice(0, MAX_FILES) };
    return fileCache.list;
  }

  return {
    commands() {
      const builtIn = BUILT_IN.map(([name, about, screen = false]) => ({ name, description: about, screen }));
      const taken = new Set(BUILT_IN.map(([name]) => name));
      const custom = customCommands([configDir, path.join(project, '.claude')]).filter(c => !taken.has(c.name));
      return [...custom.sort((a, b) => a.name.localeCompare(b.name)), ...builtIn];
    },

    // Name starts with it, name contains it, path contains it, then the letters in order.
    files(query, limit = 20) {
      const q = String(query).toLowerCase();
      const letters = new RegExp([...q].map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*'));
      const scored = [];
      for (const file of listFiles()) {
        const lower = file.toLowerCase();
        const name = lower.slice(lower.lastIndexOf('/') + 1);
        const score = !q ? 3 : name.startsWith(q) ? 0 : name.includes(q) ? 1 : lower.includes(q) ? 2 : letters.test(lower) ? 3 : -1;
        if (score >= 0) scored.push([score, file.length, file]);
      }
      return scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, limit).map(s => s[2]);
    },

    changes() {
      if (git(project, ['rev-parse', '--is-inside-work-tree'])?.trim() !== 'true') return { git: false, files: [] };
      const hasHead = git(project, ['rev-parse', '--verify', '-q', 'HEAD']) !== null;
      const diff = git(project, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', hasHead ? 'HEAD' : '--cached']) ?? '';
      const files = [];
      for (const part of diff.split(/^(?=diff --git )/m).filter(p => p.startsWith('diff --git '))) {
        const target = /^\+\+\+ b\/(.+)$/m.exec(part)?.[1] ?? /^--- a\/(.+)$/m.exec(part)?.[1] ?? /^diff --git a\/(.+?) b\//.exec(part)?.[1];
        const status = /^new file/m.test(part) ? 'added' : /^deleted file/m.test(part) ? 'deleted' : 'modified';
        files.push(fileChange(target, status, part.slice(part.search(/^@@/m) >= 0 ? part.search(/^@@/m) : part.length)));
      }
      for (const file of (git(project, ['ls-files', '--others', '--exclude-standard']) ?? '').split('\n').filter(Boolean).slice(0, 50)) {
        let body;
        try {
          const buf = fs.readFileSync(path.join(project, file));
          body = buf.length > 100_000 || buf.includes(0) ? '(not shown)' : buf.toString('utf8').replace(/\n$/, '').split('\n').map(l => `+${l}`).join('\n');
        } catch { body = '(not readable)'; }
        files.push(fileChange(file, 'added', body));
      }
      let room = MAX_DIFF;
      for (const f of files) {
        if (f.diff.length > room) f.diff = `${f.diff.slice(0, Math.max(room, 0))}\n… (too long to show here)`;
        room -= f.diff.length;
      }
      return { git: true, files };
    },

    // Outside the project, so photos never travel back with "hopd back".
    saveImage(data) {
      const type = IMAGE_TYPES.find(([, test]) => test(data))?.[0];
      return type ? store(data, type) : null;
    },

    // Documents and text files from the phone. Text must be text, so nothing else hides behind the name.
    saveFile(data, original) {
      const ext = /\.([a-z0-9]{1,5})$/i.exec(String(original))?.[1].toLowerCase();
      if (!ext || !FILE_TYPES.has(ext)) return null;
      if (ext === 'pdf' ? data.subarray(0, 5).toString('latin1') !== '%PDF-' : data.includes(0)) return null;
      const stem = String(original).slice(0, -ext.length - 1).replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'file';
      return store(data, ext, stem);
    },

    image(name) {
      if (!IMAGE_NAME.test(name)) return null;
      const file = path.join(uploads, name);
      return fs.existsSync(file) ? { type: `image/${name.endsWith('jpg') ? 'jpeg' : name.split('.').pop()}`, body: fs.readFileSync(file) } : null;
    },
  };
}
