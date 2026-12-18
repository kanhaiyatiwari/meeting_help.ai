// Account / login layer (Supabase Auth). Runs in the Electron MAIN process.
//
// Enabled only when SUPABASE_URL and SUPABASE_ANON_KEY are set in .env.
// If they are not set, the app runs exactly as before (no login) — handy for
// local development and personal use.
//
// The anon key is PUBLIC by design (safe to ship in the app). All protection
// comes from Row Level Security in supabase/migrations/001_init.sql.

const fs = require('fs');
const path = require('path');

let client = null;
let sessionFile = null;

function enabled() {
  return !!(process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY);
}

// Persist the login session to a small JSON file in the app's user-data folder,
// so the user stays signed in between launches.
function fileStorage(file) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  const write = (obj) => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj)); } catch {} };
  return {
    getItem: (k) => { const v = read()[k]; return v === undefined ? null : v; },
    setItem: (k, v) => { const o = read(); o[k] = v; write(o); },
    removeItem: (k) => { const o = read(); delete o[k]; write(o); },
  };
}

function init(userDataDir) {
  if (!enabled()) return;
  const { createClient } = require('@supabase/supabase-js');
  sessionFile = path.join(userDataDir, 'auth-session.json');
  client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
    auth: {
      storage: fileStorage(sessionFile),
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });
}

function friendly(err) {
  const m = String((err && err.message) || err || 'Something went wrong');
  if (/invalid login credentials/i.test(m)) return 'Wrong email or password.';
  if (/email not confirmed/i.test(m)) return 'Please confirm your email first (check your inbox), then log in.';
  if (/already registered|already exists/i.test(m)) return 'This email already has an account. Log in instead.';
  if (/password should be at least/i.test(m)) return 'Password is too short (use at least 6 characters).';
  if (/fetch failed|network/i.test(m)) return 'No internet connection, or the server is unreachable.';
  return m;
}

// What the UI needs: who is logged in, and their plan + minutes left.
async function getState() {
  if (!enabled()) return { enabled: false };
  try {
    const { data: { session } } = await client.auth.getSession();
    if (!session) return { enabled: true, user: null };
    const user = { id: session.user.id, email: session.user.email };

    const { data: sub } = await client
      .from('subscriptions')
      .select('plan,status,minutes_quota,current_period_end')
      .eq('user_id', user.id)
      .maybeSingle();
    const { data: used } = await client.rpc('my_minutes_used');

    let plan = null;
    if (sub) {
      const expired = sub.current_period_end && new Date(sub.current_period_end) < new Date();
      const minutesUsed = Number(used || 0);
      plan = {
        name: sub.plan,
        status: expired ? 'expired' : sub.status,
        minutesQuota: sub.minutes_quota,
        minutesUsed: Math.round(minutesUsed),
        minutesLeft: Math.max(0, Math.round(sub.minutes_quota - minutesUsed)),
        periodEnd: sub.current_period_end,
      };
    }
    return { enabled: true, user, plan };
  } catch (e) {
    return { enabled: true, user: null, error: friendly(e) };
  }
}

async function signIn(email, password) {
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) return { ok: false, error: friendly(error) };
  return { ok: true };
}

async function signUp(email, password) {
  const { data, error } = await client.auth.signUp({ email, password });
  if (error) return { ok: false, error: friendly(error) };
  // If email confirmation is ON in Supabase, there is no session yet.
  if (!data.session) return { ok: true, needsConfirm: true };
  return { ok: true };
}

async function signOut() {
  try { await client.auth.signOut(); } catch {}
  try { fs.unlinkSync(sessionFile); } catch {}
  return { ok: true };
}

async function resetPassword(email) {
  const { error } = await client.auth.resetPasswordForEmail(email);
  if (error) return { ok: false, error: friendly(error) };
  return { ok: true };
}

// Access token for calling our own Edge Functions later (step 2).
async function accessToken() {
  if (!enabled()) return null;
  const { data: { session } } = await client.auth.getSession();
  return session ? session.access_token : null;
}

