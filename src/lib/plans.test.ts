import { describe, expect, it } from "vitest";
import { getPlan, PLANS, slugFromName } from "@/lib/plans";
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
