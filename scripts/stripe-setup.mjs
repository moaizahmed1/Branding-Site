// Create the Stripe Products and Prices for the three plans (TEST MODE ONLY). Safe to re-run.
// Usage: STRIPE_SECRET_KEY=sk_test_... npm run stripe:setup   (or put it in .env.local)
import fs from "node:fs";
import Stripe from "stripe";

// Load .env.local if present (no dependency); real env vars win.
if (fs.existsSync(".env.local")) {
  for (const line of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("STRIPE_SECRET_KEY is not set. Put a TEST key (sk_test_...) in .env.local.");
  process.exit(1);
}
if (!key.startsWith("sk_test_")) {
  console.error("Refusing to run: STRIPE_SECRET_KEY is not a test-mode key (must start with sk_test_).");
  process.exit(1);
}

// Keep in step with src/lib/plans.ts and packages.plans in src/lib/content.ts.
const PLANS = [
  { slug: "blueprint", name: "The Blueprint", lookupKey: "blueprint_one_off", amount: 14900 },
  { slug: "blueprint-plus", name: "Blueprint Plus", lookupKey: "blueprint_plus_one_off", amount: 29900 },
  { slug: "blueprint-elite", name: "Blueprint Elite", lookupKey: "blueprint_elite_monthly", amount: 30000, interval: "month" },
];

const stripe = new Stripe(key);

for (const p of PLANS) {
  // Reuse the product by metadata plan_slug.
  const found = await stripe.products.search({ query: `metadata['plan_slug']:'${p.slug}' AND active:'true'`, limit: 1 });
  let product = found.data[0];
  if (product) console.log(`product exists: ${p.name}`);
  else {
    product = await stripe.products.create({ name: p.name, metadata: { plan_slug: p.slug } });
    console.log(`product created: ${p.name}`);
  }

  const prices = await stripe.prices.list({ lookup_keys: [p.lookupKey], active: true, limit: 1 });
  if (prices.data[0]) {
    console.log(`price exists:   ${p.lookupKey}`);
    continue;
  }
  await stripe.prices.create({
    product: product.id,
    currency: "gbp",
    unit_amount: p.amount,
    lookup_key: p.lookupKey,
    ...(p.interval ? { recurring: { interval: p.interval } } : {}),
  });
  console.log(`price created:  ${p.lookupKey} (${(p.amount / 100).toFixed(2)} GBP${p.interval ? ` / ${p.interval}` : ""})`);
}
console.log("Done.");
