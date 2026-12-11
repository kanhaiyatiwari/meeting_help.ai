# Supabase setup — accounts & login (Step 1)

This turns on **sign-up / log-in** in the app. Until you do this, the app keeps
working exactly as before with no login.

## 1. Create the project (5 min)
1. Go to https://supabase.com → sign in → **New project**.
2. Name: anything (e.g. `copilot`). Region: **Mumbai (ap-south-1)** for Indian users.
3. Set a strong database password and save it in your password manager.

## 2. Create the tables
1. In the project: **SQL Editor → New query**.
2. Open [`supabase/migrations/001_init.sql`](supabase/migrations/001_init.sql), copy everything, paste, click **Run**.
   Then do the same with [`002_grants.sql`](supabase/migrations/002_grants.sql) (table permissions — newer projects need it).
   *Or, with the CLI linked:* `npx supabase db push --remote` runs both.
3. Check **Table Editor**: you should see `profiles`, `subscriptions`, `usage_sessions`.

What it creates:
| Table | Purpose |
|---|---|
| `profiles` | One row per user (email, name). |
| `subscriptions` | Plan per user. New sign-ups get `trial` with **20 free minutes**. Pro = 1200 min (20 h) per month. |
| `usage_sessions` | Minutes used per listening session (filled by the server in step 2). |

Security: users can only **read** their own rows. Plans and usage can only be
**changed by server code** (Edge Functions / payment webhook), never from the app.

## 3. Auth settings
**Authentication → Sign In / Providers → Email**:
- Keep **Email** enabled.
- **Confirm email**: ON is recommended (stops fake accounts farming free trials).
  The user signs up in the app → clicks the link in the email → logs in in the app.

**Authentication → URL Configuration**: set **Site URL** to your landing page
later (for now `https://example.com` is fine — it's only where the confirm link lands).

## 4. Put the keys in `.env`
**Project Settings → API** (or **API Keys**):
```
SUPABASE_URL=https://xxxxxxxx.supabase.co
SUPABASE_ANON_KEY=eyJ...   (the "anon" / "publishable" key)
```
- The **anon** key is public by design — safe inside the app.
- **Never** put the `service_role` / secret key in `.env` or in the app. It is only for server code.

## 5. Test
1. `npm start` → a **Welcome** login screen appears.
2. **Create account** → confirm email → **Log in**.
3. The top bar shows **👤 Trial · 20 min left**. Click it to see the account / log out.
4. In Supabase **Table Editor → subscriptions** you should see your new trial row.

To give yourself Pro while testing, in **SQL Editor**:
```sql
update public.subscriptions
set plan = 'pro', minutes_quota = 1200, current_period_start = now(), current_period_end = now() + interval '30 days'
where user_id = (select id from auth.users where email = 'you@example.com');
```

# Step 2 — move the Deepgram / AI keys to the server

Once `SUPABASE_URL` + `SUPABASE_ANON_KEY` are in `.env`, the app **stops using** the
Deepgram/Groq/Gemini keys from `.env` and calls two server functions instead:

| Function | What it does |
|---|---|
| [`ask`](supabase/functions/ask/index.ts) | Checks login + plan, calls Groq (or Gemini for screenshots) with the server's key, streams the answer back. |
| [`stt-token`](supabase/functions/stt-token/index.ts) | Checks login + plan, gets a **60-second Deepgram token**. The app opens the Deepgram connection with it; the real key never leaves the server. |

Both refuse with a clear message when the user is logged out, the plan is inactive,
or there are no minutes left ([`_shared/plan.ts`](supabase/functions/_shared/plan.ts)).

## A. Add the secret keys (Dashboard — easiest)
Supabase Dashboard → **Edge Functions → Secrets** (or *Project Settings → Edge Functions*). Add:

| Name | Value |
|---|---|
| `DEEPGRAM_API_KEY` | your Deepgram key (needs **Member** role or higher — check in console.deepgram.com → API Keys) |
| `PROVIDER` | `groq` |
| `GROQ_API_KEY` | your Groq key |
| `GEMINI_API_KEY` | your Gemini key (for screen reading) |
| `DEEPSEEK_API_KEY` / `ANTHROPIC_API_KEY` | optional |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are added by Supabase automatically — don't add them.

## B. Deploy the functions (PowerShell, from the project folder)
Uses the Supabase CLI through `npx` (nothing to install globally). Get your **project ref**
from the dashboard URL: `https://supabase.com/dashboard/project/<project-ref>`.

```powershell
npx supabase login
```
```powershell
npx supabase link --project-ref YOUR_PROJECT_REF
```
```powershell
npx supabase functions deploy ask
```
```powershell
npx supabase functions deploy stt-token
```

## C. Test
1. `npm start` → log in.
2. Type a question in the box at the bottom → the answer should stream (this goes through `ask`).
3. Click **Start** → speak with **Answer mic (test)** ON → transcript should appear (this uses `stt-token`).
4. Screenshot (`Ctrl+Shift+S`) → should answer via Gemini.
5. If something fails: Dashboard → **Edge Functions → ask / stt-token → Logs**.

**Important:** once this works, you can remove the Deepgram/Groq/Gemini keys from the
`.env` of any copy you give to other people — only `SUPABASE_URL` and `SUPABASE_ANON_KEY` are needed.

# Step 3 — counting minutes ✅

Function [`usage`](supabase/functions/usage/index.ts) + migration
[`003_usage_heartbeat.sql`](supabase/migrations/003_usage_heartbeat.sql).

- **Start** → the app opens a usage session on the server.
- While listening, the app sends a heartbeat every **30 s**. The **server clock** measures
  the time (the app can't fake it). Each heartbeat adds at most **90 s**, so time while the
  app was closed, asleep or offline is not charged.
- When minutes run out, the server replies `stop` → the app stops listening and shows
  "No minutes left on your plan". **Start** is then refused.
- If the server can't be reached for ~90 s, listening stops (no free minutes while offline).
- **Stop** / Quit closes the session. A crashed session is closed at its last heartbeat.
- The top bar's **👤 Trial · N min left** updates live.
- Only **listening** uses minutes. Typed questions and screenshots don't (they still need minutes left > 0).

Deploy after changes: `npx supabase db push --remote`, then
`npx supabase functions deploy usage` (and `ask` / `stt-token` if `_shared/plan.ts` changed).
If a deploy says "internal error (500)", just run it again — it's a temporary Supabase hiccup.

**Test the limit quickly** (SQL Editor) — give yourself 2 minutes, listen, it stops by itself:
```sql
update public.subscriptions set minutes_quota = 2
where user_id = (select id from auth.users where email = 'you@example.com');
delete from public.usage_sessions
where user_id = (select id from auth.users where email = 'you@example.com');
```
Set `minutes_quota` back to `20` afterwards.

## What's NOT done yet (next steps)
- **Step 4:** Razorpay webhook → sets `plan = 'pro'` after payment.
- Known limit: the app connects to Deepgram directly, so a modified app could keep a
  connection open without sending heartbeats. A server audio relay closes that gap later.
