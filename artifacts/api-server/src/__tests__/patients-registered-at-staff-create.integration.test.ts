import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Express } from "express";
import type TestAgent from "supertest/lib/agent";
import type { Test as SupertestTest } from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import { createApiKey } from "../services/public-api/api-keys";

// Task #913: covers the three staff-write paths (JSON, OPD, bulk) for
// the optional `registeredAt` override and the partner export bucket
// behaviour for `/v1/patients?dateField=registered_at`.

const TAG = `__pra__${process.pid}_${Date.now().toString(36)}`;
const ORG_ID = 1;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

interface BulkResultRow {
  index: number;
  ok: boolean;
  id?: number;
  mrn?: string;
  registeredAt?: string;
  error?: string;
}
interface BulkResponse {
  total: number;
  created: number;
  failed: number;
  results: BulkResultRow[];
}
interface PartnerListResponse {
  data: Array<{ id: number | string }>;
}

let app: Express;
let request: () => TestAgent<SupertestTest>;

let branchId = 0;
let userId = 0;
let sessionId = 0;
let staffToken = "";
let apiKeyId = 0;
let apiKey = "";

const seededPatientIds: number[] = [];

const LEGACY_REGISTRATION_ISO = "2025-06-15T10:00:00.000Z";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

function tokenFor(opts: {
  userId: number;
  username: string;
  role: string;
  branchId: number | null;
  sessionId: number;
  orgId?: number;
}) {
  return jwt.sign(
    {
      userId: opts.userId,
      username: opts.username,
      role: opts.role,
      branchId: opts.branchId,
      sessionId: opts.sessionId,
      orgId: opts.orgId ?? ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  // Bootstrap path equality with the existing patients date-range test —
  // older databases may pre-date `patients.registered_at`.
  await exec(sql`
    ALTER TABLE patients
      ADD COLUMN IF NOT EXISTS registered_at timestamptz
  `);

  const mod = await import("../app");
  app = mod.default as Express;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Branch code feeds the OPD route's UHID generator
  // (`HH/<year>/<code>/<seq>`) and the resulting `patients.uhid` is
  // varchar(30). Keep the code short so the UHID always fits.
  const branchCode = `pra${process.pid}`.slice(-8);
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${branchCode}, ${`${TAG} branch`}, 'branch', true)
    RETURNING id
  `);
  branchId = Number((b.rows[0] as { id: number }).id);

  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-u`}, 'x', ${`${TAG} user`}, 'reception', ${branchId}, true)
    RETURNING id
  `);
  userId = Number((u.rows[0] as { id: number }).id);

  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  sessionId = Number((s.rows[0] as { id: number }).id);

  staffToken = tokenFor({
    userId,
    username: `${TAG}-u`,
    role: "reception",
    branchId,
    sessionId,
  });

  // Partner API key pinned to this branch with patients:read scope.
  const created = await createApiKey({
    orgId: ORG_ID,
    branchId,
    name: `${TAG}-key`,
    scopes: ["patients:read"],
  });
  apiKey = created.fullKey;
  apiKeyId = created.id;
});

afterAll(async () => {
  if (seededPatientIds.length) {
    await exec(
      sql`DELETE FROM patients WHERE id = ANY(${sql.raw(`ARRAY[${seededPatientIds.join(",")}]::int[]`)})`,
    );
  }
  if (apiKeyId) await exec(sql`DELETE FROM public_api_keys WHERE id = ${apiKeyId}`);
  if (sessionId) await exec(sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`);
  if (userId) await exec(sql`DELETE FROM auth_users WHERE id = ${userId}`);
  if (branchId) await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
});

function trackPatientId(id: number) {
  seededPatientIds.push(id);
  return id;
}

async function createViaJsonApi(opts: {
  suffix: string;
  registeredAt?: string;
}): Promise<number> {
  const body: Record<string, unknown> = {
    firstName: "Backfill",
    lastName: `${TAG}-${opts.suffix}`,
    dateOfBirth: "1990-01-01",
    gender: "male",
    phone: `9${Math.floor(Math.random() * 1e9)
      .toString()
      .padStart(9, "0")}`,
  };
  if (opts.registeredAt) body.registeredAt = opts.registeredAt;

  const r = await request()
    .post("/api/patients")
    .set("Authorization", `Bearer ${staffToken}`)
    .send(body);
  expect(r.status, `JSON create failed: ${JSON.stringify(r.body)}`).toBe(201);
  return trackPatientId(Number(r.body.id));
}

