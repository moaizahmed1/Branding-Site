import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";

const TEST_DB = process.env.TEST_DATABASE_URL;
const pool = TEST_DB ? new pg.Pool({ connectionString: TEST_DB }) : undefined;

// Stand-in for the Neon HTTP driver that talks to a plain Postgres (tests only),
// so the real SQL in submissions.ts runs against a real database.
vi.mock("@neondatabase/serverless", () => ({
  neon: () => async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.reduce((acc, s, i) => acc + (i ? `$${i}` : "") + s, "");
    return (await pool!.query(text, values)).rows;
  },
}));

const load = () => import("./submissions");
const sample = { name: "Ada", email: "ada@example.com", position: "", level: "", interest: "General enquiry", message: "hi" };

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("backend selection", () => {
  it("throws in production when DATABASE_URL is missing (no file fallback)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "");
    const m = await load();
    await expect(m.add(sample)).rejects.toThrow(/DATABASE_URL is required/);
    await expect(m.list()).rejects.toThrow(/DATABASE_URL is required/);
  });
});

describe("id validation", () => {
  it("returns undefined/false for non-UUID ids without touching storage", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", ""); // would throw if a backend were reached
    const m = await load();
    for (const id of ["", "abc", "1; DROP TABLE submissions", "123e4567-e89b-12d3-a456-42661417400Z"]) {
      expect(await m.get(id)).toBeUndefined();
      expect(await m.update(id, { status: "resolved" })).toBeUndefined();
      expect(await m.remove(id)).toBe(false);
    }
  });
  it("isUuid accepts real UUIDs", async () => {
    const m = await load();
    expect(m.isUuid("123e4567-e89b-12d3-a456-426614174000")).toBe(true);
    expect(m.isUuid(undefined)).toBe(false);
  });
});

describe.skipIf(!TEST_DB)("Postgres (needs TEST_DATABASE_URL with migrations applied)", () => {
  beforeAll(() => {
    process.env.DATABASE_URL = TEST_DB;
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("adds, gets, updates, lists and removes", async () => {
    vi.stubEnv("DATABASE_URL", TEST_DB!);
    const m = await load();
    const row = await m.add(sample);
    expect(row.status).toBe("new");
    expect((await m.get(row.id))?.name).toBe("Ada");

    const up = await m.update(row.id, { status: "in_progress", notes: "called" });
    expect(up).toMatchObject({ status: "in_progress", notes: "called" });
    // A partial patch leaves the other field alone.
    expect(await m.update(row.id, { notes: "x" })).toMatchObject({ status: "in_progress", notes: "x" });

    expect((await m.list()).some((s) => s.id === row.id)).toBe(true);
    expect(await m.remove(row.id)).toBe(true);
    expect(await m.remove(row.id)).toBe(false);
    expect(await m.get(row.id)).toBeUndefined();
  });

  it("the database rejects an invalid status", async () => {
    await expect(
      pool!.query(
        "INSERT INTO submissions (id,name,email,status) VALUES (gen_random_uuid(),'x','t@example.com','bogus')",
      ),
    ).rejects.toThrow(/submissions_status_check/);
  });
});
