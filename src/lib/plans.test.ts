import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { clearPriceCache, getPlan, PLANS, priceIdFor, slugFromName } from "@/lib/plans";
import { PLANS as SCRIPT_PLANS, priceToMinor } from "../../scripts/stripe-plans.mjs";
import { packages } from "@/lib/content";

describe("plan map", () => {
  it("derives slugs from content.ts names", () => {
    expect(slugFromName("The Blueprint")).toBe("blueprint");
    expect(slugFromName("Blueprint Plus")).toBe("blueprint-plus");
    expect(slugFromName("Blueprint Elite")).toBe("blueprint-elite");
    expect(Object.keys(PLANS)).toHaveLength(packages.plans.length);
  });

  it("maps modes and lookup keys", () => {
    expect(PLANS.blueprint).toMatchObject({ mode: "payment", lookupKey: "blueprint_one_off" });
    expect(PLANS["blueprint-plus"]).toMatchObject({ mode: "payment", lookupKey: "blueprint_plus_one_off" });
    expect(PLANS["blueprint-elite"]).toMatchObject({ mode: "subscription", lookupKey: "blueprint_elite_monthly" });
  });

  it("rejects unknown and prototype slugs", () => {
    for (const bad of ["gold", "", "__proto__", "constructor", 5, null, undefined]) expect(getPlan(bad)).toBeUndefined();
  });
});


describe("price cache", () => {
  beforeEach(() => { vi.useFakeTimers(); clearPriceCache(); });
  afterEach(() => vi.useRealTimers());

  it("caches for 5 minutes, then asks Stripe again", async () => {
    const list = vi.fn().mockResolvedValue({ data: [{ id: "price_1" }] });
    const s = { prices: { list } } as unknown as Stripe;
    await priceIdFor(s, PLANS.blueprint);
    vi.advanceTimersByTime(4 * 60_000);
    await priceIdFor(s, PLANS.blueprint);
    expect(list).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2 * 60_000);
    list.mockResolvedValue({ data: [{ id: "price_2" }] });
    expect(await priceIdFor(s, PLANS.blueprint)).toBe("price_2");
    expect(list).toHaveBeenCalledTimes(2);
  });
});

describe("prices on the site vs the Stripe setup script", () => {
  it("content.ts shows £149 / £299 / £300", () => {
    expect(packages.plans.map((p) => p.price)).toEqual(["£149", "£299", "£300"]);
  });

  it("stripe-setup amounts equal the prices shown in content.ts, plan by plan", () => {
    for (const p of packages.plans) {
      const s = SCRIPT_PLANS.find((x: { slug: string }) => x.slug === slugFromName(p.name));
      expect(s?.amount).toBe(priceToMinor(p.price));
    }
    expect(SCRIPT_PLANS.map((p: { amount: number }) => p.amount)).toEqual([14900, 29900, 30000]);
  });

  it("the script's lookup keys and billing interval match the app's plan map", () => {
    for (const s of SCRIPT_PLANS) {
      expect(PLANS[s.slug as keyof typeof PLANS].lookupKey).toBe(s.lookupKey);
      expect(PLANS[s.slug as keyof typeof PLANS].mode).toBe(s.interval ? "subscription" : "payment");
    }
  });

  it("rejects prices it cannot read", () => {
    expect(() => priceToMinor("$149")).toThrow();
  });
});
