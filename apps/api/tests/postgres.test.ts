import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { openDb } from "../src/db.js";

/**
 * Runs the account storage against a real Postgres, as in production (Neon, Supabase or Render Postgres).
 * CI starts a Postgres service and sets TEST_DATABASE_URL; without it these tests are skipped.
 */
const url = process.env.TEST_DATABASE_URL;
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe.skipIf(!url)("Postgres storage", () => {
  it("creates the schema on a database from before the organisation columns, then keeps accounts and workspaces", async () => {
    // Start from the first release's users table, so the column migration runs. (The storage layer writes every
    // TEMT table name with its `temt.` schema, so table names here are written without it.)
    const setup = await openDb({ url });
    await setup.query("DROP SCHEMA IF EXISTS temt CASCADE");
    await setup.query("CREATE SCHEMA temt");
    await setup.query(`CREATE TABLE temt_users (id TEXT PRIMARY KEY, email TEXT NOT NULL, email_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      organisation TEXT NOT NULL DEFAULT '', job_title TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    await setup.close();

    const db = await openDb({ url });
    expect(db.mode).toBe("postgres");
    const columns = await db.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'temt' AND table_name = $1", ["temt_users"]);
    expect(columns.map((row) => row.column_name)).toEqual(expect.arrayContaining(["industry", "city"]));
    // Row-level security is on for every table, so a hosted Data API's public roles see nothing.
    const secured = await db.query<{ relname: string; relrowsecurity: boolean }>("SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace = 'temt'::regnamespace AND relkind = 'r'");
    expect(secured.length).toBe(6);
    expect(secured.every((row) => row.relrowsecurity)).toBe(true);
    await db.close();

    const app = createApp({ allowedOrigins: [], rateLimitMax: 10_000, db: { url } });
    const agent = request.agent(app);
    const client = { "X-TEMT-Client": "web" };
    const signup = await agent.post("/api/auth/signup").set(client).send({ name: "Asha Rao", email: `pg-${Date.now()}@example.com`, password: "correct horse battery", organisation: "Sample FMCG Ltd", industry: "Consumer goods (FMCG)", city: "Pune" });
    expect(signup.status).toBe(201);
    expect(signup.body.user).toMatchObject({ organisation: "Sample FMCG Ltd", industry: "Consumer goods (FMCG)", city: "Pune" });
    const workspace = { app: "TEMT", version: 1, settings: { organisation: { name: "Sample FMCG Ltd" } }, shipments: [{ id: "s1", ref: "LR-1", date: "2026-12-01", input: { legs: [{ mode: "road", tonnes: 10, distanceKm: 500, vehicleClass: "gvw-30-50", fuel: "diesel" }] } }] };
    const put = await agent.put("/api/workspace").set(client).set("X-TEMT-Base-Version", "0").send(workspace);
    expect(put.status).toBe(200);
    const summary = await agent.get("/api/workspace/summary").expect(200);
    expect(summary.body.summary.shipments).toBe(1);
    expect((await agent.get("/api/health").expect(200)).body.accounts).toEqual({ storage: "postgres", persistent: true });
  });
});
