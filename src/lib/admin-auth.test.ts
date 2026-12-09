import { beforeEach, describe, expect, it, vi } from "vitest";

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
