// Razorpay -> TalkBini: "this order was paid". Adds the pack's minutes once.
// Razorpay signs the raw body with RAZORPAY_WEBHOOK_SECRET (set on the Razorpay
// Webhooks page and in Supabase secrets). JWT check is OFF for this function
// (Razorpay has no Supabase login); the signature is the security instead.
import { admin } from "../_shared/plan.ts";
import { hmacHex, safeEqual } from "../_shared/razorpay.ts";

const ok = (msg = "ok") => new Response(msg, { status: 200 });

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Use POST", { status: 405 });
  const secret = Deno.env.get("RAZORPAY_WEBHOOK_SECRET") || "";
  if (!secret) return new Response("Webhook not configured", { status: 503 });

  const raw = await req.text();
  const sig = req.headers.get("x-razorpay-signature") || "";
  const expected = await hmacHex(secret, raw);
  if (!sig || !safeEqual(expected, sig)) return new Response("Bad signature", { status: 400 });

  let evt: any;
  try { evt = JSON.parse(raw); } catch { return new Response("Bad JSON", { status: 400 }); }

  const payment = evt?.payload?.payment?.entity;
  const orderId: string = evt?.payload?.order?.entity?.id || payment?.order_id || "";
  if (!["payment.captured", "order.paid"].includes(evt?.event) || !orderId || !payment?.id) return ok("ignored");
  if (payment.status !== "captured") return ok("not captured");

  const db = admin();
  const { data: pur } = await db.from("purchases").select("amount_paise,status").eq("razorpay_order_id", orderId).maybeSingle();
  if (!pur) return ok("unknown order");          // not a TalkBini pack order
  if (pur.status === "paid") return ok("already credited");
  if (Number(payment.amount) !== pur.amount_paise) {
    console.error("webhook amount mismatch", orderId, payment.amount, pur.amount_paise);
    return ok("amount mismatch");
  }

  const { error } = await db.rpc("credit_purchase", { p_order_id: orderId, p_payment_id: payment.id });
  if (error) {
    console.error("credit_purchase", error);
    return new Response("Retry later", { status: 500 }); // Razorpay retries
  }
  return ok("credited");
});
