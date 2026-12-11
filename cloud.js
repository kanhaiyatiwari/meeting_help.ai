// Live phone <-> desktop link over the internet (Supabase Realtime).
// Runs in the Electron MAIN process.
//
// The desktop app and the phone web app (https://talkbini.com/app) log in with the
// same account and join the private channel 'talkbini:<user id>'. No Wi-Fi pairing.
//   desktop -> phone : 'state' broadcasts (listening, question, answer, …)
//   phone -> desktop : 'cmd' broadcasts ({ action: 'start' } etc.)
//   phone -> desktop : 'hello' (asks for a full state snapshot)
//   presence         : desktop tracks { role: 'desktop' } so the phone can show "online".
// Who may join is enforced on the server by supabase/migrations/004_realtime_channel.sql.

const auth = require('./auth');

const SEND_EVERY_MS = 250; // batch streaming answer updates (fewer messages, still feels live)

let onCmd = () => {};
let channel = null;
let userId = null;
let state = { listening: false, question: '', answer: '' };
let pending = null;
let sendTimer = null;
let retryTimer = null;
let authHooked = false;
let subscribed = false;

function init(opts) { onCmd = opts.onCmd || onCmd; }

async function start() {
  const client = auth.getClient();
  if (!client) return; // accounts off (dev mode without Supabase)
  const { data: { session } } = await client.auth.getSession();
  if (!session) return; // not logged in yet; start() runs again after login
  if (channel && userId === session.user.id) return; // already connected

  await stop();
  userId = session.user.id;
  hookAuth(client);
  await client.realtime.setAuth(session.access_token);

  const ch = client.channel(`talkbini:${userId}`, {
    config: { private: true, broadcast: { self: false }, presence: { key: 'desktop' } },
  });
  channel = ch;
  // Handlers ignore events from an older, replaced channel.
  ch
    .on('broadcast', { event: 'cmd' }, ({ payload }) => { if (ch !== channel) return; try { if (payload && payload.action) onCmd(payload); } catch {} })
    .on('broadcast', { event: 'hello' }, () => { if (ch === channel) sendNow({ ...state }); })
    .subscribe((status) => {
      if (ch !== channel) return;
      subscribed = status === 'SUBSCRIBED';
      console.log('[cloud] phone channel:', status);
      if (status === 'SUBSCRIBED') {
        ch.track({ role: 'desktop', since: Date.now() }).catch(() => {});
        sendNow({ ...state });
      } else {
        scheduleRetry(); // CHANNEL_ERROR / TIMED_OUT / unexpected CLOSED
      }
    });
}

// Keep the channel's login token fresh; drop the channel on logout.
function hookAuth(client) {
  if (authHooked) return;
  authHooked = true;
  client.auth.onAuthStateChange((event, session) => {
    if (session && (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN')) client.realtime.setAuth(session.access_token);
    if (event === 'SIGNED_OUT') stop();
  });
}

function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(async () => { retryTimer = null; const c = channel; channel = null; userId = null; try { if (c) await auth.getClient().removeChannel(c); } catch {} start().catch(() => scheduleRetry()); }, 5000);
}

async function stop() {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  if (sendTimer) { clearTimeout(sendTimer); sendTimer = null; }
  pending = null;
  subscribed = false;
  const c = channel;
  channel = null;
  userId = null;
  if (c) { try { await auth.getClient().removeChannel(c); } catch {} }
}

function sendNow(payload) {
  if (!channel) return;
  channel.send({ type: 'broadcast', event: 'state', payload }).catch(() => {});
}

// Status from the app (same objects the Wi-Fi remote gets). Batched while answers stream.
function broadcast(obj) {
  for (const k of Object.keys(obj)) if (obj[k] !== undefined) state[k] = obj[k];
  pending = { ...(pending || {}), ...obj };
  if (sendTimer) return;
  sendTimer = setTimeout(() => { sendTimer = null; const p = pending; pending = null; if (p) sendNow(p); }, SEND_EVERY_MS);
}

function connected() { return subscribed; }

module.exports = { init, start, stop, broadcast, connected };
