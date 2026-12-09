"use client";

import { useEffect } from "react";
import { Wordmark } from "@/components/layout/Wordmark";
import { Button } from "@/components/ui/Button";
import { describeError } from "@/lib/safe-error";

/** Error boundary for everything under /admin (e.g. the database is missing, unreachable or not migrated). */
export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(`[admin] page failed: ${describeError(error)}`);
  }, [error]);

  return (
    <main className="grid min-h-screen place-items-center px-5 py-16">
      <div className="w-full max-w-[440px] rounded-3xl border border-line bg-surface p-8">
        <Wordmark className="text-[20px]" />
        <h1 className="pt-8 text-[28px] font-medium leading-9 tracking-[-0.03em]">
          Storage isn&apos;t configured or is unavailable
        </h1>
        <p className="pt-2 text-sm leading-5 text-muted">
          The admin area couldn&apos;t reach its database. Check that <code>DATABASE_URL</code> is set
          and that <code>npm run migrate</code> has been run, then try again.
        </p>
        {error.digest && (
          <p className="pt-4 font-mono text-[11px] uppercase tracking-[0.1em] text-faint">
            Ref {error.digest}
          </p>
        )}
        <div className="pt-8">
          <Button type="button" full className="py-[15px]" onClick={() => reset()}>
            Try again
          </Button>
        </div>
      </div>
    </main>
  );
}
