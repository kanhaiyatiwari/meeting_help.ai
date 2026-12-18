// POST /functions/v1/usage   (Authorization: Bearer <user access token>)
// Body: { action: "start", stt: true }           → { session_id, minutes_left, stt_token? }
//       (stt: also return a speech token, saving the app a second request)
//       { action: "beat", session_id }           → { minutes_left, stop?: true, reason? }
//       { action: "stop", session_id }           → { minutes_left }
//
// Counts listening minutes with the SERVER clock. The app sends a heartbeat
// about every 30 s while listening. Each heartbeat adds the time since the
// previous one, capped at MAX_GAP_SECONDS — so if the app is closed, asleep or
// offline, that gap is not charged. When the plan runs out, the reply says
// stop: true and the app stops listening.
import { cors, json, getUserPlan, requireActivePlan } from "../_shared/plan.ts";
import { grantSpeechToken } from "../_shared/deepgram.ts";

const MAX_GAP_SECONDS = 90;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  let body: { action?: string; session_id?: number | string; stt?: boolean };
  try { body = await req.json(); } catch { return json({ error: "Bad JSON." }, 400); }
  const action = body.action;

  // ---- start a listening session ----
  if (action === "start") {
    const s = await requireActivePlan(req);
    if (s instanceof Response) return s;
    // Ask Deepgram while the session is being written; only handed out if that succeeds.
    const grant = body.stt ? grantSpeechToken() : Promise.resolve(null);
    // Close any session left open by a crash. Its time was already counted up to its last heartbeat.
    const { data: open } = await s.db.from("usage_sessions").select("id,last_beat_at").eq("user_id", s.userId).is("ended_at", null);
    for (const o of open || []) {
      await s.db.from("usage_sessions").update({ ended_at: o.last_beat_at }).eq("id", o.id);
    }
    const now = new Date().toISOString();
    const { data: row, error } = await s.db
      .from("usage_sessions")
      .insert({ user_id: s.userId, started_at: now, last_beat_at: now, minutes: 0 })
      .select("id")
      .single();
    if (error || !row) { console.error("usage start failed:", error?.message); return json({ error: "Could not start session. Try again." }, 500); }
    const stt = await grant; // if this failed the app asks stt-token itself
    return json({ session_id: row.id, minutes_left: Math.ceil(s.plan.minutesLeft), ...(stt ? { stt_token: stt.access_token } : {}) });
  }

  // ---- heartbeat / stop ----
  if (action === "beat" || action === "stop") {
    const s = await getUserPlan(req);
    if (s instanceof Response) return s;
    const id = Number(body.session_id);
    if (!Number.isFinite(id)) return json({ error: "Missing session_id." }, 400);

    const { data: row } = await s.db
      .from("usage_sessions")
      .select("id,minutes,last_beat_at,ended_at")
      .eq("id", id)
      .eq("user_id", s.userId)
      .maybeSingle();
    if (!row || row.ended_at) {
      // Unknown or already-closed session: nothing to add.
      return json({ minutes_left: Math.ceil(s.plan.minutesLeft), stop: action === "beat", reason: "Session ended. Press Start again." });
    }

    const now = new Date();
    const gapSec = Math.max(0, Math.min(MAX_GAP_SECONDS, (now.getTime() - new Date(row.last_beat_at).getTime()) / 1000));
    const addMin = gapSec / 60;
    const minutesLeft = Math.max(0, s.plan.minutesLeft - addMin);
    const outOfTime = !s.active || minutesLeft <= 0;
    const end = action === "stop" || outOfTime;

    const update: Record<string, unknown> = {
      minutes: Math.round((Number(row.minutes) + addMin) * 100) / 100,
      last_beat_at: now.toISOString(),
    };
    if (end) update.ended_at = now.toISOString();
    const { error } = await s.db.from("usage_sessions").update(update).eq("id", row.id);
    if (error) console.error("usage update failed:", error.message);

    const res: Record<string, unknown> = { minutes_left: Math.ceil(minutesLeft) };
    if (outOfTime && action === "beat") {
      res.stop = true;
      res.reason = !s.active ? "Your plan is not active. Please upgrade." : "No minutes left on your plan. Please upgrade.";
    }
    return json(res);
  }

  return json({ error: "Unknown action." }, 400);
});
