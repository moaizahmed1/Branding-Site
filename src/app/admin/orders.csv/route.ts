import { isAdmin } from "@/lib/admin-auth";
import { cell } from "@/lib/csv";
import { listOrders } from "@/lib/orders";
import { PLANS } from "@/lib/plans";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await isAdmin())) return new Response("Unauthorized", { status: 401 });

  const rows = await listOrders(5000);
  const header = ["Created", "Plan", "Mode", "Status", "Amount", "Currency", "Email", "Name", "Player", "Stripe session"];
  const lines = [
    header.map(cell).join(","),
    ...rows.map((o) =>
      [
        o.createdAt,
        PLANS[o.plan]?.name ?? o.plan,
        o.mode,
        o.status,
        (o.amountTotal / 100).toFixed(2),
        o.currency.toUpperCase(),
        o.customerEmail ?? "",
        o.customerName ?? "",
        o.playerName ?? "",
        o.stripeSessionId,
      ]
        .map(cell)
        .join(","),
    ),
  ];

  return new Response(lines.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="blueprint-orders-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
