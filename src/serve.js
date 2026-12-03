// `hopd serve`, run on the server: keeps Claude Code alive and lets the phone talk to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { claudeSession } from './claude.js';
import { createBridge } from './bridge.js';
import { approvals } from './approvals.js';
import { transcriptFile } from './transcript.js';

const HOOK = fileURLToPath(new URL('../bin/hopd-hook.js', import.meta.url));
const PAGE = fileURLToPath(new URL('./phone.html', import.meta.url));

// The secret in the phone's link. Created once, readable only by this user.
export function tokenFile(home) {
  const file = path.join(home, 'token');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, randomBytes(24).toString('base64url'), { mode: 0o600 });
  }
  return fs.readFileSync(file, 'utf8').trim();
}

// Claude Code loads this with --settings, so every tool call goes through the approval hook.
function writeSettings(home) {
  const file = path.join(home, 'settings.json');
  const hook = { type: 'command', command: `"${process.execPath}" "${HOOK}"`, timeout: 600 };
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [hook] }] } }, null, 2));
  return file;
}

export async function serve({ project, id, port = 8787, home = path.join(os.homedir(), '.hopd'), configDir, command, name }) {
  configDir ??= process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const token = tokenFile(home);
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
  const server = createBridge({
    token,
    claude,
    approvals: approvals(home),
    page: fs.readFileSync(PAGE, 'utf8'),
    transcript: () => {
      const file = transcriptFile(configDir, project, id);
      return file ? fs.readFileSync(file, 'utf8') : null;
    },
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));

  // Bring Claude back if it exits on its own; a STOP from the phone keeps it down.
  const keepAlive = async () => {
    if (!claude.running() && !claude.killed()) await claude.start().catch(e => console.error(`hopd: could not start Claude: ${e.message}`));
  };
  await keepAlive();
  const timer = setInterval(keepAlive, 30_000);
  server.on('close', () => clearInterval(timer));
  return server;
}