async function createViaOpdApi(opts: {
  suffix: string;
  registered_at?: string;
}): Promise<number> {
  // patients.last_name is varchar(30) in the raw-SQL OPD path; cap it.
  const lastName = `opd-${opts.suffix}-${Math.random().toString(36).slice(2, 8)}`.slice(0, 30);
  const body: Record<string, unknown> = {
    first_name: "Backfill",
    last_name: lastName,
    date_of_birth: "1990-01-01",
    gender: "M",
    phone: `8${Math.floor(Math.random() * 1e9)
      .toString()
      .padStart(9, "0")}`,
    force_register: true,
  };
  if (opts.registered_at) body.registered_at = opts.registered_at;

  const r = await request()
    .post("/api/opd/patients/register")
    .set("Authorization", `Bearer ${staffToken}`)
    .send(body);
  expect(r.status, `OPD create failed: ${JSON.stringify(r.body)}`).toBe(201);
  const responseBody = r.body as { patient?: { id?: number }; id?: number };
  const id = Number(responseBody.patient?.id ?? responseBody.id);
  expect(id).toBeGreaterThan(0);
  return trackPatientId(id);
}

async function fetchRegisteredAt(id: number): Promise<string> {
  const r = await exec(
    sql`SELECT registered_at FROM patients WHERE id = ${id}`,
  );
  const ra = (r.rows[0] as { registered_at?: string | Date }).registered_at;
  expect(ra).toBeTruthy();
  return new Date(ra as string | Date).toISOString();
}

async function listPartnerPatients(query: Record<string, string>): Promise<number[]> {
  const r = await request()
    .get("/api/v1/patients")
    .query({ limit: 200, ...query })
    .set("X-Api-Key", apiKey);
  expect(r.status, `partner list failed: ${JSON.stringify(r.body)}`).toBe(200);
  const body = r.body as PartnerListResponse;
  return body.data.map((row) => Number(row.id));
}

