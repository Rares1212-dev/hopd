// After a move: put this copy of hopd on the server, start Claude and the phone link, return the link.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { create } from './archive.js';

const APP = fileURLToPath(new URL('..', import.meta.url));

export function launch(transport, { id, dir, port = 8787 }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hopd-app-'));
  const remote = `/tmp/hopd-${randomUUID()}.tgz`;
  try {
    const list = path.join(tmp, 'list');
    fs.writeFileSync(list, 'bin\nsrc\npackage.json\n');
    create(path.join(tmp, 'app.tgz'), APP, { list });
    transport.put(path.join(tmp, 'app.tgz'), remote);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  transport.run(['install_app', remote]);
  const how = transport.run(['start_services', id, dir, String(port)]).trim();
  const [token, tunnel] = transport.run(['link', String(port)]).split('\n').map(s => s.trim());
  return {
    how,
    url: tunnel ? `${tunnel}/${token}/` : null,
    local: `http://127.0.0.1:${port}/${token}/`,
  };
}
