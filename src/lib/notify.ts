import "server-only";

/**
 * Email notifications via the Resend HTTP API (plain text only).
 * Configure RESEND_API_KEY, NOTIFY_EMAIL and NOTIFY_FROM. A failure here must
 * never break the request that triggered it: callers can ignore the result.
 */

const API = "https://api.resend.com/emails";

/** Header-injection guard: no CR/LF (or other control characters) in single-line fields. */
const oneLine = (v: string) => v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

let warned = false;
// Per-process failure count, included in every failure log line so a burst is easy to spot in Vercel logs.
let failures = 0;
const logFailure = (reason: string) => console.error(`[notify] send failed (#${++failures} since this instance started): ${reason}`);

export type Notification = {
  subject: string;
  text: string;
  replyTo?: string;
};

/** Returns true if the email was accepted by Resend. Never throws. */
export async function notify({ subject, text, replyTo }: Notification): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  const to = process.env.NOTIFY_EMAIL;
  const from = process.env.NOTIFY_FROM;

  if (!key || !to || !from) {
    if (process.env.NODE_ENV === "production" && !warned) {
      warned = true;
      console.warn("[notify] RESEND_API_KEY, NOTIFY_EMAIL or NOTIFY_FROM missing: email notifications are off.");
    }
    return false;
  }

  try {
    const res = await fetch(API, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: oneLine(from),
        to: [oneLine(to)],
        subject: oneLine(subject).slice(0, 200),
        text,
        ...(replyTo ? { reply_to: oneLine(replyTo) } : {}),
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) logFailure(`Resend responded ${res.status}`);
    return res.ok;
  } catch (e) {
    // Error type only: messages can echo request details.
    logFailure(e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "timed out" : "network error");
    return false;
  }
}

export function adminUrl(): string | undefined {
  const base = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "");
  return base ? `${base}/admin` : undefined;
}
