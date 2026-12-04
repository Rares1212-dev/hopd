#!/usr/bin/env node
// Entry point Claude Code runs before every tool call (see `hopd serve`).
import os from 'node:os';
import path from 'node:path';
import { decide } from '../src/hook.js';

let input = '';
for await (const chunk of process.stdin) input += chunk;
const home = process.env.HOPD_HOME || path.join(os.homedir(), '.hopd');

let decision;
try {
  decision = await decide(JSON.parse(input), { home });
} catch (e) {
  // Fail closed: if the hook itself breaks, nothing risky runs.
  decision = ['deny', `hopd hook failed: ${e.message}`];
}
const [permissionDecision, permissionDecisionReason, updatedInput] = decision;
process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason, ...(updatedInput && { updatedInput }) },
}));
