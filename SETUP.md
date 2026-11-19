# Interview Copilot — Setup Guide (for your own laptop + phone)

This is a desktop app (Windows) that listens to an interview/meeting, transcribes it,
and shows you short, interview-ready answers. You can also control it from your phone
on the same Wi-Fi.

> **You bring your own API keys.** The app costs nothing to the owner — each person
> uses their own free/paid keys. Your keys stay only on your laptop (in a `.env` file
> that is never uploaded).

---

## How to use this file with Claude (easiest way)

Open **Claude Code** (or the Claude desktop app) in this project folder and paste:

> "Read SETUP.md and walk me through setting this app up on my machine step by step.
> I'm on Windows. Ask me for my API keys one at a time and put them in the .env file."

Claude will do the rest. If you'd rather do it by hand, follow the steps below.

---

## What you need first (one time)

1. **Node.js (v18 or newer)** — https://nodejs.org (download the "LTS" installer, click Next → Next → Install).
2. **Git** — https://git-scm.com/download/win (only needed to download the code; or just download the ZIP from GitHub instead).

To check they installed, open **PowerShell** and run:

```bash
node -v
git --version
```

Both should print a version number.

---

## Step 1 — Get the code

Ask the owner to add you as a collaborator on the private GitHub repo, then:

```bash
git clone https://github.com/<owner-username>/<repo-name>.git
cd <repo-name>
```

(Or on GitHub: **Code → Download ZIP**, unzip it, and open that folder in PowerShell.)

---

## Step 2 — Install the app's packages

```bash
npm install
```

This downloads Electron and the libraries. It runs once and can take a few minutes.

---

## Step 3 — Add your own API keys

1. Copy `.env.example` to a new file named `.env`:

```bash
copy .env.example .env
```

2. Open `.env` in Notepad and paste **your own** keys. You need:
   - **DEEPGRAM_API_KEY** (required, for speech-to-text) — free key at https://console.deepgram.com
   - **ONE** LLM provider key (the app uses whichever you set in `PROVIDER`):
     - `groq` → `GROQ_API_KEY` — free, fast — https://console.groq.com/keys  *(recommended to start)*
     - `gemini` → `GEMINI_API_KEY` — free, can read the screen — https://aistudio.google.com/apikey
     - `anthropic` → `ANTHROPIC_API_KEY` — paid, best quality — https://console.anthropic.com
     - `deepseek` → `DEEPSEEK_API_KEY` — cheap, no screen reading — https://platform.deepseek.com

   Example `.env` for the free Groq setup:
   ```
   DEEPGRAM_API_KEY=your_deepgram_key_here
   PROVIDER=groq
   GROQ_API_KEY=your_groq_key_here
   MODEL=
   ```

   > **Tip:** keep `PROVIDER=groq` and also fill `GEMINI_API_KEY` — then "Read screen"
   > (for coding questions) works automatically, even though Groq itself has no vision.

---

## Step 4 — Run it

```bash
npm start
```

The overlay window opens. Click **Start** and allow microphone + system audio when asked.
Speak a question → the answer appears on the right.

---

## Step 5 — Control it from your phone (optional)

1. Make sure your **phone and laptop are on the same Wi-Fi**.
2. In the app, click **Phone** — it shows a web address (like `http://192.168.x.x:17321/?t=...`).
3. Open that address in your phone's browser. You can now Start/Stop, read the screen,
   ask follow-ups, and adjust the answer from your phone.

---

## Common problems

| Problem | Fix |
|---|---|
| `node` or `npm` not recognised | Node.js not installed, or reopen PowerShell after installing. |
| App opens but no transcript | `DEEPGRAM_API_KEY` is empty or wrong in `.env`. |
| "No API key for provider…" | The key for the `PROVIDER` you chose is empty in `.env`. |
| Screen reading says it needs a vision key | Set `GEMINI_API_KEY` (or `ANTHROPIC_API_KEY`) in `.env`. |
| Phone page won't open | Phone not on the same Wi-Fi, or firewall blocking — allow Node.js through Windows Firewall. |

---

## Rules (please read)

- **Your keys = your bill.** Watch your own usage on each provider's dashboard.
- **Never commit your `.env`** or share your keys. The project already ignores `.env`.
- Use this for **interview practice and meetings where AI help is allowed** — not to
  cheat in proctored/monitored exams. That can get you banned and your result cancelled.
