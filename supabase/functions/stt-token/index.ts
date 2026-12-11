// POST /functions/v1/stt-token   (Authorization: Bearer <user access token>)
// Response: { access_token, expires_in, minutes_left }
//
// Gives the app a SHORT-LIVED Deepgram token, so the real DEEPGRAM_API_KEY never
// leaves the server. The app opens the Deepgram WebSocket directly with this
// token; it only needs to be valid when the connection opens.
// Secret needed: DEEPGRAM_API_KEY (a key with "Member" permission or higher).
import { cors, json, requireActivePlan } from "../_shared/plan.ts";

const TTL_SECONDS = 60;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  const gate = await requireActivePlan(req);
  if (gate instanceof Response) return gate;

  // Only hand out a transcription token while a counted listening session is open
  // (the app sends a heartbeat every 30 s). Stops a modified app using Deepgram for free.
  const since = new Date(Date.now() - 150_000).toISOString();
  const { data: open } = await gate.db.from("usage_sessions").select("id").eq("user_id", gate.userId).is("ended_at", null).gte("last_beat_at", since).limit(1);
  if (!open || !open.length) return json({ error: "Press Start again to begin a counted session." }, 409);

  const key = Deno.env.get("DEEPGRAM_API_KEY");
  if (!key) return json({ error: "Transcription is not configured." }, 503);

  const res = await fetch("https://api.deepgram.com/v1/auth/grant", {
    method: "POST",
    headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ttl_seconds: TTL_SECONDS }),
  });
  if (!res.ok) {
    console.error("deepgram grant failed:", res.status, await res.text());
    return json({ error: "Could not start transcription. Try again." }, 502);
  }
  const data = await res.json();
  return json({
    access_token: data.access_token,
    expires_in: data.expires_in ?? TTL_SECONDS,
    minutes_left: Math.floor(gate.plan.minutesLeft),
  });
});
