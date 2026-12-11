// Razorpay -> TalkBini: "this order was paid". Adds the pack's minutes once.
// Razorpay signs the raw body with RAZORPAY_WEBHOOK_SECRET (set on the Razorpay
// Webhooks page and in Supabase secrets). JWT check is OFF for this function
// (Razorpay has no Supabase login); the signature is the security instead.
import { admin } from "../_shared/plan.ts";
import { CURRENCY, hmacHex, rzp, safeEqual } from "../_shared/razorpay.ts";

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
  if (!["payment.captured", "order.paid", "payment.authorized"].includes(evt?.event) || !orderId || !payment?.id) return ok("ignored");
  if (payment.status !== "captured" && payment.status !== "authorized") return ok("not captured");

  const db = admin();
  const { data: pur } = await db.from("purchases").select("amount_paise,status").eq("razorpay_order_id", orderId).maybeSingle();
  if (!pur) return ok("unknown order");          // not a TalkBini pack order
  if (pur.status === "paid") return ok("already credited");
  if (Number(payment.amount) !== pur.amount_paise) {
    console.error("webhook amount mismatch", orderId, payment.amount, pur.amount_paise);
    return ok("amount mismatch");
  }

  // Razorpay set to manual capture (or the customer closed the window before the app verified):
  // capture the authorized payment ourselves so the money is kept and the minutes are added.
  if (payment.status === "authorized") {
    try {
      await rzp(`/payments/${payment.id}/capture`, { method: "POST", body: { amount: pur.amount_paise, currency: CURRENCY } });
    } catch (e) {
      console.error("webhook capture failed", payment.id, e);
      return new Response("Retry later", { status: 500 });
    }
  }

  const { error } = await db.rpc("credit_purchase", { p_order_id: orderId, p_payment_id: payment.id });
  if (error) {
    console.error("credit_purchase", error);
    return new Response("Retry later", { status: 500 }); // Razorpay retries
  }
  return ok("credited");
});
