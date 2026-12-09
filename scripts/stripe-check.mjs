// Read-only: verify the active Stripe prices match the prices shown on the site (content.ts).
// Usage: npm run stripe:check   (exit code 1 on any mismatch)
import fs from "node:fs";
import Stripe from "stripe";
import { PLANS } from "./stripe-plans.mjs";

if (fs.existsSync(".env.local")) {
  for (const line of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("STRIPE_SECRET_KEY is not set.");
  process.exit(1);
}

const stripe = new Stripe(key);
let bad = 0;
for (const p of PLANS) {
  const { data } = await stripe.prices.list({ lookup_keys: [p.lookupKey], active: true, limit: 1 });
  const price = data[0];
  const want = `${(p.amount / 100).toFixed(2)} GBP${p.interval ? ` / ${p.interval}` : ""}`;
  if (!price) {
    console.log(`MISSING   ${p.lookupKey} (site: ${want}). Run npm run stripe:setup`);
    bad++;
    continue;
  }
  const have = `${((price.unit_amount ?? 0) / 100).toFixed(2)} ${price.currency.toUpperCase()}${price.recurring ? ` / ${price.recurring.interval}` : ""}`;
  const ok = price.unit_amount === p.amount && price.currency === "gbp" && (price.recurring?.interval ?? undefined) === p.interval;
  console.log(`${ok ? "OK       " : "MISMATCH "} ${p.lookupKey}: site ${want}, Stripe ${have}`);
  if (!ok) bad++;
}
process.exit(bad ? 1 : 0);
