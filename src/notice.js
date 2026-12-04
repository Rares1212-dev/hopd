// For a Claude Code SessionStart hook on the laptop: if this folder's session is on the server,
// say so before anyone starts a second history here.
import path from 'node:path';

const same = (a, b) => {
  const norm = p => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
};

export function awayNotice(away, cwd) {
  const here = away.filter(a => a.project && same(a.project, cwd));
  if (!here.length) return null;
  const where = here.map(a => `${a.host}:${a.dir}`).join(', ');
  const text = `This folder's Claude Code session is running on your server (${where}), driven from your phone. `
    + 'Run "hopd back" to bring it here first, or anything you do now becomes a separate history.';
  return {
    systemMessage: `hopd: ${text}`,
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: `hopd: ${text} Tell the user this before doing anything else.` },
  };
}
