// Talks to the server over the system ssh. Files stream through ssh itself,
// so there is no scp and no local path syntax for it to misread.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

function check(result, what) {
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || '').toString().trim().split('\n').slice(-3).join('\n');
    throw new Error(`${what} failed (exit ${result.status})${detail ? `:\n${detail}` : ''}`);
  }
  return result;
}

export function sshTransport(host, key) {
  const args = ['-o', 'BatchMode=yes', ...(key ? ['-i', key] : []), host];
  return {
    run: script => check(spawnSync('ssh', [...args, 'bash -s'], { input: script, encoding: 'utf8', maxBuffer: 1 << 26 }), 'remote script').stdout,
    put(local, remote) {
      const fd = fs.openSync(local, 'r');
      try { check(spawnSync('ssh', [...args, `cat > ${remote}`], { stdio: [fd, 'ignore', 'pipe'] }), 'upload'); } finally { fs.closeSync(fd); }
    },
    get(remote, local) {
      const fd = fs.openSync(local, 'w');
      try { check(spawnSync('ssh', [...args, `cat ${remote}`], { stdio: ['ignore', fd, 'pipe'] }), 'download'); } finally { fs.closeSync(fd); }
    },
  };
}
