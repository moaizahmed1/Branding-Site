/**
 * Reduce a browser CSP violation report to a log-safe summary: the violated directive and the
 * blocked URL's host and path only. Query strings, fragments and anything else are dropped
 * (they can contain personal data), and every value is length-capped and stripped of control characters.
 */

const clip = (v: unknown, max = 100) =>
  typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "";

/** `https://cdn.example.com/a.js?token=1#x` -> `cdn.example.com/a.js`; keywords like `inline` pass through. */
function blockedTarget(raw: unknown): string {
  const v = clip(raw, 500);
  if (!v) return "unknown";
  try {
    const u = new URL(v);
    return u.host ? clip(`${u.host}${u.pathname}`) : clip(u.protocol); // e.g. "data:" has no host
  } catch {
    return clip(v, 30); // inline, eval, self, data, blob ...
  }
}

export type CspSummary = { directive: string; blocked: string };

/** Accepts both report formats: legacy `{"csp-report": {...}}` and the Reporting API array of `csp-violation`. */
export function summariseCspReports(body: unknown): CspSummary[] {
  const out: CspSummary[] = [];
  const items = Array.isArray(body) ? body : [body];
  for (const item of items.slice(0, 5)) {
    if (!item || typeof item !== "object") continue;
    const legacy = (item as Record<string, unknown>)["csp-report"] as Record<string, unknown> | undefined;
    if (legacy && typeof legacy === "object") {
      out.push({
        directive: clip(legacy["effective-directive"] ?? legacy["violated-directive"]) || "unknown",
        blocked: blockedTarget(legacy["blocked-uri"]),
      });
      continue;
    }
    const entry = item as { type?: unknown; body?: Record<string, unknown> };
    if (entry.type === "csp-violation" && entry.body && typeof entry.body === "object") {
      out.push({
        directive: clip(entry.body.effectiveDirective ?? entry.body.violatedDirective) || "unknown",
        blocked: blockedTarget(entry.body.blockedURL),
      });
    }
  }
  return out;
}

/** Read at most `max` bytes of the request body; returns null if it is larger. */
export async function readCapped(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
