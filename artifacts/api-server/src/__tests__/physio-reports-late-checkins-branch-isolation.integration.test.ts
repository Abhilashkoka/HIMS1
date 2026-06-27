/**
 * Physiotherapy late check-ins report — branch-isolation regression
 * test (Task #1194).
 *
 * `GET /api/physio/reports/late-checkins` powers the therapist-lead
 * rollup on the dashboard. Both halves of the response (`byTherapist`
 * and `trend.byDay`) read from the same `physio_appointments` rows and
 * share a single `branchAnd("physio_appointments.branch_id")` clause.
 * If that join/scope ever drifts, a branch-scoped lead would silently
 * see another branch's late arrivals folded into their counts —
 * exactly the kind of cross-branch leak the dashboard tile must never
 * have. There were no integration tests pinning that down before.
 *
 * What this test seeds:
 *   • Branch A (caller's branch): 4 late appointments split across
 *     two therapists (A1 → 3 late, A2 → 1 late) on 4 distinct days
 *     within the trend window.
 *   • Branch B (other branch, same org): 5 late appointments by a
 *     third therapist on 5 different days — none of these may show up
 *     for the branch-A caller, but all of them must show up for the
 *     org-admin caller.
 *
 * What this test asserts:
 *   • A branch-scoped physiotherapist sees ONLY branch A's therapists
 *     in `byTherapist` (and the per-row late counts/minutes match what
 *     branch A actually has) AND ONLY branch A's days in
 *     `trend.byDay` (4 buckets, totals match branch A's seeded sums).
 *   • An org_admin sees the union: 3 therapists (A1, A2, B1), 9
 *     distinct trend days, and aggregate late counts/minutes equal
 *     to the sum of A and B.
 */
import { enablePhysioForOrg } from "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";


const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1194_${process.pid}`;

// Namespaced into the 1_194_xxx range so cleanup is precise and we
// don't collide with sibling physio test fixtures.
const ORG_ID = 1_194_001;
const BRANCH_A = 1_194_991;
const BRANCH_B = 1_194_992;
const PHYSIO_A1 = 1_194_701;
const PHYSIO_A2 = 1_194_702;
const PHYSIO_B1 = 1_194_703;
const PATIENT_ID = 1_194_801;
const USER_BRANCH_A = 1_194_601;
const USER_ORG_ADMIN = 1_194_602;

let app: any;
let request: any;
let disablePhysio: () => Promise<void> = async () => {};
let branchAToken = "";
let orgAdminToken = "";
let branchASessionId = 0;
let orgAdminSessionId = 0;
const insertedApptIds: number[] = [];

async function insertBranch(id: number, code: string, name: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO auth_branches (id, code, name, branch_type, is_active)
    VALUES (${id}, ${code}, ${name}, 'branch', true)
    ON CONFLICT (id) DO NOTHING;
  `);
}

async function insertUser(
  id: number, username: string, role: string, branchId: number | null,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO auth_users (id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${id}, ${username}, 'x', ${username}, ${role}, ${branchId}, true)
    ON CONFLICT (id) DO NOTHING;
  `);
}

async function insertSession(userId: number, branchId: number | null): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, NOW(), NOW() + INTERVAL '1 hour', true)
    RETURNING id
  `);
  return Number((r as any).rows[0].id);
}

