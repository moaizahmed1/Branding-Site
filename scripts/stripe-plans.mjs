// Single source for the Stripe side of each plan. Amounts come from the prices shown on the site (content.ts),
// so the site and Stripe cannot drift. Node 22.18+ imports .ts directly (content.ts has no imports).
import { packages } from "../src/lib/content.ts";

/** "£149" -> 14900 (minor units). Throws on anything that isn't a plain £ amount. */
export function priceToMinor(price) {
  const m = /^£(\d{1,6})(?:\.(\d{2}))?$/.exec(price.trim());
  if (!m) throw new Error(`Cannot read price "${price}" (expected e.g. "£149")`);
  return Number(m[1]) * 100 + Number(m[2] ?? 0);
}

export const slugFromName = (name) => name.toLowerCase().replace(/^the\s+/, "").trim().replace(/\s+/g, "-");

// Lookup keys and billing interval per slug (keep in step with src/lib/plans.ts; a unit test checks it).
const CONFIG = {
  blueprint: { lookupKey: "blueprint_one_off" },
  "blueprint-plus": { lookupKey: "blueprint_plus_one_off" },
  "blueprint-elite": { lookupKey: "blueprint_elite_monthly", interval: "month" },
};

export const PLANS = packages.plans.map((p) => {
  const slug = slugFromName(p.name);
  if (!CONFIG[slug]) throw new Error(`No Stripe config for plan "${p.name}"`);
  return { slug, name: p.name, amount: priceToMinor(p.price), ...CONFIG[slug] };
});
