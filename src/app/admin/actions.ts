"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  adminConfigured,
  createSession,
  destroySession,
  passwordMatches,
  requireAdmin,
} from "@/lib/admin-auth";
import { getClientIp, limit, peek, reset } from "@/lib/rate-limit";
import { remove, STATUSES, update, type Status } from "@/lib/submissions";

/** Only ever redirect back into /admin (guards against open redirects). */
function safeReturn(value: FormDataEntryValue | null) {
  const v = typeof value === "string" ? value : "";
  return v.startsWith("/admin") && !v.startsWith("//") ? v : "/admin";
}

/**
 * Login throttling. Fail closed: if the limiter store is down, don't allow unlimited guesses.
 * - Per IP: 5 failed attempts / 15 min. Reserved atomically before the password is checked (so a
 *   burst of parallel guesses can't slip through) and cleared again on success.
 * - Global: 60 failed attempts / 15 min across all IPs, to slow distributed guessing. It is only
 *   read (never consumed) until a password is actually wrong, so blocked requests and successful
 *   logins don't touch it, and one noisy IP can't use it up on its own.
 * Blocked requests never extend a lockout: neither backend counts a request it refuses.
 */
const WINDOW = 15 * 60;
const IP_LIMIT = { max: 5, windowSeconds: WINDOW, failOpen: false };
const GLOBAL_LIMIT = { max: 60, windowSeconds: WINDOW, failOpen: false };
const GLOBAL_KEY = "login:global";

export async function login(formData: FormData) {
  if (!adminConfigured()) redirect("/admin/login?error=config");

  const ipKey = `login:ip:${getClientIp(await headers())}`;
  const blocked = (seconds: number) =>
    redirect(`/admin/login?error=rate&retry=${Math.ceil(seconds / 60)}`);

  // 1. Per-IP first: only requests that pass it may look at the global budget.
  const perIp = await limit(ipKey, IP_LIMIT);
  if (!perIp.success) blocked(perIp.retryAfterSeconds);

  // 2. Global ceiling (read-only here).
  const global = await peek(GLOBAL_KEY, GLOBAL_LIMIT);
  if (!global.success) blocked(global.retryAfterSeconds);

  const password = String(formData.get("password") ?? "");
  if (!passwordMatches(password)) {
    await limit(GLOBAL_KEY, GLOBAL_LIMIT); // a failed attempt counts globally
    redirect("/admin/login?error=1");
  }

  await reset(ipKey, IP_LIMIT); // a success must not eat the IP's budget
  await createSession();
  redirect("/admin");
}

export async function logout() {
  await destroySession();
  redirect("/admin/login");
}

export async function setStatus(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "") as Status;
  if (id && STATUSES.includes(status)) await update(id, { status });
  revalidatePath("/admin");
  redirect(safeReturn(formData.get("returnTo")));
}

export async function saveNotes(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const notes = String(formData.get("notes") ?? "").slice(0, 4000);
  if (id) await update(id, { notes });
  revalidatePath("/admin");
  redirect(safeReturn(formData.get("returnTo")));
}

export async function deleteSubmission(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (id) await remove(id);
  revalidatePath("/admin");
  // Drop the ?id= of the deleted item from the return path.
  const back = new URL(safeReturn(formData.get("returnTo")), "http://x");
  back.searchParams.delete("id");
  redirect(back.pathname + (back.search || ""));
}
