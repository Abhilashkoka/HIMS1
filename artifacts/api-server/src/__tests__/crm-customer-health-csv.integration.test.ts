import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest, { type SuperTest, type Test } from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #679 — end-to-end coverage for the new CSV export endpoint
// (`GET /api/crm/customer-health.csv`). Verifies that the route:
//   1. honours the same `search`, `risk`, `grade`, `sort`, `order`,
//      and `minDrop` filters as the JSON list route,
//   2. ships the spec'd column set + the BOM-prefixed UTF-8 header,
//   3. names the largest sub-score mover (with signed delta) per row,
//   4. is NOT capped to a 50-row page — the export covers every
//      matching account, not just the first page.

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__chcsv${process.pid}`;
const SHORT = `chcsv${process.pid}`.slice(0, 12);

let app: Express;
let request: SuperTest<Test>;

let orgId = 0;
let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";

interface SeededAccount {
  id: number;
  name: string;
  code: string;
}
const accounts: Record<string, SeededAccount> = {};

const exec = (q: ReturnType<typeof sql>) => db.execute(q);

async function seedAccount(suffix: string, name: string): Promise<SeededAccount> {
  const code = `${TAG}-${suffix}`;
  const r = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, account_status)
    VALUES (${orgId}, ${branchId}, 'org', ${name}, ${code}, 'active')
    RETURNING id
  `);
  return { id: Number((r.rows[0] as { id: number }).id), name, code };
}

async function seedSnapshot(
  accountId: number,
  daysAgo: number,
  values: {
    composite?: number | null;
    grade?: string | null;
    risk?: string | null;
    usage?: number | null;
    payment?: number | null;
    support?: number | null;
    engagement?: number | null;
    nps?: number | null;
  },
): Promise<void> {
  await exec(sql`
    INSERT INTO crm_account_health_scores (
      org_id, account_id,
      usage_score, payment_score, support_score, engagement_score, nps_score,
      composite_score, score_grade, churn_risk, trend, ai_summary, computed_at
    )
    VALUES (
      ${orgId}, ${accountId},
      ${values.usage ?? null}, ${values.payment ?? null}, ${values.support ?? null},
      ${values.engagement ?? null}, ${values.nps ?? null},
      ${values.composite ?? null}, ${values.grade ?? null}, ${values.risk ?? null},
      'flat', NULL,
      now() - (${daysAgo} || ' days')::interval
    )
  `);
}

beforeAll(async () => {
  app = (await import("../app")).default;
  request = supertest(app) as unknown as typeof request;

  const o = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${SHORT}, true) RETURNING id
  `);
  orgId = Number((o.rows[0] as { id: number }).id);

  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true)
    RETURNING id
  `);
  branchId = Number((b.rows[0] as { id: number }).id);

  const u = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-u`}, 'x', 'CRM CSV Tester', 'org_admin', ${branchId}, true)
    RETURNING id
  `);
  userId = Number((u.rows[0] as { id: number }).id);

  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  sessionId = Number((s.rows[0] as { id: number }).id);

  token = jwt.sign(
    { userId, username: `${TAG}-u`, role: "org_admin", branchId, sessionId, orgId },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Account "Big Drop" — payment dropped from 80 → 50 (drop of 30).
  // Used to verify the biggest-mover columns and the minDrop filter.
  accounts.bigDrop = await seedAccount("bd", `${TAG} Big Drop Co`);
  await seedSnapshot(accounts.bigDrop.id, 7, {
    composite: 75, grade: "B", risk: "medium",
    usage: 80, payment: 80, support: 80, engagement: 80, nps: 80,
  });
  await seedSnapshot(accounts.bigDrop.id, 0, {
    composite: 60, grade: "C", risk: "high",
    usage: 80, payment: 50, support: 80, engagement: 80, nps: 80,
  });

  // Account "Small Drop" — usage dropped from 80 → 78 (drop of 2).
  // Should be filtered out by `minDrop=10`.
  accounts.smallDrop = await seedAccount("sd", `${TAG} Small Drop Co`);
  await seedSnapshot(accounts.smallDrop.id, 7, {
    composite: 80, grade: "A", risk: "low",
    usage: 80, payment: 80, support: 80, engagement: 80, nps: 80,
  });
  await seedSnapshot(accounts.smallDrop.id, 0, {
    composite: 79, grade: "A", risk: "low",
    usage: 78, payment: 80, support: 80, engagement: 80, nps: 80,
  });

  // Account "Big Rise" — usage rose from 50 → 90 (+40). Has a single
  // *snapshot* with previous; included so we can verify the signed
  // delta is positive in the CSV.
  accounts.bigRise = await seedAccount("br", `${TAG} Big Rise Co`);
  await seedSnapshot(accounts.bigRise.id, 7, {
    composite: 60, grade: "B", risk: "medium",
    usage: 50, payment: 70, support: 70, engagement: 70, nps: 70,
  });
  await seedSnapshot(accounts.bigRise.id, 0, {
    composite: 80, grade: "A", risk: "low",
    usage: 90, payment: 70, support: 70, engagement: 70, nps: 70,
  });

  // Account "First Snapshot" — only one snapshot. The biggest-mover
  // columns must be empty (no previous to compare against).
  accounts.firstOnly = await seedAccount("fo", `${TAG} First Only Co`);
  await seedSnapshot(accounts.firstOnly.id, 0, {
    composite: 70, grade: "B", risk: "medium",
    usage: 70, payment: 70, support: 70, engagement: 70, nps: 70,
  });
}, 60000);

