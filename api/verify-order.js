const Stripe = require("stripe");

/* tells success.html whether a checkout session is a real, freshly paid deposit,
   so the google ads conversion only fires for new bookings (not for balance payments,
   test payments or made-up urls). returns no personal data. */
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const sid = String((req.query && req.query.session_id) || "");
  if (!/^cs_(test_|live_)?[A-Za-z0-9]{10,}$/.test(sid)) {
    return res.status(400).json({ counts: false });
  }

  try {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const s = await stripe.checkout.sessions.retrieve(sid);
    const meta = s.metadata || {};
    const ageHours = (Date.now() / 1000 - s.created) / 3600;

    const counts =
      s.livemode === true &&                  // no stripe test payments
      s.payment_status === "paid" &&          // really paid
      meta.is_final_payment !== "true" &&     // a balance payment is not a new booking
      ageHours < 25;                          // not an old link opened again

    return res.status(200).json({
      counts,
      ref: meta.reference_code || null,
      value: (s.amount_total || 0) / 100,
      currency: String(s.currency || "eur").toUpperCase(),
    });
  } catch (err) {
    console.error("verify-order failed:", err.message);
    return res.status(200).json({ counts: false });
  }
};
