/** Log-safe description of an error: its name and Next's digest only, never the message (it can carry PII). */
export function describeError(error: unknown): string {
  const e = error as { name?: unknown; digest?: unknown } | null;
  const name = typeof e?.name === "string" ? e.name.slice(0, 60) : "Error";
  const digest = typeof e?.digest === "string" ? ` digest=${e.digest.slice(0, 40)}` : "";
  return `${name}${digest}`;
}
