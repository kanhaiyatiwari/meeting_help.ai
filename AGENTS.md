# AGENTS.md

Instructions for AI coding agents (Codex, etc.) working in this repo.

The full setup playbook lives in **[CLAUDE.md](CLAUDE.md)** — read it and follow it exactly.
It describes how to set this Electron app up on a user's machine: check Node 18+, run
`npm install`, create `.env` from `.env.example`, collect API keys one at a time, and run
`npm start`.

## Golden rules
- **Setup only touches `.env` and runs commands.** Do not modify source files
  (`main.js`, `index.html`, `llm.js`, `server.js`, `preload.js`) unless the user asks.
- **Never commit secrets.** `.env` and `.pairing` are git-ignored; keep them so. Never print
  a full API key back or write one into any tracked file.
- Guide a non-expert user step by step; confirm before destructive actions.

For humans: see **[README.md](README.md)** and **[SETUP.md](SETUP.md)**.
