import Link from "next/link";
import { Download, ExternalLink, LogOut } from "lucide-react";
import { logout } from "@/app/admin/actions";
import { Wordmark } from "@/components/layout/Wordmark";
import { requireAdmin } from "@/lib/admin-auth";
import { cn } from "@/lib/cn";
import { listOrders, type OrderStatus } from "@/lib/orders";
import { PLANS } from "@/lib/plans";

export const dynamic = "force-dynamic";

const fmt = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London" });

const badge: Record<OrderStatus, string> = {
  paid: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
  active: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
  past_due: "border-amber-400/30 bg-amber-400/10 text-amber-300",
  canceled: "border-white/15 bg-white/5 text-muted",
  refunded: "border-white/15 bg-white/5 text-muted",
};
const label: Record<OrderStatus, string> = {
  paid: "Paid",
  active: "Active",
  past_due: "Past due",
  canceled: "Canceled",
  refunded: "Refunded",
};

const money = (minor: number, currency: string) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: currency.toUpperCase() }).format(minor / 100);

/** Test-mode ids (cs_test_...) link to the test dashboard. */
const dashboardUrl = (sessionId: string) =>
  `https://dashboard.stripe.com/${sessionId.startsWith("cs_test_") ? "test/" : ""}checkout/sessions/${encodeURIComponent(sessionId)}`;

export default async function OrdersPage() {
  await requireAdmin();
  const orders = await listOrders();

  return (
    <>
      <header className="border-b border-line bg-ink-2">
        <div className="mx-auto flex max-w-[1320px] items-center justify-between gap-4 px-5 py-4 md:px-10">
          <div className="flex min-w-0 items-center gap-3">
            <Wordmark className="text-sm sm:text-base" />
            <span className="rounded-md border border-line px-2 py-1 font-mono text-[10px] uppercase leading-none tracking-[0.1em] text-muted">
              Admin
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1 text-sm sm:gap-2">
            <Link href="/admin" className="rounded-lg px-3 py-2 text-cream transition-colors hover:bg-white/5">
              Enquiries
            </Link>
            <a
              href="/admin/orders.csv"
              className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-cream transition-colors hover:border-white/30"
            >
              <Download size={14} aria-hidden /> CSV
            </a>
            <form action={logout}>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-muted transition-colors hover:bg-white/5 hover:text-white"
              >
                <LogOut size={14} aria-hidden />
                <span className="sr-only">Sign out</span>
              </button>
            </form>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1320px] px-5 py-10 md:px-10">
        <div className="flex flex-col gap-1">
          <h1 className="text-[32px] font-medium leading-10 tracking-[-0.03em]">Orders</h1>
          <p className="text-sm text-muted">Paid checkouts from Stripe, newest first.</p>
        </div>

        {orders.length === 0 ? (
          <p className="mt-10 rounded-2xl border border-line bg-surface px-5 py-10 text-center text-muted">
            No orders yet.
          </p>
        ) : (
          <div className="mt-8 overflow-x-auto rounded-2xl border border-line bg-surface">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-mono-eyebrow">
                  {["Date", "Plan", "Amount", "Status", "Customer", ""].map((h) => (
                    <th key={h} scope="col" className="px-5 py-3 font-normal">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id} className="border-b border-line last:border-0">
                    <td className="whitespace-nowrap px-5 py-4 text-muted">{fmt.format(new Date(o.createdAt))}</td>
                    <td className="px-5 py-4">{PLANS[o.plan]?.name ?? o.plan}</td>
                    <td className="whitespace-nowrap px-5 py-4">
                      {money(o.amountTotal, o.currency)}
                      {o.mode === "subscription" && <span className="text-muted"> / mo</span>}
                    </td>
                    <td className="px-5 py-4">
                      <span
                        className={cn(
                          "inline-flex rounded-full border px-2.5 py-0.5 font-mono text-[10px] uppercase leading-[15px] tracking-[0.08em]",
                          badge[o.status],
                        )}
                      >
                        {label[o.status]}
                      </span>
                    </td>
                    <td className="px-5 py-4">
                      {o.customerEmail ?? "-"}
                      {o.playerName && <span className="block text-muted">Player: {o.playerName}</span>}
                    </td>
                    <td className="px-5 py-4 text-right">
                      <a
                        href={dashboardUrl(o.stripeSessionId)}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex items-center gap-1 text-muted transition-colors hover:text-white"
                      >
                        Stripe <ExternalLink size={12} aria-hidden />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </>
  );
}
