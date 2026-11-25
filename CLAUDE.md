# Agent setup playbook — Interview Copilot

> **Developers / new Claude sessions:** for full project context (architecture, file map,
> data flow, history and gotchas) read **[ARCHITECTURE.md](ARCHITECTURE.md)** first. This
> file below is the *setup* playbook for a non-expert user installing the app.

You are helping a non-expert user set up and run this app on THEIR machine. Be friendly,
go one step at a time, and never assume prior knowledge. This file is also the setup
instruction source for Codex and other agents (see AGENTS.md, which points here).

## What this project is
An Electron desktop app. `npm start` runs `electron .` (see `package.json`). Entry point is
`main.js`. The UI is `index.html`. It needs a Deepgram key (speech-to-text) and ONE LLM
provider key. Config lives in a local `.env` file (git-ignored, never committed).

## Setup steps — do these in order, confirming with the user

1. **Detect the OS** (Windows / macOS / Linux) and adapt commands accordingly.

2. **Check prerequisites.** Run `node -v` and `npm -v`.
   - If Node is missing or older than v18: tell the user to install Node.js LTS from
     https://nodejs.org , then reopen the terminal. Do not try to install Node silently.

3. **Install dependencies.** From the project root run `npm install`. This can take a few
   minutes (it downloads Electron). If it fails, show the user the error and stop.

4. **Create `.env` from the template.**
   - If `.env` already exists, do NOT overwrite it — ask before changing.
   - Otherwise copy `.env.example` → `.env` (`copy` on Windows, `cp` on macOS/Linux).

5. **Collect keys, ONE AT A TIME.** Ask the user for each key and write it into `.env`.
   Never invent, guess, or reuse a key from anywhere else. Required:
   - `DEEPGRAM_API_KEY` — https://console.deepgram.com
   - Then pick a provider and set `PROVIDER=` to one of: `groq` | `gemini` | `anthropic` | `deepseek`
     and fill ONLY that provider's key:
     - groq → `GROQ_API_KEY` (free, fast — recommended default)
     - gemini → `GEMINI_API_KEY` (free, supports screen reading)
     - anthropic → `ANTHROPIC_API_KEY` (paid, best quality)
     - deepseek → `DEEPSEEK_API_KEY` (cheap, no screen reading)
   - Recommended combo for beginners: `PROVIDER=groq`, fill `GROQ_API_KEY`, and also fill
     `GEMINI_API_KEY` so the "Read screen" feature works (Groq has no vision; the app
     auto-routes screen reads to Gemini/Anthropic when their key is present).
   - Leave `MODEL=` empty to use provider defaults.

6. **Run the app.** Start it with `npm start`. Tell the user to click **Start** in the
   window and allow microphone + system audio when prompted.

7. **Optional — phone control.** Explain: phone and laptop on the same Wi-Fi, click
   **Phone** in the app, open the shown URL in the phone browser.

## Guardrails
- **Keys are secrets.** Only ever write them into `.env`. Never print a key back in full,
  never commit `.env`, never paste keys into any file that gets pushed. `.gitignore`
  already excludes `.env` and `.pairing` — keep it that way.
- Do not change application source files (`main.js`, `index.html`, `llm.js`, etc.) during
  setup unless the user explicitly asks — setup only touches `.env` and runs commands.
- If `npm start` errors, read the message, check the most common causes first (empty/wrong
  key in `.env`, Node too old, `npm install` not run), and report clearly.

## Common issues → fix
- "No API key for provider X" → the key for the chosen `PROVIDER` is empty in `.env`.
- No transcript appears → `DEEPGRAM_API_KEY` is empty or invalid.
- Screen reading asks for a vision key → set `GEMINI_API_KEY` or `ANTHROPIC_API_KEY`.
- `node`/`npm` not found → Node not installed, or terminal needs reopening after install.
