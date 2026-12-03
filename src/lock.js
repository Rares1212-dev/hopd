// One live copy of a session at a time.
// While a session is away, its local transcript is parked as <id>.jsonl.away
// so it cannot be resumed here by mistake.
import fs from 'node:fs';
import path from 'node:path';

const awayDir = config => path.join(config, 'hopd-away');
const awayFile = (config, id) => path.join(awayDir(config), `${id}.json`);
const transcript = (config, slug, id) => path.join(config, 'projects', slug, `${id}.jsonl`);

const isAlive = pid => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

export function livePid(config, id) {
  const dir = path.join(config, 'sessions');
  if (!fs.existsSync(dir)) return null;
  for (const name of fs.readdirSync(dir)) {
    if (!/^\d+\.json$/.test(name)) continue;
    let info;
    try { info = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { continue; }
    if (info.sessionId === id && Number.isInteger(info.pid) && isAlive(info.pid)) return info.pid;
  }
  return null;
}

export function awayRecord(config, id) {
  try { return JSON.parse(fs.readFileSync(awayFile(config, id), 'utf8')); } catch { return null; }
}

export function setAway(config, id, record) {
  fs.mkdirSync(awayDir(config), { recursive: true });
  fs.writeFileSync(awayFile(config, id), JSON.stringify(record, null, 2));
}

export function park(config, slug, id, where) {
  const file = transcript(config, slug, id);
  setAway(config, id, { ...where, slug, movedAt: new Date().toISOString() });
  fs.renameSync(file, `${file}.away`);
}

// The session was used here while it was away: two histories now exist.
// An interrupted `back` writes the transcript before unparking; that is not a second history.
export function divergedLocally(config, slug, id) {
  const away = awayRecord(config, id);
  return away !== null && !away.returning && fs.existsSync(transcript(config, slug, id));
}

export function unpark(config, slug, id) {
  fs.rmSync(`${transcript(config, slug, id)}.away`, { force: true });
  fs.rmSync(awayFile(config, id), { force: true });
}
