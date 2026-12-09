import "server-only";
import type { NeonQueryFunctionInTransaction } from "@neondatabase/serverless";
import { db } from "@/lib/db";
import type { PlanSlug } from "@/lib/plans";

/**
 * Orders (Stripe Checkout). Postgres only: there is no file fallback, and a missing DATABASE_URL fails loudly.
 * Plain parameterised SQL like submissions.ts; the schema is db/migrations/002_stripe.sql.
 */

export type OrderStatus = "paid" | "active" | "past_due" | "canceled" | "refunded";

export type NewOrder = {
  plan: PlanSlug;
  mode: "payment" | "subscription";
  status: OrderStatus;
  stripeSessionId: string;
  stripeCustomerId: string | null;
  stripePaymentIntentId: string | null;
  stripeSubscriptionId: string | null;
  amountTotal: number; // minor units (pence)
  currency: string;
  customerEmail: string | null;
  customerName: string | null;
  playerName: string | null;
};

export type Order = NewOrder & { id: string; createdAt: string; updatedAt: string };

/** A change to apply for one Stripe event. */
export type OrderOp =
  | { kind: "upsert"; order: NewOrder }
  | { kind: "subscription_status"; subscriptionId: string; status: "active" | "past_due" | "canceled" }
  | { kind: "refunded"; paymentIntentId: string }
  /** Only record that the event was handled (e.g. a dispute alert), so redelivery sends nothing twice. */
  | { kind: "note" };

export type ApplyResult = {
  /** The event had already been processed: nothing was changed. */
  duplicate: boolean;
  /** The op created a brand-new order row. */
  orderCreated: boolean;
  /** Rows touched by the op. */
  changed: number;
};

/** What handleStripeEvent needs from storage. Real implementation below; tests supply fakes. */
export interface OrderStore {
  applyEvent(event: { id: string; type: string }, op: OrderOp): Promise<ApplyResult>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = {
  id: string;
  created_at: string | Date;
  updated_at: string | Date;
  plan: PlanSlug;
  mode: "payment" | "subscription";
  status: OrderStatus;
  stripe_session_id: string;
  stripe_customer_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_subscription_id: string | null;
  amount_total: number;
  currency: string;
  customer_email: string | null;
  customer_name: string | null;
  player_name: string | null;
};

const toOrder = (r: Row): Order => ({
  id: r.id,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
  plan: r.plan,
  mode: r.mode,
  status: r.status,
  stripeSessionId: r.stripe_session_id,
  stripeCustomerId: r.stripe_customer_id,
  stripePaymentIntentId: r.stripe_payment_intent_id,
  stripeSubscriptionId: r.stripe_subscription_id,
  amountTotal: r.amount_total,
  currency: r.currency,
  customerEmail: r.customer_email,
  customerName: r.customer_name,
  playerName: r.player_name,
});

type Txn = NeonQueryFunctionInTransaction<boolean, boolean>;

/** The single SQL statement for an op. Every one is idempotent. */
function opStatement(txn: Txn, op: OrderOp) {
  switch (op.kind) {
    case "upsert": {
      const o = op.order;
      // Re-delivery only refreshes details; it never rewinds `status` (a later refund or cancellation stays).
      return txn`
        INSERT INTO orders (plan, mode, status, stripe_session_id, stripe_customer_id, stripe_payment_intent_id,
                            stripe_subscription_id, amount_total, currency, customer_email, customer_name, player_name)
        VALUES (${o.plan}, ${o.mode}, ${o.status}, ${o.stripeSessionId}, ${o.stripeCustomerId}, ${o.stripePaymentIntentId},
                ${o.stripeSubscriptionId}, ${o.amountTotal}, ${o.currency}, ${o.customerEmail}, ${o.customerName}, ${o.playerName})
        ON CONFLICT (stripe_session_id) DO UPDATE SET
          stripe_customer_id       = COALESCE(EXCLUDED.stripe_customer_id, orders.stripe_customer_id),
          stripe_payment_intent_id = COALESCE(EXCLUDED.stripe_payment_intent_id, orders.stripe_payment_intent_id),
          stripe_subscription_id   = COALESCE(EXCLUDED.stripe_subscription_id, orders.stripe_subscription_id),
          amount_total             = EXCLUDED.amount_total,
          currency                 = EXCLUDED.currency,
          customer_email           = COALESCE(EXCLUDED.customer_email, orders.customer_email),
          customer_name            = COALESCE(EXCLUDED.customer_name, orders.customer_name),
          player_name              = COALESCE(EXCLUDED.player_name, orders.player_name),
          updated_at               = now()
        RETURNING id, (xmax = 0) AS inserted`;
    }
    case "subscription_status":
      // paid/failed invoices only move between active and past_due; a cancellation always wins.
      return op.status === "canceled"
        ? txn`UPDATE orders SET status = 'canceled', updated_at = now()
              WHERE stripe_subscription_id = ${op.subscriptionId} RETURNING id`
        : txn`UPDATE orders SET status = ${op.status}, updated_at = now()
              WHERE stripe_subscription_id = ${op.subscriptionId} AND status IN ('active', 'past_due') RETURNING id`;
    case "note":
      return txn`SELECT 1 AS noted`;
    case "refunded":
      return txn`UPDATE orders SET status = 'refunded', updated_at = now()
                 WHERE stripe_payment_intent_id = ${op.paymentIntentId} RETURNING id`;
  }
}

/**
 * Record the Stripe event and apply its order change in ONE database transaction: either both exist or neither does,
 * so a crash can never leave an event marked "processed" without its order (Stripe's retry then re-applies it).
 */
export const orderStore: OrderStore = {
  async applyEvent(event, op) {
    const sql = db();
    const seen = (await sql`SELECT 1 FROM stripe_events WHERE id = ${event.id}`) as unknown[];
    if (seen.length > 0) return { duplicate: true, orderCreated: false, changed: 0 };

    try {
      const [rows] = (await sql.transaction((txn) => [
        opStatement(txn, op),
        txn`INSERT INTO stripe_events (id, type) VALUES (${event.id}, ${event.type})`,
      ])) as [{ inserted?: boolean }[], unknown];
      return {
        duplicate: false,
        orderCreated: op.kind === "upsert" && rows[0]?.inserted === true,
        changed: rows.length,
      };
    } catch (e) {
      // A concurrent delivery of the same event committed first: its transaction wins, ours rolled back.
      if ((e as { code?: string }).code === "23505") return { duplicate: true, orderCreated: false, changed: 0 };
      throw e;
    }
  },
};

export async function listOrders(limit = 500): Promise<Order[]> {
  const rows = (await db()`SELECT * FROM orders ORDER BY created_at DESC LIMIT ${limit}`) as Row[];
  return rows.map(toOrder);
}

export async function getOrderBySession(sessionId: string): Promise<Order | undefined> {
  if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 200) return undefined;
  const rows = (await db()`SELECT * FROM orders WHERE stripe_session_id = ${sessionId}`) as Row[];
  return rows[0] && toOrder(rows[0]);
}

/** Orders are looked up by Stripe session id (text) or their own UUID. */
export async function getOrder(id: string): Promise<Order | undefined> {
  if (!UUID.test(id)) return undefined;
  const rows = (await db()`SELECT * FROM orders WHERE id = ${id}::uuid`) as Row[];
  return rows[0] && toOrder(rows[0]);
}
