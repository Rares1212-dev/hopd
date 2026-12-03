import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Windows ships bsdtar in System32; Git Bash's GNU tar would read "C:" as a remote host.
const isBsd = process.platform === 'win32' || process.platform === 'darwin';
const tar = process.platform === 'win32'
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  : 'tar';
// Plain GNU format: no vendor headers for the server's tar to warn about.
const format = isBsd ? '--format=gnutar' : '--format=gnu';
const env = { ...process.env, COPYFILE_DISABLE: '1' }; // no macOS ._ files

export const pack = (dir, file) => execFileSync(tar, [format, '-czf', file, '-C', dir, '.'], { env });
export const unpack = (file, dir) => execFileSync(tar, ['-xzf', file, '-C', dir], { env });
