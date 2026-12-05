// When to buzz the phone: Claude wants an answer, has a plan to approve, or finished its turn.
const clip = (text, n = 140) => {
  const one = String(text ?? '').replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

export function askText({ tool, input = {} }) {
  if (tool === 'AskUserQuestion') return { title: 'Claude has a question', body: clip(input.questions?.[0]?.question) };
  return { title: `Claude wants to use ${tool}`, body: clip(input.command || input.file_path || input.url || '') };
}

// Feed it what the server sees every few seconds; it returns the notifications to send, if any.
// `lastReply` is a function so the transcript is read only when there is something to say.
// "Done" waits for two quiet looks in a row, so a pause between steps doesn't count as finished.
export function watcher() {
  let seen = null;
  let planShown = false;
  let wasBusy = false;
  let quiet = 0;
  return ({ busy, pending, plan, lastReply }) => {
    const out = [];
    // The first look only learns what is already there; nothing old is announced.
    if (seen) {
      for (const p of pending) if (!seen.has(p.id)) out.push({ ...askText(p), tag: `ask-${p.id}` });
      if (plan && !planShown) out.push({ title: 'Plan ready', body: 'Claude has a plan for you to approve.', tag: 'plan' });
    }
    seen = new Set(pending.map(p => p.id));
    planShown = Boolean(plan);
    if (busy || pending.length || plan) {
      wasBusy = busy || wasBusy;
      if (plan) wasBusy = false;
      quiet = 0;
    } else if (wasBusy && ++quiet >= 2) {
      out.push({ title: 'Claude is done', body: clip(lastReply()) || 'Waiting for your next message.', tag: 'done' });
      wasBusy = false;
    }
    return out;
  };
}
