import { beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

const applyEvent = vi.fn();
vi.mock("@/lib/orders", () => ({ orderStore: { applyEvent } }));
const notify = vi.fn().mockResolvedValue(true);
vi.mock("@/lib/notify", () => ({ notify }));
const afters: Array<() => unknown> = [];
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => unknown) => afters.push(fn) }));

const SECRET = "whsec_test_secret";
const helper = new Stripe("sk_test_dummy");
const payload = JSON.stringify({
  id: "evt_1", object: "event", type: "checkout.session.completed",
  data: { object: { id: "cs_test_1", payment_status: "paid", amount_total: 14900, currency: "gbp", metadata: { plan: "blueprint" }, customer_details: { email: "a@example.com" } } },
});
const req = (body: string, sig?: string) =>
  new Request("http://x/api/stripe/webhook", { method: "POST", body, headers: sig ? { "stripe-signature": sig } : {} });
const sign = (body: string) => helper.webhooks.generateTestHeaderString({ payload: body, secret: SECRET });

beforeEach(() => {
  vi.resetModules();
  afters.length = 0;
  notify.mockClear();
  applyEvent.mockReset().mockResolvedValue({ duplicate: false, orderCreated: true, changed: 1 });
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dummy");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
});

describe("POST /api/stripe/webhook", () => {
  it("rejects a missing or bad signature with 400 and an empty body", async () => {
    const { POST } = await import("./route");
    for (const r of [req(payload), req(payload, "t=1,v1=bad"), req(payload + " ", sign(payload))]) {
      const res = await POST(r);
      expect(res.status).toBe(400);
      expect(await res.text()).toBe("");
    }
    expect(applyEvent).not.toHaveBeenCalled();
  });

  it("processes a correctly signed event and emails the owner after the response", async () => {
    const { POST } = await import("./route");
    const res = await POST(req(payload, sign(payload)));
    expect(res.status).toBe(200);
    expect(applyEvent).toHaveBeenCalledTimes(1);
    expect(afters).toHaveLength(1);
    await afters[0]();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ subject: expect.stringContaining("New order") }));
  });

  it("emails the owner on charge.dispute.created", async () => {
    const dispute = JSON.stringify({ id: "evt_d", object: "event", type: "charge.dispute.created", data: { object: { amount: 14900, currency: "gbp", reason: "fraudulent" } } });
    const { POST } = await import("./route");
    expect((await POST(req(dispute, sign(dispute)))).status).toBe(200);
    await afters[0]();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ subject: expect.stringContaining("dispute") }));
  });

  it("a replayed event returns 200 and sends no email", async () => {
    applyEvent.mockResolvedValue({ duplicate: true, orderCreated: false, changed: 0 });
    const { POST } = await import("./route");
    const res = await POST(req(payload, sign(payload)));
    expect(res.status).toBe(200);
    expect(afters).toHaveLength(0);
  });

  it("a storage failure returns 500 so Stripe retries", async () => {
    applyEvent.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("./route");
    expect((await POST(req(payload, sign(payload)))).status).toBe(500);
  });

  it("the notification is deferred with after(), so it cannot affect the response", async () => {
    notify.mockRejectedValueOnce(new Error("resend down"));
    const { POST } = await import("./route");
    const res = await POST(req(payload, sign(payload)));
    expect(res.status).toBe(200);
  });
});
