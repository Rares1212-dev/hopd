// Requests from the approval hook wait as files in pending/; the phone's answer lands in decided/.
import fs from 'node:fs';
import path from 'node:path';

const REQUEST_ID = /^[0-9a-f]{12}$/;

export function approvals(home) {
  const pendingDir = path.join(home, 'pending');
  const decidedDir = path.join(home, 'decided');

  function pending() {
    if (!fs.existsSync(pendingDir)) return [];
    return fs.readdirSync(pendingDir)
      .filter(n => n.endsWith('.json'))
      .flatMap(n => {
        try { return [JSON.parse(fs.readFileSync(path.join(pendingDir, n), 'utf8'))]; } catch { return []; }
      })
      .sort((a, b) => a.ts - b.ts);
  }

  // false when there is no such request (already answered, timed out, or made up).
  function decide(id, decision) {
    if (!REQUEST_ID.test(id) || !['allow', 'deny'].includes(decision)) return false;
    if (!fs.existsSync(path.join(pendingDir, `${id}.json`))) return false;
    fs.mkdirSync(decidedDir, { recursive: true });
    fs.writeFileSync(path.join(decidedDir, id), decision);
    return true;
  }

  return { pending, decide };
}
