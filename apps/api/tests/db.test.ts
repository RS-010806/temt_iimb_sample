import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dbOptionsFromEnv, openDb, postgresConnection } from "../src/db.js";

describe("database configuration", () => {
  it("encrypts managed Postgres connections without failing on a private CA", () => {
    const supabase = postgresConnection("postgresql://postgres.abc:p%40ss@aws-0-ap-south-1.pooler.supabase.com:5432/postgres");
    expect(supabase.ssl).toEqual({ rejectUnauthorized: false });
    expect(supabase.connectionString).toContain("p%40ss@");
    expect(postgresConnection("postgres://u:p@db.example.com/app?sslmode=require")).toEqual({ connectionString: "postgres://u:p@db.example.com/app", ssl: { rejectUnauthorized: false } });
  });

  it("reads a Neon connection string, with channel binding as a driver option", () => {
    const neon = postgresConnection("postgresql://temt_owner:secret@ep-quiet-sun-a1b2c3-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require");
    expect(neon).toEqual({ connectionString: "postgresql://temt_owner:secret@ep-quiet-sun-a1b2c3-pooler.ap-southeast-1.aws.neon.tech/neondb", ssl: { rejectUnauthorized: false }, enableChannelBinding: true });
  });

  it("verifies certificates when asked, and skips TLS locally or when disabled", () => {
    expect(postgresConnection("postgres://u:p@db.example.com/app?sslmode=verify-full").ssl).toEqual({ rejectUnauthorized: true });
    expect(postgresConnection("postgres://u:p@db.example.com/app", "PEM").ssl).toEqual({ ca: "PEM", rejectUnauthorized: true });
    expect(postgresConnection("postgres://u:p@localhost:5432/app").ssl).toBe(false);
    expect(postgresConnection("postgres://u:p@db.example.com/app?sslmode=disable").ssl).toBe(false);
  });

  it("reads storage from the environment", () => {
    expect(dbOptionsFromEnv({ DATABASE_URL: " postgres://x " })).toEqual({ url: "postgres://x", ca: undefined });
    expect(dbOptionsFromEnv({ TEMT_DATA_DIR: "/data" })).toEqual({ dataDir: "/data" });
    expect(dbOptionsFromEnv({})).toEqual({ dataDir: undefined });
  });

  it("adds the organisation columns to a database created before them, keeping its accounts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "temt-db-"));
    try {
      const { DatabaseSync } = await import("node:sqlite");
      const old = new DatabaseSync(join(dir, "accounts.sqlite"));
      old.exec(`CREATE TABLE temt_users (id TEXT PRIMARY KEY, email TEXT NOT NULL, email_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        organisation TEXT NOT NULL DEFAULT '', job_title TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO temt_users VALUES ('u1', 'a@b.c', 'a@b.c', 'A', 'Org', '', 'hash', '2026-01-01', '2026-01-01');`);
      old.close();
      const db = await openDb({ dataDir: dir });
      expect(await db.query("SELECT id, organisation, industry, city FROM temt_users")).toEqual([{ id: "u1", organisation: "Org", industry: "", city: "" }]);
      await db.close();
      // Running the migrations again changes nothing.
      const again = await openDb({ dataDir: dir });
      expect((await again.query("SELECT COUNT(*) AS n FROM temt_users"))[0]).toEqual({ n: 1 });
      await again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
