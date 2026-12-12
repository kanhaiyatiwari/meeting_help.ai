// Razorpay helpers shared by `checkout` and `razorpay-webhook`.
// Keys live only in Supabase Edge Function secrets, never in the app or website.

export const CURRENCY = "INR";
// The packs on sale. Prices are fixed here on the server; the browser/app only sends the pack id.
export const PACKS: Record<string, { amountPaise: number; minutes: number; label: string }> = {
  h1: { amountPaise: 29900, minutes: 60, label: "1-hour pack (60 minutes)" },
  h12: { amountPaise: 159900, minutes: 720, label: "12-hour pack (720 minutes)" },
};
export const DEFAULT_PACK = "h12";

export function keys() {
  const id = (Deno.env.get("RAZORPAY_KEY_ID") || "").trim();
  const secret = (Deno.env.get("RAZORPAY_KEY_SECRET") || "").trim();
  return { id, secret, testMode: id.startsWith("rzp_test_") };
}

/** Calls the Razorpay REST API with the account's key pair. */
export async function rzp(path: string, init: { method?: string; body?: unknown } = {}) {
  const { id, secret } = keys();
  const res = await fetch("https://api.razorpay.com/v1" + path, {
    method: init.method || "GET",
    headers: { Authorization: "Basic " + btoa(id + ":" + secret), "Content-Type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data?.error?.description as string) || `Razorpay error ${res.status}`);
  return data;
}

/** Hex HMAC-SHA256 of `message` with `secret`. */
export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string compare. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
