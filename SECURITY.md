# Security

hopd hands a phone the keys to a Claude Code session on your server, so security reports are welcome and taken seriously.

## Reporting

Please don't open a public issue. Use **Report a vulnerability** on the repository's Security tab (GitHub private vulnerability reporting). You'll get an answer within a few days.

Helpful to include: the version (`hopd --version`), what an attacker needs to start with, and the steps.

## What hopd defends against

- **Someone who gets the phone link.** A link pairs one phone, once, within 15 minutes. Paired phones hold their own key in an HttpOnly cookie; `hopd phone --revoke` locks one out.
- **Other web pages.** The API answers only the Hopd page itself, and the page can't be framed or load anything from elsewhere.
- **Claude doing more than you approved.** Commands, edits outside the project and edits to secrets or config (`.env`, `.git`, `.claude`, `.mcp.json`) wait for a yes on the phone. "Always allow" is narrow, never covers hidden files or commands that destroy, publish or run other commands, and is forgotten on the next move.
- **Previews.** Each preview sits behind a gate that lets in only the browser holding a one-time link from the paired phone.

## What it can't defend against

Anyone who controls your server can read the project and use your Claude login there. Use a server only you have access to.
