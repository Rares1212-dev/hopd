// Rewriting machine-specific paths inside a Claude Code transcript (.jsonl).
// The transcript is JSON, so a Windows path appears as C:\\a\\b (escaped backslashes).

const BS = '\\';
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Claude Code names a project's folder by replacing every non-alphanumeric char with '-'.
export const slugOf = p => p.replace(/[^A-Za-z0-9]/g, '-');

export const isWindowsPath = p => /^[A-Za-z]:[\\/]/.test(p);

// The spellings a path can have inside a transcript, each with its separator.
function spellings(abs) {
  if (!isWindowsPath(abs)) return [{ prefix: abs.replace(/\/+$/, ''), sep: '/' }];
  const parts = abs.replace(/[\\/]+$/, '').split(/[\\/]/);
  const drive = parts[0];
  const rest = parts.slice(1);
  return [
    { prefix: [drive, ...rest].join(BS + BS), sep: BS + BS },                 // C:\\a\\b (JSON-escaped)
    { prefix: [drive, ...rest].join('/'), sep: '/' },                         // C:/a/b
    { prefix: ['/' + drive[0].toLowerCase(), ...rest].join('/'), sep: '/' },  // /c/a/b (Git Bash, MSYS)
  ];
}

// How a path is written into the transcript on the target machine.
function render(base, segments) {
  if (isWindowsPath(base)) {
    const root = base.replace(/[\\/]+$/, '').split(/[\\/]/).join(BS + BS);
    return [root, ...segments].join(BS + BS);
  }
  return [base.replace(/\/+$/, ''), ...segments].join('/');
}

/**
 * Replace every occurrence of each `from` path (and anything below it) with `to`.
 * Mappings are applied longest-first so nested folders win over their parents.
 * Returns the new text and how many paths were rewritten.
 */
export function rewritePaths(text, mappings) {
  let count = 0;
  const ordered = [...mappings].sort((a, b) => b.from.length - a.from.length);
  for (const { from, to } of ordered) {
    for (const { prefix, sep } of spellings(from)) {
      // A segment runs up to the next separator, quote, backslash, colon or line break.
      const segment = '[^/"\\\\:\\r\\n]+';
      const re = new RegExp(`${escapeRe(prefix)}(?![A-Za-z0-9._-])((?:${escapeRe(sep)}${segment})*)`, 'g');
      text = text.replace(re, (_, tail) => {
        count++;
        return render(to, tail ? tail.split(sep).slice(1) : []);
      });
    }
  }
  return { text, count };
}

export function rewriteSlug(text, fromProject, toProject) {
  const from = slugOf(fromProject);
  const parts = text.split(from);
  return { text: parts.join(slugOf(toProject)), count: parts.length - 1 };
}

// Windows user paths still left after rewriting (useful as a sanity number).
export const leftoverWindowsPaths = text => (text.match(/[A-Za-z]:(?:\\\\|\/)Users/g) || []).length;
