import { after, NextResponse } from "next/server";
import { adminUrl, notify } from "@/lib/notify";
import { add } from "@/lib/submissions";
import { getClientIp, limit } from "@/lib/rate-limit";
import { levels, positions } from "@/lib/content";
import { interests } from "@/lib/interests";

export const runtime = "nodejs";

const clean = (v: unknown, max: number) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  // Honeypot: real users never fill this hidden field. Pretend success to bots.
  if (clean(body.website, 200)) return NextResponse.json({ ok: true });

  const rl = await limit(`contact:${getClientIp(request.headers)}`, { max: 5, windowSeconds: 600 });
  if (!rl.success) {
    return NextResponse.json(
      { error: "Too many messages — please try again in a few minutes." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } },
    );
  }

  const name = clean(body.name, 100);
  const email = clean(body.email, 200);
  const message = clean(body.message, 2000);
  const position = clean(body.position, 40);
  const level = clean(body.level, 40);
  const interest = clean(body.interest, 60);

  if (!name) return NextResponse.json({ error: "Please enter your name." }, { status: 400 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return NextResponse.json({ error: "Please enter a valid email." }, { status: 400 });

  const saved = {
    name,
    email,
    message,
    position: positions.includes(position) ? position : "",
    level: levels.includes(level) ? level : "",
    interest: interests.includes(interest) ? interest : "General enquiry",
  };
  try {
    await add(saved);
  } catch (e) {
    // Name and code only: driver errors can echo query parameters (PII).
    const err = e as { name?: string; code?: string };
    console.error(`[contact] could not save enquiry (${err.name ?? "Error"}${err.code ? ` ${err.code}` : ""})`);
    return NextResponse.json(
      { error: "Sorry, we couldn't send your message. Please try again in a moment." },
      { status: 500 },
    );
  }

  // The enquiry is already saved. Email after the response so the visitor never waits on Resend;
  // notify() never throws, and a failure is logged with a counter.
  after(() =>
    notify({
      subject: `New enquiry: ${saved.interest} from ${saved.name}`,
      replyTo: saved.email,
      text: [
        `Name: ${saved.name}`,
        `Email: ${saved.email}`,
        `Interested in: ${saved.interest}`,
        `Position: ${saved.position || "-"}`,
        `Level: ${saved.level || "-"}`,
        "",
        "Message:",
        saved.message || "-",
        "",
        adminUrl() ? `View in admin: ${adminUrl()}` : "",
      ].join("\n"),
    }),
  );

  return NextResponse.json({ ok: true });
}
