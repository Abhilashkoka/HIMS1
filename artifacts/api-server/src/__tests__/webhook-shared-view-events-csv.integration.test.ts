import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #416 — CSV export of the shared-view audit history. The route
// `GET /public-api/webhooks/saved-views/events.csv` mirrors the JSON
// `/saved-views/events` endpoint's filter parsing (Task #358) and
// streams every matching event — not just the visible page — as a
// CSV file admins can attach to a ticket / compliance pack.
//
// We seed events directly via `recordSharedViewEvent` so the actor
// being the caller doesn't trip the "skip-self" filter the public
// upsert/delete routes apply at write time. The CSV route always runs
// in includeSelf mode (the panel button passes includeSelf=1) so a
// caller's own events DO appear in the export.

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svev416__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_416;
// Second org used by the cross-org isolation test (Task #483). Distinct
// from ORG_ID so any leak from `streamSharedViewEvents` (e.g. dropping
// the `WHERE org_id = …` filter) shows up as ORG_ID_B's view names
// landing in ORG_ID's CSV.
const ORG_ID_B = 991_483;

let savedViewsTable = "webhook_saved_views";

let adminAId = 0;
let adminBId = 0;
let adminAToken = "";

interface ExecResult<T = Record<string, unknown>> { rows: T[] }
async function exec<T = Record<string, unknown>>(q: SQL): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}

function makeToken(userId: number, sessionId: number, username: string, role: string) {
  return jwt.sign(
    { userId, username, role, branchId: null, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

// Quote-aware splitter so the assertions handle the RFC 4180 escaping
// the route applies to view names containing commas, quotes, or
// embedded newlines. Matches the field-level escaping used by the
// existing delivery-audit CSV export.
function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let i = 0;
  let inQuotes = false;
  while (i < line.length) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 2; continue; }
        inQuotes = false;
        i++;
        continue;
      }
      cur += ch;
      i++;
      continue;
    }
    if (ch === '"') { inQuotes = true; i++; continue; }
    if (ch === ",") { fields.push(cur); cur = ""; i++; continue; }
    cur += ch;
    i++;
  }
  fields.push(cur);
  return fields;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  const sv = await import("../services/public-api/saved-views");
  await sv.bootstrapSavedViews();
  savedViewsTable = sv.getSavedViewsTable();

  const ua = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-a`}, 'x', ${"Audit Alex"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminAId = Number(ua.rows[0]!.id);
  const ub = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-b`}, 'x', ${"Audit Bailey"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminBId = Number(ub.rows[0]!.id);

  const sa = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminAToken = makeToken(adminAId, Number(sa.rows[0]!.id), `${TAG}-a`, "org_admin");

  await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);

  // Seed five broadcast events spanning two actors, three view names,
  // and both action types so each filter axis the route exposes has
  // something to narrow on. Includes a view name with a comma + a
  // quote so the RFC 4180 escaping is exercised end-to-end.
  await sv.recordSharedViewEvent({
    orgId: ORG_ID, actorUserId: adminBId, viewName: "Audit view 1", action: "updated",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_ID, actorUserId: adminAId, viewName: "Audit view 1", action: "updated",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_ID, actorUserId: adminBId, viewName: "Audit view 2", action: "updated",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_ID, actorUserId: adminAId, viewName: "Audit view 2", action: "deleted",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_ID, actorUserId: adminBId,
    viewName: 'Comma, "quoted" view',
    action: "updated",
  });
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
    // Task #483 cross-org isolation test seeds rows under ORG_ID_B —
    // sweep them too so a flaky DB doesn't leave orphan rows behind
    // for the next run.
    await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID_B}`);
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID_B}`);
  } catch { /* best-effort */ }
});

