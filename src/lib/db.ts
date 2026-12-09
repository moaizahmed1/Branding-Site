import "server-only";
import { neon } from "@neondatabase/serverless";
import { requireEnv } from "@/lib/env";

let client: ReturnType<typeof neon> | undefined;

/** Postgres client for tables that have no local fallback (orders). Fails loudly without DATABASE_URL. */
export function db() {
  client ??= neon(requireEnv("DATABASE_URL"));
  return client;
}
