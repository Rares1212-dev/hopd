// `hopd serve`, run on the server: keeps Claude Code alive and lets the phone talk to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeSession, isBusy, planPrompt } from './claude.js';
import { createBridge } from './bridge.js';
import { approvals } from './approvals.js';
import { devices } from './devices.js';
import { activityLog } from './activity.js';
import { transcriptFile, lastReply } from './transcript.js';
import { pushStore } from './push.js';
import { watcher } from './notify.js';
import { workspace } from './workspace.js';
import { previews } from './preview.js';

const HOOK = fileURLToPath(new URL('../bin/hopd-hook.js', import.meta.url));
const PAGE = fileURLToPath(new URL('./phone.html', import.meta.url));
const WORKER = fileURLToPath(new URL('./sw.js', import.meta.url));
const ICON = fileURLToPath(new URL('./icon.png', import.meta.url));
const BADGE = fileURLToPath(new URL('./badge.png', import.meta.url));

// Claude Code loads this with --settings, so every tool call goes through the approval hook.
function writeSettings(home) {
  const file = path.join(home, 'settings.json');
  const hook = { type: 'command', command: `"${process.execPath}" "${HOOK}"`, timeout: 600 };
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [hook] }] } }, null, 2));
  return file;
}

export async function serve({ project, id, port = 8787, home = path.join(os.homedir(), '.hopd'), configDir, command, name }) {
  configDir ??= process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  // ssh sessions and services start with a bare PATH; Claude Code usually lives in ~/.local/bin.
  const searchPath = [path.dirname(process.execPath), path.join(os.homedir(), '.local', 'bin'), process.env.PATH].join(':');
  command ??= searchPath.split(':').map(d => path.join(d, 'claude')).find(f => fs.existsSync(f));
  if (!command) throw new Error('Claude Code is not installed on this machine (no "claude" on PATH or in ~/.local/bin)');
  const claude = claudeSession({
    project, id, command, name,
    killed: path.join(home, 'killed'),
    settings: writeSettings(home),
    path: searchPath,
  });
  const preview = previews({
    project,
    processes: claude.processes,
    self: claude.pid,
    cloudflared: searchPath.split(':').map(d => path.join(d, 'cloudflared')).find(f => fs.existsSync(f)) ?? null,
  });
  const pending = approvals(home);
  const push = pushStore(home);
  const transcript = () => {
    const file = transcriptFile(configDir, project, id);
    return file ? fs.readFileSync(file, 'utf8') : null;
  };
  let lookedAt = 0;
  const presence = { seen: () => { lookedAt = Date.now(); } };
  const server = createBridge({
    devices: devices(home),
    activity: activityLog(home),
    claude,
    approvals: pending,
    page: fs.readFileSync(PAGE, 'utf8'),
    files: {
      '/sw.js': { type: 'text/javascript; charset=utf-8', body: fs.readFileSync(WORKER, 'utf8') },
      '/icon.png': { type: 'image/png', body: fs.readFileSync(ICON) },
      '/badge.png': { type: 'image/png', body: fs.readFileSync(BADGE) },
    },
    push,
    transcript,
    workspace: workspace({ project, configDir, home }),
    previews: preview,
    presence,
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve)).catch(e => {
    throw e.code === 'EADDRINUSE' ? new Error(`port ${port} is already used by another program on this machine; pick a free one with --port`) : e;
  });

  // Bring Claude back if it exits on its own; a STOP from the phone keeps it down.
  const keepAlive = async () => {
    if (!claude.running() && !claude.killed()) await claude.start().catch(e => console.error(`hopd: could not start Claude: ${e.message}`));
  };
  await keepAlive();
  const timer = setInterval(keepAlive, 30_000);

  // Buzz the phone when Claude needs it or is done, so nobody has to keep the page open.
  const look = watcher();
  const notifier = setInterval(() => {
    if (!push.count()) return;
    const screen = claude.screen();
    const due = look({
      busy: isBusy(screen),
      pending: pending.pending(),
      plan: planPrompt(screen),
      lastReply: () => lastReply(transcript() ?? ''),
    });
    // Nobody needs a buzz about what they are watching on the page right now.
    if (Date.now() - lookedAt < 8000) return;
    for (const message of due) push.send(message).catch(() => {});
  }, 3000);
  server.on('close', () => { clearInterval(timer); clearInterval(notifier); preview.stop(); });
  return server;
}
