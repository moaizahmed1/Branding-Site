import { describe, expect, it } from "vitest";
import type Stripe from "stripe";
import { handleStripeEvent } from "@/lib/stripe-events";
import type { ApplyResult, OrderOp, OrderStore } from "@/lib/orders";

/** In-memory store with the same contract as the SQL one. */
function fakeStore() {
  const events = new Set<string>();
  const orders = new Map<string, { status: string; plan: string; amount: number; sub: string | null; pi: string | null }>();
  const store: OrderStore = {
    async applyEvent(e, op: OrderOp): Promise<ApplyResult> {
      if (events.has(e.id)) return { duplicate: true, orderCreated: false, changed: 0 };
      let created = false;
      let changed = 0;
      if (op.kind === "upsert") {
        const o = op.order;
        created = !orders.has(o.stripeSessionId);
        if (created) orders.set(o.stripeSessionId, { status: o.status, plan: o.plan, amount: o.amountTotal, sub: o.stripeSubscriptionId, pi: o.stripePaymentIntentId });
        changed = 1;
      } else
        for (const o of orders.values()) {
          if (op.kind === "subscription_status" && o.sub === op.subscriptionId) { o.status = op.status; changed++; }
          if (op.kind === "refunded" && o.pi === op.paymentIntentId) { o.status = "refunded"; changed++; }
        }
      events.add(e.id);
      return { duplicate: false, orderCreated: created, changed };
    },
  };
  return { store, orders };
}

const keep = async (o: { status: string }) => o.status as never;
const ev = (id: string, type: string, object: unknown) => ({ id, type, data: { object } }) as unknown as Stripe.Event;
const session = (over: Record<string, unknown> = {}) => ({
  id: "cs_test_1", payment_status: "paid", mode: "payment", amount_total: 14900, currency: "gbp",
  metadata: { plan: "blueprint" }, customer: "cus_1", payment_intent: "pi_1", subscription: null,
  customer_details: { email: "a@example.com", name: "A" },
  custom_fields: [{ key: "player_name", text: { value: " Leo " } }], ...over,
});

describe("handleStripeEvent", () => {
  it("creates no order for an unpaid session", async () => {
    const { store, orders } = fakeStore();
    const r = await handleStripeEvent(ev("e1", "checkout.session.completed", session({ payment_status: "unpaid" })), { store, reconcile: keep });
    expect(r.outcome).toBe("ignored");
    expect(orders.size).toBe(0);
  });

  it("creates a paid one-off order with the right plan and amount, and asks to notify the owner", async () => {
    const { store, orders } = fakeStore();
    const r = await handleStripeEvent(ev("e1", "checkout.session.completed", session({ metadata: { plan: "blueprint-plus" }, amount_total: 29900 })), { store, reconcile: keep });
    expect(r.outcome).toBe("order_created");
    expect(r.notification?.subject).toContain("Blueprint Plus");
    expect([...orders.values()][0]).toMatchObject({ status: "paid", plan: "blueprint-plus", amount: 29900 });
  });

  it("ignores sessions whose plan metadata is unknown", async () => {
    const { store, orders } = fakeStore();
    const r = await handleStripeEvent(ev("e1", "checkout.session.completed", session({ metadata: { plan: "gold" } })), { store, reconcile: keep });
    expect(r.outcome).toBe("ignored");
    expect(orders.size).toBe(0);
  });

  it("async_payment_succeeded creates the order too", async () => {
    const { store, orders } = fakeStore();
    await handleStripeEvent(ev("e1", "checkout.session.async_payment_succeeded", session()), { store, reconcile: keep });
    expect(orders.size).toBe(1);
  });

  it("async_payment_failed creates nothing", async () => {
    const { store, orders } = fakeStore();
    const r = await handleStripeEvent(ev("e1", "checkout.session.async_payment_failed", session({ payment_status: "unpaid" })), { store, reconcile: keep });
    expect(r.outcome).toBe("ignored");
    expect(orders.size).toBe(0);
  });

  it("subscription lifecycle: active -> past_due (with owner email) -> canceled", async () => {
    const { store, orders } = fakeStore();
    const sub = session({ id: "cs_test_2", mode: "subscription", metadata: { plan: "blueprint-elite" }, amount_total: 30000, payment_intent: null, subscription: "sub_1" });
    await handleStripeEvent(ev("e1", "checkout.session.completed", sub), { store, reconcile: keep });
    expect([...orders.values()][0].status).toBe("active");

    const invoice = { parent: { subscription_details: { subscription: "sub_1" } } };
    const failed = await handleStripeEvent(ev("e2", "invoice.payment_failed", invoice), { store, reconcile: keep });
    expect([...orders.values()][0].status).toBe("past_due");
    expect(failed.notification).toBeDefined();

    await handleStripeEvent(ev("e3", "invoice.paid", invoice), { store, reconcile: keep });
    expect([...orders.values()][0].status).toBe("active");

    await handleStripeEvent(ev("e4", "customer.subscription.deleted", { id: "sub_1" }), { store, reconcile: keep });
    expect([...orders.values()][0].status).toBe("canceled");
  });

  it("an invoice for an unknown subscription is a harmless no-op", async () => {
    const { store } = fakeStore();
    const r = await handleStripeEvent(ev("e1", "invoice.paid", { parent: { subscription_details: { subscription: "sub_x" } } }), { store, reconcile: keep });
    expect(r.outcome).toBe("no_matching_order");
  });

  it("charge.refunded marks refunded only when fully refunded", async () => {
    const { store, orders } = fakeStore();
    await handleStripeEvent(ev("e1", "checkout.session.completed", session()), { store, reconcile: keep });
    await handleStripeEvent(ev("e2", "charge.refunded", { refunded: false, payment_intent: "pi_1" }), { store, reconcile: keep });
    expect([...orders.values()][0].status).toBe("paid");
    await handleStripeEvent(ev("e3", "charge.refunded", { refunded: true, payment_intent: "pi_1" }), { store, reconcile: keep });
    expect([...orders.values()][0].status).toBe("refunded");
  });

  it("replaying the same event id is a no-op", async () => {
    const { store, orders } = fakeStore();
    const e = ev("e1", "checkout.session.completed", session());
    await handleStripeEvent(e, { store, reconcile: keep });
    const again = await handleStripeEvent(e, { store, reconcile: keep });
    expect(again.outcome).toBe("duplicate");
    expect(again.notification).toBeUndefined();
    expect(orders.size).toBe(1);
  });

  it("a dispute emails the owner once; a replay sends nothing", async () => {
    const { store } = fakeStore();
    const e = ev("e1", "charge.dispute.created", { amount: 14900, currency: "gbp", reason: "fraudulent" });
    const first = await handleStripeEvent(e, { store, reconcile: keep });
    expect(first.notification?.subject).toContain("£149.00");
    expect((await handleStripeEvent(e, { store, reconcile: keep })).notification).toBeUndefined();
  });

  it("uses the reconciled status from Stripe for the new order", async () => {
    const { store, orders } = fakeStore();
    await handleStripeEvent(ev("e1", "checkout.session.completed", session()), { store, reconcile: async () => "refunded" });
    expect([...orders.values()][0].status).toBe("refunded");
  });

  it("an unknown event type returns without error", async () => {
    const { store } = fakeStore();
    await expect(handleStripeEvent(ev("e1", "customer.created", {}), { store, reconcile: keep })).resolves.toEqual({ outcome: "ignored" });
  });
});
