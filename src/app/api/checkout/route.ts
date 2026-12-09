import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { getPlan, priceIdFor } from "@/lib/plans";
import { stripe } from "@/lib/stripe";
import { siteUrl } from "@/lib/env";
import { getClientIp, limit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/**
 * Start a Stripe Checkout Session. The browser sends ONLY a plan slug; the price, mode and plan name all come
 * from the server-side plan map and from Stripe. Any other client field is ignored.
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const plan = getPlan((body as { plan?: unknown } | null)?.plan);
  if (!plan) return NextResponse.json({ error: "Unknown plan." }, { status: 400 });

  const rl = await limit(`checkout:${getClientIp(request.headers)}`, { max: 10, windowSeconds: 600 });
  if (!rl.success) {
    return NextResponse.json(
      { error: "Too many attempts — please try again in a few minutes." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
    );
  }

  try {
    const s = stripe();
    const site = siteUrl();
    const price = await priceIdFor(s, plan);
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: plan.mode,
      line_items: [{ price, quantity: 1 }],
      success_url: `${site}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${site}/#packages`,
      client_reference_id: randomUUID(),
      metadata: { plan: plan.slug },
      billing_address_collection: "auto",
      custom_fields: [
        {
          key: "player_name",
          label: { type: "custom", custom: "Player's full name" },
          type: "text",
          optional: true,
          text: { maximum_length: 100 },
        },
      ],
      ...(plan.mode === "subscription"
        ? { subscription_data: { metadata: { plan: plan.slug } } }
        : {
            customer_creation: "always" as const,
            payment_intent_data: { metadata: { plan: plan.slug }, description: plan.name },
          }),
    };
    const session = await s.checkout.sessions.create(params);
    if (!session.url) throw new Error("Stripe returned no checkout URL");
    return NextResponse.json({ url: session.url });
  } catch (e) {
    // Type/code only: Stripe errors can echo request details.
    const err = e as { type?: string; code?: string; name?: string };
    console.error(`[checkout] failed: ${err.type ?? err.name ?? "Error"}${err.code ? ` ${err.code}` : ""}`);
    return NextResponse.json({ error: "We couldn't start checkout. Please try again." }, { status: 500 });
  }
}
