/** Read a required environment variable or fail with a message that names it (never its value). */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

/**
 * Public site origin for redirect URLs and links, no trailing slash.
 * Vercel production: NEXT_PUBLIC_SITE_URL is required (falling back to the production domain, never the
 * per-deployment URL). Elsewhere: NEXT_PUBLIC_SITE_URL, else https://$VERCEL_URL (preview deployments).
 */
export function siteUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL;
  let url = explicit || "";
  if (!url) {
    if (process.env.VERCEL_ENV === "production") {
      const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL;
      if (!prod) {
        throw new Error("NEXT_PUBLIC_SITE_URL must be set in production (the public site URL, e.g. https://www.example.com)");
      }
      url = `https://${prod}`;
    } else if (process.env.VERCEL_URL) {
      url = `https://${process.env.VERCEL_URL}`;
    }
  }
  if (!url) throw new Error("Missing required environment variable: NEXT_PUBLIC_SITE_URL (or VERCEL_URL)");
  return url.replace(/\/+$/, "");
}
