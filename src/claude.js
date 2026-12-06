// Claude Code running in a tmux session on the server, so it outlives any connection.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { check } from './transport.js';

const PROMPT = '❯';
// Keys the phone may press in the terminal. No Ctrl combinations: Ctrl+C or Ctrl+D would quit Claude.
export const KEYS = new Set(['Up', 'Down', 'Left', 'Right', 'PPage', 'NPage', 'Enter', 'Escape', 'Tab', 'BTab', 'Space', 'BSpace', '1', '2', '3', '4', '5', '6', '7', '8', '9']);

// Claude Code shows "esc to interrupt" under its input box while it works. On a phone-narrow
// screen the line is cut short ("· esc to interru"), so only its start is matched.
export function isBusy(screen) {
  return /esc to interrupt/i.test(screen) || /(^|·)\s*esc to( i|…|$)/im.test(screen);
}

// The permission mode Claude Code shows under its input box; shift+Tab cycles through them.
export function modeOf(screen) {
  const found = /(auto mode|plan mode|accept edits|bypass permissions) on/i.exec(screen);
  return found ? found[1].split(' ')[0].toLowerCase() : 'normal';
}

// Claude Code's "Ready to code?" screen: the numbered choices it offers for a finished plan.
// A digit picks one at once; the "what to change" one then takes typed feedback and Enter.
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

// Any other menu Claude Code shows (/model, /effort, rewind…): a box that starts with a ▔ line and
// ends with a hint like "Esc to cancel". Numbered choices come with their label and which one the
// cursor is on; the phone moves the cursor there and presses Enter.
export function menuPrompt(screen) {
  const lines = screen.split('\n');
  const top = lines.findLastIndex(l => /^\s*▔{8,}\s*$/.test(l));
  if (top < 0) return null;
  const box = lines.slice(top + 1);
  // On a narrow screen the hint wraps ("… · Esc" / "to cancel"), so it is looked for across lines.
  if (!/esc\s+to\s+(cancel|close|exit|go back)/i.test(box.join(' '))) return null;
  const end = box.findLastIndex(l => l.trim());
  const shown = box.slice(0, end + 1).map(l => l.replace(/\s+$/, ''));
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

// The text in Claude Code's input box: what sits between the last two ─── rules, without the ❯.
// Suggestions and menu cursors also start with ❯, but they are outside the box. null when the box
// is not on screen (a menu or dialog has taken its place).
export function inputBox(screen) {
  const lines = screen.split('\n');
  const rules = lines.flatMap((l, i) => (/^─{10,}\s*$/.test(l) ? [i] : []));
  if (rules.length < 2) return null;
  const inside = lines.slice(rules.at(-2) + 1, rules.at(-1));
  if (!inside[0]?.startsWith(PROMPT)) return null;
  return inside.map((l, i) => (i ? l : l.slice(PROMPT.length))).join('\n').trim();
}
const flat = s => s.replace(/\s+/g, ' ').trim();

// `killed` is a flag file: while it exists the approval hook denies every tool call.
export function claudeSession({ project, id, killed, name = 'hopd-claude', command = 'claude', settings = null, path: searchPath = null }) {
  const tmux = (...args) => spawnSync('tmux', args, { encoding: 'utf8' });
  // The phone sets the size so Claude Code lays its screen out for it; kept for restarts.
  const size = { cols: 120, rows: 40 };
  const running = () => tmux('has-session', '-t', name).status === 0;
  const screen = () => (running() ? tmux('capture-pane', '-p', '-t', name).stdout : '');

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
    // Text left in the input box (a rewind puts the old message back there) would join this one.
    if (inputBox(screen())) tmux('send-keys', '-t', name, 'C-u');
    check(tmux('send-keys', '-t', name, '-l', line), 'tmux send-keys');
    await sleep(400);
    // The TUI drops an Enter that arrives right after a paste or while it is still loading a
    // resumed session, and the first Enter on a slash command only picks it from the suggestions.
    // Press again for up to 20 seconds, but only while the text is still in the input box: an
    // Enter that reached a menu (/model) would choose in it.
    const probe = flat(line).slice(0, 30);
    for (let i = 0; i < 25; i++) {
      tmux('send-keys', '-t', name, 'Enter');
      await sleep(800);
      const now = screen();
      if (isBusy(now) || menuPrompt(now) || planPrompt(now) || !flat(inputBox(now) ?? '').includes(probe)) return;
    }
  }

  function stop() {
    fs.mkdirSync(path.dirname(killed), { recursive: true });
    fs.writeFileSync(killed, '');
    if (!running()) return;
    const root = Number(tmux('display-message', '-p', '-t', name, '#{pane_pid}').stdout.trim());
    const tree = root ? descendants(root) : [];
    tmux('kill-session', '-t', name);
    // Children first, so nothing is left to respawn them.
    for (const pid of tree) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  }

  function press(keys) {
    if (!running()) return;
    for (const key of keys) {
      if (KEYS.has(key)) check(tmux('send-keys', '-t', name, key), 'tmux send-keys');
    }
  }

  // Text typed into the terminal as is, without Enter: for prompts that want words, not a choice.
  function type(text) {
    const line = String(text).replace(/[\r\n]+/g, ' ');
    if (running() && line) check(tmux('send-keys', '-t', name, '-l', line), 'tmux send-keys');
  }

  function resize(cols, rows) {
    size.cols = Math.min(Math.max(Math.round(cols), 30), 200);
    size.rows = Math.min(Math.max(Math.round(rows), 10), 80);
    if (running()) tmux('resize-window', '-t', name, '-x', String(size.cols), '-y', String(size.rows));
  }

  // The screen with its colours and the last few hundred lines above it.
  const view = () => (running() ? tmux('capture-pane', '-p', '-e', '-S', '-300', '-t', name).stdout : '');

  // Claude's own process, and every process started under it (the servers it runs among them).
  const pid = () => (running() ? Number(tmux('display-message', '-p', '-t', name, '#{pane_pid}').stdout.trim()) || null : null);
  const processes = () => {
    const root = pid();
    return root ? descendants(root) : [];
  };

  return {
    running, screen, view, start, send, stop, press, type, resize, pid, processes,
    busy: () => isBusy(screen()),
    killed: () => fs.existsSync(killed),
  };
}

function descendants(pid) {
  const children = new Map();
  for (const line of spawnSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).stdout.split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (!child) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(child);
  }
  const found = [];
  const stack = [pid];
  while (stack.length) {
    for (const c of children.get(stack.pop()) ?? []) { found.push(c); stack.push(c); }
  }
  return found.reverse();
}
