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

  // Answers to a multiple-choice question from Claude: { "question text": "chosen label or own words" }.
  function answer(id, answers) {
    if (!REQUEST_ID.test(id) || !answers || typeof answers !== 'object' || Array.isArray(answers)) return false;
    const file = path.join(pendingDir, `${id}.json`);
    let request;
    try { request = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
    const questions = (request.input?.questions ?? []).map(q => q.question);
    const given = Object.entries(answers);
    const valid = request.tool === 'AskUserQuestion' && given.length > 0
      && given.every(([q, a]) => questions.includes(q) && typeof a === 'string' && a.trim() && a.length <= 2000);
    if (!valid) return false;
    fs.mkdirSync(decidedDir, { recursive: true });
    fs.writeFileSync(path.join(decidedDir, id), JSON.stringify({ answers }));
    return true;
  }

  return { pending, decide, answer };
}
