# hopd

Close your laptop and Claude Code stops. Your session, its memory and your project are stuck on a machine that is asleep in your bag.

hopd moves a live Claude Code session to a server you own, with everything it needs to keep going, and brings it back when you return. Same conversation, same files, same memory.

![The phone page: Claude done, Claude working, asking before a command, and the + sheet](docs/phone.png)

> **Status:** early (0.1). Moving sessions there and back, and driving them from your phone, work and are tested. Expect rough edges.

## How it works

```
npm i -g @hopd/cli
hopd move you@your-server
```

Next time, from the same folder, it's just `hopd move`: the server is remembered. Add `:/some/path` to choose the folder there; by default it's one named like the project, in your home on the server. `--key` picks the ssh key.

- Picks the most recent Claude Code session of the current folder.
- Sends the project, the conversation and its memory. Only files that changed since the last move travel.
- Rewrites every path in the conversation for the server, so Claude finds its files there.
- Parks the session on your laptop so you can't continue it in two places by accident.
- Starts Claude on the server and prints a link and QR code that pairs your phone.

## From your phone

The phone page shows the conversation and lets you write to Claude. Claude works on its own, but before it runs a command, edits a file outside the project, touches `.env` or changes what Claude Code, git or MCP would run later (`.claude/`, `.git/`, `.mcp.json`), it asks, and your phone shows **Yes** and **No**. Reading files, editing inside the project and shell commands that only look (`ls`, `cat`, `grep`, `git status`, `git log` and the like, with no redirects or substitutions) need no answer. A phone that is already paired can open a used link again and goes straight in. No answer in 9 minutes counts as no.

When Claude asks a multiple-choice question, the phone shows the options as buttons (or lets you type your own answer) and Claude gets your choice as if you had picked it in the terminal.

**Yes, and always allow** trusts that kind of request until the next move: `npm test` commands, edits in one folder, fetches from one site. It is offered only where a narrow rule exists. Hidden files (`.env`, `.git`, `.claude`, `.bashrc`…), commands that destroy, publish or reach out (`rm`, `git push`, `npm publish`, `curl`…) and commands that run other commands (`sudo`, `timeout`, `bash`…) are always asked one at a time. **Always allowed** on the phone lists the rules and forgets them all.

What else the phone does, the way you would on the laptop:

- **`/`** lists the slash commands, your own and your skills included. Menus such as `/model`, `/effort` and rewind open as cards to tap.
- **`@`** finds a file in the project to mention.
- **＋** sends photos and files (PDFs, notes, code), mentions a project file, and opens **Preview**: a web app Claude started on the server (a dev server on port 5173, say), on your phone, through its own private link.
- The **mode** pill switches between asking, accepting edits, plan and auto.
- The send button turns into **stop** while Claude works, like Esc on the laptop.
- The mascot at the top tells you how Claude is doing at a glance: working, waiting for you, done (with a coffee) or closed. Next to the message being worked on, an orb shows what it is doing: thinking, running a tool, searching, compacting, or waiting for a usage limit.
- Tool calls fold into one line ("3 actions · Read, Edit"); tap it for what they touched.
- **Notifications**, in the ☰ menu, tell you when Claude finishes or needs an answer, but not while the page is on your screen.

**⋯** holds **Changes** (what Claude changed since the last commit, file by file), the **Terminal** (the real Claude Code screen with the keys you would press on a laptop and a box to type into it) and **Close session**, which stops Claude until you start it again and takes a long press.

The link works once: the first phone that opens it is paired and keeps its own key, and the link is spent. It also expires after 15 minutes. `hopd phone` gives a new link for another phone, `hopd phone --list` shows the paired ones and `hopd phone --revoke <id|all>` locks one out. Each move starts with no phones paired.

`hopd log` shows what happened on the server while you were away: every command Claude asked to run and how it was answered, files it edited, messages sent from a phone, phones paired and pairing links that were opened twice.

On the server Claude runs as a `systemd --user` service, so it survives you logging out and the server rebooting (tmux if systemd isn't available). The link goes through a [Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) when `cloudflared` is installed on the server; without it, put your own tunnel in front of `127.0.0.1:8787`. `--no-start` skips all of this.

```
hopd back
```

- Brings the conversation and every change home: new, edited and deleted files.
- Stops Claude and the link on the server and wipes its `.env` files.
- Keeps a backup of everything it changed, so `hopd undo` puts your laptop back exactly as it was.

Preview either direction with `--dry-run`. Check what is away with `hopd status`.

## A reminder on the laptop

So you don't start a second history by accident, let Claude Code tell you when a folder's session is away. Add this to `~/.claude/settings.json` on the laptop:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "hopd notice" }] }]
  }
}
```

It says nothing unless the session of the folder you open is on the server.

## Requirements

- Node.js 22 or newer on your laptop.
- A Linux server you can reach with `ssh` (any small VPS or a free cloud instance), with `bash` and `tar`.
- Claude Code installed and signed in on the server, and Node.js 22 or newer there too.
- `tmux` on the server, and `cloudflared` for the phone link.

## Install

```
npm i -g @hopd/cli
```

The command it installs is `hopd`. To try it without installing: `npx @hopd/cli move you@your-server`. hopd copies itself to the server on each move; there it needs only Node.js, Claude Code, `tmux` and `cloudflared`.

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

Only paired phones reach Claude; a link that leaks after you opened it is useless. The API answers only the Hopd page itself, so no other web page open on your phone can drive it. A preview is behind its own gate: only the phone that asked for it gets in.

To report a security problem, see [SECURITY.md](SECURITY.md).

What it can't protect: anyone who controls your server can read the project and use your Claude login there. Use a server only you have access to.

## Limits

- The server must be Linux.
- Apps that only exist on your laptop (a local database, a desktop program, an MCP server tied to a Windows app) don't come along.
- Two-way sync is not the goal: the session lives in one place at a time.
- One session runs on a server at a time. Moving another one there asks you to bring the first home with `hopd back`, or to pass `--force`, which stops it (its files and conversation stay on the server).

## Credits

The working orbs are [thinking-orbs](https://github.com/yogesharc/thinking-orbs) by Yogesh, MIT, copied into `src/vendor`.
