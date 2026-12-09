"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";

type Props = {
  plan: string;
  variant?: "accent" | "ghost" | "dark";
  className?: string;
  /** Error text colour override (e.g. on the accent-coloured card). */
  errorClassName?: string;
  children: React.ReactNode;
};

/** Sends only the plan slug; the server decides price and mode, then we redirect to Stripe Checkout. */
export function CheckoutButton({ plan, variant, className, errorClassName, children }: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Browser back from Stripe can restore this page from the bfcache with the spinner still on.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setLoading(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  async function start() {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error || "We couldn't start checkout. Please try again.");
      window.location.assign(data.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "We couldn't start checkout. Please try again.");
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        full
        variant={variant}
        className={cn("disabled:cursor-wait disabled:opacity-70", className)}
        onClick={start}
        disabled={loading}
        aria-busy={loading}
      >
        {loading ? (
          <span className="inline-flex items-center gap-2">
            <Loader2 size={16} aria-hidden className="animate-spin" /> Redirecting…
          </span>
        ) : (
          children
        )}
      </Button>
      {error && (
        <p role="alert" className={cn("text-sm", errorClassName ?? "text-red-400")}>
          {error}
        </p>
      )}
    </div>
  );
}
