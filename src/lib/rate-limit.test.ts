import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const up = vi.hoisted(() => ({ fail: false, used: new Map<string, number>() }));

// Fake Upstash: a counter per key, with a switch to simulate the store being down.
vi.mock("@upstash/ratelimit", () => {
  class Ratelimit {
    max: number;
    constructor(o: { limiter: { max: number } }) {
      this.max = o.limiter.max;
    }
    static slidingWindow(max: number) {
      return { max };
    }
    async limit(k: string) {
      if (up.fail) throw new Error("store down");
      const n = up.used.get(k) ?? 0;
      if (n >= this.max) return { success: false, reset: Date.now() + 30_000 };
      up.used.set(k, n + 1);
      return { success: true, reset: Date.now() + 30_000 };
    }
    async getRemaining(k: string) {
      if (up.fail) throw new Error("store down");
      return { remaining: this.max - (up.used.get(k) ?? 0), reset: Date.now() + 30_000, limit: this.max };
    }
    async resetUsedTokens(k: string) {
      if (up.fail) throw new Error("store down");
      up.used.delete(k);
    }
  }
  return { Ratelimit };
});
vi.mock("@upstash/redis", () => ({ Redis: { fromEnv: () => ({}) } }));

const load = () => import("./rate-limit");

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
  up.fail = false;
  up.used.clear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const opts = { max: 3, windowSeconds: 60 };

describe("memory backend", () => {
  it("allows requests within the limit", async () => {
    const { limit } = await load();
    for (let i = 0; i < 3; i++) expect((await limit("a", opts)).success).toBe(true);
  });

  it("blocks over the limit and reports the time until the oldest hit expires", async () => {
    const { limit } = await load();
    for (let i = 0; i < 3; i++) await limit("a", opts);
    vi.setSystemTime(new Date("2030-01-01T00:00:10Z"));
    const r = await limit("a", opts);
    expect(r).toEqual({ success: false, retryAfterSeconds: 50 });
  });

  it("keys are independent", async () => {
    const { limit } = await load();
    for (let i = 0; i < 4; i++) await limit("a", opts);
    expect((await limit("b", opts)).success).toBe(true);
  });

  it("lets requests through again once the window has passed", async () => {
    const { limit } = await load();
    for (let i = 0; i < 4; i++) await limit("a", opts);
    vi.setSystemTime(new Date("2030-01-01T00:01:01Z"));
    expect((await limit("a", opts)).success).toBe(true);
  });

  it("blocked requests do not extend the lockout", async () => {
    const { limit } = await load();
    for (let i = 0; i < 3; i++) await limit("a", opts);
    for (let s = 5; s < 60; s += 5) {
      vi.setSystemTime(new Date(`2030-01-01T00:00:${String(s).padStart(2, "0")}Z`));
      expect((await limit("a", opts)).success).toBe(false); // hammering while locked out
    }
    vi.setSystemTime(new Date("2030-01-01T00:01:01Z"));
    expect((await limit("a", opts)).success).toBe(true);
  });

  it("prunes expired keys so the map cannot grow forever", async () => {
    const { limit, memoryKeyCount } = await load();
    for (let i = 0; i < 50; i++) await limit(`k${i}`, opts);
    expect(memoryKeyCount()).toBe(50);
    vi.setSystemTime(new Date("2030-01-01T00:05:00Z")); // well past the window and the 1-minute prune interval
    await limit("fresh", opts);
    expect(memoryKeyCount()).toBe(1);
  });

  it("peek reads without consuming, and reset clears a key", async () => {
    const { limit, peek, reset } = await load();
    for (let i = 0; i < 10; i++) expect((await peek("p", opts)).success).toBe(true); // never consumed
    for (let i = 0; i < 3; i++) await limit("p", opts);
    expect(await peek("p", opts)).toMatchObject({ success: false });
    await reset("p", opts);
    expect((await peek("p", opts)).success).toBe(true);
  });

  it("warns once in production when Upstash is not configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { limit } = await load();
    await limit("a", opts);
    await limit("a", opts);
    const warnings = vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("UPSTASH"));
    expect(warnings).toHaveLength(1);
  });
});

