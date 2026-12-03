// Per-project settings from hopd.json. Every key is optional; defaults keep secrets at home.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DEFAULTS = {
  take: [],            // extra folders to bring along, e.g. ["~/Desktop/photos"]
  skip: [],            // file or folder names to leave at home, e.g. ["video.zip"]
  env: 'no',           // "no" | "yes": carry .env files
  approvals: 'normal', // "strict" | "normal" | "relaxed"
  watch: null,         // command to check periodically, e.g. "npm test"
};

const fail = msg => { throw new Error(`hopd.json: ${msg}`); };
const isStringList = v => Array.isArray(v) && v.every(x => typeof x === 'string' && x.length > 0);
const expandHome = p => (p === '~' || /^~[\\/]/.test(p)) ? path.join(os.homedir(), p.slice(2)) : p;
const safeName = abs => path.basename(abs).replace(/[^A-Za-z0-9._-]/g, '_') || 'folder';

export function loadConfig(projectDir) {
  const file = path.join(projectDir, 'hopd.json');
  let raw = {};
  if (fs.existsSync(file)) {
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail(`not valid JSON (${e.message})`); }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('must be an object');
  }
  for (const key of Object.keys(raw)) if (!(key in DEFAULTS)) fail(`unknown key "${key}"`);

  const conf = { ...DEFAULTS, ...raw };
  if (!isStringList(conf.take)) fail('"take" must be a list of folder paths');
  if (!isStringList(conf.skip)) fail('"skip" must be a list of names');
  if (!['no', 'yes'].includes(conf.env)) fail('"env" must be "no" or "yes"');
  if (!['strict', 'normal', 'relaxed'].includes(conf.approvals)) fail('"approvals" must be "strict", "normal" or "relaxed"');
  if (conf.watch !== null && typeof conf.watch !== 'string') fail('"watch" must be a command string');

  // Each extra folder gets a unique name on the server: ~/hopd-extra/<name>
  const used = new Set();
  const take = conf.take.map(p => {
    const local = path.resolve(projectDir, expandHome(p));
    if (!fs.statSync(local, { throwIfNoEntry: false })?.isDirectory()) fail(`folder not found: ${p}`);
    if (local === path.resolve(projectDir)) fail(`"take" cannot include the project itself`);
    const base = safeName(local);
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    return { local, name };
  });
  return { ...conf, take, skip: new Set(conf.skip) };
}
