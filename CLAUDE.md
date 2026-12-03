# hopd

Moves a live Claude Code session between a laptop and the user's own server, and lets a phone drive it there.
Node >= 22, ES modules, zero runtime dependencies. The server side is Linux and driven over ssh with bash.
Everything that runs on the server lives in `src/remote.sh`; JavaScript never builds shell commands from strings.

## Before you finish

- `npm run lint`, `shellcheck src/remote.sh` and `npm test` pass.
- Anything that touches the user's files has a test, including the failure path.
- Read the files you are changing and match their style.

## Code

- Smallest thing that solves today's problem. No abstractions, options or wrappers for features that don't exist.
- Plain functions over classes. Keep modules small and single-purpose.
- No runtime dependencies. Dev tools only when they earn their place.
- Handle errors at the edges (ssh, file system, user input, hopd.json), not inside every function.
- Comments explain why, never what. No placeholders, no TODOs, no commented-out code.
- Never print secrets: .env contents, tokens, ssh keys.
- Keep the diff to the task. Don't reformat or rename untouched code.

## Safety rules the code must keep

- Never overwrite work that exists only on the other side; refuse and say how to proceed.
- Back up before changing anything on either side.
- .env files stay home unless hopd.json says `"env": "yes"`, and are wiped from the server on `back`.
- Files the filter excludes are never deleted on the receiving side.
- Only paired phones reach the bridge. Pairing codes work once; keys and codes are stored hashed.
- The approval hook fails closed: if it breaks, the tool call is denied.
- Tests never touch the real `~/.hopd` or real services: temp HOME, `HOPD_NAME`, `HOPD_NO_SYSTEMD`.

## Commits

Short imperative subject under 50 characters (`Add undo`, `Fix path rewrite for UNC shares`).
Optional body explains why, wrapped at 72.
