import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const up = vi.hoisted(() => ({ fail: false, used: new Map<string, number>() }));
const ctx = vi.hoisted(() => ({ ip: "1.1.1.1", jar: new Map<string, string>() }));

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
      if (n >= this.max) return { success: false, reset: Date.now() + 900_000 };
      up.used.set(k, n + 1);
      return { success: true, reset: Date.now() + 900_000 };
    }
    async getRemaining(k: string) {
      if (up.fail) throw new Error("store down");
      return { remaining: this.max - (up.used.get(k) ?? 0), reset: Date.now() + 900_000, limit: this.max };
    }
    async resetUsedTokens(k: string) {
      if (up.fail) throw new Error("store down");
      up.used.delete(k);
    }
  }
  return { Ratelimit };
});
vi.mock("@upstash/redis", () => ({ Redis: { fromEnv: () => ({}) } }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": ctx.ip }),
  cookies: async () => ({
    get: (k: string) => (ctx.jar.has(k) ? { value: ctx.jar.get(k)! } : undefined),
    set: (k: string, v: string) => void ctx.jar.set(k, v),
    delete: ({ name }: { name: string }) => void ctx.jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/submissions", () => ({ remove: async () => true, update: async () => undefined, STATUSES: [] }));

const PASSWORD = "correct horse battery";

/** One login attempt from `ip`; resolves to where the action redirected. */
async function attempt(login: (f: FormData) => Promise<void>, ip: string, password: string) {
  ctx.ip = ip;
  const fd = new FormData();
  fd.set("password", password);
  try {
    await login(fd);
  } catch (e) {
    return (e as Error).message.replace("redirect:", "");
  }
  throw new Error("login did not redirect");
}
const WRONG = "/admin/login?error=1";
const RATE = /^\/admin\/login\?error=rate/;

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
  ctx.jar.clear();
  up.fail = false;
  up.used.clear();
  vi.stubEnv("ADMIN_PASSWORD", PASSWORD);
  vi.stubEnv("ADMIN_SESSION_SECRET", "s".repeat(48));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const backends = [
  { name: "memory backend", setup: () => {} },
  {
    name: "Upstash backend",
    setup: () => {
      vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
      vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");
    },
  },
];

describe.each(backends)("login throttling ($name)", ({ name, setup }) => {
  // The fake Upstash has no clock, so window expiry is only exercised on the memory backend.
  const timed = it.skipIf(name !== "memory backend");
  const load = async () => {
    setup();
    return (await import("./actions")).login;
  };

  it("5 failed attempts from one IP are allowed, then that IP is blocked, even with the right password", async () => {
    const login = await load();
    for (let i = 0; i < 5; i++) expect(await attempt(login, "9.9.9.9", "wrong")).toBe(WRONG);
    expect(await attempt(login, "9.9.9.9", "wrong")).toMatch(RATE);
    expect(await attempt(login, "9.9.9.9", PASSWORD)).toMatch(RATE);
  });

  it("one IP flooding does not block a different IP", async () => {
    const login = await load();
    for (let i = 0; i < 200; i++) await attempt(login, "9.9.9.9", "wrong");
    expect(await attempt(login, "8.8.8.8", "wrong")).toBe(WRONG); // not rate-limited
    expect(await attempt(login, "7.7.7.7", PASSWORD)).toBe("/admin");
  });

  it("a flood from one IP uses up at most that IP's own failures of the global budget", async () => {
    const login = await load();
    for (let i = 0; i < 200; i++) await attempt(login, "9.9.9.9", "wrong"); // only 5 reach the password check
    // 9.9.9.9 spent 5 of the 60 global failures; 10 other IPs spend 50 more (55 total): still room for others.
    for (let n = 0; n < 10; n++) {
      for (let i = 0; i < 5; i++) expect(await attempt(login, `10.0.0.${n}`, "wrong")).toBe(WRONG);
    }
    expect(await attempt(login, "10.0.1.1", PASSWORD)).toBe("/admin");
  });

  it("a successful login does not consume the budget", async () => {
    const login = await load();
    for (let i = 0; i < 20; i++) expect(await attempt(login, "6.6.6.6", PASSWORD)).toBe("/admin");
    for (let i = 0; i < 5; i++) expect(await attempt(login, "6.6.6.6", "wrong")).toBe(WRONG);
    expect(await attempt(login, "6.6.6.6", "wrong")).toMatch(RATE);
  });

  it("a success clears the failures counted against that IP", async () => {
    const login = await load();
    for (let i = 0; i < 4; i++) await attempt(login, "5.5.5.5", "wrong");
    expect(await attempt(login, "5.5.5.5", PASSWORD)).toBe("/admin");
    for (let i = 0; i < 5; i++) expect(await attempt(login, "5.5.5.5", "wrong")).toBe(WRONG);
    expect(await attempt(login, "5.5.5.5", "wrong")).toMatch(RATE);
  });

  timed("hammering during a lockout does not extend it", async () => {
    const login = await load();
    for (let i = 0; i < 5; i++) await attempt(login, "4.4.4.4", "wrong");
    for (let m = 1; m < 15; m++) {
      vi.setSystemTime(new Date(`2030-01-01T00:${String(m).padStart(2, "0")}:00Z`));
      for (let i = 0; i < 10; i++) expect(await attempt(login, "4.4.4.4", PASSWORD)).toMatch(RATE);
    }
    vi.setSystemTime(new Date("2030-01-01T00:15:30Z"));
    expect(await attempt(login, "4.4.4.4", PASSWORD)).toBe("/admin");
  });

  timed("the global ceiling (60 failures per 15 min) blocks everyone, including the right password", async () => {
    const login = await load();
    for (let n = 0; n < 12; n++) {
      for (let i = 0; i < 5; i++) await attempt(login, `20.0.0.${n}`, "wrong");
    }
    expect(await attempt(login, "20.0.1.1", PASSWORD)).toMatch(RATE);
    vi.setSystemTime(new Date("2030-01-01T00:16:00Z"));
    expect(await attempt(login, "20.0.1.1", PASSWORD)).toBe("/admin");
  });
});

describe("Upstash accounting", () => {
  const load = async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");
    return (await import("./actions")).login;
  };

  it("counts failures per IP and globally, nothing for blocked requests, and clears the IP on success", async () => {
    const login = await load();
    for (let i = 0; i < 50; i++) await attempt(login, "9.9.9.9", "wrong");
    expect(up.used.get("login:ip:9.9.9.9")).toBe(5);
    expect(up.used.get("login:global")).toBe(5); // 45 blocked requests never reached the global budget

    expect(await attempt(login, "3.3.3.3", PASSWORD)).toBe("/admin");
    expect(up.used.has("login:ip:3.3.3.3")).toBe(false); // reset on success
    expect(up.used.get("login:global")).toBe(5); // success did not touch it
  });

  it("fails closed when the limiter store errors", async () => {
    const login = await load();
    up.fail = true;
    expect(await attempt(login, "2.2.2.2", PASSWORD)).toMatch(RATE);
    expect(ctx.jar.size).toBe(0); // no session was created
  });
});
