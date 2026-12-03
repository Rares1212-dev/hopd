// Runs remote.sh on the server over the system ssh. Files stream through ssh itself,
// so there is no scp and no local path syntax for it to misread.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

export const SCRIPT = fs.readFileSync(new URL('./remote.sh', import.meta.url), 'utf8');

const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

// A command that ran and failed; its message is meant for the user, not a stack trace.
export class CommandError extends Error {}

export function check(result, what) {
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || '').toString().trim().split('\n').slice(-3).join('\n');
    throw new CommandError(`${what} failed (exit ${result.status})${detail ? `:\n${detail}` : ''}`);
  }
  return result;
}

export function sshTransport(host, key) {
  const ssh = ['-o', 'BatchMode=yes', ...(key ? ['-i', key] : []), host];
  const stream = (command, stdio, file, flags) => {
    const fd = fs.openSync(file, flags);
    try { check(spawnSync('ssh', [...ssh, command], { stdio: stdio(fd) }), command); } finally { fs.closeSync(fd); }
  };
  return {
    run: args => check(spawnSync('ssh', [...ssh, `bash -s -- ${args.map(quote).join(' ')}`],
      { input: SCRIPT, encoding: 'utf8', maxBuffer: 1 << 28 }), `remote ${args[0]}`).stdout,
    put: (local, remote) => stream(`cat > ${quote(remote)}`, fd => [fd, 'ignore', 'pipe'], local, 'r'),
    get: (remote, local) => stream(`cat ${quote(remote)}`, fd => ['ignore', fd, 'pipe'], local, 'w'),
  };
}