describe("Task #416: shared-view audit history CSV export", () => {
  it("returns a CSV attachment with the documented header columns", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events.csv?includeSelf=1")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.headers["content-disposition"]).toMatch(/attachment;\s*filename=/);
    expect(res.headers["content-disposition"]).toMatch(/shared-view-events-/);

    // Task #482 — the very first character of the file is a UTF-8 BOM
    // so Excel for Windows auto-detects UTF-8 instead of falling back
    // to ANSI/CP-1252 (which mangles non-Latin view names). Strip it
    // before comparing the header text against the documented column
    // list — Sheets / Numbers / LibreOffice quietly skip the BOM too.
    expect(res.text.charCodeAt(0)).toBe(0xfeff);
    const body = res.text.startsWith("\uFEFF") ? res.text.slice(1) : res.text;
    const lines = body.split("\n").filter((l) => l.length > 0);
    expect(lines[0]).toBe("id,timestamp,editor_id,editor_name,view_name,action");
    // The seeded events plus any others under this org id (none) give
    // us at least the five rows we wrote in beforeAll.
    expect(lines.length).toBeGreaterThanOrEqual(1 + 5);
  });

  // Task #482 — the BOM exists specifically so Excel for Windows opens
  // a CSV containing non-Latin view names without the admin having to
  // walk through Data > Import. Seed a Hindi + Tamil + Chinese view
  // name, export, and assert the bytes round-trip through the route
  // unchanged (i.e. the response isn't being re-encoded as Latin-1
  // somewhere) AND that the BOM lands at offset 0 so Excel will
  // actually pick UTF-8.
  it("prepends a UTF-8 BOM and preserves non-Latin view names byte-for-byte", async () => {
    const sv = await import("../services/public-api/saved-views");
    const NON_LATIN_TAG = `i18n-${TAG}`;
    const samples = [
      `${NON_LATIN_TAG} हिन्दी दृश्य`,    // Hindi
      `${NON_LATIN_TAG} தமிழ் காட்சி`,   // Tamil
      `${NON_LATIN_TAG} 中文视图`,         // Chinese
    ];
    for (const name of samples) {
      await sv.recordSharedViewEvent({
        orgId: ORG_ID, actorUserId: adminBId, viewName: name, action: "updated",
      });
    }
    const res = await request()
      .get(`/api/public-api/webhooks/saved-views/events.csv?includeSelf=1&viewName=${encodeURIComponent(NON_LATIN_TAG)}`)
      .set("Authorization", `Bearer ${adminAToken}`)
      // Force supertest to give us the raw bytes — without this it
      // hands back a parsed-as-utf8 string and we can't tell whether
      // the leading 0xEF 0xBB 0xBF actually went over the wire.
      .buffer(true)
      .parse((response, cb) => {
        const chunks: Buffer[] = [];
        response.on("data", (c: Buffer) => chunks.push(c));
        response.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    const buf = res.body as Buffer;
    // First three bytes must be the UTF-8 BOM. Excel for Windows uses
    // exactly this signature to auto-detect UTF-8 on a .csv.
    expect(buf[0]).toBe(0xef);
    expect(buf[1]).toBe(0xbb);
    expect(buf[2]).toBe(0xbf);
    const text = buf.toString("utf8");
    for (const name of samples) {
      expect(text).toContain(name);
    }
  });

  it("includeSelf=1 returns every event in the org including the caller's own", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events.csv?includeSelf=1")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(res.status).toBe(200);
    const dataLines = res.text.split("\n").slice(1).filter((l) => l.length > 0);
    const ours = dataLines
      .map(parseCsvLine)
      .filter((f) => f[5] === "updated" || f[5] === "deleted")
      .filter((f) => /Audit view \d|Comma/.test(f[4]!));
    // Caller is admin A; with includeSelf=1 BOTH actors appear.
    const actorIds = new Set(ours.map((f) => f[2]));
    expect(actorIds.has(String(adminAId))).toBe(true);
    expect(actorIds.has(String(adminBId))).toBe(true);
    // ISO timestamp on every row (ends with Z).
    for (const f of ours) {
      expect(f[1]).toMatch(/^\d{4}-\d{2}-\d{2}T.+Z$/);
    }
  });

  it("re-uses the editor / view-name / action filters from the panel", async () => {
    // Filter to deletes by Alex only — only one seeded row matches
    // ("Audit view 2" deleted by adminA).
    const res = await request()
      .get(`/api/public-api/webhooks/saved-views/events.csv?includeSelf=1&actorUserId=${adminAId}&action=deleted`)
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(res.status).toBe(200);
    const dataLines = res.text.split("\n").slice(1).filter((l) => l.length > 0);
    const ours = dataLines
      .map(parseCsvLine)
      .filter((f) => /Audit view \d|Comma/.test(f[4]!));
    expect(ours.length).toBe(1);
    expect(ours[0]![2]).toBe(String(adminAId));
    expect(ours[0]![4]).toBe("Audit view 2");
    expect(ours[0]![5]).toBe("deleted");
  });

  it("substring view-name match composes with the actor + action filters", async () => {
    // Narrow to "view 1" updates by Bailey — exactly one seeded row.
    const res = await request()
      .get(`/api/public-api/webhooks/saved-views/events.csv?includeSelf=1&actorUserId=${adminBId}&action=updated&viewName=view+1`)
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(res.status).toBe(200);
    const dataLines = res.text.split("\n").slice(1).filter((l) => l.length > 0);
    const ours = dataLines
      .map(parseCsvLine)
      .filter((f) => /Audit view \d|Comma/.test(f[4]!));
    expect(ours.length).toBe(1);
    expect(ours[0]![4]).toBe("Audit view 1");
    expect(ours[0]![2]).toBe(String(adminBId));
  });

  it("an empty filter result still downloads a header-only CSV (not a 404)", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events.csv?includeSelf=1&viewName=__nothing-matches-this__")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    // Strip the leading UTF-8 BOM (Task #482) before comparing against
    // the literal header text — Excel-for-Windows needs it, but it is
    // not part of the column list the route documents.
    const body = res.text.startsWith("\uFEFF") ? res.text.slice(1) : res.text;
    const lines = body.split("\n").filter((l) => l.length > 0);
    expect(lines.length).toBe(1);
    expect(lines[0]).toBe("id,timestamp,editor_id,editor_name,view_name,action");
  });

  it("escapes commas, quotes, and other CSV-significant characters in view names", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events.csv?includeSelf=1&viewName=Comma")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(res.status).toBe(200);
    const dataLines = res.text.split("\n").slice(1).filter((l) => l.length > 0);
    expect(dataLines.length).toBe(1);
    // The literal cell — quotes doubled, whole field wrapped — should
    // be `"Comma, ""quoted"" view"`. Parsing it back through the
    // splitter must recover the original string.
    expect(dataLines[0]).toContain('"Comma, ""quoted"" view"');
    const parsed = parseCsvLine(dataLines[0]!);
    expect(parsed[4]).toBe('Comma, "quoted" view');
  });

  it("rejects callers without the admin role", async () => {
    // A staff token without org_admin / super_admin / branch_admin
    // should be turned away by requireRole. Spin up a real doctor
    // user + session so the auth middleware passes its session
    // lookup and the role check is what actually rejects the call.
    const ud = await exec<{ id: number }>(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-doc`}, 'x', ${"Doc Drew"}, 'doctor', NULL, true) RETURNING id
    `);
    const docId = Number(ud.rows[0]!.id);
    const sd = await exec<{ id: number }>(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${docId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    const docToken = makeToken(docId, Number(sd.rows[0]!.id), `${TAG}-doc`, "doctor");
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events.csv?includeSelf=1")
      .set("Authorization", `Bearer ${docToken}`);
    expect(res.status).toBe(403);
  });

  it("does not leak events from other orgs into the caller's CSV (Task #483)", async () => {
    // Seed events under a SECOND org so the export must filter on
    // org_id to keep them out. We use a unique view-name prefix so
    // the assertion is unaffected by the broader seed data and so a
    // leak shows up as that exact prefix appearing in org A's CSV.
    // Reuses adminBId as the ORG_ID_B actor — the events table only
    // stores actor_user_id (no FK to org membership), so any number
    // works; the org boundary is enforced by `org_id` alone, which
    // is exactly what this test pins down.
    const sv = await import("../services/public-api/saved-views");
    const ORG_B_TAG = `orgB-${TAG}`;
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID_B}`);
    await sv.recordSharedViewEvent({
      orgId: ORG_ID_B, actorUserId: adminBId,
      viewName: `${ORG_B_TAG}-leak-1`, action: "updated",
    });
    await sv.recordSharedViewEvent({
      orgId: ORG_ID_B, actorUserId: adminAId,
      viewName: `${ORG_B_TAG}-leak-2`, action: "deleted",
    });
    await sv.recordSharedViewEvent({
      orgId: ORG_ID_B, actorUserId: adminBId,
      viewName: `${ORG_B_TAG}-leak-3`, action: "updated",
    });

    // Pull org A's CSV with org A's admin token. Caller's JWT carries
    // orgId=ORG_ID, so `orgIdOf(req)` resolves to ORG_ID and the
    // route's WHERE org_id = ORG_ID clause should exclude every
    // ORG_ID_B row we just wrote.
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events.csv?includeSelf=1")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);

    const dataLines = res.text.split("\n").slice(1).filter((l) => l.length > 0);
    // The org A seed events written in beforeAll must still be there
    // — confirms we're looking at a non-empty export and not just an
    // accidentally-empty response that would trivially pass the leak
    // assertion below.
    const orgAViewNames = dataLines
      .map(parseCsvLine)
      .map((f) => f[4]!);
    expect(orgAViewNames.some((n) => /Audit view \d/.test(n))).toBe(true);

    // No row in org A's CSV may carry an ORG_ID_B view name. A bare
    // substring check is enough because the prefix is process-unique
    // (TAG embeds the pid) AND prefixed with `orgB-`, so it cannot
    // collide with anything else seeded into this test file.
    for (const name of orgAViewNames) {
      expect(name.includes(ORG_B_TAG)).toBe(false);
    }

    // Sanity-check the negative space: querying with a viewName
    // filter scoped to the ORG_B_TAG must come back header-only,
    // because none of those rows live under org A.
    const filtered = await request()
      .get(`/api/public-api/webhooks/saved-views/events.csv?includeSelf=1&viewName=${encodeURIComponent(ORG_B_TAG)}`)
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(filtered.status).toBe(200);
    const filteredLines = filtered.text.split("\n").filter((l) => l.length > 0);
    expect(filteredLines.length).toBe(1);
    expect(filteredLines[0]).toBe("id,timestamp,editor_id,editor_name,view_name,action");
  });

  it("returns every matching row even when the count exceeds the JSON list cap of 100", async () => {
    // Seed beyond the JSON-list cap so the streaming export must
    // walk multiple internal batches. We tag these rows with a
    // unique view-name prefix so the assertion is unaffected by
    // the seed events from earlier in this file.
    const sv = await import("../services/public-api/saved-views");
    const BULK_TAG = `bulk-${TAG}`;
    const COUNT = 120;
    for (let i = 0; i < COUNT; i++) {
      await sv.recordSharedViewEvent({
        orgId: ORG_ID,
        actorUserId: adminBId,
        viewName: `${BULK_TAG}-${i}`,
        action: "updated",
      });
    }
    const res = await request()
      .get(`/api/public-api/webhooks/saved-views/events.csv?includeSelf=1&viewName=${encodeURIComponent(BULK_TAG)}`)
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(res.status).toBe(200);
    const dataLines = res.text.split("\n").slice(1).filter((l) => l.length > 0);
    expect(dataLines.length).toBe(COUNT);
  });
});
