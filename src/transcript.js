// What the phone shows: the conversation as messages, and the sign-in screen when an MCP server asks for one.
import fs from 'node:fs';
import path from 'node:path';
import { slugOf } from './paths.js';

export function transcriptFile(configDir, project, id) {
  const file = path.join(configDir, 'projects', slugOf(project), `${id}.jsonl`);
  return fs.existsSync(file) ? file : null;
}

function describeTool({ name, input = {} }) {
  const detail = input.command || input.file_path || input.pattern || input.url || '';
  return `${name}: ${detail}`.slice(0, 200);
}

function blocksOf(entry) {
  const content = entry.message?.content;
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content : [];
}

// Every message gets an absolute number `n`, so the phone can tell what is new even when only the tail is sent.
export function parseMessages(text, limit = 60) {
  const out = [];
  for (const line of text.split('\n')) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!['user', 'assistant'].includes(entry.type) || entry.isSidechain || entry.isMeta) continue;
    for (const block of blocksOf(entry)) {
      if (block.type === 'tool_use') {
        out.push({ role: 'tool', text: describeTool(block) });
        continue;
      }
      if (block.type !== 'text') continue;
      const body = (block.text || '').trim();
      // Command wrappers and reminders start with a tag; they are not part of the conversation.
      if (!body || body.startsWith('<') || body === 'No response requested.') continue;
      if (body.startsWith('[Request interrupted')) out.push({ role: 'note', text: 'interrupted' });
      else out.push({ role: entry.type, text: body });
    }
  }
  return out.map((m, n) => ({ ...m, n })).slice(-limit);
}

// The plan text of Claude's latest ExitPlanMode call, which is what its approval screen shows.
export function lastPlan(text) {
  let plan = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"ExitPlanMode"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    for (const block of blocksOf(entry)) {
      if (block.type === 'tool_use' && block.name === 'ExitPlanMode' && typeof block.input?.plan === 'string') plan = block.input.plan;
    }
  }
  return plan;
}

// The last thing Claude said, for the "done" notification.
export function lastReply(text) {
  return parseMessages(text).filter(m => m.role === 'assistant').pop()?.text ?? '';
}

// Claude Code's MCP sign-in screen: the service and the URL to open on the phone.
export function signInPrompt(screen) {
  if (!screen.includes('paste the URL from your browser')) return null;
  const start = screen.indexOf('https://');
  if (start < 0) return null;
  const ends = ['\n  Hold Shift', '\n  If the redirect'].map(s => screen.indexOf(s, start)).filter(i => i > 0);
  const url = screen.slice(start, ends.length ? Math.min(...ends) : undefined).replace(/\s+/g, '');
  const service = /Authenticate with (\S+)/.exec(screen)?.[1] ?? 'a service';
  return { service, url };
}
