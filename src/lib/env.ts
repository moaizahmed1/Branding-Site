/** Read a required environment variable or fail with a message that names it (never its value). */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

/**
 * Public site origin for redirect URLs and links: NEXT_PUBLIC_SITE_URL, else https://$VERCEL_URL (Vercel sets it
 * per deployment). No trailing slash. Throws if neither is set.
 */
export function siteUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL;
  const vercel = process.env.VERCEL_URL;
  const url = explicit || (vercel ? `https://${vercel}` : "");
  if (!url) throw new Error("Missing required environment variable: NEXT_PUBLIC_SITE_URL (or VERCEL_URL)");
  return url.replace(/\/+$/, "");
}
