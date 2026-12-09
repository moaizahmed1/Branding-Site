import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
const list = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: () => ({ prices: { list }, checkout: { sessions: { create } } }),
}));

const post = (body: unknown) =>
  new Request("http://x/api/checkout", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  create.mockReset().mockResolvedValue({ url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  list.mockReset().mockResolvedValue({ data: [{ id: "price_123" }] });
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "http://localhost:3000");
});

describe("POST /api/checkout", () => {
  it("rejects unknown plan slugs with 400 and never calls Stripe", async () => {
    const { POST } = await import("./route");
    for (const body of [{ plan: "gold" }, { plan: "__proto__" }, {}, "not json", null]) {
      const res = await POST(post(body));
      expect(res.status).toBe(400);
    }
    expect(create).not.toHaveBeenCalled();
  });

  it("builds the session from the server-side plan map and ignores client price/amount fields", async () => {
    const { POST } = await import("./route");
    const res = await POST(post({ plan: "blueprint-elite", price: "price_evil", amount: 1, mode: "payment", name: "Free" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    const p = create.mock.calls[0][0];
    expect(p.mode).toBe("subscription");
    expect(p.line_items).toEqual([{ price: "price_123", quantity: 1 }]);
    expect(p.metadata).toEqual({ plan: "blueprint-elite" });
    expect(p.subscription_data).toEqual({ metadata: { plan: "blueprint-elite" } });
    expect(p.customer_creation).toBeUndefined();
    expect(p.success_url).toBe("http://localhost:3000/checkout/success?session_id={CHECKOUT_SESSION_ID}");
    expect(p.cancel_url).toBe("http://localhost:3000/#packages");
    expect(p.client_reference_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(p.custom_fields[0]).toMatchObject({ key: "player_name", optional: true });
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ lookup_keys: ["blueprint_elite_monthly"] }));
  });

  it("in Vercel production never uses VERCEL_URL: needs NEXT_PUBLIC_SITE_URL or the production domain", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("VERCEL_URL", "my-app-abc.vercel.app");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("./route");
    expect((await POST(post({ plan: "blueprint" }))).status).toBe(500);
    expect(create).not.toHaveBeenCalled();

    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "www.example.com");
    await POST(post({ plan: "blueprint" }));
    expect(create.mock.calls[0][0].success_url).toMatch(/^https:\/\/www\.example\.com\//);

    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://blueprintxi.com/");
    await POST(post({ plan: "blueprint" }));
    expect(create.mock.calls[1][0].cancel_url).toBe("https://blueprintxi.com/#packages");
  });

  it("one-off plans create a customer", async () => {
    const { POST } = await import("./route");
    await POST(post({ plan: "blueprint" }));
    const p = create.mock.calls[0][0];
    expect(p.mode).toBe("payment");
    expect(p.customer_creation).toBe("always");
    expect(p.subscription_data).toBeUndefined();
    expect(p.payment_intent_data).toEqual({ metadata: { plan: "blueprint" }, description: "The Blueprint" });
  });

  it("falls back to https://$VERCEL_URL when NEXT_PUBLIC_SITE_URL is unset", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("VERCEL_URL", "my-app-abc.vercel.app");
    const { POST } = await import("./route");
    await POST(post({ plan: "blueprint" }));
    const p = create.mock.calls[0][0];
    expect(p.success_url).toBe("https://my-app-abc.vercel.app/checkout/success?session_id={CHECKOUT_SESSION_ID}");
    expect(p.cancel_url).toBe("https://my-app-abc.vercel.app/#packages");
  });

  it("returns a generic 500 and logs only the error type/code", async () => {
    const { POST } = await import("./route");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    create.mockRejectedValue(Object.assign(new Error("secret sk_test_abc leaked"), { type: "StripeAPIError", code: "rate_limit" }));
    const res = await POST(post({ plan: "blueprint" }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("sk_test");
    const logged = err.mock.calls.flat().join(" ");
    expect(logged).toContain("StripeAPIError rate_limit");
    expect(logged).not.toContain("sk_test");
    err.mockRestore();
  });
});
