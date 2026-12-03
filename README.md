# hopd

Close your laptop and Claude Code stops. Your session, its memory and your project are stuck on a machine that is asleep in your bag.

hopd moves a live Claude Code session to a server you own, with everything it needs to keep going, and brings it back when you return. Same conversation, same files, same memory.

> **Status:** early. Moving sessions there and back works and is tested on Linux, macOS and Windows. Driving the session from your phone is being built in this repo next.

## How it works

```
hopd move --to you@your-server:/home/you/my-app
```

- Picks the most recent Claude Code session of the current folder.
- Sends the project, the conversation and its memory. Only files that changed since the last move travel.
- Rewrites every path in the conversation for the server, so Claude finds its files there.
- Parks the session on your laptop so you can't continue it in two places by accident.

```
hopd back
```

- Brings the conversation and every change home: new, edited and deleted files.
- Wipes `.env` files from the server.
- Keeps a backup of everything it changed, so `hopd undo` puts your laptop back exactly as it was.

Preview either direction with `--dry-run`. Check what is away with `hopd status`.

## Requirements

- Node.js 22 or newer on your laptop.
- A Linux server you can reach with `ssh` (any small VPS or a free cloud instance), with `bash` and `tar`.
- Claude Code installed and signed in on the server.

## Install

Not on npm yet. From a clone:

```
npm link
hopd --help
```

## Settings

Everything is optional. Put a `hopd.json` in the project:

```json
{
  "take": ["~/Desktop/designs"],
  "skip": ["video-exports"],
  "env": "no"
}
```

| Key | Meaning | Default |
| --- | --- | --- |
| `take` | Extra folders to bring along. They land in `~/hopd-extra/<name>` on the server and only ever gain files. | none |
| `skip` | File or folder names that stay home. | none |
| `env` | `"yes"` sends `.env` files too. They are still wiped from the server on `back`. | `"no"` |

`node_modules` never travels; install dependencies on the server instead.

## Safety

hopd refuses instead of guessing:

- It won't move a session that is still open on your laptop.
- It won't overwrite work that exists only on the server. Run `hopd back` first, or pass `--force` (the server keeps a backup).
- It won't bring a session back over one you kept using locally while it was away.
- `hopd undo` won't throw away edits you made after `back` unless you pass `--force`.

Both sides keep backups of whatever they overwrite: `~/.hopd/backups` on each machine, the most recent ones only.

If the connection drops halfway, run the same command again. Nothing is left half applied.

What it can't protect: anyone who controls your server can read the project and use your Claude login there. Use a server only you have access to.

## Limits

- The server must be Linux.
- Apps that only exist on your laptop (a local database, a desktop program, an MCP server tied to a Windows app) don't come along.
- Two-way sync is not the goal: the session lives in one place at a time.
