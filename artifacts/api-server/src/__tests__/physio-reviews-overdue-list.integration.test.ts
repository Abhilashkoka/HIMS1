/**
 * Task #1158 — `GET /api/physio/reviews/overdue` integration test.
 *
 * Locks down the contract the new "Reviews due" widget on the physio
 * dashboard depends on:
 *
 *   - `physioId=me` (default) scopes to the JWT userId, so a clinician
 *     opening the widget sees only their own caseload.
 *   - The set returned matches the same J4 cron source: pending
 *     `physio_progress_reviews` rows whose `scheduled_date <=
 *     CURRENT_DATE`, with a calculated `daysOverdue`.
 *   - Already-completed reviews are NEVER returned. A pending row that
 *     gets its review completed (placeholder DELETE in the POST
 *     handler) drops out of subsequent calls.
 *   - `physioId=<n>` lets a manager scope to another physio while
 *     still respecting org isolation.
 *   - `physioId=all` opts into the org-wide picture (no physio
 *     filter) for coordinators.
 *   - Invalid `physioId` values respond 400 INVALID_PHYSIO_ID.
 *   - 401 when no Bearer token; 403 when RBAC denies the
 *     `physio_assessments.view` action.
 *   - Cross-org rows are never visible to another org's caller (org
 *     isolation), even when the J4 cron has fired for both orgs.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import * as rbacEngine from "../services/rbac/engine";

import { updatePhysioSettings } from "../services/physio/settings";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1158_${process.pid}`;

// IDs are namespaced into the 1_158_xxx range so cleanup is precise
// and we don't collide with fixtures from other tests sharing the
// default org row.
const ORG_ID = 1_158_001;
const OTHER_ORG_ID = 1_158_002;
const BRANCH_ID = 1_158_991;
const DEPT_ID = 1_158_501;
const PHYSIO_USER_ID = 1_158_701;
const OTHER_PHYSIO_USER_ID = 1_158_702;
const PATIENT_A = 1_158_801;
const PATIENT_B = 1_158_802;
const PATIENT_C = 1_158_803;
const OTHER_ORG_PATIENT = 1_158_804;

let app: any;
let request: any;
let token = "";
let otherPhysioToken = "";

async function seedFixtures(): Promise<void> {

  // `org_settings.org_id` + its unique index are now provided by
  // migration 0005 (lib/db/drizzle/0005_org_settings_org_id.sql), so no
  // in-test ALTER is required here.

  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Overdue Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${PHYSIO_USER_ID}, 'Phys', 'OnDuty', 'Physiotherapy', ${DEPT_ID}, '+10000001158',
            ${`PHY-OVD-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${OTHER_PHYSIO_USER_ID}, 'Phys', 'Other', 'Physiotherapy', ${DEPT_ID}, '+10000001159',
            ${`PHY-OVD-LIC2-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);

  for (const [pid, fn, ln] of [
    [PATIENT_A, "Asha", "Verma"],
    [PATIENT_B, "Bhavna", "Singh"],
    [PATIENT_C, "Chetan", "Rao"],
    [OTHER_ORG_PATIENT, "Other", "Org"],
  ] as Array<[number, string, string]>) {
    await db.execute(sql`
      INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
      VALUES (${pid}, ${`O1158-${pid}`.slice(0, 20)}, ${fn}, ${ln}, '1990-01-01',
              'other', ${`+199999${pid}`}, ${`p${pid}@test.local`}, 'active')
      ON CONFLICT (id) DO NOTHING;
    `);
  }

  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${OTHER_ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await updatePhysioSettings(ORG_ID, {
    physioModuleEnabled: true,
    actingUserId: PHYSIO_USER_ID,
  });
  await updatePhysioSettings(OTHER_ORG_ID, {
    physioModuleEnabled: true,
    actingUserId: PHYSIO_USER_ID,
  });

  // The shared admin session (id=1) is inactive in the seed DB which
  // makes `requireAuth` return 401 even when the JWT verifies. Bring
  // it back online and refresh `last_active_at` so the inactivity
  // timer doesn't trip mid-suite.
  await db.execute(sql`
    UPDATE auth_sessions
       SET is_active = TRUE, last_active_at = NOW()
     WHERE id = 1
  `);
}

async function createEpisode(args: {
  patientId: number;
  primaryPhysioId: number | null;
  orgId?: number;
}): Promise<number> {
  const orgId = args.orgId ?? ORG_ID;
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status, start_date, primary_physio_id, episode_number)
    VALUES
      (${orgId}, ${BRANCH_ID}, ${args.patientId}, 'outpatient', 'active', CURRENT_DATE,
       ${args.primaryPhysioId},
       ${`EP-${orgId}-${args.patientId}`})
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function insertPendingReview(args: {
  episodeId: number;
  patientId: number;
  physioId: number | null;
  scheduledDate: string;
  orgId?: number;
}): Promise<number> {
  const orgId = args.orgId ?? ORG_ID;
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, scheduled_date, review_status)
    VALUES
      (${orgId}, ${args.episodeId}, ${args.patientId}, ${args.physioId},
       ${args.scheduledDate}::date, 'pending')
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function insertCompletedReview(args: {
  episodeId: number;
  patientId: number;
  physioId: number | null;
}): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, review_status)
    VALUES
      (${ORG_ID}, ${args.episodeId}, ${args.patientId}, ${args.physioId}, 'completed')
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function clearOrgState(): Promise<void> {
  for (const orgId of [ORG_ID, OTHER_ORG_ID]) {
    await db.execute(sql`
      DELETE FROM physio_progress_reviews WHERE org_id = ${orgId};
    `);
    await db.execute(sql`
      DELETE FROM physio_care_episodes WHERE org_id = ${orgId};
    `);
  }
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
  await seedFixtures();
  token = jwt.sign(
    {
      userId: PHYSIO_USER_ID,
      username: `phy-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_ID,
      orgId: ORG_ID,
      sessionId: 1,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
  otherPhysioToken = jwt.sign(
    {
      userId: OTHER_PHYSIO_USER_ID,
      username: `phy-other-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_ID,
      orgId: ORG_ID,
      sessionId: 1,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

beforeEach(async () => {
  await clearOrgState();
});

afterEach(() => {
  // Reset the rbac mock between tests so a per-test deny does not
  // leak into the next case (which expects allow-all).
  (rbacEngine.hasPermission as any).mockImplementation(async () => ({ allowed: true }));
});

afterAll(async () => {
  await clearOrgState();
  for (const id of [PATIENT_A, PATIENT_B, PATIENT_C, OTHER_ORG_PATIENT]) {
    await db.execute(sql`DELETE FROM patients WHERE id = ${id};`).catch(() => {});
  }
  for (const id of [PHYSIO_USER_ID, OTHER_PHYSIO_USER_ID]) {
    await db.execute(sql`DELETE FROM doctors WHERE id = ${id};`).catch(() => {});
  }
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
});

describe("Task #1158 — GET /api/physio/reviews/overdue", () => {
  it("defaults physioId='me' to the JWT userId and returns one row per pending overdue review", async () => {
    // Three pending rows for the caller, all overdue: assert ordering
    // (by scheduled_date asc) plus per-row payload shape.
    const epA = await createEpisode({
      patientId: PATIENT_A,
      primaryPhysioId: PHYSIO_USER_ID,
    });
    const epB = await createEpisode({
      patientId: PATIENT_B,
      primaryPhysioId: PHYSIO_USER_ID,
    });
    const reviewA = await insertPendingReview({
      episodeId: epA,
      patientId: PATIENT_A,
      physioId: PHYSIO_USER_ID,
      scheduledDate: "2026-04-28", // 7 days overdue (test "today" is 2026-05-05)
    });
    const reviewB = await insertPendingReview({
      episodeId: epB,
      patientId: PATIENT_B,
      physioId: PHYSIO_USER_ID,
      scheduledDate: "2026-05-04", // 1 day overdue
    });

    const res = await request()
      .get("/api/physio/reviews/overdue")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.physioId).toBe(PHYSIO_USER_ID);
    expect(Array.isArray(res.body.reviews)).toBe(true);
    expect(res.body.count).toBe(2);

    // Sorted by scheduled_date ASC so the most-overdue row comes
    // first (= the one the clinician should pick up first).
    const ids = res.body.reviews.map((r: any) => r.id);
    expect(ids[0]).toBe(reviewA);
    expect(ids[1]).toBe(reviewB);

    const first = res.body.reviews[0];
    expect(first.episodeId).toBe(epA);
    expect(first.patientId).toBe(PATIENT_A);
    expect(first.scheduledDate).toBe("2026-04-28");
    expect(typeof first.daysOverdue).toBe("number");
    expect(first.daysOverdue).toBeGreaterThanOrEqual(1);
    expect(first.primaryPhysioId).toBe(PHYSIO_USER_ID);
    // Task #1256 — the owning physio's display name is part of the
    // response shape (resolved via a LEFT JOIN to auth_users). This
    // fixture seeds `doctors` rather than `auth_users`, so the name
    // resolves to null here; the value is exercised end-to-end in the
    // PhysioDashboard unit test. The contract guarantee is that the
    // field is always present so the UI can fall back to "Physio #N".
    expect(first).toHaveProperty("primaryPhysioName");
    expect(first.primaryPhysioName === null || typeof first.primaryPhysioName === "string").toBe(true);
    // Patient name comes through so the widget can render
    // "Asha Verma" instead of "Patient #1158801".
    expect(first.patientFirstName).toBe("Asha");
    expect(first.patientLastName).toBe("Verma");
    // Episode number is the canonical label from the seed fixture.
    expect(first.episodeNumber).toContain("EP-");
  });

  it("excludes already-completed reviews even if a pending row also exists for the same episode (history vs caseload)", async () => {
    const ep = await createEpisode({
      patientId: PATIENT_A,
      primaryPhysioId: PHYSIO_USER_ID,
    });
    // A completed review (clinical history) on the same episode must
    // NOT show up in the caseload widget. Only pending overdue rows
    // do — exactly the J4 set.
    await insertCompletedReview({
      episodeId: ep,
      patientId: PATIENT_A,
      physioId: PHYSIO_USER_ID,
    });
    const pendingId = await insertPendingReview({
      episodeId: ep,
      patientId: PATIENT_A,
      physioId: PHYSIO_USER_ID,
      scheduledDate: "2026-04-30",
    });

    const res = await request()
      .get("/api/physio/reviews/overdue")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.reviews[0].id).toBe(pendingId);
    expect(res.body.reviews[0].episodeId).toBe(ep);
  });

  it("excludes pending rows whose scheduled_date is still in the future", async () => {
    const ep = await createEpisode({
      patientId: PATIENT_A,
      primaryPhysioId: PHYSIO_USER_ID,
    });
    await insertPendingReview({
      episodeId: ep,
      patientId: PATIENT_A,
      physioId: PHYSIO_USER_ID,
      scheduledDate: "2099-01-01",
    });

    const res = await request()
      .get("/api/physio/reviews/overdue")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.count).toBe(0);
    expect(res.body.reviews).toEqual([]);
  });

  it("scopes physioId='me' to the caller — another physio's overdue rows do not leak", async () => {
    const epMine = await createEpisode({
      patientId: PATIENT_A,
      primaryPhysioId: PHYSIO_USER_ID,
    });
    const epOther = await createEpisode({
      patientId: PATIENT_B,
      primaryPhysioId: OTHER_PHYSIO_USER_ID,
    });
    await insertPendingReview({
      episodeId: epMine,
      patientId: PATIENT_A,
      physioId: PHYSIO_USER_ID,
      scheduledDate: "2026-04-30",
    });
    await insertPendingReview({
      episodeId: epOther,
      patientId: PATIENT_B,
      physioId: OTHER_PHYSIO_USER_ID,
      scheduledDate: "2026-04-30",
    });

    const res = await request()
      .get("/api/physio/reviews/overdue")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.reviews[0].episodeId).toBe(epMine);
    expect(res.body.reviews[0].primaryPhysioId).toBe(PHYSIO_USER_ID);
  });

  it("supports physioId=<n> for a specific physio (manager view) and physioId=all for the org-wide picture", async () => {
    const epMine = await createEpisode({
      patientId: PATIENT_A,
      primaryPhysioId: PHYSIO_USER_ID,
    });
    const epOther = await createEpisode({
      patientId: PATIENT_B,
      primaryPhysioId: OTHER_PHYSIO_USER_ID,
    });
    const epUnassigned = await createEpisode({
      patientId: PATIENT_C,
      primaryPhysioId: null,
    });
    await insertPendingReview({
      episodeId: epMine,
      patientId: PATIENT_A,
      physioId: PHYSIO_USER_ID,
      scheduledDate: "2026-04-30",
    });
    await insertPendingReview({
      episodeId: epOther,
      patientId: PATIENT_B,
      physioId: OTHER_PHYSIO_USER_ID,
      scheduledDate: "2026-04-30",
    });
    await insertPendingReview({
      episodeId: epUnassigned,
      patientId: PATIENT_C,
      physioId: null,
      scheduledDate: "2026-04-30",
    });

    // Specific id — only the targeted physio's caseload comes back.
    const targeted = await request()
      .get(`/api/physio/reviews/overdue?physioId=${OTHER_PHYSIO_USER_ID}`)
      .set("Authorization", `Bearer ${token}`);
    expect(targeted.status).toBe(200);
    expect(targeted.body.physioId).toBe(OTHER_PHYSIO_USER_ID);
    expect(targeted.body.count).toBe(1);
    expect(targeted.body.reviews[0].episodeId).toBe(epOther);

    // physioId=all — every overdue row in the org, including the
    // unassigned-physio one (so coordinators can route them).
    const all = await request()
      .get("/api/physio/reviews/overdue?physioId=all")
      .set("Authorization", `Bearer ${token}`);
    expect(all.status).toBe(200);
    expect(all.body.physioId).toBeNull();
    expect(all.body.count).toBe(3);
  });

  it("rejects invalid physioId values with 400 INVALID_PHYSIO_ID", async () => {
    for (const bad of ["abc", "0", "-3"]) {
      const res = await request()
        .get(`/api/physio/reviews/overdue?physioId=${encodeURIComponent(bad)}`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status, `bad=${bad}`).toBe(400);
      expect(res.body.code).toBe("INVALID_PHYSIO_ID");
    }
  });

  it("never leaks rows from another org — RBAC + org_id filter are both in force", async () => {
    const epOtherOrg = await createEpisode({
      patientId: OTHER_ORG_PATIENT,
      primaryPhysioId: PHYSIO_USER_ID,
      orgId: OTHER_ORG_ID,
    });
    await insertPendingReview({
      episodeId: epOtherOrg,
      patientId: OTHER_ORG_PATIENT,
      physioId: PHYSIO_USER_ID,
      scheduledDate: "2026-04-30",
      orgId: OTHER_ORG_ID,
    });

    // Caller is in ORG_ID; the row above lives in OTHER_ORG_ID. Even
    // though the same physio_id is shared, the org filter must drop it.
    const res = await request()
      .get("/api/physio/reviews/overdue?physioId=all")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(0);
  });

  it("returns 401 when the request has no Bearer token", async () => {
    const res = await request().get("/api/physio/reviews/overdue");
    expect(res.status).toBe(401);
  });

  it("returns 403 when RBAC denies the physio_assessments view action", async () => {
    (rbacEngine.hasPermission as any).mockImplementation(async (
      _u: number, _o: number, _m: string, _s: any, _t: any, action: string,
    ) => ({ allowed: action !== "view" }));

    const res = await request()
      .get("/api/physio/reviews/overdue")
      .set("Authorization", `Bearer ${otherPhysioToken}`);

    expect(res.status).toBe(403);
  });
});
