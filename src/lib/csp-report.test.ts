import { describe, expect, it } from "vitest";
import { readCapped, summariseCspReports } from "./csp-report";

describe("summariseCspReports", () => {
  it("keeps the directive and blocked host/path only (no query string or fragment)", () => {
    const out = summariseCspReports({
      "csp-report": {
        "effective-directive": "script-src-elem",
        "blocked-uri": "https://cdn.example.com/lib.js?email=a@b.com&token=1#frag",
        "document-uri": "https://site.example/?secret=1",
      },
    });
    expect(out).toEqual([{ directive: "script-src-elem", blocked: "cdn.example.com/lib.js" }]);
    expect(JSON.stringify(out)).not.toMatch(/email|token|secret|frag/);
  });

  it("understands the Reporting API format", () => {
    const out = summariseCspReports([
      { type: "csp-violation", body: { effectiveDirective: "img-src", blockedURL: "https://i.example.com/p.png?x=1" } },
      { type: "network-error", body: {} },
    ]);
    expect(out).toEqual([{ directive: "img-src", blocked: "i.example.com/p.png" }]);
  });

  it("passes keywords through and handles data: URLs without a host", () => {
    const out = summariseCspReports([
      { "csp-report": { "violated-directive": "script-src", "blocked-uri": "inline" } },
      { "csp-report": { "violated-directive": "img-src", "blocked-uri": "data:image/png;base64,AAAA" } },
    ]);
    expect(out).toEqual([
      { directive: "script-src", blocked: "inline" },
      { directive: "img-src", blocked: "data:" },
    ]);
  });

  it("ignores junk, strips control characters and caps what it logs", () => {
    expect(summariseCspReports(null)).toEqual([]);
    expect(summariseCspReports("text")).toEqual([]);
    const out = summariseCspReports({ "csp-report": { "effective-directive": "a\r\nb".repeat(100), "blocked-uri": "x" } });
    expect(out[0].directive.length).toBeLessThanOrEqual(100);
    expect(out[0].directive).not.toMatch(/[\r\n]/);
    expect(summariseCspReports(Array.from({ length: 50 }, () => ({ "csp-report": {} })))).toHaveLength(5);
  });
});

describe("readCapped", () => {
  const req = (body: string, headers: Record<string, string> = {}) =>
    new Request("http://x", { method: "POST", body, headers });

  it("returns the body when it fits and null when it does not", async () => {
    expect(await readCapped(req("hello"), 10)).toBe("hello");
    expect(await readCapped(req("x".repeat(11)), 10)).toBeNull();
  });
  it("rejects early on a declared content-length that is too large", async () => {
    expect(await readCapped(req("x", { "content-length": "999999" }), 10)).toBeNull();
  });
});
