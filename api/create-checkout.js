const Stripe = require("stripe");
const payHandler = require("./_pay-handler");

/* ── collect raw body from stream ── */
async function parseBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body; // already parsed by some runtimes
  }
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk.toString()));
    req.on("end", () => {
      try { resolve(JSON.parse(data || "{}")); }
      catch (e) { reject(new Error("Invalid JSON body")); }
    });
    req.on("error", reject);
  });
}

/* ── reference code: KF-YYMM-XXXX ── */
function generateRef() {
  const now = new Date();
  const yymm =
    String(now.getFullYear()).slice(2) +
    String(now.getMonth() + 1).padStart(2, "0");
  const rand = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `KF-${yymm}-${rand}`;
}

/* ── several pieces under one deposit ──
   the form sends items: [{ garment_type }] plus one shared description and
   repair style. we fold them into the existing single-garment fields so the
   admin panel and emails keep working unchanged. */
const MAX_ITEMS = 8;
const clip = (v, n) => String(v || "").substring(0, n);
const plain = (v) => clip(String(v || "").replace(/[^\w .-]/g, ""), 60);

function readItems(body) {
  if (Array.isArray(body.items)) {
    return body.items.slice(0, MAX_ITEMS).map((it) => String((it && it.garment_type) || "").trim());
  }
  return [String(body.garment_type || "").trim()]; // old single-garment payload
}

module.exports = async function handler(req, res) {
  // GET = long-lived emailed payment link (/api/pay is rewritten here)
  if (req.method === "GET") return payHandler(req, res);

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  let body;
  try { body = await parseBody(req); }
  catch { return res.status(400).json({ error: "Invalid request body" }); }

  const { name, email, phone, damage_description, repair_preference, street, house_number, postal_code, city } = body;

  /* ── pieces ── */
  const garments = readItems(body);
  if (!garments.length || garments.some((g) => !g)) {
    return res.status(400).json({ error: "Kies een kledingstuk voor elk stuk." });
  }
  const garment_type = garments.length === 1 ? garments[0] : clip(`${garments.length} stuks: ${garments.join(" + ")}`, 300);
  const material = body.material || "n.t.b.";       // assessed in the atelier
  const damage_type = body.damage_type || "zie omschrijving";

  /* ── validation ── */
  const required = { name, email, damage_description, repair_preference, street, house_number, postal_code, city };
  for (const [key, val] of Object.entries(required)) {
    if (!val || !String(val).trim()) {
      return res.status(400).json({ error: `Veld verplicht: ${key}` });
    }
  }

  const referenceCode = generateRef();
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

  const baseUrl = process.env.BASE_URL;
  if (!baseUrl) {
    console.error("BASE_URL env var is not set");
    return res.status(500).json({ error: "Serverconfiguratie-fout. Probeer later opnieuw." });
  }

  try {
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card", "ideal"],
      line_items: [
        {
          price_data: {
            currency: "eur",
            product_data: {
              name: "KnitFix · aanbetaling",
              description: clip(`${garment_type} · verzending heen en terug inbegrepen`, 300),
            },
            unit_amount: 3000, // €30.00
          },
          quantity: 1,
        },
      ],
      mode: "payment",
      customer_email: email,
      locale: "nl",
      metadata: {
        reference_code:     referenceCode,
        customer_name:      name,
        customer_email:     email,
        customer_phone:     phone || "",
        garment_type:       garment_type,
        material:           material,
        damage_type:        damage_type,
        damage_description: clip(damage_description, 490),
        item_count:         String(garments.length),
        repair_preference:  repair_preference,
        street:             street,
        house_number:       house_number,
        postal_code:        postal_code,
        city:               city,
        heard_via:          plain(body.heard_via),     // what the customer says
        visit_source:       plain(body.visit_source),  // what the browser says
      },
      success_url: `${baseUrl}/success.html?ref=${referenceCode}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url:  `${baseUrl}/#book`,
    });

    return res.status(200).json({ url: session.url });
  } catch (err) {
    console.error("Stripe error:", err.message);
    return res.status(500).json({ error: "Betaling kon niet worden aangemaakt. Probeer opnieuw." });
  }
};
