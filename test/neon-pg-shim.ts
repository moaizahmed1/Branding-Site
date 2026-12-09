import pg from "pg";

/**
 * Test-only stand-in for the Neon HTTP driver, backed by a plain Postgres (TEST_DATABASE_URL), so the real SQL runs
 * against a real database. Supports tagged queries and `sql.transaction(txn => [...])` (one BEGIN/COMMIT).
 */
export const pool = process.env.TEST_DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
  : undefined;

type Q = { text: string; values: unknown[] };
const build = (strings: TemplateStringsArray, values: unknown[]): Q => ({
  text: strings.reduce((acc, s, i) => acc + (i ? `$${i}` : "") + s, ""),
  values,
});

/** Make the next transaction fail when it reaches a statement whose text matches (then clears itself). */
export const faults: { failOnce?: RegExp } = {};

export const neonMock = {
  neon: () => {
    const sql = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = build(strings, values);
      return (await pool!.query(q.text, q.values)).rows;
    };
    sql.transaction = async (fn: (txn: (s: TemplateStringsArray, ...v: unknown[]) => Q) => Q[]) => {
      const queries = fn((s, ...v) => build(s, v));
      const client = await pool!.connect();
      try {
        await client.query("BEGIN");
        const out: unknown[] = [];
        for (const q of queries) {
          if (faults.failOnce?.test(q.text)) {
            faults.failOnce = undefined;
            throw new Error("injected failure");
          }
          out.push((await client.query(q.text, q.values)).rows);
        }
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    };
    return sql;
  },
};
