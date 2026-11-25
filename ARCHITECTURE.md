# Project Context & Architecture — Interview Copilot

> This file exists so a new Claude session (or a new developer) can understand the whole
> project from scratch, with no prior chat history, and help fix bugs or add features.
> If you are an AI assistant: read this fully before changing code.

## What this project is
A **Windows desktop overlay app** (Electron) that helps a candidate during a live
interview or meeting:
- Captures the **microphone + system audio** (so it hears both sides of a call).
- **Transcribes** speech in real time (Deepgram streaming STT).
- Detects interviewer **questions** and generates short, **interview-ready spoken answers**
  via an LLM.
- Can **read the screen** (screenshot → vision LLM) to solve coding problems.
- Can be **controlled from a phone** on the same Wi-Fi (start/stop, follow-ups, display).

Intended use: interview **practice** and meetings where AI help is allowed. The project
deliberately does **NOT** include any feature to defeat proctored/monitored-exam lockdown
software (no process hiding from Task Manager, no detection evasion). Only legitimate
privacy toggles exist (screen-capture exclusion, taskbar hide, click-through, quit).

## Tech stack
- **Electron** (`electron .`), plain JS + HTML, no build step.
- **Deepgram** nova-3 streaming STT over WebSocket (language currently fixed to English).
- **LLM layer** supports multiple providers (see `llm.js`): `groq` (default, OpenAI-compatible,
  `openai/gpt-oss-120b`), `gemini` (`gemini-2.5-flash`, vision), `deepseek`, `anthropic`
  (`claude-sonnet-5-5`). Text-only providers (groq/deepseek) auto-route screenshot/vision
  requests to gemini/anthropic if a key is present.
- Config via a local **`.env`** file (git-ignored, never committed).

## File map (main app, project root)
| File | Role |
|---|---|
| `main.js` | Electron **main process**. Creates the frameless, transparent, always-on-top window. Loads `.env`. Handles IPC: `ask` (LLM, with vision routing), `capture-screen`, capture-hidden/skip-taskbar/opacity/zoom/click-through toggles, quit. Starts the phone remote server. Global hotkeys: `Ctrl+Shift+S` (screenshot answer), `Ctrl+Shift+Space` (toggle click-through). Single-instance lock + uncaughtException handler so it never shows the crash dialog. |
| `index.html` | **Renderer / UI** (the bulk of the app). Bar buttons (Start/Stop/Screen/Phone/Setup/Answer-language/Click-through/Quit/hide/opacity/theme/min/max). Two columns: Questions (left) \| Answer (right). Deepgram WebSocket client, question detection/buffering, dedup, `ask()` builder, Setup tab (company/role/stack/topics/background), light/dark theme. |
| `llm.js` | Provider-agnostic LLM calls: `askAnthropic` (SDK), `askGemini` (REST, `thinkingBudget:0`, vision), `askOpenAICompat` (groq/deepseek). 25s timeout wrapper, retry on 429/503/overloaded. |
| `server.js` | **Phone remote** LAN server. HTTP + SSE (`/events`) + POST (`/cmd`). Persistent pairing token in `.pairing`. Returns IP-based and hostname-based URLs. |
| `preload.js` | `contextBridge` — exposes the IPC API to the renderer (`window.api.*`). |
| `phone.html` | The page served to the phone browser (start/stop, read screen, ask, adjust answer, display controls, hide/show, click-through, quit). |
| `pcm-worklet.js` | AudioWorklet: float32 → 16-bit PCM, 100ms chunks for Deepgram. |
| `.env.example` | Template for keys (copy to `.env`). |
| `CLAUDE.md` / `AGENTS.md` | Setup playbook for a non-expert user / for AI agents. |
| `README.md` / `SETUP.md` | Human-facing overview and step-by-step setup. |
| `INTERVIEW_PREP.md` | Standalone study notes (not part of app runtime). |

## Other folders in this repo (separate sub-projects)
- `meeting-assistant/` — a **second, separate Electron app** for live meetings where the
  user's English is weak: shows others' discussion with a Hinglish explanation, "what you
  could say" suggestions, and a presenter Script/teleprompter. Has its own `main.js`,
  `index.html`, `llm.js`, `.env`. Runs via `..\node_modules\electron\dist\electron.exe .`.
