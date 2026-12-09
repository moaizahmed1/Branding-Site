import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { reconcileOrderStatus, statusFromSubscription } from "@/lib/stripe-reconcile";
import type { NewOrder } from "@/lib/orders";

const base: NewOrder = {
  plan: "blueprint", mode: "payment", status: "paid", stripeSessionId: "cs_test_1", stripeCustomerId: null,
  stripePaymentIntentId: "pi_1", stripeSubscriptionId: null, amountTotal: 14900, currency: "gbp",
  customerEmail: null, customerName: null, playerName: null,
};

describe("reconcileOrderStatus", () => {
  it("maps subscription statuses", () => {
    expect(statusFromSubscription("active")).toBe("active");
    expect(statusFromSubscription("trialing")).toBe("active");
    expect(statusFromSubscription("past_due")).toBe("past_due");
    expect(statusFromSubscription("unpaid")).toBe("past_due");
    expect(statusFromSubscription("canceled")).toBe("canceled");
  });

  it("reads the subscription for subscription orders", async () => {
    const retrieve = vi.fn().mockResolvedValue({ status: "canceled" });
    const s = { subscriptions: { retrieve } } as unknown as Stripe;
    const o = { ...base, mode: "subscription" as const, status: "active" as const, stripeSubscriptionId: "sub_1", stripePaymentIntentId: null };
    expect(await reconcileOrderStatus(s, o)).toBe("canceled");
    expect(retrieve).toHaveBeenCalledWith("sub_1");
  });

  it("marks a fully refunded payment refunded, otherwise keeps the status", async () => {
    const mk = (refunded: boolean) =>
      ({ paymentIntents: { retrieve: vi.fn().mockResolvedValue({ latest_charge: { refunded } }) } }) as unknown as Stripe;
    expect(await reconcileOrderStatus(mk(true), base)).toBe("refunded");
    expect(await reconcileOrderStatus(mk(false), base)).toBe("paid");
  });
});
