import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/**
 * Content Security Policy, in two parts:
 *
 * 1. ENFORCED `Content-Security-Policy`: only the directives that are safe to block today and
 *    that don't depend on which scripts or styles the pages use: no embedding in other sites
 *    (frame-ancestors), no plugins (object-src), no <base> injection and forms may only post
 *    to this site.
 * 2. REPORT-ONLY `Content-Security-Policy-Report-Only`: the full resource policy. Violations are
 *    sent to /api/csp-report and logged, but NOTHING is blocked. Once a production pass shows no
 *    violations, move these directives into the enforced header.
 *
 * No nonces: they would force every page to render dynamically. Instead, in the report-only policy:
 * - script-src 'unsafe-inline': Next.js emits inline bootstrap/hydration scripts.
 *   (Dev also needs 'unsafe-eval' for React's debugging tools; production does not.)
 * - style-src 'unsafe-inline': inline style attributes (background images, positions).
 * - img-src data: blob: for inlined and generated images; fonts are self-hosted.
 * Hosted Stripe Checkout is a redirect, so no Stripe origins are needed.
 */
const enforcedCsp = [
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const reportOnlyCsp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "report-uri /api/csp-report",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: enforcedCsp },
  { key: "Content-Security-Policy-Report-Only", value: reportOnlyCsp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "X-Frame-Options", value: "DENY" },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
    : []),
];

const nextConfig: NextConfig = {
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Never cache the admin area (it shows personal data).
      { source: "/admin/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
};

export default nextConfig;
