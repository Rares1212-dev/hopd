# Changelog

## 0.1.0

First release.

- `hopd move you@server` takes the current folder's Claude Code session to your server (and remembers it: next time just `hopd move`), with the project, the conversation and its memory, and starts it there. `hopd back` brings everything home; `hopd undo` reverts the laptop.
- A phone page, paired by a one-time QR link: the conversation, Yes/No for commands and edits, answers to Claude's questions, plan approval, closing the session and a real terminal. The mascot shows how Claude is doing; an orb shows what it is doing.
- Slash commands with menus as cards (`/model`, `/effort`, rewind), `@` file mentions, photos and files (PDFs, text), uncommitted changes, previews of web apps Claude starts, and notifications that stay quiet while you are looking.
- "Yes, and always allow" for narrow rules, forgotten on the next move.
- One session runs on a server at a time; `--force` takes over.
- Published on npm as `@hopd/cli`; the command is `hopd`.
- `hopd phone` to pair or revoke phones, `hopd log` for what happened while you were away.
