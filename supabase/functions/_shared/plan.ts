// Shared helpers for Edge Functions: CORS, the logged-in user, and plan checks.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by Supabase automatically.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

export function admin(): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export type Plan = {
  name: string;
  minutesQuota: number;
  minutesUsed: number;
  minutesLeft: number;
};

export type PlanState = { userId: string; db: SupabaseClient; plan: Plan; active: boolean };

/**
 * Logged-in user + their plan and minutes, WITHOUT refusing when minutes run out.
 * Returns the state, or a ready-to-send error Response (not logged in / no plan).
 */
export async function getUserPlan(req: Request): Promise<PlanState | Response> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Not logged in." }, 401);

  const db = admin();
  const { data: userData, error: userErr } = await db.auth.getUser(token);
  if (userErr || !userData?.user) return json({ error: "Session expired. Please log in again." }, 401);
  const userId = userData.user.id;

  const { data: sub } = await db
    .from("subscriptions")
    .select("plan,status,minutes_quota,current_period_start,current_period_end")
    .eq("user_id", userId)
    .maybeSingle();
  if (!sub) return json({ error: "No plan found for this account." }, 403);

  const expired = sub.current_period_end && new Date(sub.current_period_end) < new Date();
  const minutesUsed = await minutesUsedFor(db, userId, sub.plan, sub.current_period_start);
  const minutesLeft = Math.max(0, sub.minutes_quota - minutesUsed);
  return {
    userId,
    db,
    active: sub.status === "active" && !expired,
    plan: { name: sub.plan, minutesQuota: sub.minutes_quota, minutesUsed, minutesLeft },
  };
}

/** Trial counts all-time usage; paid plans count usage since the period started. */
export async function minutesUsedFor(db: SupabaseClient, userId: string, plan: string, periodStart: string): Promise<number> {
  let q = db.from("usage_sessions").select("minutes").eq("user_id", userId);
  if (plan !== "trial") q = q.gte("started_at", periodStart);
  const { data: rows } = await q;
  return (rows || []).reduce((s: number, r: { minutes: number | string }) => s + Number(r.minutes || 0), 0);
}

/**
 * Checks the caller is logged in and has an active plan with minutes left.
 * Returns the state on success, or a ready-to-send error Response.
 */
export async function requireActivePlan(req: Request): Promise<PlanState | Response> {
  const s = await getUserPlan(req);
  if (s instanceof Response) return s;
  if (!s.active) return json({ error: "Your plan is not active. Please upgrade." }, 402);
  if (s.plan.minutesLeft <= 0) return json({ error: "No minutes left on your plan. Please upgrade." }, 402);
  return s;
}
