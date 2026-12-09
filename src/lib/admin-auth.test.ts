import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A minimal in-memory cookie jar standing in for next/headers.
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: ({ name }: { name: string }) => void jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

import { COOKIE, createSession, isAdmin, passwordMatches, requireAdmin, verifySession } from "./admin-auth";

beforeEach(() => {
  jar.clear();
  vi.useRealTimers();
  process.env.ADMIN_PASSWORD = "correct horse";
  process.env.ADMIN_SESSION_SECRET = "s".repeat(48);
  delete process.env.ADMIN_SESSION_VERSION;
});

describe("password", () => {
  it("rejects a wrong password", () => {
    expect(passwordMatches("wrong")).toBe(false);
    expect(passwordMatches("")).toBe(false);
  });
  it("accepts the right password", () => {
    expect(passwordMatches("correct horse")).toBe(true);
  });
  it("is locked when not configured", () => {
    delete process.env.ADMIN_SESSION_SECRET;
    expect(passwordMatches("correct horse")).toBe(false);
  });
});

describe("session cookie", () => {
  it("is valid right after login, and requireAdmin lets it through", async () => {
    await createSession();
    expect(await isAdmin()).toBe(true);
    await expect(requireAdmin()).resolves.toBeUndefined();
  });

  it("is rejected without a cookie", async () => {
    expect(await isAdmin()).toBe(false);
    await expect(requireAdmin()).rejects.toThrow("redirect:/admin/login");
  });

  it("expires after 8 hours", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
    await createSession();
    vi.setSystemTime(new Date("2030-01-01T07:59:00Z"));
    expect(await isAdmin()).toBe(true);
    vi.setSystemTime(new Date("2030-01-01T08:01:00Z"));
    expect(await isAdmin()).toBe(false);
  });

  it("rejects a tampered signature", async () => {
    await createSession();
    const [exp, ver, sig] = jar.get(COOKIE)!.split(".");
    const flipped = (sig[0] === "a" ? "b" : "a") + sig.slice(1);
    expect(verifySession(`${exp}.${ver}.${flipped}`)).toBe(false);
  });

  it("rejects a tampered expiry or version (signature no longer matches)", async () => {
    await createSession();
    const [exp, ver, sig] = jar.get(COOKIE)!.split(".");
    expect(verifySession(`${Number(exp) + 86_400_000}.${ver}.${sig}`)).toBe(false);
    expect(verifySession(`${exp}.2.${sig}`)).toBe(false);
  });

  it("rejects malformed values", () => {
    for (const v of ["", "abc", "1.2", "1.2.3.4", undefined]) expect(verifySession(v)).toBe(false);
  });

  it("is signed out everywhere when ADMIN_SESSION_VERSION changes", async () => {
    await createSession();
    expect(await isAdmin()).toBe(true);
    process.env.ADMIN_SESSION_VERSION = "2";
    expect(await isAdmin()).toBe(false);
    await createSession();
    expect(await isAdmin()).toBe(true);
  });

  it("is rejected when signed with a different secret", async () => {
    await createSession();
    process.env.ADMIN_SESSION_SECRET = "x".repeat(48);
    expect(await isAdmin()).toBe(false);
  });
});

// Fresh module per test so warn-once state starts clean.
const fresh = async () => {
  vi.resetModules();
  return import("./admin-auth");
};

