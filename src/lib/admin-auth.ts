import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

/**
 * Single-admin password auth.
 *
 * Set in the environment:
 *   ADMIN_PASSWORD        the password you log in with
 *   ADMIN_SESSION_SECRET  a long random string used to sign the session cookie
 *   ADMIN_SESSION_VERSION optional (default "1"; empty counts as unset). Change it to sign every
 *                         existing session out at once.
 *
 * If either is missing the admin area stays locked (nobody can log in). In production it also
 * stays locked (with one logged warning naming the setting, never its value) when the password is
 * shorter than 12 characters, the secret is shorter than 32, either still looks like the
 * .env.example placeholder, or ADMIN_SESSION_VERSION is not 1-32 of [A-Za-z0-9_-].
 */

export const COOKIE = "bp_admin";
const MAX_AGE = 60 * 60 * 8; // 8 hours

const isProd = () => process.env.NODE_ENV === "production";

/** Placeholders from .env.example: a value equal to or starting with one is never accepted in production. */
const PLACEHOLDERS = ["change-me", "change-me-to-a-long-random-string"];
const SESSION_VERSION = /^[A-Za-z0-9_-]{1,32}$/;

const warned = new Set<string>();
function warnOnce(message: string) {
  if (warned.has(message)) return;
  warned.add(message);
  console.error(message);
}

/** The session version, or null if ADMIN_SESSION_VERSION is set to something unusable. */
function readSessionVersion(): string | null {
  const raw = process.env.ADMIN_SESSION_VERSION;
  if (raw === undefined || raw === "") return "1"; // empty counts as unset (hosts often keep blank variables)
  return SESSION_VERSION.test(raw) ? raw : null;
}

const looksLikePlaceholder = (v: string) =>
  PLACEHOLDERS.some((p) => v.toLowerCase().startsWith(p));

/** Names of the settings that make the admin area unsafe to open (values are never reported). */
function configProblems(): string[] {
  const problems: string[] = [];
  const password = process.env.ADMIN_PASSWORD;
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!password) problems.push("ADMIN_PASSWORD is not set");
  if (!secret) problems.push("ADMIN_SESSION_SECRET is not set");
  if (isProd()) {
    if (password && password.length < 12) problems.push("ADMIN_PASSWORD must be at least 12 characters");
    if (secret && secret.length < 32) problems.push("ADMIN_SESSION_SECRET must be at least 32 characters");
    if ((password && looksLikePlaceholder(password)) || (secret && looksLikePlaceholder(secret))) {
      problems.push("ADMIN_PASSWORD / ADMIN_SESSION_SECRET still use the .env.example placeholder text");
    }
    if (readSessionVersion() === null) {
      problems.push("ADMIN_SESSION_VERSION must be 1-32 letters, digits, '-' or '_'");
    }
  }
  return problems;
}

export function adminConfigured() {
  const problems = configProblems();
  if (problems.length === 0) return true;
  // Unset variables are expected on a fresh checkout; weak or malformed ones deserve a loud, one-off warning.
  if (isProd() && (process.env.ADMIN_PASSWORD || process.env.ADMIN_SESSION_SECRET)) {
    warnOnce(`[admin] Admin area is LOCKED: ${problems.join("; ")}.`);
  }
  return false;
}

const sign = (value: string) =>
  createHmac("sha256", process.env.ADMIN_SESSION_SECRET ?? "").update(value).digest("hex");

/** Valid version, or "1" with a warning in development (production never gets here: adminConfigured() is false). */
function sessionVersion(): string {
  const v = readSessionVersion();
  if (v !== null) return v;
  warnOnce("[admin] ADMIN_SESSION_VERSION is invalid (use 1-32 letters, digits, '-' or '_'); falling back to \"1\".");
  return "1";
}

function safeEqual(a: string, b: string) {
  // Hash both so lengths match and comparison is constant-time.
  const ha = createHmac("sha256", "cmp").update(a).digest();
  const hb = createHmac("sha256", "cmp").update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function passwordMatches(input: string) {
  if (!adminConfigured()) return false;
  return safeEqual(input, process.env.ADMIN_PASSWORD as string);
}

export async function createSession() {
  const payload = `${Date.now() + MAX_AGE * 1000}.${sessionVersion()}`;
  const value = `${payload}.${sign(payload)}`;
  (await cookies()).set(COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/admin",
    maxAge: MAX_AGE,
  });
}

export async function destroySession() {
  (await cookies()).delete({ name: COOKIE, path: "/admin" });
}

/** Cookie value is `<expiresMs>.<version>.<hmac>`; the HMAC covers the first two parts. */
export function verifySession(raw: string | undefined, now = Date.now()): boolean {
  if (!adminConfigured() || !raw) return false;
  const parts = raw.split(".");
  if (parts.length !== 3) return false;
  const [expires, version, sig] = parts;
  const sigOk = safeEqual(sig, sign(`${expires}.${version}`));
  const versionOk = safeEqual(version, sessionVersion());
  // Evaluate both checks before branching so timing doesn't reveal which failed.
  if (!sigOk || !versionOk) return false;
  return Number(expires) > now;
}

export async function isAdmin(): Promise<boolean> {
  return verifySession((await cookies()).get(COOKIE)?.value);
}

/** Call at the top of every admin page, action and route. The proxy is only a convenience redirect. */
export async function requireAdmin() {
  if (!(await isAdmin())) redirect("/admin/login");
}
