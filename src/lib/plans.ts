import "server-only";
import type Stripe from "stripe";
import { packages } from "@/lib/content";

/**
 * Server-side plan map. The browser only ever sends a slug; everything else (price, mode) comes from here
 * and from Stripe. Prices live in Stripe, looked up by `lookupKey` (created by `npm run stripe:setup`).
 */

export type PlanSlug = "blueprint" | "blueprint-plus" | "blueprint-elite";

export type Plan = {
  slug: PlanSlug;
  name: string; // display name from content.ts
  lookupKey: string;
  mode: "payment" | "subscription";
};

/** "The Blueprint" -> "blueprint", "Blueprint Plus" -> "blueprint-plus". */
export const slugFromName = (name: string) =>
  name.toLowerCase().replace(/^the\s+/, "").trim().replace(/\s+/g, "-");

const CONFIG: Record<PlanSlug, Pick<Plan, "lookupKey" | "mode">> = {
  blueprint: { lookupKey: "blueprint_one_off", mode: "payment" },
  "blueprint-plus": { lookupKey: "blueprint_plus_one_off", mode: "payment" },
  "blueprint-elite": { lookupKey: "blueprint_elite_monthly", mode: "subscription" },
};

export const PLANS: Record<PlanSlug, Plan> = Object.fromEntries(
  packages.plans.map((p) => {
    const slug = slugFromName(p.name) as PlanSlug;
    if (!(slug in CONFIG)) throw new Error(`No Stripe config for plan "${p.name}" (slug "${slug}")`);
    return [slug, { slug, name: p.name, ...CONFIG[slug] }];
  }),
) as Record<PlanSlug, Plan>;

export const isPlanSlug = (v: unknown): v is PlanSlug =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(PLANS, v);

/** Own-property lookup, so "__proto__" / "constructor" are rejected like any unknown slug. */
export const getPlan = (slug: unknown): Plan | undefined => (isPlanSlug(slug) ? PLANS[slug] : undefined);

const PRICE_TTL_MS = 5 * 60 * 1000;
const priceCache = new Map<string, { id: string; at: number }>();
export const clearPriceCache = () => priceCache.clear();

/** Resolve (cached for 5 minutes, so a price changed in Stripe is picked up) the active Stripe Price for a plan. */
export async function priceIdFor(stripe: Stripe, plan: Plan): Promise<string> {
  const cached = priceCache.get(plan.lookupKey);
  if (cached && Date.now() - cached.at < PRICE_TTL_MS) return cached.id;
  const { data } = await stripe.prices.list({ lookup_keys: [plan.lookupKey], active: true, limit: 1 });
  const id = data[0]?.id;
  if (!id) {
    throw new Error(`No active Stripe price with lookup key "${plan.lookupKey}". Run \`npm run stripe:setup\`.`);
  }
  priceCache.set(plan.lookupKey, { id, at: Date.now() });
  return id;
}
