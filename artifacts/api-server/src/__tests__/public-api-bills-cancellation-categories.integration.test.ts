import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Task #222: GET /api/v1/bills/cancellation-categories
 *
 * The endpoint exposes the full vocabulary the bills `category=` filter
 * accepts, so partner integrations can render dropdowns / validate input
 * without having to deliberately fail a request to discover it.
 *
 * Asserts:
 *   1. Built-in-only: an org with no custom mappings sees the four
 *      built-in categories.
 *   2. Custom categories: admin-defined mappings appear alongside the
 *      built-ins (deduped, built-ins listed first).
 *   3. Tenant isolation: org A's key never sees org B's custom categories.
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__billscatlist__${process.pid}`;
const ORG_A = 92001;
const ORG_B = 92002;

let apiKeyA = "";
let apiKeyB = "";

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const { bootstrapCancellationCategoryMappings } = await import(
    "../services/public-api/cancellation-categories"
  );
  await bootstrapCancellationCategoryMappings();

  // Clean any prior runs' rows for these orgs to keep assertions tight.
  await db.execute(sql`
    DELETE FROM cancellation_category_mappings
    WHERE org_id IN (${ORG_A}, ${ORG_B})
  `);

  const { createApiKey } = await import("../services/public-api/api-keys");
  const ka = await createApiKey({
    orgId: ORG_A, branchId: null, name: `${TAG}-A`, scopes: ["bills:read"],
  });
  apiKeyA = ka.fullKey;
  const kb = await createApiKey({
    orgId: ORG_B, branchId: null, name: `${TAG}-B`, scopes: ["bills:read"],
  });
  apiKeyB = kb.fullKey;
});

describe("Task #222: GET /api/v1/bills/cancellation-categories", () => {
  it("(1) returns just the built-ins for an org with no custom mappings", async () => {
    const r = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", apiKeyB);
    expect(r.status).toBe(200);
    expect(r.body.builtin).toEqual([
      "duplicate", "appointment_cancelled", "patient_request", "other",
    ]);
    expect(r.body.custom).toEqual([]);
    expect(r.body.categories).toEqual(r.body.builtin);
  });

  it("(2) lists admin-defined custom categories alongside the built-ins", async () => {
    const { createMapping } = await import(
      "../services/public-api/cancellation-categories"
    );
    await createMapping({
      orgId: ORG_A, phrase: `${TAG}-rebilled`, category: "re_billed",
    });
    await createMapping({
      orgId: ORG_A, phrase: `${TAG}-walked-out`, category: "walked_out",
    });
    // Two phrases mapping to the same category should appear once.
    await createMapping({
      orgId: ORG_A, phrase: `${TAG}-walked-away`, category: "walked_out",
    });

    const r = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", apiKeyA);
    expect(r.status).toBe(200);
    for (const c of ["duplicate", "appointment_cancelled", "patient_request", "other"]) {
      expect(r.body.categories).toContain(c);
    }
    expect(r.body.custom).toContain("re_billed");
    expect(r.body.custom).toContain("walked_out");
    // Deduped — `walked_out` appears only once across the whole list.
    const occurrences = (r.body.categories as string[]).filter(
      (c) => c === "walked_out",
    );
    expect(occurrences.length).toBe(1);
    // Built-ins come first.
    const firstFour = (r.body.categories as string[]).slice(0, 4);
    expect(firstFour).toEqual([
      "duplicate", "appointment_cancelled", "patient_request", "other",
    ]);
    // The list is consistent with the same `allowed` array surfaced by
    // the bills route on a 400.
    const bad = await request()
      .get("/api/v1/bills?category=__nope__")
      .set("X-Api-Key", apiKeyA);
    expect(bad.status).toBe(400);
    expect([...bad.body.allowed].sort()).toEqual(
      [...r.body.categories].sort(),
    );
  });

  it("(3) tenant isolation: org B's key never sees org A's custom categories", async () => {
    const r = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", apiKeyB);
    expect(r.status).toBe(200);
    expect(r.body.custom).not.toContain("re_billed");
    expect(r.body.custom).not.toContain("walked_out");
    expect(r.body.categories).not.toContain("re_billed");
    expect(r.body.categories).not.toContain("walked_out");
  });

  it("(4) requires the bills:read scope", async () => {
    const { createApiKey } = await import("../services/public-api/api-keys");
    const wrong = await createApiKey({
      orgId: ORG_A, branchId: null, name: `${TAG}-noscope`, scopes: ["patients:read"],
    });
    const r = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", wrong.fullKey);
    expect(r.status).toBe(403);
  });

  // Task #820 — freshness signal so partners can cache-then-revalidate
  // instead of re-pulling the full payload on every page load.
  it("(5) advertises an ETag + version and 304s an unchanged If-None-Match", async () => {
    const r1 = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", apiKeyA);
    expect(r1.status).toBe(200);
    // Strong ETag header is present and mirrors the body `version`.
    const etag = r1.headers["etag"];
    expect(typeof etag).toBe("string");
    expect(etag).toBe(`"${r1.body.version}"`);
    expect(typeof r1.body.version).toBe("string");
    expect(r1.body.version.length).toBeGreaterThan(0);
    expect(r1.headers["cache-control"]).toBe("no-cache");

    // Re-requesting with the same ETag returns 304 with no body.
    const r2 = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", apiKeyA)
      .set("If-None-Match", etag);
    expect(r2.status).toBe(304);
    expect(r2.body).toEqual({});
    // The 304 still re-advertises the current ETag.
    expect(r2.headers["etag"]).toBe(etag);
  });

  it("(6) rotates the version when the org's vocabulary changes", async () => {
    const before = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", apiKeyA);
    expect(before.status).toBe(200);
    const oldEtag = before.headers["etag"];

    const { createMapping, deleteMapping, listMappings } = await import(
      "../services/public-api/cancellation-categories"
    );
    const created = await createMapping({
      orgId: ORG_A, phrase: `${TAG}-freshness`, category: "wrong_dept",
    });

    // After a mutation, the stale ETag must NOT 304 — the partner gets a
    // fresh 200 with a new ETag/version.
    const afterAdd = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", apiKeyA)
      .set("If-None-Match", oldEtag);
    expect(afterAdd.status).toBe(200);
    expect(afterAdd.headers["etag"]).not.toBe(oldEtag);
    expect(afterAdd.body.version).not.toBe(before.body.version);

    // Deleting a row also rotates the version (count drops even though the
    // remaining rows' timestamps are untouched).
    const addEtag = afterAdd.headers["etag"];
    await deleteMapping(ORG_A, created.id);
    const afterDelete = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", apiKeyA)
      .set("If-None-Match", addEtag);
    expect(afterDelete.status).toBe(200);
    expect(afterDelete.headers["etag"]).not.toBe(addEtag);
    // Clean up any other rows this suite added is unnecessary; listMappings
    // is only used here to keep the helper import meaningful.
    void listMappings;
  });

  it("(7) tenant isolation: org A's ETag never 304s for org B", async () => {
    const a = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", apiKeyA);
    expect(a.status).toBe(200);
    // Org B has a different vocabulary, so org A's ETag must not match.
    const b = await request()
      .get("/api/v1/bills/cancellation-categories")
      .set("X-Api-Key", apiKeyB)
      .set("If-None-Match", a.headers["etag"]);
    expect(b.status).toBe(200);
    expect(b.headers["etag"]).not.toBe(a.headers["etag"]);
  });
});
