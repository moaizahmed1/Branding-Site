import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const load = () => import("./notify");
const fetchMock = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("RESEND_API_KEY", "re_secret_key");
  vi.stubEnv("NOTIFY_EMAIL", "owner@example.com");
  vi.stubEnv("NOTIFY_FROM", "Blueprint XI <enquiries@example.com>");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const msg = { subject: "Hello", text: "body", replyTo: "player@example.com" };
const sentBody = () => JSON.parse(fetchMock.mock.calls[0][1].body);

describe("notify", () => {
  it("returns false without calling Resend when any env var is missing", async () => {
    for (const name of ["RESEND_API_KEY", "NOTIFY_EMAIL", "NOTIFY_FROM"]) {
      vi.resetModules();
      vi.stubEnv(name, "");
      const { notify } = await load();
      expect(await notify(msg)).toBe(false);
      vi.stubEnv(name, "x");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("warns once in production when env is missing, and stays quiet in development", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("NODE_ENV", "production");
    const prod = await load();
    await prod.notify(msg);
    await prod.notify(msg);
    expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1);

    vi.resetModules();
    vi.mocked(console.warn).mockClear();
    vi.stubEnv("NODE_ENV", "development");
    const dev = await load();
    await dev.notify(msg);
    expect(vi.mocked(console.warn)).not.toHaveBeenCalled();
  });

  it("sends plain text with reply_to and the API key in the Authorization header", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    const { notify } = await load();
    expect(await notify(msg)).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers.Authorization).toBe("Bearer re_secret_key");
    const body = sentBody();
    expect(body).toMatchObject({ to: ["owner@example.com"], subject: "Hello", text: "body", reply_to: "player@example.com" });
    expect(body.html).toBeUndefined();
  });

  it("strips CR/LF and control characters from subject, from, to and reply_to", async () => {
    vi.stubEnv("NOTIFY_FROM", "Site <a@example.com>\r\nBcc: evil@example.com");
    vi.stubEnv("NOTIFY_EMAIL", "owner@example.com\nBcc: evil@example.com");
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    const { notify } = await load();
    await notify({ subject: "Hi\r\nBcc: evil@example.com\u0000", text: "b", replyTo: "p@example.com\r\nBcc: evil@example.com" });
    const body = sentBody();
    for (const v of [body.subject, body.from, body.to[0], body.reply_to]) {
      expect(v).not.toMatch(/[\r\n\u0000]/);
    }
  });

  it("returns false on a non-OK response and logs the status code only", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 422, text: async () => "player@example.com is invalid" });
    const { notify } = await load();
    expect(await notify(msg)).toBe(false);
    const logged = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(logged).toContain("422");
    expect(logged).not.toContain("player@example.com");
    expect(logged).not.toContain("re_secret_key");
  });

  it("returns false and never rethrows when fetch throws, counting failures in the log line", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed: player@example.com"));
    const { notify } = await load();
    await expect(notify(msg)).resolves.toBe(false);
    await expect(notify(msg)).resolves.toBe(false);
    const lines = vi.mocked(console.error).mock.calls.map((c) => String(c[0]));
    expect(lines[0]).toContain("#1");
    expect(lines[1]).toContain("#2");
    expect(lines.join(" ")).not.toContain("player@example.com");
  });

  it("handles a timeout: passes an abort signal and returns false", async () => {
    fetchMock.mockImplementation((_url, init: { signal: AbortSignal }) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return Promise.reject(new DOMException("The operation timed out.", "TimeoutError"));
    });
    const { notify } = await load();
    await expect(notify(msg)).resolves.toBe(false);
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).toContain("timed out");
  });
});