describe("Task #913: staff-set custom registration date", () => {
  it("POST /api/patients persists explicit registeredAt", async () => {
    const id = await createViaJsonApi({
      suffix: "json-back",
      registeredAt: LEGACY_REGISTRATION_ISO,
    });
    const stored = await fetchRegisteredAt(id);
    expect(stored).toBe(LEGACY_REGISTRATION_ISO);
  });

  it("POST /api/patients without registeredAt falls back to NOW()", async () => {
    const before = Date.now();
    const id = await createViaJsonApi({ suffix: "json-fresh" });
    const after = Date.now();
    const stored = new Date(await fetchRegisteredAt(id)).getTime();
    expect(stored).toBeGreaterThanOrEqual(before - 1000);
    expect(stored).toBeLessThanOrEqual(after + 1000);
  });

  it("POST /api/patients rejects an invalid registeredAt", async () => {
    const r = await request()
      .post("/api/patients")
      .set("Authorization", `Bearer ${staffToken}`)
      .send({
        firstName: "Bad",
        lastName: `${TAG}-bad-json`,
        dateOfBirth: "1990-01-01",
        gender: "male",
        phone: "9999999999",
        registeredAt: "not-a-date",
      });
    // CreatePatientBody uses zod.coerce.date() which rejects "not-a-date"
    // before the route's own guard runs; either path produces a 400.
    expect(r.status).toBe(400);
  });

  it("POST /api/patients rejects a future registeredAt", async () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const r = await request()
      .post("/api/patients")
      .set("Authorization", `Bearer ${staffToken}`)
      .send({
        firstName: "Future",
        lastName: `${TAG}-future-json`,
        dateOfBirth: "1990-01-01",
        gender: "male",
        phone: "9999999991",
        registeredAt: future,
      });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/future/i);
  });

  it("POST /api/patients rejects a registeredAt before the floor", async () => {
    // Task #1065: a fat-fingered century (e.g. year 1850) is older than
    // the configurable floor (default 1900) and must be rejected so it
    // can't pollute partner exports.
    const r = await request()
      .post("/api/patients")
      .set("Authorization", `Bearer ${staffToken}`)
      .send({
        firstName: "TooOld",
        lastName: `${TAG}-old-json`,
        dateOfBirth: "1990-01-01",
        gender: "male",
        phone: "9999999992",
        registeredAt: "1850-01-01T00:00:00.000Z",
      });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/before 1900/i);
  });

  it("POST /api/opd/patients/register rejects a registered_at before the floor", async () => {
    const r = await request()
      .post("/api/opd/patients/register")
      .set("Authorization", `Bearer ${staffToken}`)
      .send({
        first_name: "TooOld",
        last_name: `${TAG}-old`,
        date_of_birth: "1990-01-01",
        gender: "M",
        phone: "8888888889",
        force_register: true,
        registered_at: "1850-01-01T00:00:00.000Z",
      });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/before 1900/i);
  });

  it("POST /api/opd/patients/register persists explicit registered_at", async () => {
    const id = await createViaOpdApi({
      suffix: "opd-back",
      registered_at: LEGACY_REGISTRATION_ISO,
    });
    const stored = await fetchRegisteredAt(id);
    expect(stored).toBe(LEGACY_REGISTRATION_ISO);
  });

  it("POST /api/opd/patients/register without registered_at uses NOW()", async () => {
    const before = Date.now();
    const id = await createViaOpdApi({ suffix: "opd-fresh" });
    const after = Date.now();
    const stored = new Date(await fetchRegisteredAt(id)).getTime();
    expect(stored).toBeGreaterThanOrEqual(before - 1000);
    expect(stored).toBeLessThanOrEqual(after + 1000);
  });

  it("POST /api/opd/patients/register rejects future registered_at", async () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const r = await request()
      .post("/api/opd/patients/register")
      .set("Authorization", `Bearer ${staffToken}`)
      .send({
        first_name: "Future",
        last_name: `${TAG}-future`,
        date_of_birth: "1990-01-01",
        gender: "M",
        phone: "8888888888",
        force_register: true,
        registered_at: future,
      });
    expect(r.status).toBe(400);
  });

  it("POST /api/patients/bulk-import accepts mixed rows with registeredAt", async () => {
    const r = await request()
      .post("/api/patients/bulk-import")
      .set("Authorization", `Bearer ${staffToken}`)
      .send({
        patients: [
          // camelCase override
          {
            firstName: "Bulk",
            lastName: `${TAG}-bulk-back`,
            dateOfBirth: "1990-01-01",
            gender: "male",
            phone: "7000000001",
            registeredAt: LEGACY_REGISTRATION_ISO,
          },
          // snake_case override (CSV / partner-export shape)
          {
            firstName: "Bulk",
            lastName: `${TAG}-bulk-snake`,
            dateOfBirth: "1990-01-01",
            gender: "male",
            phone: "7000000005",
            registered_at: LEGACY_REGISTRATION_ISO,
          },
          // no override — falls back to NOW()
          {
            firstName: "Bulk",
            lastName: `${TAG}-bulk-fresh`,
            dateOfBirth: "1990-01-01",
            gender: "male",
            phone: "7000000002",
          },
          // bad row — per-row error reporting
          {
            firstName: "Bulk",
            lastName: `${TAG}-bulk-bad`,
            dateOfBirth: "not-a-date",
            gender: "male",
            phone: "7000000003",
          },
          // future registeredAt — same rejection as JSON path
          {
            firstName: "Bulk",
            lastName: `${TAG}-bulk-future`,
            dateOfBirth: "1990-01-01",
            gender: "male",
            phone: "7000000004",
            registeredAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          },
        ],
      });

    const body = r.body as BulkResponse;
    expect(r.status).toBe(207);
    expect(body.total).toBe(5);
    expect(body.created).toBe(3);
    expect(body.failed).toBe(2);

    for (const row of body.results.filter((row) => row.ok)) {
      if (row.id != null) trackPatientId(Number(row.id));
    }

    const backRow = body.results[0];
    expect(backRow.ok).toBe(true);
    expect(new Date(backRow.registeredAt!).toISOString()).toBe(
      LEGACY_REGISTRATION_ISO,
    );

    const snakeRow = body.results[1];
    expect(snakeRow.ok).toBe(true);
    expect(new Date(snakeRow.registeredAt!).toISOString()).toBe(
      LEGACY_REGISTRATION_ISO,
    );

    const freshRow = body.results[2];
    expect(freshRow.ok).toBe(true);
    const freshAt = new Date(freshRow.registeredAt!).getTime();
    expect(Math.abs(freshAt - Date.now())).toBeLessThan(60_000);

    const badRow = body.results[3];
    expect(badRow.ok).toBe(false);
    expect(badRow.error).toBeTruthy();

    const futureRow = body.results[4];
    expect(futureRow.ok).toBe(false);
    expect(String(futureRow.error)).toMatch(/future/i);
  });

  it("partner export buckets backfilled vs fresh patients correctly", async () => {
    const mine = new Set(seededPatientIds);

    // Legacy window: backfilled rows (JSON + OPD + 2 bulk = 4) only.
    const legacyByRegistered = await listPartnerPatients({
      from: "2025-06-01",
      to: "2025-06-30",
      dateField: "registered_at",
    });
    const legacyMine = legacyByRegistered.filter((id) => mine.has(id));
    expect(legacyMine.length).toBe(4);

    // Same window via created_at: zero, since every row was created today.
    const legacyByCreated = await listPartnerPatients({
      from: "2025-06-01",
      to: "2025-06-30",
      dateField: "created_at",
    });
    expect(legacyByCreated.filter((id) => mine.has(id)).length).toBe(0);

    // Today / created_at: every seeded row.
    const today = new Date().toISOString().slice(0, 10);
    const todayByCreated = await listPartnerPatients({
      from: today,
      to: today,
      dateField: "created_at",
    });
    const todayByCreatedMine = new Set(
      todayByCreated.filter((id) => mine.has(id)),
    );
    for (const id of seededPatientIds) {
      expect(todayByCreatedMine.has(id)).toBe(true);
    }

    // Today / registered_at: only the fresh rows; backfilled excluded.
    const todayByRegistered = await listPartnerPatients({
      from: today,
      to: today,
      dateField: "registered_at",
    });
    const todayByRegisteredMine = new Set(
      todayByRegistered.filter((id) => mine.has(id)),
    );
    expect(todayByRegisteredMine.size).toBe(seededPatientIds.length - 4);
  });
});
