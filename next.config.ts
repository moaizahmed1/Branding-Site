import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/**
 * Content Security Policy, report-only for now: violations are logged in the
 * browser console but nothing is blocked. Flip the header name to
 * `Content-Security-Policy` once a production pass shows no violations.
 *
 * No nonces: they would force every page to render dynamically. Instead:
 * - script-src 'unsafe-inline': Next.js emits inline bootstrap/hydration scripts.
 *   (Dev also needs 'unsafe-eval' for React's debugging tools; production does not.)
 * - style-src 'unsafe-inline': inline style attributes (background images, positions).
 * - img-src data: blob: for inlined and generated images; fonts are self-hosted.
 * - frame-ancestors 'none', object-src 'none', base-uri/form-action 'self' close
 *   clickjacking, plugin, <base> and form-hijack vectors.
 * Hosted Stripe Checkout is a redirect, so no Stripe origins are needed.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy-Report-Only", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "X-Frame-Options", value: "DENY" },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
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
