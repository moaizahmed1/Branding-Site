import "server-only";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

/**
 * Rate limiting.
 *
 * Production: Upstash Redis (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN),
 * shared across all serverless instances. Development, or production without
 * Upstash configured: an in-memory fallback, which is per-instance and
 * therefore NOT effective on serverless. A warning is logged once in that case.
 */

export type LimitOptions = {
  max: number;
  windowSeconds: number;
  /** If the store errors, allow the request (default). Set false to block instead. */
  failOpen?: boolean;
  /**
   * "memory" forces the per-instance in-memory limiter even when Upstash is configured. Use it for
   * public, noisy endpoints so they never spend the Redis quota that admin login depends on.
   */
  store?: "memory";
};

export type LimitResult = { success: boolean; retryAfterSeconds: number };

const hasUpstash = Boolean(
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN,
);

let warned = false;
function warnOnce() {
  if (warned || hasUpstash || process.env.NODE_ENV !== "production") return;
  warned = true;
  console.warn(
    "[rate-limit] UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN missing: using per-instance memory, which does not limit across serverless instances.",
  );
}

/* ---------- Upstash backend ---------- */

let redis: Redis | undefined;
const limiters = new Map<string, Ratelimit>();

function upstash(max: number, windowSeconds: number) {
  const id = `${max}:${windowSeconds}`;
  let rl = limiters.get(id);
  if (!rl) {
    redis ??= Redis.fromEnv();
    rl = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(max, `${windowSeconds} s`),
      prefix: `rl:${id}`,
    });
    limiters.set(id, rl);
  }
  return rl;
}

/* ---------- In-memory fallback ---------- */

const hits = new Map<string, { windowMs: number; times: number[] }>();
let lastPrune = 0;

/** Drop expired entries at most once a minute so the map can't grow forever. */
function prune(now: number) {
  if (now - lastPrune < 60_000) return;
  lastPrune = now;
  for (const [k, v] of hits) {
    if (!v.times.some((t) => now - t < v.windowMs)) hits.delete(k);
  }
}

function memory(key: string, max: number, windowSeconds: number): LimitResult {
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  prune(now);
  const entry = hits.get(key) ?? { windowMs, times: [] };
  entry.windowMs = windowMs;
  entry.times = entry.times.filter((t) => now - t < windowMs);
  if (entry.times.length >= max) {
    hits.set(key, entry);
    const retry = Math.ceil((entry.times[0] + windowMs - now) / 1000);
    return { success: false, retryAfterSeconds: Math.max(retry, 1) };
  }
  entry.times.push(now);
  hits.set(key, entry);
  return { success: true, retryAfterSeconds: 0 };
}

/** Number of keys held by the in-memory fallback (for tests). */
export const memoryKeyCount = () => hits.size;

function memoryPeek(key: string, max: number, windowSeconds: number): LimitResult {
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  const times = (hits.get(key)?.times ?? []).filter((t) => now - t < windowMs);
  if (times.length >= max) {
    return { success: false, retryAfterSeconds: Math.max(Math.ceil((times[0] + windowMs - now) / 1000), 1) };
  }
  return { success: true, retryAfterSeconds: 0 };
}

/* ---------- Public API ---------- */

/** Count one hit against `key` and report whether it is within the limit. */
export async function limit(
  key: string,
  { max, windowSeconds, failOpen = true, store }: LimitOptions,
): Promise<LimitResult> {
  if (store === "memory") return memory(key, max, windowSeconds);
  warnOnce();
  if (!hasUpstash) return memory(key, max, windowSeconds);
  try {
    const r = await upstash(max, windowSeconds).limit(key);
    return {
      success: r.success,
      retryAfterSeconds: r.success ? 0 : Math.max(Math.ceil((r.reset - Date.now()) / 1000), 1),
    };
  } catch (e) {
    console.error(`[rate-limit] store error (${e instanceof Error ? e.name : "unknown"})`);
    return failOpen
      ? { success: true, retryAfterSeconds: 0 }
      : { success: false, retryAfterSeconds: windowSeconds };
  }
}

/**
 * Report whether `key` still has budget WITHOUT consuming any. Used where only
 * some outcomes (e.g. failed logins) should count. Same failOpen semantics as `limit`.
 */
export async function peek(
  key: string,
  { max, windowSeconds, failOpen = true, store }: LimitOptions,
): Promise<LimitResult> {
  if (store === "memory") return memoryPeek(key, max, windowSeconds);
  warnOnce();
  if (!hasUpstash) return memoryPeek(key, max, windowSeconds);
  try {
    const r = await upstash(max, windowSeconds).getRemaining(key);
    return {
      success: r.remaining > 0,
      retryAfterSeconds: r.remaining > 0 ? 0 : Math.max(Math.ceil((r.reset - Date.now()) / 1000), 1),
    };
  } catch (e) {
    console.error(`[rate-limit] store error (${e instanceof Error ? e.name : "unknown"})`);
    return failOpen
      ? { success: true, retryAfterSeconds: 0 }
      : { success: false, retryAfterSeconds: windowSeconds };
  }
}

/** Forget everything counted against `key` (e.g. after a successful login). Never throws. */
export async function reset(key: string, { max, windowSeconds, store }: LimitOptions): Promise<void> {
  if (store === "memory" || !hasUpstash) {
    hits.delete(key);
    return;
  }
  try {
    await upstash(max, windowSeconds).resetUsedTokens(key);
  } catch (e) {
    console.error(`[rate-limit] reset failed (${e instanceof Error ? e.name : "unknown"})`);
  }
}

let warnedNoIp = false;

/**
 * Best-effort client IP from request headers.
 *
 * Trust assumption: in production we only believe headers the hosting platform
 * sets itself. On Vercel, `x-vercel-forwarded-for` and `x-real-ip` carry the
 * real client address and cannot be spoofed by the client (Vercel overwrites
 * them). `x-forwarded-for` can carry client-supplied hops on other hosts, so it
 * is used only outside production. Self-hosting behind your own proxy? Make
 * the proxy set `x-real-ip` and strip any client-sent copy.
 *
 * With no trusted header in production this returns "unknown" (one shared
 * bucket, strict but safe) and warns once per process.
 */
export function getClientIp(headers: Headers): string {
  const platform = headers.get("x-vercel-forwarded-for") ?? headers.get("x-real-ip");
  if (platform) return platform.split(",")[0].trim();
  if (process.env.NODE_ENV !== "production") {
    const xff = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (xff) return xff;
  } else if (!warnedNoIp) {
    warnedNoIp = true;
    console.warn(
      "[rate-limit] No trusted client-IP header (x-vercel-forwarded-for / x-real-ip) on a production request: all such clients share one rate-limit bucket.",
    );
  }
  return "unknown";
}