// Call one of our Supabase Edge Functions as the logged-in user. Returns the raw
// fetch Response (so callers can stream). Throws a friendly Error on failure.
async function callFunction(name, body) {
  const token = await accessToken();
  if (!token) throw new Error('Please log in again.');
  try {
    return await fetch(`${process.env.SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        apikey: process.env.SUPABASE_ANON_KEY,
      },
      body: JSON.stringify(body || {}),
    });
  } catch (e) {
    throw new Error(friendly(e));
  }
}

// Read {"error": "..."} from a failed function response.
async function errorOf(res) {
  try { const j = await res.json(); if (j && j.error) return j.error; } catch {}
  if (res.status === 401) return 'Please log in again.';
  return `Server error (${res.status}). Try again.`;
}

// ---- Sign in with Google ----
// Desktop apps can't receive a web redirect directly, so we open Google in the
// user's normal browser and listen on a fixed local address for the result
// (the "loopback" method Google recommends for desktop apps). Supabase must list
// GOOGLE_REDIRECT under Authentication > URL Configuration > Redirect URLs.
const GOOGLE_PORT = 47821;
const GOOGLE_REDIRECT = `http://127.0.0.1:${GOOGLE_PORT}/auth/callback`;
let googlePending = null;
let googleUrl = '';
let googleCancel = null;

// Drop a sign-in that is still waiting on the browser (the user chose email instead).
function cancelGoogle() { if (googleCancel) googleCancel(); }

function donePage(ok, msg) {
  const color = ok ? '#6d34e6' : '#c0262d';
  return `<!doctype html><meta charset="utf-8"><title>TalkBini</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;font-family:Segoe UI,system-ui,sans-serif;background:#f4f1ff;color:#1d1736">
<div style="text-align:center;max-width:420px;padding:32px;background:#fff;border-radius:18px;border:1px solid #e4dcff">
<h1 style="margin:0 0 8px;font-size:22px;color:${color}">${ok ? 'You are signed in' : 'Sign-in failed'}</h1>
<p style="margin:0;color:#5d5578;line-height:1.5">${msg}</p></div></body>`;
}

function signInWithGoogle(openExternal) {
  if (googlePending) { // a second click reopens the browser page for the same attempt
    if (googleUrl) openExternal(googleUrl);
    return googlePending;
  }
  const http = require('http');
  const { createClient } = require('@supabase/supabase-js');
  // Separate PKCE client: keeps the code verifier in memory for this one sign-in,
  // without changing how email login or password reset work.
  const mem = {};
  const pkce = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
    auth: {
      flowType: 'pkce', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = v; }, removeItem: k => { delete mem[k]; } },
    },
  });

  googlePending = new Promise((resolve) => {
    let finished = false;
    const finish = (r) => { if (finished) return; finished = true; clearTimeout(timer); try { server.close(); } catch {} googlePending = null; googleUrl = ''; googleCancel = null; resolve(r); };
    googleCancel = () => finish({ ok: false, cancelled: true });

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, GOOGLE_REDIRECT);
      if (url.pathname !== '/auth/callback') { res.writeHead(404); res.end(); return; }
      const code = url.searchParams.get('code');
      const err = url.searchParams.get('error_description') || url.searchParams.get('error');
      let result;
      if (!code) result = { ok: false, error: err || 'Google sign-in was cancelled.' };
      else {
        const { data, error } = await pkce.auth.exchangeCodeForSession(code);
        if (error || !data.session) result = { ok: false, error: friendly(error || 'No session returned') };
        else {
          const { error: e2 } = await client.auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
          result = e2 ? { ok: false, error: friendly(e2) } : { ok: true };
        }
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(result.ok ? donePage(true, 'You can close this tab and go back to TalkBini.') : donePage(false, String(result.error).replace(/</g, '&lt;') + '<br>Close this tab and try again in TalkBini.'));
      finish(result);
    });
    server.on('error', (e) => finish({ ok: false, error: e.code === 'EADDRINUSE' ? 'Another sign-in is already open. Finish it in your browser, or restart TalkBini.' : friendly(e) }));
    const timer = setTimeout(() => finish({ ok: false, error: 'Google sign-in timed out. Try again.' }), 5 * 60 * 1000);

    server.listen(GOOGLE_PORT, '127.0.0.1', async () => {
      const { data, error } = await pkce.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: GOOGLE_REDIRECT, skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } },
      });
      if (error || !data.url) { finish({ ok: false, error: friendly(error || 'Could not start Google sign-in') }); return; }
      if (finished) return; // cancelled while the address was being prepared
      googleUrl = data.url;
      openExternal(data.url);
    });
  });
  return googlePending;
}

// The shared Supabase client (null when accounts are off). Used by cloud.js.
function getClient() { return client; }

// Paid purchases for the billing list (RLS returns only this user's rows).
async function listPurchases() {
  if (!enabled()) return { ok: false, error: 'Accounts are off.' };
  const { data, error } = await client
    .from('purchases')
    .select('razorpay_order_id,razorpay_payment_id,amount_paise,currency,minutes,paid_at')
    .eq('status', 'paid')
    .order('paid_at', { ascending: false });
  if (error) return { ok: false, error: friendly(error) };
  return { ok: true, rows: data || [] };
}

module.exports = { enabled, init, getState, signIn, signUp, signInWithGoogle, cancelGoogle, signOut, resetPassword, accessToken, callFunction, errorOf, getClient, listPurchases };