describe("Upstash backend", () => {
  beforeEach(() => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");
  });

  it("limits through the shared store and reports retry time", async () => {
    const { limit } = await load();
    for (let i = 0; i < 3; i++) expect((await limit("a", opts)).success).toBe(true);
    expect(await limit("a", opts)).toEqual({ success: false, retryAfterSeconds: 30 });
  });

  it("peek and reset use the store", async () => {
    const { limit, peek, reset } = await load();
    for (let i = 0; i < 3; i++) await limit("a", opts);
    expect((await peek("a", opts)).success).toBe(false);
    await reset("a", opts);
    expect((await peek("a", opts)).success).toBe(true);
  });

  it("failOpen (default) allows requests when the store errors", async () => {
    const { limit, peek } = await load();
    up.fail = true;
    expect((await limit("a", opts)).success).toBe(true);
    expect((await peek("a", opts)).success).toBe(true);
  });

  it("failOpen:false blocks when the store errors", async () => {
    const { limit, peek } = await load();
    up.fail = true;
    expect(await limit("a", { ...opts, failOpen: false })).toEqual({ success: false, retryAfterSeconds: 60 });
    expect((await peek("a", { ...opts, failOpen: false })).success).toBe(false);
  });

  it("reset never throws when the store errors", async () => {
    const { reset } = await load();
    up.fail = true;
    await expect(reset("a", opts)).resolves.toBeUndefined();
  });

  it('store: "memory" bypasses Upstash entirely (limit, peek and reset) and never warns', async () => {
    vi.stubEnv("NODE_ENV", "production");
    const mem = { ...opts, store: "memory" as const };
    const { limit, peek, reset } = await load();
    for (let i = 0; i < 3; i++) expect((await limit("m", mem)).success).toBe(true);
    expect((await limit("m", mem)).success).toBe(false);
    expect((await peek("m", mem)).success).toBe(false);
    expect(up.used.size).toBe(0); // nothing reached the fake Redis
    await reset("m", mem);
    expect((await peek("m", mem)).success).toBe(true);
    up.fail = true; // a down Redis does not affect memory-only callers
    expect((await limit("m2", mem)).success).toBe(true);
  });

  it("logs store errors by type only", async () => {
    const { limit } = await load();
    up.fail = true;
    await limit("secret-key", opts);
    const logged = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(logged).toContain("Error");
    expect(logged).not.toContain("secret-key");
    expect(logged).not.toContain("store down");
  });
});

describe("getClientIp", () => {
  const h = (o: Record<string, string>) => new Headers(o);

  it("production: prefers x-vercel-forwarded-for, then x-real-ip, and ignores x-forwarded-for", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { getClientIp } = await load();
    expect(getClientIp(h({ "x-vercel-forwarded-for": "1.1.1.1, 9.9.9.9", "x-real-ip": "2.2.2.2", "x-forwarded-for": "6.6.6.6" }))).toBe("1.1.1.1");
    expect(getClientIp(h({ "x-real-ip": "2.2.2.2", "x-forwarded-for": "6.6.6.6" }))).toBe("2.2.2.2");
    expect(getClientIp(h({ "x-forwarded-for": "6.6.6.6" }))).toBe("unknown");
  });

  it("production: warns once per process when no trusted header is present", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { getClientIp } = await load();
    getClientIp(h({}));
    getClientIp(h({ "x-forwarded-for": "6.6.6.6" }));
    const warnings = vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("trusted client-IP"));
    expect(warnings).toHaveLength(1);
  });

  it("development: falls back to the first x-forwarded-for hop", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { getClientIp } = await load();
    expect(getClientIp(h({ "x-forwarded-for": "6.6.6.6, 7.7.7.7" }))).toBe("6.6.6.6");
    expect(getClientIp(h({ "x-real-ip": "2.2.2.2", "x-forwarded-for": "6.6.6.6" }))).toBe("2.2.2.2");
    expect(getClientIp(h({}))).toBe("unknown");
  });
});
