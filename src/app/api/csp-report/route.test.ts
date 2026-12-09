import { beforeEach, describe, expect, it, vi } from "vitest";

// If this route ever touched Upstash, these fakes would blow up the test.
const upstashCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock("@upstash/ratelimit", () => {
  class Ratelimit {
    static slidingWindow() {
      upstashCalls.n++;
      return {};
    }
    constructor() {
      upstashCalls.n++;
    }
    async limit() {
      upstashCalls.n++;
      return { success: true, reset: Date.now() };
    }
  }
  return { Ratelimit };
});
vi.mock("@upstash/redis", () => ({
  Redis: {
    fromEnv: () => {
      upstashCalls.n++;
      return {};
    },
  },
}));

const post = (body = "{}") =>
  new Request("http://x/api/csp-report", { method: "POST", body, headers: { "x-real-ip": "1.2.3.4" } });

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");
  upstashCalls.n = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("POST /api/csp-report", () => {
  it("uses the in-memory limiter only, even when Upstash is configured", async () => {
    const { POST } = await import("./route");
    for (let i = 0; i < 31; i++) await POST(post());
    expect(upstashCalls.n).toBe(0);
  });

  it("returns 204, then 429 once the per-IP limit is passed", async () => {
    const { POST } = await import("./route");
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await POST(post())).status);
    expect(statuses.slice(0, 30).every((s) => s === 204)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});
