import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { faults, neonMock, pool } from "../../test/neon-pg-shim";
import type Stripe from "stripe";
import type { NewOrder, OrderStatus } from "@/lib/orders";

vi.mock("@neondatabase/serverless", () => neonMock);

const run = pool ? describe : describe.skip; // needs TEST_DATABASE_URL (migrated Postgres)

const order = (over: Partial<NewOrder> = {}): NewOrder => ({
  plan: "blueprint",
  mode: "payment",
  status: "paid",
  stripeSessionId: "cs_test_aaaaaaaaaaaa",
  stripeCustomerId: "cus_1",
  stripePaymentIntentId: "pi_1",
  stripeSubscriptionId: null,
  amountTotal: 14900,
  currency: "gbp",
  customerEmail: "a@example.com",
  customerName: "A",
  playerName: "Player",
  ...over,
});

run("orders (real SQL)", () => {
  beforeEach(async () => {
    vi.stubEnv("DATABASE_URL", "postgres://test");
    await pool!.query("DELETE FROM orders; DELETE FROM stripe_events;");
  });
  afterAll(async () => pool?.end());

  const count = async (t: string) => Number((await pool!.query(`SELECT count(*) FROM ${t}`)).rows[0].count);

  it("records the event and creates the order together", async () => {
    const { orderStore } = await import("@/lib/orders");
    const r = await orderStore.applyEvent({ id: "evt_1", type: "x" }, { kind: "upsert", order: order() });
    expect(r).toMatchObject({ duplicate: false, orderCreated: true });
    expect(await count("orders")).toBe(1);
    expect(await count("stripe_events")).toBe(1);
  });

  it("a failure after the order write but before the event row rolls both back; the replay creates exactly one order", async () => {
    const { orderStore } = await import("@/lib/orders");
    faults.failOnce = /INSERT INTO stripe_events/;
    await expect(
      orderStore.applyEvent({ id: "evt_2", type: "x" }, { kind: "upsert", order: order() }),
    ).rejects.toThrow("injected failure");
    expect(await count("orders")).toBe(0);
    expect(await count("stripe_events")).toBe(0);

    const r = await orderStore.applyEvent({ id: "evt_2", type: "x" }, { kind: "upsert", order: order() });
    expect(r.orderCreated).toBe(true);
    expect(await count("orders")).toBe(1);
    expect(await count("stripe_events")).toBe(1);
  });

  it("replaying a processed event changes nothing", async () => {
    const { orderStore } = await import("@/lib/orders");
    await orderStore.applyEvent({ id: "evt_3", type: "x" }, { kind: "upsert", order: order() });
    await pool!.query("UPDATE orders SET status = 'refunded'");
    const r = await orderStore.applyEvent({ id: "evt_3", type: "x" }, { kind: "upsert", order: order() });
    expect(r.duplicate).toBe(true);
    expect((await pool!.query("SELECT status FROM orders")).rows[0].status).toBe("refunded");
    expect(await count("orders")).toBe(1);
  });

  it("a different event for the same session upserts (no duplicate order, status not rewound)", async () => {
    const { orderStore } = await import("@/lib/orders");
    await orderStore.applyEvent({ id: "evt_4", type: "x" }, { kind: "upsert", order: order() });
    await pool!.query("UPDATE orders SET status = 'refunded'");
    const r = await orderStore.applyEvent({ id: "evt_5", type: "y" }, { kind: "upsert", order: order() });
    expect(r.orderCreated).toBe(false);
    expect(await count("orders")).toBe(1);
    expect((await pool!.query("SELECT status FROM orders")).rows[0].status).toBe("refunded");
  });

  it("subscription lifecycle moves status and cancellation wins", async () => {
    const { orderStore, listOrders } = await import("@/lib/orders");
    const sub = order({ plan: "blueprint-elite", mode: "subscription", status: "active", stripeSubscriptionId: "sub_1", stripePaymentIntentId: null });
    await orderStore.applyEvent({ id: "e1", type: "x" }, { kind: "upsert", order: sub });
    await orderStore.applyEvent({ id: "e2", type: "x" }, { kind: "subscription_status", subscriptionId: "sub_1", status: "past_due" });
    expect((await listOrders())[0].status).toBe("past_due");
    await orderStore.applyEvent({ id: "e3", type: "x" }, { kind: "subscription_status", subscriptionId: "sub_1", status: "canceled" });
    await orderStore.applyEvent({ id: "e4", type: "x" }, { kind: "subscription_status", subscriptionId: "sub_1", status: "active" });
    expect((await listOrders())[0].status).toBe("canceled");
  });

  describe("events that arrive before their order exists", () => {
    const ev = (id: string, type: string, object: unknown) => ({ id, type, data: { object } }) as unknown as Stripe.Event;
    const session = (over: Record<string, unknown>) => ({
      id: "cs_test_ooo", payment_status: "paid", mode: "payment", amount_total: 14900, currency: "gbp",
      metadata: { plan: "blueprint" }, customer: "cus_1", payment_intent: "pi_ooo", subscription: null,
      customer_details: { email: "a@example.com", name: "A" }, ...over,
    });
    const subSession = session({ mode: "subscription", metadata: { plan: "blueprint-elite" }, amount_total: 30000, payment_intent: null, subscription: "sub_ooo" });
    const invoice = { parent: { subscription_details: { subscription: "sub_ooo" } } };

    async function deps(truth: OrderStatus) {
      const { orderStore } = await import("@/lib/orders");
      // "Stripe" says what the real state is when the order is created.
      return { store: orderStore, reconcile: async () => truth };
    }
    const status = async () => (await pool!.query("SELECT status FROM orders")).rows[0].status;

    it("refund before order: the order ends refunded, even after the refund is redelivered", async () => {
      const { handleStripeEvent } = await import("@/lib/stripe-events");
      const d = await deps("refunded");
      const refund = ev("e_refund", "charge.refunded", { refunded: true, payment_intent: "pi_ooo" });
      expect((await handleStripeEvent(refund, d)).outcome).toBe("no_matching_order");
      await handleStripeEvent(ev("e_done", "checkout.session.completed", session({})), d);
      expect(await status()).toBe("refunded");
      expect((await handleStripeEvent(refund, d)).outcome).toBe("duplicate");
      expect(await status()).toBe("refunded");
    });

    it("subscription.deleted before order: the order ends canceled, even after redelivery", async () => {
      const { handleStripeEvent } = await import("@/lib/stripe-events");
      const d = await deps("canceled");
      const deleted = ev("e_del", "customer.subscription.deleted", { id: "sub_ooo" });
      expect((await handleStripeEvent(deleted, d)).outcome).toBe("no_matching_order");
      await handleStripeEvent(ev("e_done", "checkout.session.completed", subSession), d);
      expect(await status()).toBe("canceled");
      await handleStripeEvent(deleted, d);
      expect(await status()).toBe("canceled");
    });

    it("invoice.payment_failed before order: the order ends past_due, even after redelivery", async () => {
      const { handleStripeEvent } = await import("@/lib/stripe-events");
      const d = await deps("past_due");
      const failed = ev("e_fail", "invoice.payment_failed", invoice);
      expect((await handleStripeEvent(failed, d)).outcome).toBe("no_matching_order");
      await handleStripeEvent(ev("e_done", "checkout.session.completed", subSession), d);
      expect(await status()).toBe("past_due");
      await handleStripeEvent(failed, d);
      expect(await status()).toBe("past_due");
    });
  });
});
