import type Stripe from "stripe";
import { getPlan } from "@/lib/plans";
import type { NewOrder, OrderOp, OrderStatus, OrderStore } from "@/lib/orders";

/**
 * Pure webhook logic: Stripe event in, order change out. No signature checking (the route does that),
 * no network, no env. Storage is injected so tests can fake it.
 */

export type OwnerNotification = { subject: string; text: string };

export type EventResult = {
  /** What happened, for logs and tests. Never contains PII. */
  outcome: "order_created" | "order_updated" | "duplicate" | "ignored" | "no_matching_order";
  notification?: OwnerNotification;
};

export type EventDeps = {
  store: OrderStore;
  /**
   * Ask Stripe what state a just-paid order is really in (refunded / past due / canceled), so events that arrived
   * BEFORE the order existed (and matched nothing) are not lost. Throws on Stripe errors: the webhook then 500s and retries.
   */
  reconcile: (order: NewOrder) => Promise<OrderStatus>;
};

const ignored: EventResult = { outcome: "ignored" };

const gbp = (minor: number, currency: string) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: currency.toUpperCase() }).format(minor / 100);

const idOf = (v: string | { id: string } | null | undefined): string | null =>
  !v ? null : typeof v === "string" ? v : v.id;

/** Build an order from a PAID Checkout Session, or undefined if it isn't one of ours. */
export function orderFromSession(session: Stripe.Checkout.Session): NewOrder | undefined {
  if (session.payment_status !== "paid") return undefined;
  const plan = getPlan(session.metadata?.plan);
  if (!plan) return undefined; // not created by our /api/checkout
  const player = session.custom_fields?.find((f) => f.key === "player_name")?.text?.value?.trim();
  return {
    plan: plan.slug,
    mode: plan.mode,
    status: plan.mode === "subscription" ? "active" : "paid",
    stripeSessionId: session.id,
    stripeCustomerId: idOf(session.customer),
    stripePaymentIntentId: idOf(session.payment_intent),
    stripeSubscriptionId: idOf(session.subscription),
    amountTotal: session.amount_total ?? 0,
    currency: session.currency ?? "gbp",
    customerEmail: session.customer_details?.email ?? session.customer_email ?? null,
    customerName: session.customer_details?.name ?? null,
    playerName: player ? player.slice(0, 200) : null,
  };
}

/** Invoices carry their subscription under `parent.subscription_details` in current API versions. */
function subscriptionOfInvoice(invoice: Stripe.Invoice): string | null {
  const loose = invoice as unknown as {
    parent?: { subscription_details?: { subscription?: string | { id: string } } | null } | null;
    subscription?: string | { id: string } | null;
  };
  return idOf(loose.parent?.subscription_details?.subscription) ?? idOf(loose.subscription);
}

async function apply(deps: EventDeps, event: Stripe.Event, op: OrderOp): Promise<EventResult> {
  const r = await deps.store.applyEvent({ id: event.id, type: event.type }, op);
  if (r.duplicate) return { outcome: "duplicate" };
  if (op.kind === "upsert") {
    if (!r.orderCreated) return { outcome: "order_updated" };
    const o = op.order;
    return {
      outcome: "order_created",
      notification: {
        subject: `New order: ${getPlan(o.plan)?.name ?? o.plan} (${gbp(o.amountTotal, o.currency)})`,
        text: [
          `Plan: ${getPlan(o.plan)?.name ?? o.plan}`,
          `Amount: ${gbp(o.amountTotal, o.currency)}${o.mode === "subscription" ? " / month" : ""}`,
          `Customer: ${o.customerName ?? "-"} <${o.customerEmail ?? "-"}>`,
          `Player: ${o.playerName ?? "-"}`,
        ].join("\n"),
      },
    };
  }
  if (r.changed === 0) return { outcome: "no_matching_order" };
  return { outcome: "order_updated" };
}

export async function handleStripeEvent(event: Stripe.Event, deps: EventDeps): Promise<EventResult> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const order = orderFromSession(event.data.object);
      // Unpaid (e.g. delayed method still pending) or not ours: nothing to record. Not marked processed,
      // so a later async_payment_succeeded for the same session is still handled.
      if (!order) return ignored;
      const status = await deps.reconcile(order);
      return apply(deps, event, { kind: "upsert", order: { ...order, status } });
    }
    case "invoice.paid": {
      const sub = subscriptionOfInvoice(event.data.object);
      if (!sub) return ignored;
      return apply(deps, event, { kind: "subscription_status", subscriptionId: sub, status: "active" });
    }
    case "invoice.payment_failed": {
      const sub = subscriptionOfInvoice(event.data.object);
      if (!sub) return ignored;
      const r = await apply(deps, event, { kind: "subscription_status", subscriptionId: sub, status: "past_due" });
      if (r.outcome === "order_updated") {
        r.notification = {
          subject: "Subscription payment failed",
          text: "A Blueprint Elite subscription payment failed. The order is now marked past due; see the Orders page in /admin.",
        };
      }
      return r;
    }
    case "customer.subscription.deleted":
      return apply(deps, event, { kind: "subscription_status", subscriptionId: event.data.object.id, status: "canceled" });
    case "charge.refunded": {
      const charge = event.data.object;
      const pi = idOf(charge.payment_intent);
      if (!charge.refunded || !pi) return ignored; // partial refunds don't change the order status
      return apply(deps, event, { kind: "refunded", paymentIntentId: pi });
    }
    case "charge.dispute.created": {
      const d = event.data.object;
      const r = await apply(deps, event, { kind: "note" });
      if (r.outcome === "duplicate") return r;
      return {
        outcome: "order_updated",
        notification: {
          subject: `Payment dispute opened (${gbp(d.amount, d.currency)})`,
          text: `A customer disputed a payment of ${gbp(d.amount, d.currency)}. Reason: ${d.reason}. Respond in the Stripe dashboard before the deadline.`,
        },
      };
    }
    case "checkout.session.async_payment_failed":
      console.warn("[stripe] async payment failed"); // no order; no payload (PII)
      return ignored;
    default:
      return ignored;
  }
}
