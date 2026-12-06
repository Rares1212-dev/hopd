// Claude Code in a tmux session on the server, so it outlives any connection.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { check } from './transport.js';

const PROMPT = '❯';
// No Ctrl combinations: Ctrl+C or Ctrl+D would quit Claude.
export const KEYS = new Set(['Up', 'Down', 'Left', 'Right', 'PPage', 'NPage', 'Enter', 'Escape', 'Tab', 'BTab', 'Space', 'BSpace', '1', '2', '3', '4', '5', '6', '7', '8', '9']);

// On a narrow screen the hint is cut short ("· esc to interru").
export function isBusy(screen) {
  return /esc to interrupt/i.test(screen) || /(^|·)\s*esc to( i|…|$)/im.test(screen);
}

export function modeOf(screen) {
  const found = /(auto mode|plan mode|accept edits|bypass permissions) on/i.exec(screen);
  return found ? found[1].split(' ')[0].toLowerCase() : 'normal';
}

// The "Ready to code?" screen. A digit picks a choice at once; "what to change" then wants typed feedback.
export function planPrompt(screen) {
  const at = screen.lastIndexOf('Would you like to proceed?');
  if (at < 0 || !screen.includes("Here is Claude's plan")) return null;
  const options = [];
  for (const line of screen.slice(at).split('\n')) {
    const found = /^\s*(?:❯\s*)?([1-9])\.\s+(.+?)\s*$/.exec(line);
    if (found) options.push({ key: found[1], label: found[2], feedback: /what to change/i.test(found[2]) });
  }
  return options.length ? { options } : null;
}

// Other menus (/model, /effort, rewind) sit in a box under a ▔ line and end with "Esc to cancel".
export function menuPrompt(screen) {
  const lines = screen.split('\n');
  const top = lines.findLastIndex(l => /^\s*▔{8,}\s*$/.test(l));
  if (top < 0) return null;
  const box = lines.slice(top + 1);
  // The hint wraps on a narrow screen.
  if (!/esc\s+to\s+(cancel|close|exit|go back)/i.test(box.join(' '))) return null;
  const shown = box.slice(0, box.findLastIndex(l => l.trim()) + 1).map(l => l.trimEnd());
  const options = [];
  for (const line of shown) {
    const found = /^\s*(❯\s*)?(\d{1,2})\.\s+(.+)$/.exec(line);
    if (!found) continue;
    const [label, ...about] = found[3].trim().split(/\s{2,}/);
    options.push({ key: found[2], label, about: about.join(' '), current: Boolean(found[1]) });
  }
  return {
    title: shown.find(l => l.trim())?.trim() ?? '',
    text: shown.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    options,
  };
}

// The input box lies between the last two ─── rules. Suggestions and menu cursors also start
// with ❯, so they can't be told apart without the rules. null while a menu covers the box.
export function inputBox(screen) {
  const lines = screen.split('\n');
  const rules = lines.flatMap((l, i) => (/^─{10,}\s*$/.test(l) ? [i] : []));
  if (rules.length < 2) return null;
  const inside = lines.slice(rules.at(-2) + 1, rules.at(-1));
  if (!inside[0]?.startsWith(PROMPT)) return null;
  inside[0] = inside[0].slice(PROMPT.length);
  return inside.join('\n').trim();
}

const flat = s => s.replace(/\s+/g, ' ').trim();

// While the `killed` file exists the approval hook denies every tool call.
export function claudeSession({ project, id, killed, name = 'hopd-claude', command = 'claude', settings = null, path: searchPath = null }) {
  const tmux = (...args) => spawnSync('tmux', args, { encoding: 'utf8' });
  const size = { cols: 120, rows: 40 };
  const running = () => tmux('has-session', '-t', name).status === 0;
  const screen = () => (running() ? tmux('capture-pane', '-p', '-t', name).stdout : '');
  const pid = () => (running() ? Number(tmux('display-message', '-p', '-t', name, '#{pane_pid}').stdout.trim()) || null : null);

  async function start() {
    if (running()) return;
    fs.rmSync(killed, { force: true });
    const args = ['--resume', id, ...(settings ? ['--settings', settings] : [])];
    const env = searchPath ? ['-e', `PATH=${searchPath}`] : [];
    check(tmux('new-session', '-d', '-s', name, '-x', String(size.cols), '-y', String(size.rows), '-c', project, ...env, command, ...args), 'tmux new-session');
    for (let i = 0; i < 60 && !screen().includes(PROMPT); i++) await sleep(500);
  }

  async function send(text) {
    const line = text.replace(/\s*\n\s*/g, ' ').trim();
    if (!line) return;
    await start();
    // A rewind leaves the old message in the box.
    if (inputBox(screen())) tmux('send-keys', '-t', name, 'C-u');
    check(tmux('send-keys', '-t', name, '-l', line), 'tmux send-keys');
    await sleep(400);
    // Enter gets lost right after a paste or while a resumed session loads, and on a slash command
    // the first one only picks it from the suggestions. Keep pressing while the text is still in
    // the box, but never once a menu is open: Enter would choose in it.
    const typed = flat(line).slice(0, 30);
    for (let i = 0; i < 25; i++) {
      tmux('send-keys', '-t', name, 'Enter');
      await sleep(800);
      const now = screen();
      if (isBusy(now) || menuPrompt(now) || planPrompt(now) || !flat(inputBox(now) ?? '').includes(typed)) return;
    }
  }

  function stop() {
    fs.mkdirSync(path.dirname(killed), { recursive: true });
    fs.writeFileSync(killed, '');
    if (!running()) return;
    const tree = descendants(pid());
    tmux('kill-session', '-t', name);
    for (const child of tree) {
      try { process.kill(child, 'SIGKILL'); } catch { /* already gone */ }
    }
  }

  function press(keys) {
    if (!running()) return;
    for (const key of keys) {
      if (KEYS.has(key)) check(tmux('send-keys', '-t', name, key), 'tmux send-keys');
    }
  }

  function type(text) {
    const line = String(text).replace(/[\r\n]+/g, ' ');
    if (running() && line) check(tmux('send-keys', '-t', name, '-l', line), 'tmux send-keys');
  }

  function resize(cols, rows) {
    size.cols = Math.min(Math.max(Math.round(cols), 30), 200);
    size.rows = Math.min(Math.max(Math.round(rows), 10), 80);
    if (running()) tmux('resize-window', '-t', name, '-x', String(size.cols), '-y', String(size.rows));
  }

  return {
    running, screen, start, send, stop, press, type, resize, pid,
    view: () => (running() ? tmux('capture-pane', '-p', '-e', '-S', '-300', '-t', name).stdout : ''),
    processes: () => descendants(pid()),
    busy: () => isBusy(screen()),
    killed: () => fs.existsSync(killed),
  };
}

// Every process under `root`, deepest first so nothing is left to respawn the others.
function descendants(root) {
  if (!root) return [];
  const children = new Map();
  for (const line of spawnSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).stdout.split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (child) children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const found = [];
  const queue = [root];
  while (queue.length) {
    const next = children.get(queue.shift()) ?? [];
    found.push(...next);
    queue.push(...next);
  }
  return found.reverse();
}
