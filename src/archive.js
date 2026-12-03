import path from 'node:path';
import { execFileSync } from 'node:child_process';

const isBsd = process.platform === 'win32' || process.platform === 'darwin';
// Windows ships bsdtar in System32; Git Bash's GNU tar would read "C:" as a remote host.
const tar = process.platform === 'win32'
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  : 'tar';
// Plain GNU format: no vendor headers for the server's tar to warn about.
const format = isBsd ? '--format=gnutar' : '--format=gnu';
// GNU tar reads option-looking lines and escapes in -T lists; file names must stay literal.
const literal = isBsd ? [] : ['--verbatim-files-from', '--no-unquote'];
const env = { ...process.env, COPYFILE_DISABLE: '1' }; // no macOS ._ files

export function create(file, dir, { list, gzip = true } = {}) {
  const what = list ? [...literal, '-T', list] : ['.'];
  execFileSync(tar, [format, gzip ? '-czf' : '-cf', file, '-C', dir, ...what], { env });
}

export const extract = (file, dir) => execFileSync(tar, ['-xf', file, '-C', dir], { env });
