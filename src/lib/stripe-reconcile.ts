import "server-only";
import type Stripe from "stripe";
import type { NewOrder, OrderStatus } from "@/lib/orders";

/** Map a Stripe subscription status onto our order status. */
export function statusFromSubscription(s: Stripe.Subscription.Status): OrderStatus {
  switch (s) {
    case "past_due":
    case "unpaid":
      return "past_due";
    case "canceled":
    case "incomplete_expired":
      return "canceled";
    default:
      return "active"; // active, trialing, incomplete, paused
  }
}

/**
 * The state Stripe says a new order is in right now. Used when the order is created, so a refund / cancellation /
 * failed invoice that was delivered before the order existed is not lost.
 */
export async function reconcileOrderStatus(stripe: Stripe, order: NewOrder): Promise<OrderStatus> {
  if (order.mode === "subscription") {
    if (!order.stripeSubscriptionId) return order.status;
    const sub = await stripe.subscriptions.retrieve(order.stripeSubscriptionId);
    return statusFromSubscription(sub.status);
  }
  if (!order.stripePaymentIntentId) return order.status;
  const pi = await stripe.paymentIntents.retrieve(order.stripePaymentIntentId, { expand: ["latest_charge"] });
  const charge = pi.latest_charge;
  return charge && typeof charge === "object" && charge.refunded ? "refunded" : order.status;
}