async function insertLateAppt(
  branchId: number,
  physioId: number,
  daysAgo: number,
  lateBy: number,
): Promise<void> {
  const date = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_appointments
      (org_id, branch_id, patient_id, physio_id, appointment_type,
       appointment_date, start_time, appointment_status, late_by_minutes)
    VALUES
      (${ORG_ID}, ${branchId}, ${PATIENT_ID}, ${physioId}, 'session',
       ${date}::date, '09:00', 'completed', ${lateBy})
    RETURNING id
  `);
  insertedApptIds.push(Number((r as any).rows[0].id));
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);


  // The physio routes are mounted behind `physioFeatureGuard`, which
  // 403s when `org_settings.physio_module_enabled` is false. Flip it
  // on for our test org so the gate falls through to the route.
  disablePhysio = await enablePhysioForOrg(ORG_ID);

  await insertBranch(BRANCH_A, `PHY-LC-A-${TAG}`, `Physio Late Branch A ${TAG}`);
  await insertBranch(BRANCH_B, `PHY-LC-B-${TAG}`, `Physio Late Branch B ${TAG}`);

  // Branch A — caller's branch. Two therapists, 4 late appointments
  // total across 4 distinct days inside the default 14-day trend
  // window. A1 is the "worst offender" (3 late, 45 min), A2 has a
  // single small late (1 late, 5 min).
  await insertLateAppt(BRANCH_A, PHYSIO_A1, 5, 10);
  await insertLateAppt(BRANCH_A, PHYSIO_A1, 3, 15);
  await insertLateAppt(BRANCH_A, PHYSIO_A1, 1, 20);
  await insertLateAppt(BRANCH_A, PHYSIO_A2, 2, 5);

  // Branch B — other branch, same org. 5 late appointments by a
  // third therapist (B1) on 5 different days. None of these may
  // appear in branch A's rollup.
  await insertLateAppt(BRANCH_B, PHYSIO_B1, 4, 30);
  await insertLateAppt(BRANCH_B, PHYSIO_B1, 6, 30);
  await insertLateAppt(BRANCH_B, PHYSIO_B1, 8, 30);
  await insertLateAppt(BRANCH_B, PHYSIO_B1, 10, 30);
  await insertLateAppt(BRANCH_B, PHYSIO_B1, 12, 30);

  // Auth users + sessions. The branch-A user gets `physiotherapist`
  // (a non-admin role) so getUserBranchScope falls back to
  // `auth_users.branch_id`. The org-admin user gets the all-branches
  // shortcut directly in resolveRequestBranchScope.
  await insertUser(USER_BRANCH_A, `phylc-a-${TAG}`, "physiotherapist", BRANCH_A);
  await insertUser(USER_ORG_ADMIN, `phylc-org-${TAG}`, "org_admin", null);
  branchASessionId = await insertSession(USER_BRANCH_A, BRANCH_A);
  orgAdminSessionId = await insertSession(USER_ORG_ADMIN, null);

  branchAToken = jwt.sign(
    {
      userId: USER_BRANCH_A,
      username: `phylc-a-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_A,
      orgId: ORG_ID,
      sessionId: branchASessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
  orgAdminToken = jwt.sign(
    {
      userId: USER_ORG_ADMIN,
      username: `phylc-org-${TAG}`,
      role: "org_admin",
      branchId: null,
      orgId: ORG_ID,
      sessionId: orgAdminSessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

afterAll(async () => {
  // Belt-and-braces: delete any row scoped to our test org so a
  // previously aborted run can't leak into the next one.
  await db
    .execute(sql`DELETE FROM physio_appointments WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
  await disablePhysio();
  await db
    .execute(sql`DELETE FROM auth_sessions WHERE id IN (${branchASessionId}, ${orgAdminSessionId});`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM auth_users WHERE id IN (${USER_BRANCH_A}, ${USER_ORG_ADMIN});`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM auth_branches WHERE id IN (${BRANCH_A}, ${BRANCH_B});`)
    .catch(() => {});
});

// Build a `from` 14 days back from today so byTherapist's date window
// covers every seeded row (the endpoint's default `from = to = today`
// would only return rows on today's date — fine for production but
// useless for asserting branch isolation across multiple days).
function defaultRangeQuery(): { from: string; to: string; trendDays: number } {
  const to = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 13 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  return { from, to, trendDays: 14 };
}

describe("Task #1194 — /physio/reports/late-checkins branch isolation", () => {
  it("branch-scoped therapist sees only their own branch in byTherapist and trend.byDay", async () => {
    const res = await request()
      .get("/api/physio/reports/late-checkins")
      .query(defaultRangeQuery())
      .set("Authorization", `Bearer ${branchAToken}`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Array.isArray(res.body.byTherapist)).toBe(true);
    expect(res.body.trend && Array.isArray(res.body.trend.byDay)).toBe(true);

    // byTherapist: ONLY branch A's two therapists may appear, with
    // exactly the late counts/minutes we seeded. If branch B's rows
    // leaked, PHYSIO_B1 would show up here (and the row count would
    // jump from 2 to 3).
    const byTherapist = res.body.byTherapist as Array<{
      physioId: number | null;
      lateCount: number;
      totalMinutes: number;
    }>;
    const therapistIds = byTherapist.map((r) => r.physioId).sort();
    expect(therapistIds).toEqual([PHYSIO_A1, PHYSIO_A2].sort());
    expect(byTherapist).toContainEqual({
      physioId: PHYSIO_A1,
      physioName: null,
      lateCount: 3,
      totalMinutes: 45,
    });
    expect(byTherapist).toContainEqual({
      physioId: PHYSIO_A2,
      physioName: null,
      lateCount: 1,
      totalMinutes: 5,
    });

    // trend.byDay: ONLY branch A's 4 distinct days may appear, and
    // their totals must equal branch A's seed (4 late, 50 min). If
    // branch B leaked, both the day count and the totals would jump.
    const byDay = res.body.trend.byDay as Array<{
      date: string;
      lateCount: number;
      totalMinutes: number;
    }>;
    expect(byDay).toHaveLength(4);
    const dayLateSum = byDay.reduce((s, d) => s + d.lateCount, 0);
    const dayMinutesSum = byDay.reduce((s, d) => s + d.totalMinutes, 0);
    expect(dayLateSum).toBe(4);
    expect(dayMinutesSum).toBe(50);

    // Task #1272 — trend.byTherapistDay powers the dashboard sparkline
    // following the active therapist filter. It must be branch-scoped
    // too: only branch A's two therapists may appear (A1 on 3 distinct
    // days, A2 on 1), never branch B's PHYSIO_B1.
    const byTherapistDay = res.body.trend.byTherapistDay as Array<{
      physioId: number | null;
      date: string;
      lateCount: number;
      totalMinutes: number;
    }>;
    expect(Array.isArray(byTherapistDay)).toBe(true);
    const tdPhysioIds = [...new Set(byTherapistDay.map((r) => r.physioId))].sort();
    expect(tdPhysioIds).toEqual([PHYSIO_A1, PHYSIO_A2].sort());
    const a1Days = byTherapistDay.filter((r) => r.physioId === PHYSIO_A1);
    const a2Days = byTherapistDay.filter((r) => r.physioId === PHYSIO_A2);
    expect(a1Days).toHaveLength(3);
    expect(a1Days.reduce((s, d) => s + d.lateCount, 0)).toBe(3);
    expect(a1Days.reduce((s, d) => s + d.totalMinutes, 0)).toBe(45);
    expect(a2Days).toHaveLength(1);
    expect(a2Days[0]).toMatchObject({ lateCount: 1, totalMinutes: 5 });
  });

  it("org_admin sees both branches merged in byTherapist and trend.byDay", async () => {
    const res = await request()
      .get("/api/physio/reports/late-checkins")
      .query(defaultRangeQuery())
      .set("Authorization", `Bearer ${orgAdminToken}`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);

    // byTherapist: all three therapists from both branches must
    // appear, proving the branch filter is the only thing scoping
    // the result (and not, say, an org-id mismatch swallowing rows).
    const byTherapist = res.body.byTherapist as Array<{
      physioId: number | null;
      lateCount: number;
      totalMinutes: number;
    }>;
    const therapistIds = byTherapist.map((r) => r.physioId).sort();
    expect(therapistIds).toEqual([PHYSIO_A1, PHYSIO_A2, PHYSIO_B1].sort());
    expect(byTherapist).toContainEqual({
      physioId: PHYSIO_B1,
      physioName: null,
      lateCount: 5,
      totalMinutes: 150,
    });

    // trend.byDay: A's 4 distinct days + B's 5 distinct days = 9.
    // Totals must equal A (4 late, 50 min) + B (5 late, 150 min).
    const byDay = res.body.trend.byDay as Array<{
      date: string;
      lateCount: number;
      totalMinutes: number;
    }>;
    expect(byDay).toHaveLength(9);
    const dayLateSum = byDay.reduce((s, d) => s + d.lateCount, 0);
    const dayMinutesSum = byDay.reduce((s, d) => s + d.totalMinutes, 0);
    expect(dayLateSum).toBe(9);
    expect(dayMinutesSum).toBe(200);

    // Task #1272 — trend.byTherapistDay merges both branches for an
    // org admin: A1 (3 days) + A2 (1 day) + B1 (5 days) = 9 rows, and
    // the per-therapist totals must equal each therapist's seed.
    const byTherapistDay = res.body.trend.byTherapistDay as Array<{
      physioId: number | null;
      date: string;
      lateCount: number;
      totalMinutes: number;
    }>;
    expect(byTherapistDay).toHaveLength(9);
    const tdPhysioIds = [...new Set(byTherapistDay.map((r) => r.physioId))].sort();
    expect(tdPhysioIds).toEqual([PHYSIO_A1, PHYSIO_A2, PHYSIO_B1].sort());
    const b1Days = byTherapistDay.filter((r) => r.physioId === PHYSIO_B1);
    expect(b1Days).toHaveLength(5);
    expect(b1Days.reduce((s, d) => s + d.lateCount, 0)).toBe(5);
    expect(b1Days.reduce((s, d) => s + d.totalMinutes, 0)).toBe(150);
  });
});
