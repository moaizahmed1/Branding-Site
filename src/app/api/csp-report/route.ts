import { readCapped, summariseCspReports } from "@/lib/csp-report";
import { getClientIp, limit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const MAX_BYTES = 8 * 1024;
const noIndex = { "X-Robots-Tag": "noindex" };

/** Receives browser CSP violation reports (see `report-uri` in next.config.ts). Not linked anywhere. */
export async function POST(request: Request) {
  // Memory only: this public endpoint must never spend the Upstash quota that admin login needs.
  const rl = await limit(`csp:${getClientIp(request.headers)}`, { max: 30, windowSeconds: 60, store: "memory" });
  if (!rl.success) {
    return new Response(null, {
      status: 429,
      headers: { ...noIndex, "Retry-After": String(rl.retryAfterSeconds) },
    });
  }

  const text = await readCapped(request, MAX_BYTES);
  if (text === null) return new Response(null, { status: 413, headers: noIndex });

  try {
    for (const r of summariseCspReports(JSON.parse(text))) {
      console.warn(`[csp] ${r.directive} blocked ${r.blocked}`);
    }
  } catch {
    // Malformed report: nothing to log, and nothing the sender needs to know.
  }
  return new Response(null, { status: 204, headers: noIndex });
}
