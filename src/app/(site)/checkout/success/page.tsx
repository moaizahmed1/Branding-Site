import type { Metadata } from "next";
import { Button } from "@/components/ui/Button";
import { Container, Section } from "@/components/ui/Container";
import { howItWorks } from "@/lib/content";
import { getPlan } from "@/lib/plans";
import { stripe } from "@/lib/stripe";

export const metadata: Metadata = {
  title: "Order confirmation",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

// This page only: the second "How it works" step (index 1) is worded for after payment. Matched by position.
const FOOTAGE_STEP = 1;
const FOOTAGE_OVERRIDE = {
  title: "We'll collect your footage",
  body: "We'll email you within 24 hours to collect your match footage.",
};

const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

type State = { kind: "invalid" } | { kind: "paid" | "pending"; planName?: string };

async function load(sessionId: unknown): Promise<State> {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) return { kind: "invalid" };
  try {
    const s = await stripe().checkout.sessions.retrieve(sessionId);
    const planName = getPlan(s.metadata?.plan)?.name;
    // Only claim success when Stripe says so. The webhook is the source of truth; this page is a courtesy.
    const paid =
      s.payment_status === "paid" ||
      (s.mode === "subscription" && s.status === "complete" && s.payment_status === "no_payment_required");
    return { kind: paid ? "paid" : "pending", planName };
  } catch {
    return { kind: "pending" };
  }
}

export default async function SuccessPage({ searchParams }: { searchParams: Promise<{ session_id?: string | string[] }> }) {
  const { session_id } = await searchParams;
  const state = await load(Array.isArray(session_id) ? session_id[0] : session_id);

  return (
    <Section>
      <Container className="flex max-w-[720px] flex-col gap-10">
        {state.kind === "invalid" ? (
          <div className="flex flex-col gap-4">
            <h1 className="text-display">We couldn&apos;t find that order.</h1>
            <p className="text-muted">If you just paid, you&apos;ll get a confirmation from Stripe by email.</p>
            <div><Button href="/">Back to home</Button></div>
          </div>
        ) : state.kind === "pending" ? (
          <div className="flex flex-col gap-4">
            <p className="text-eyebrow">Order</p>
            <h1 className="text-display">We&apos;re confirming your payment.</h1>
            <p className="text-muted">
              This usually takes a moment. We&apos;ll be in touch by email once it&apos;s confirmed. You don&apos;t need to pay again.
            </p>
            <div><Button href="/">Back to home</Button></div>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-4">
              <p className="text-eyebrow">Payment received</p>
              <h1 className="text-display">Thank you.</h1>
              <p className="text-muted">
                {state.planName ? `${state.planName} is confirmed.` : "Your order is confirmed."}
              </p>
            </div>
            <div className="flex flex-col gap-5 border-t border-line pt-8">
              <p className="text-eyebrow">What happens next</p>
              <ol className="flex flex-col gap-5">
                {howItWorks.steps.map((step, i) => (
                  <li key={step.title} className="flex gap-4">
                    <span className="text-step">{String(i + 1).padStart(2, "0")}</span>
                    <span>
                      <strong className="block font-medium">
                        {i === FOOTAGE_STEP ? FOOTAGE_OVERRIDE.title : step.title}
                      </strong>
                      <span className="text-muted">{i === FOOTAGE_STEP ? FOOTAGE_OVERRIDE.body : step.body}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
            <div><Button href="/" variant="ghost">Back to home</Button></div>
          </>
        )}
      </Container>
    </Section>
  );
}
