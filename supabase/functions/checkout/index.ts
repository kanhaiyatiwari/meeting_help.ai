// Buy the 12-hour pack.
//   POST { action: "create" }  -> creates a Razorpay order for the logged-in user
//   POST { action: "verify", order_id, payment_id, signature } -> checks the payment and adds minutes
// The price is fixed here on the server; the browser can't change it.
// The razorpay-webhook function credits the same order too (whichever runs first wins; credit is once-only).
import { admin, cors, json } from "../_shared/plan.ts";
import { PACK, hmacHex, keys, rzp, safeEqual } from "../_shared/razorpay.ts";

// While the account uses TEST keys, only these emails may buy (test cards would otherwise give free minutes).
const TEST_BUYERS = (Deno.env.get("TEST_BUYER_EMAILS") || "kahaiya658@gmail.com")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  const k = keys();
  if (!k.id || !k.secret) return json({ error: "Payments are not set up yet." }, 503);

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const db = admin();
  const { data: u, error: uErr } = await db.auth.getUser(token);
  if (uErr || !u?.user) return json({ error: "Please log in again." }, 401);
  const user = u.user;
  const email = (user.email || "").toLowerCase();

  const body = await req.json().catch(() => ({}));

  try {
    if (body.action === "create") {
      if (k.testMode && !TEST_BUYERS.includes(email)) {
        return json({ error: "Online payment opens very soon. Please check back shortly." }, 403);
      }
      const order = await rzp("/orders", {
        method: "POST",
        body: {
          amount: PACK.amountPaise,
          currency: PACK.currency,
          receipt: "tb_" + Date.now(),
          notes: { user_id: user.id, email, pack: "12h" },
        },
      });
      const { error } = await db.from("purchases").insert({
        user_id: user.id,
        razorpay_order_id: order.id,
        amount_paise: PACK.amountPaise,
        currency: PACK.currency,
        minutes: PACK.minutes,
      });
      if (error) throw new Error(error.message);
      return json({
        key_id: k.id,
        order_id: order.id,
        amount: PACK.amountPaise,
        currency: PACK.currency,
        description: PACK.label,
        email: user.email,
        test_mode: k.testMode,
      });
    }

    if (body.action === "verify") {
      const orderId = String(body.order_id || "");
      const paymentId = String(body.payment_id || "");
      const signature = String(body.signature || "");
      if (!orderId || !paymentId || !signature) return json({ error: "Missing payment details." }, 400);

      const expected = await hmacHex(k.secret, orderId + "|" + paymentId);
      if (!safeEqual(expected, signature)) return json({ error: "Payment could not be verified." }, 400);

      const { data: pur } = await db.from("purchases").select("user_id,amount_paise,status").eq("razorpay_order_id", orderId).maybeSingle();
      if (!pur || pur.user_id !== user.id) return json({ error: "Order not found." }, 404);
      if (pur.status === "paid") return json({ ok: true, credited: false, minutes: PACK.minutes });

      // Make sure the money is actually captured (capture it if it was only authorized).
      let pay = await rzp("/payments/" + paymentId);
      if (pay.order_id !== orderId || Number(pay.amount) !== pur.amount_paise) return json({ error: "Payment does not match the order." }, 400);
      if (pay.status === "authorized") {
        pay = await rzp(`/payments/${paymentId}/capture`, { method: "POST", body: { amount: pur.amount_paise, currency: PACK.currency } });
      }
      if (pay.status !== "captured") return json({ error: "Payment is not complete yet. Minutes will be added as soon as it is." }, 409);

      const { data: credited, error } = await db.rpc("credit_purchase", { p_order_id: orderId, p_payment_id: paymentId });
      if (error) throw new Error(error.message);
      return json({ ok: true, credited: !!credited, minutes: PACK.minutes });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error("checkout", e);
    return json({ error: "Payment service error: " + (e instanceof Error ? e.message : String(e)) }, 502);
  }
});
