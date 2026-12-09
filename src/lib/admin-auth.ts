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
 *   ADMIN_SESSION_VERSION optional (default "1"). Change it to sign every
 *                         existing session out at once.
 *
 * If either is missing the admin area stays locked (nobody can log in).
 */

export const COOKIE = "bp_admin";
const MAX_AGE = 60 * 60 * 8; // 8 hours

export function adminConfigured() {
  return Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_SESSION_SECRET);
}

const sign = (value: string) =>
  createHmac("sha256", process.env.ADMIN_SESSION_SECRET ?? "").update(value).digest("hex");

const sessionVersion = () => process.env.ADMIN_SESSION_VERSION || "1";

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