describe("ADMIN_SESSION_VERSION validation", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("treats an empty ADMIN_SESSION_VERSION as unset (default \"1\"), even in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.ADMIN_SESSION_VERSION = "";
    const a = await fresh();
    expect(a.adminConfigured()).toBe(true);
    await a.createSession();
    expect(jar.get(COOKIE)!.split(".")[1]).toBe("1");
    expect(await a.isAdmin()).toBe(true);
    vi.unstubAllEnvs();
  });

  it("rejects '2.0' and other bad values in production: the admin area stays locked, naming the variable but not the value", async () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const bad of ["2.0", " ", "a b", "x".repeat(33), "v2!"]) {
      process.env.ADMIN_SESSION_VERSION = bad;
      const a = await fresh();
      expect(a.adminConfigured()).toBe(false);
      expect(a.passwordMatches("correct horse")).toBe(false);
      expect(await a.isAdmin()).toBe(false);
    }
    const logged = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(logged).toContain("ADMIN_SESSION_VERSION");
    expect(logged).not.toContain("2.0");
    vi.unstubAllEnvs();
  });

  it("in development an invalid version falls back to '1' with a warning, and sessions still work", async () => {
    vi.stubEnv("NODE_ENV", "development");
    process.env.ADMIN_SESSION_VERSION = "2.0";
    vi.mocked(console.error).mockClear();
    const a = await fresh();
    expect(a.adminConfigured()).toBe(true);
    await a.createSession();
    expect(jar.get(COOKIE)!.split(".")).toHaveLength(3);
    expect(jar.get(COOKIE)!.split(".")[1]).toBe("1");
    expect(await a.isAdmin()).toBe(true);
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).toContain("ADMIN_SESSION_VERSION");
    vi.unstubAllEnvs();
  });

  it("'v2' and '2' work end to end (createSession then isAdmin), and are bound to the session", async () => {
    for (const good of ["v2", "2", "a_b-C", "x".repeat(32)]) {
      process.env.ADMIN_SESSION_VERSION = good;
      const a = await fresh();
      expect(a.adminConfigured()).toBe(true);
      await a.createSession();
      expect(jar.get(COOKIE)!.split(".")[1]).toBe(good);
      expect(await a.isAdmin()).toBe(true);
    }
  });
});

describe("weak or placeholder secrets in production", () => {
  const strongSecret = "k".repeat(40);
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.ADMIN_PASSWORD = "a-long-enough-password";
    process.env.ADMIN_SESSION_SECRET = strongSecret;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("accepts a strong password and secret", async () => {
    expect((await fresh()).adminConfigured()).toBe(true);
  });

  it("rejects a secret shorter than 32 characters", async () => {
    process.env.ADMIN_SESSION_SECRET = "k".repeat(31);
    expect((await fresh()).adminConfigured()).toBe(false);
    process.env.ADMIN_SESSION_SECRET = "k".repeat(32);
    expect((await fresh()).adminConfigured()).toBe(true);
  });

  it("rejects a password shorter than 12 characters", async () => {
    process.env.ADMIN_PASSWORD = "elevenchars";
    expect((await fresh()).adminConfigured()).toBe(false);
    process.env.ADMIN_PASSWORD = "twelvechars!";
    expect((await fresh()).adminConfigured()).toBe(true);
  });

  it("rejects the .env.example placeholders, equal or as a prefix, for either variable", async () => {
    for (const bad of ["change-me", "change-me-to-a-long-random-string", "Change-Me-please-do-it-now-1234", "change-me" + "x".repeat(40)]) {
      process.env.ADMIN_SESSION_SECRET = bad.length >= 32 ? bad : bad + "x".repeat(32);
      process.env.ADMIN_PASSWORD = "a-long-enough-password";
      expect((await fresh()).adminConfigured()).toBe(false);
      process.env.ADMIN_SESSION_SECRET = strongSecret;
      process.env.ADMIN_PASSWORD = bad.length >= 12 ? bad : bad + "-padding-padding";
      expect((await fresh()).adminConfigured()).toBe(false);
    }
  });

  it("locks login completely and logs ONE warning that never contains the values", async () => {
    process.env.ADMIN_PASSWORD = "short";
    process.env.ADMIN_SESSION_SECRET = "change-me-to-a-long-random-string";
    vi.mocked(console.error).mockClear();
    const a = await fresh();
    for (let i = 0; i < 5; i++) expect(a.adminConfigured()).toBe(false);
    expect(a.passwordMatches("short")).toBe(false);
    const lines = vi.mocked(console.error).mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("ADMIN_PASSWORD");
    expect(lines[0]).toContain("ADMIN_SESSION_SECRET");
    expect(lines[0]).not.toContain("short");
    expect(lines[0]).not.toContain("change-me-to-a-long-random-string");
  });

  it("does not apply the length and placeholder rules outside production", async () => {
    vi.stubEnv("NODE_ENV", "development");
    process.env.ADMIN_PASSWORD = "change-me";
    process.env.ADMIN_SESSION_SECRET = "change-me-to-a-long-random-string";
    expect((await fresh()).adminConfigured()).toBe(true);
  });
});
