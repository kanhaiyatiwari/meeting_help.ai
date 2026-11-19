# Interview Copilot

A desktop overlay (Electron) that listens to an interview or meeting, transcribes it in
real time, and shows short, interview-ready answers on screen. It can read your screen for
coding questions, and you can control it from your phone on the same Wi-Fi.

**Everyone uses their own API keys** — nothing is billed to anyone else, and keys stay only
on your own machine in a local `.env` file that is never uploaded.

---

## ⚡ Fastest setup — let an AI do it for you

Open this folder in **Claude Code**, the **Claude desktop app**, or **Codex**, and paste:

> **"Read README.md, CLAUDE.md and SETUP.md, then set this app up on my machine. Detect my
> OS, install what's missing, create my `.env`, and ask me for each API key one at a time.
> When done, start the app."**

The agent already has detailed instructions in `CLAUDE.md` / `AGENTS.md` and will handle
the rest. If you prefer to do it yourself, follow **[SETUP.md](SETUP.md)**.

---

## What you need

- **Node.js 18+** — https://nodejs.org (LTS installer)
- **API keys** (free tiers work):
  - **Deepgram** (speech-to-text, required) — https://console.deepgram.com
  - **One** LLM provider: **Groq** (free, recommended) · Gemini (free, screen-read) ·
    Anthropic (paid, best) · DeepSeek (cheap, no screen-read)

## Manual quick start

```bash
npm install
copy .env.example .env     # macOS/Linux: cp .env.example .env
# edit .env and paste your keys
npm start
```

Click **Start**, allow mic + system audio, and speak a question.

## Phone control (optional)

Phone and laptop on the **same Wi-Fi** → click **Phone** in the app → open the shown
address in your phone's browser.

---

## Notes

- **Windows** is the primary, fully-tested platform (system-audio capture works best there).
  It runs on macOS/Linux too, but capturing the *other side's* audio may need extra setup.
- Use this for **interview practice and meetings where AI help is allowed** — not to cheat
  in proctored/monitored exams.
- Full step-by-step guide: **[SETUP.md](SETUP.md)** · Troubleshooting is at the bottom of it.
