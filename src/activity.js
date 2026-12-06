// What happened on the server while the laptop was away: every tool call Claude asked for and how
// it was answered, and everything done from a phone. One JSON line per event.
import fs from 'node:fs';
import path from 'node:path';

export function activityLog(home) {
  const file = path.join(home, 'activity.jsonl');
  return {
    add(event, details = {}) {
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      fs.appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), event, ...details })}\n`, { mode: 0o600 });
    },
    recent(limit = 50) {
      if (!fs.existsSync(file)) return [];
      return fs.readFileSync(file, 'utf8').trim().split('\n').slice(-limit).flatMap(line => {
        try { return [JSON.parse(line)]; } catch { return []; }
      });
    },
  };
}

// One readable line per event, for `hopd log`.
export function describe({ ts, event, ...d }) {
  const clip = (s, n = 70) => {
    const one = String(s ?? '').replace(/\s+/g, ' ').trim();
    return one.length > n ? `${one.slice(0, n - 1)}…` : one;
  };
  const what = {
    asked: () => `Claude asked to use ${d.tool}: ${clip(d.input?.command ?? d.input?.file_path ?? d.input?.url ?? JSON.stringify(d.input ?? {}))}`,
    allowed: () => `${d.tool}${d.file ? ` ${d.file}` : ''}${d.command ? `: ${clip(d.command)}` : ''} allowed (${d.by})`,
    denied: () => `${d.tool} denied (${d.by})`,
    message: () => `phone sent: ${clip(d.text)}`,
    start: () => 'phone started Claude',
    keys: () => `phone pressed ${d.keys.join(' ')} in the terminal`,
    typed: () => `phone typed in the terminal: ${clip(d.text)}`,
    stop: () => 'phone pressed STOP',
    answer: () => `phone answered ${{ allow: 'yes', always: 'yes, always' }[d.decision] ?? 'no'}`,
    answered: () => `phone answered Claude's question: ${clip(Object.values(d.answers ?? {}).join(' / '))}`,
    paired: () => `a phone was paired (${d.label})`,
    'pair refused': () => `a spent or wrong pairing link was opened (from ${d.from})`,
    revoked: () => `phone ${d.id} was removed`,
    'notifications on': () => 'a phone turned on notifications',
    'notifications off': () => 'a phone turned off notifications',
    'trust cleared': () => 'phone forgot every "yes, always"',
  }[event];
  return `${ts.slice(0, 16).replace('T', ' ')}  ${what ? what() : event}`;
}
