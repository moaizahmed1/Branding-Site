import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { describeError } from "@/lib/safe-error";
import AdminError from "./error";

describe("admin error boundary", () => {
  it("renders the friendly storage message and a retry button", () => {
    const html = renderToStaticMarkup(<AdminError error={Object.assign(new Error("boom"), { digest: "abc123" })} reset={() => {}} />);
    expect(html).toContain("Storage isn&#x27;t configured or is unavailable");
    expect(html).toContain("Try again");
    expect(html).toContain("abc123");
  });

  it("never renders the error message (it may contain PII)", () => {
    const html = renderToStaticMarkup(<AdminError error={new Error("duplicate key for ada@example.com")} reset={() => {}} />);
    expect(html).not.toContain("ada@example.com");
  });
});

describe("describeError", () => {
  it("logs the error name and digest only", () => {
    const e = Object.assign(new TypeError("secret ada@example.com"), { digest: "d1" });
    expect(describeError(e)).toBe("TypeError digest=d1");
    expect(describeError(e)).not.toContain("ada@example.com");
  });
  it("copes with odd values", () => {
    expect(describeError(null)).toBe("Error");
    expect(describeError("a string with pii")).toBe("Error");
    expect(describeError({ name: 42 })).toBe("Error");
  });
});