- `focus-guard/` and `focus-guard-android/` — an unrelated focus/progress-tracking system
  (goals + blocking + graphs). Not part of the interview app.

## How audio + transcription works (data flow)
1. Renderer requests mic + system audio. `main.js`'s `setDisplayMediaRequestHandler`
   returns the screen source with `audio:'loopback'` (WASAPI system audio).
2. `pcm-worklet.js` converts audio to 16-bit PCM, sends ~100ms chunks.
3. Renderer opens a Deepgram WebSocket (`wss://api.deepgram.com/v1/listen?...&language=en`)
   and streams PCM. Interim + final transcripts come back.
4. `looksLikeQuestion()` / buffering logic in `index.html` decides when a full interviewer
   question has arrived (handles fillers, incomplete/cut-off questions, silence windows,
   dedup within ~8s).
5. A detected question → `ask()` → builds the system prompt + interview context + recent
   turns → `window.api.ask` → `main.js` → `llm.js` → provider → streamed back into the
   Answer pane.

## Screen reading (coding problems)
`Ctrl+Shift+S` or the **Screen** button → `captureScreen()` in `main.js` grabs a PNG →
sent as a vision message with `CODING_INSTR` (problem / approach / complexity / code /
dry-run). If the text provider is groq/deepseek (no vision), the request auto-routes to
gemini/anthropic.

## Phone remote
**Phone** button shows a URL like `http://<lan-ip>:17321/?t=<token>`. Open it on a phone on
the **same Wi-Fi**. `server.js` streams state via SSE and accepts commands via POST. The
token persists in `.pairing`. Window-level commands (hide/show, zoom, click-through, quit,
opacity) are handled in `main.js`; others (theme, ask, adjust) go to the renderer.

## Setup tab
Fields: company, role, stack, topics, background, extra instructions — saved to
**localStorage** (per machine, so not visible to this AI session). `interviewContext()`
builds a context string injected into every answer. There is a **⚡ Fill: Full-Stack round**
preset button that one-click fills stack/topics/extra for a fresher full-stack interview.

## Known decisions / gotchas (important history)
- **STT language is fixed to English** (`&language=en` in `index.html`). It was previously
  `language=multi` for Hindi support, but that caused transcription mistakes, so it was set
  to English-only. There is still an **Answer language** dropdown (Auto/English/Hindi/Hinglish)
  that controls only the answer language, not transcription.
- **Groq is the active provider** (`PROVIDER=groq` in `.env`). Keep a `GEMINI_API_KEY` set so
  screen reading works (groq has no vision).
- The window defaults to **content-protection ON** (hidden from screen share) and
  **skip-taskbar ON**. These are privacy toggles, not exam-evasion.
- `EADDRINUSE` on the phone-server port was fixed with a single-instance lock +
  try/catch around `remote.start` + `server.on('error')`.
- Gemini thinking tokens once truncated answers → fixed with `thinkingBudget:0` +
  `maxOutputTokens`.
- Setup button once failed due to a temporal-dead-zone bug → wiring moved to end of script.
- **Back navigation**: Phone and Setup views each have a "← Back" button to return to the
  Questions/Answer screen (added because there was previously no way back).

## How to run / debug
```bash
npm install            # once
copy .env.example .env  # then fill DEEPGRAM_API_KEY + one provider key
npm start              # launches Electron
```
To restart during development (Windows):
```powershell
Get-Process electron | Stop-Process -Force
.\node_modules\electron\dist\electron.exe .
```
- No transcript → check `DEEPGRAM_API_KEY`.
- "No API key for provider X" → fill the key for `PROVIDER` in `.env`.
- Screen reading asks for a vision key → set `GEMINI_API_KEY` or `ANTHROPIC_API_KEY`.
- DevTools / console logs in the renderer are the fastest way to debug UI/STT issues.

## Guardrails for whoever edits this
- Never commit `.env` or `.pairing` (already git-ignored). Never print full API keys.
- Do NOT add features to hide the app from Task Manager, evade proctoring/anti-cheat, or
  make answer-reading undetectable in monitored exams — these were explicitly refused.
- Keep answers in the app short, simple, human, and interview-ready (see `SYSTEM` prompt
  in `index.html`).