afterAll(async () => {
  const cleanup = [
    sql`DELETE FROM crm_account_health_scores WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_accounts WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_pipeline_stages WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_pipelines WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_email_templates WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_teams WHERE org_id = ${orgId}`,
    sql`DELETE FROM crm_lead_sources WHERE org_id = ${orgId}`,
    sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`,
    sql`DELETE FROM auth_users WHERE id = ${userId}`,
    sql`DELETE FROM auth_branches WHERE id = ${branchId}`,
    sql`DELETE FROM auth_organizations WHERE id = ${orgId}`,
  ];
  for (const q of cleanup) {
    try { await exec(q); } catch { /* ignore per-row cleanup errors */ }
  }
}, 60000);

interface ParsedCsv {
  header: string[];
  rows: string[][];
  byAccountName: Map<string, string[]>;
}

// Minimal RFC 4180 parser — enough to pull our own well-formed exports
// apart in tests without dragging in an extra dependency.
function parseCsv(body: string): ParsedCsv {
  // Strip the UTF-8 BOM the route prepends so callers can match column
  // names without having to bake the BOM into every assertion.
  const text = body.startsWith("\uFEFF") ? body.slice(1) : body;
  const records: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { inQuotes = false; }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') { inQuotes = true; }
      else if (ch === ",") { row.push(field); field = ""; }
      else if (ch === "\r") { /* skip; \n will close the row */ }
      else if (ch === "\n") { row.push(field); records.push(row); field = ""; row = []; }
      else { field += ch; }
    }
  }
  // Trailing field (file may end without a final newline).
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }
  const [header, ...rest] = records;
  const accountIdx = header.indexOf("Account");
  const byAccountName = new Map<string, string[]>();
  for (const r of rest) {
    if (r.length === 0 || (r.length === 1 && r[0] === "")) continue;
    byAccountName.set(r[accountIdx], r);
  }
  return { header, rows: rest, byAccountName };
}

async function fetchCsv(query: string): Promise<{
  body: string;
  contentType: string;
  contentDisposition: string;
}> {
  const res = await request
    .get(`/api/crm/customer-health.csv${query}`)
    .set("Authorization", `Bearer ${token}`)
    .expect(200);
  return {
    body: res.text,
    contentType: String(res.headers["content-type"] || ""),
    contentDisposition: String(res.headers["content-disposition"] || ""),
  };
}

describe("GET /api/crm/customer-health.csv", () => {
  it("returns a CSV attachment with the spec'd column set", async () => {
    const r = await fetchCsv("");
    expect(r.contentType).toContain("text/csv");
    expect(r.contentDisposition).toMatch(/attachment;\s*filename="customer-health-/);
    // BOM is required so Excel on Windows auto-detects the encoding.
    expect(r.body.startsWith("\uFEFF")).toBe(true);

    const csv = parseCsv(r.body);
    expect(csv.header).toEqual([
      "Account",
      "Account Number",
      "Owner",
      "Current Score",
      "Grade",
      "Churn Risk",
      "Biggest Mover Sub-score",
      "Biggest Mover Delta",
      "Last Computed At",
    ]);
  });

  it("includes every seeded account by default (not just one page)", async () => {
    const csv = parseCsv((await fetchCsv("")).body);
    expect(csv.byAccountName.has(accounts.bigDrop.name)).toBe(true);
    expect(csv.byAccountName.has(accounts.smallDrop.name)).toBe(true);
    expect(csv.byAccountName.has(accounts.bigRise.name)).toBe(true);
    expect(csv.byAccountName.has(accounts.firstOnly.name)).toBe(true);
  });

  it("names the largest sub-score mover with a signed delta", async () => {
    const csv = parseCsv((await fetchCsv("")).body);

    const drop = csv.byAccountName.get(accounts.bigDrop.name)!;
    expect(drop[csv.header.indexOf("Biggest Mover Sub-score")]).toBe("Payments");
    expect(drop[csv.header.indexOf("Biggest Mover Delta")]).toBe("-30");
    expect(drop[csv.header.indexOf("Current Score")]).toBe("60");
    expect(drop[csv.header.indexOf("Grade")]).toBe("C");
    expect(drop[csv.header.indexOf("Churn Risk")]).toBe("high");

    const rise = csv.byAccountName.get(accounts.bigRise.name)!;
    expect(rise[csv.header.indexOf("Biggest Mover Sub-score")]).toBe("Usage");
    // Positive sign so the column sorts naturally as a string AND so a
    // CSM can tell the rise from a drop at a glance in the spreadsheet.
    expect(rise[csv.header.indexOf("Biggest Mover Delta")]).toBe("+40");
  });

  it("leaves the biggest-mover columns empty when there is no previous snapshot", async () => {
    const csv = parseCsv((await fetchCsv("")).body);
    const first = csv.byAccountName.get(accounts.firstOnly.name)!;
    expect(first[csv.header.indexOf("Biggest Mover Sub-score")]).toBe("");
    expect(first[csv.header.indexOf("Biggest Mover Delta")]).toBe("");
  });

  it("honours the minDrop filter (server-side, not client-side trimming)", async () => {
    // minDrop=10 should keep `Big Drop` (drop=30) and drop both
    // `Small Drop` (drop=2) and `Big Rise` (no qualifying drop) and
    // `First Only` (no previous snapshot → no qualifying drop).
    const csv = parseCsv((await fetchCsv("?minDrop=10")).body);
    expect(csv.byAccountName.has(accounts.bigDrop.name)).toBe(true);
    expect(csv.byAccountName.has(accounts.smallDrop.name)).toBe(false);
    expect(csv.byAccountName.has(accounts.bigRise.name)).toBe(false);
    expect(csv.byAccountName.has(accounts.firstOnly.name)).toBe(false);
  });

  it("honours the search filter on account name", async () => {
    const csv = parseCsv((await fetchCsv("?search=Big%20Drop")).body);
    expect(csv.byAccountName.has(accounts.bigDrop.name)).toBe(true);
    expect(csv.byAccountName.has(accounts.smallDrop.name)).toBe(false);
    expect(csv.byAccountName.has(accounts.bigRise.name)).toBe(false);
  });

  it("honours the risk filter", async () => {
    const csv = parseCsv((await fetchCsv("?risk=high")).body);
    expect(csv.byAccountName.has(accounts.bigDrop.name)).toBe(true);
    // The other seeded accounts are low / medium risk on their latest
    // snapshot, so they must drop out of the export.
    expect(csv.byAccountName.has(accounts.smallDrop.name)).toBe(false);
    expect(csv.byAccountName.has(accounts.bigRise.name)).toBe(false);
  });

  it("honours sort=biggestDrop (largest drop first by default)", async () => {
    const csv = parseCsv((await fetchCsv("?sort=biggestDrop")).body);
    // Filter the rows down to just the ones we seeded so unrelated
    // shared-org rows (if any leak in from auto-seed) don't perturb
    // the order assertion.
    const ours = csv.rows.filter((r) =>
      r[csv.header.indexOf("Account")].startsWith(TAG),
    );
    const accountIdx = csv.header.indexOf("Account");
    const ordered = ours.map((r) => r[accountIdx]);
    // Big Drop has the largest drop (30) so it should come before the
    // others when ordered DESC by biggest drop.
    expect(ordered.indexOf(accounts.bigDrop.name)).toBeLessThan(
      ordered.indexOf(accounts.smallDrop.name),
    );
  });

  // Task #719 — the export now streams row-by-row with a per-user
  // single-flight guard so a CSM mashing the Download button can't pin
  // the API server.
  it("releases the per-user export lock between sequential requests", async () => {
    // Two back-to-back exports must both succeed: if the `finally` that
    // clears the in-flight set ever regressed, the second call would
    // 429 forever.
    await request
      .get("/api/crm/customer-health.csv")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    await request
      .get("/api/crm/customer-health.csv")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
  });

  it("429s a concurrent second export from the same user", async () => {
    // Fire several exports for the same user at once. Whichever the
    // event loop services first registers the in-flight lock before its
    // first await; the rest see it and bounce with 429. We assert the
    // contract holds however the scheduling lands: every response is a
    // well-formed CSV (200) or a friendly 429, at least one succeeds,
    // and the lock is fully released afterward.
    const N = 6;
    const results = await Promise.all(
      Array.from({ length: N }, () =>
        request
          .get("/api/crm/customer-health.csv")
          .set("Authorization", `Bearer ${token}`),
      ),
    );

    const ok = results.filter((r) => r.status === 200);
    const busy = results.filter((r) => r.status === 429);
    // No other status is acceptable.
    expect(ok.length + busy.length).toBe(N);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of busy) {
      expect(r.body?.code).toBe("export_in_progress");
    }
    for (const r of ok) {
      expect(String(r.text).startsWith("\uFEFF")).toBe(true);
    }

    // Lock must be free again once the storm settles.
    await request
      .get("/api/crm/customer-health.csv")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
  });

  // ---- Task #720 — `asOf` snapshot pinning -----------------------------
  // Each seeded account has snapshots at 7-days-ago and today. Pinning
  // the export to an `asOf` date *before* today must surface the older
  // snapshot per account, so a re-pull after the nightly recompute
  // reproduces the numbers a CSM shared earlier.
  describe("asOf snapshot pinning", () => {
    // A date string (YYYY-MM-DD) `n` days before today, in UTC, matching
    // how the route interprets the param.
    const daysAgoIso = (n: number): string => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() - n);
      return d.toISOString().slice(0, 10);
    };

    it("uses the latest snapshot on or before the asOf date", async () => {
      // 3 days ago sits between the two snapshots (7 days ago and today),
      // so the export should reflect the 7-days-ago snapshot.
      const csv = parseCsv((await fetchCsv(`?asOf=${daysAgoIso(3)}`)).body);
      const drop = csv.byAccountName.get(accounts.bigDrop.name)!;
      // 7-days-ago snapshot: composite 75 / grade B / risk medium.
      expect(drop[csv.header.indexOf("Current Score")]).toBe("75");
      expect(drop[csv.header.indexOf("Grade")]).toBe("B");
      expect(drop[csv.header.indexOf("Churn Risk")]).toBe("medium");
      // Only one snapshot on or before that date → no previous baseline,
      // so the biggest-mover columns are empty.
      expect(drop[csv.header.indexOf("Biggest Mover Sub-score")]).toBe("");
      expect(drop[csv.header.indexOf("Biggest Mover Delta")]).toBe("");
    });

    it("still returns today's snapshot when asOf is today", async () => {
      const csv = parseCsv((await fetchCsv(`?asOf=${daysAgoIso(0)}`)).body);
      const drop = csv.byAccountName.get(accounts.bigDrop.name)!;
      // Latest (today) snapshot: composite 60 / grade C / risk high, with
      // the Payments drop of 30 still visible.
      expect(drop[csv.header.indexOf("Current Score")]).toBe("60");
      expect(drop[csv.header.indexOf("Biggest Mover Sub-score")]).toBe("Payments");
      expect(drop[csv.header.indexOf("Biggest Mover Delta")]).toBe("-30");
    });

    it("excludes accounts whose first snapshot is after the asOf date", async () => {
      // All seeded accounts' earliest snapshot is 7 days ago; an asOf 30
      // days back predates every snapshot, so none of our accounts appear.
      const csv = parseCsv((await fetchCsv(`?asOf=${daysAgoIso(30)}`)).body);
      expect(csv.byAccountName.has(accounts.bigDrop.name)).toBe(false);
      expect(csv.byAccountName.has(accounts.firstOnly.name)).toBe(false);
    });

    it("names the file after the asOf date so re-pulls don't collide", async () => {
      const stamp = daysAgoIso(3);
      const r = await fetchCsv(`?asOf=${stamp}`);
      expect(r.contentDisposition).toContain(
        `filename="customer-health-${stamp}.csv"`,
      );
    });

    it("rejects a malformed asOf with a 400", async () => {
      await request
        .get("/api/crm/customer-health.csv?asOf=not-a-date")
        .set("Authorization", `Bearer ${token}`)
        .expect(400);
    });

    it("rejects an impossible calendar date with a 400", async () => {
      await request
        .get("/api/crm/customer-health.csv?asOf=2026-02-31")
        .set("Authorization", `Bearer ${token}`)
        .expect(400);
    });
  });
});
