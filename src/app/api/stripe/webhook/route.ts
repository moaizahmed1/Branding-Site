import { after, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { requireEnv } from "@/lib/env";
import { orderStore } from "@/lib/orders";
import { handleStripeEvent } from "@/lib/stripe-events";
import { notify } from "@/lib/notify";
import { reconcileOrderStatus } from "@/lib/stripe-reconcile";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const signature = request.headers.get("stripe-signature");
  if (!signature) return new NextResponse(null, { status: 400 });

  // Signature verification needs the exact raw body.
  const raw = await request.text();
  let event;
  try {
    event = stripe().webhooks.constructEvent(raw, signature, requireEnv("STRIPE_WEBHOOK_SECRET"));
  } catch {
    return new NextResponse(null, { status: 400 }); // no details
  }

  try {
    const result = await handleStripeEvent(event, { store: orderStore, reconcile: (o) => reconcileOrderStatus(stripe(), o) });
    console.log(`[stripe] ${event.type} -> ${result.outcome}`);
    // Owner email after the response; notify() never throws, and can never fail the webhook.
    if (result.notification) {
      const n = result.notification;
      after(() => notify({ subject: n.subject, text: n.text }));
    }
    return NextResponse.json({ received: true });
  } catch (e) {
    // Storage failure: 500 so Stripe retries. Nothing was marked processed (event + order are one transaction).
    console.error(`[stripe] ${event.type} failed: ${(e as Error).name}`);
    return new NextResponse(null, { status: 500 });
  }
}
