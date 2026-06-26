/**
 * Physiotherapy summary report — branch-isolation regression test
 * (Task #1271).
 *
 * `GET /api/physio/reports/summary` powers the main KPI tile on the
 * Physio dashboard. Unlike the dedicated late check-ins rollup (pinned
 * by Task #1194), the summary card stitches together FIVE independent
 * branch-scoped aggregates — referrals, episodes, sessions, discharges,
 * and adverse-reaction alerts — each applying the caller's branch scope
 * to its own table via `branchAnd(...)`. If any one of those subqueries
 * drops or drifts its branch clause, a branch-scoped lead would silently
 * see another branch's counts folded into their summary tile. None of
 * those aggregates had an integration test before this one.
 *
 * What this test seeds (org-namespaced so cleanup is precise):
 *   • Branch A (caller's branch):
 *       referrals — 2 pending, 1 accepted, 1 in_progress (4 new in period)
 *       episodes  — 2 active, 1 discharged, 1 on_hold
 *       sessions  — 3 present (one adverse), 1 no_show, 1 cancelled
 *   • Branch B (other branch, same org):
 *       referrals — 3 pending, 1 accepted (4 new in period)
 *       episodes  — 1 active
 *       sessions  — 2 present (one adverse), 2 no_show
 *
 * What this test asserts:
 *   • A branch-scoped physiotherapist sees ONLY branch A's counts on
 *     every section of the response (referrals, episodes, sessions,
 *     safety alerts). Branch B's rows must never appear.
 *   • An org_admin sees the union of both branches across every section,
 *     proving the branch filter — not an org-id mismatch — is what
 *     scopes the branch-A caller's view.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1271_${process.pid}`;

// Namespaced into the 1_271_xxx range so cleanup is precise and we don't
// collide with sibling physio test fixtures.
const ORG_ID = 1_271_001;
const BRANCH_A = 1_271_991;
const BRANCH_B = 1_271_992;
const PHYSIO_A = 1_271_701;
const PHYSIO_B = 1_271_702;
const PATIENT_ID = 1_271_801;
const USER_BRANCH_A = 1_271_601;
const USER_ORG_ADMIN = 1_271_602;

let app: any;
let request: any;
let branchAToken = "";
let orgAdminToken = "";
let branchASessionId = 0;
let orgAdminSessionId = 0;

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

async function insertReferral(branchId: number, status: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO physio_referrals
      (org_id, branch_id, patient_id, referral_source, urgency, referral_status, created_at)
    VALUES
      (${ORG_ID}, ${branchId}, ${PATIENT_ID}, 'opd', 'routine', ${status}, NOW())
  `);
}

async function insertEpisode(branchId: number, status: string): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status, start_date)
    VALUES
      (${ORG_ID}, ${branchId}, ${PATIENT_ID}, 'outpatient', ${status}, CURRENT_DATE)
    RETURNING id
  `);
  return Number((r as any).rows[0].id);
}

async function insertSessionNote(
  branchId: number,
  episodeId: number,
  physioId: number,
  attendance: string,
  painScore: number | null,
  adverse: boolean,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO physio_session_notes
      (org_id, branch_id, episode_id, patient_id, physio_id, session_date,
       attendance_status, pain_score, adverse_reaction)
    VALUES
      (${ORG_ID}, ${branchId}, ${episodeId}, ${PATIENT_ID}, ${physioId}, CURRENT_DATE,
       ${attendance}, ${painScore}, ${adverse})
  `);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // The physio routes are mounted behind `physioFeatureGuard`, which 403s
  // when `org_settings.physio_module_enabled` is false. Flip it on for our
  // test org so the gate falls through to the route.
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled)
    VALUES (${ORG_ID}, TRUE)
    ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = TRUE
  `);

  await insertBranch(BRANCH_A, `PHY-SUM-A-${TAG}`, `Physio Summary Branch A ${TAG}`);
  await insertBranch(BRANCH_B, `PHY-SUM-B-${TAG}`, `Physio Summary Branch B ${TAG}`);

  // ── Branch A — caller's branch ──────────────────────────────────
  // Referrals: 2 pending, 1 accepted, 1 in_progress (all new in period).
  await insertReferral(BRANCH_A, "pending");
  await insertReferral(BRANCH_A, "pending");
  await insertReferral(BRANCH_A, "accepted");
  await insertReferral(BRANCH_A, "in_progress");
  // Episodes: 2 active, 1 discharged, 1 on_hold.
  const epA1 = await insertEpisode(BRANCH_A, "active");
  await insertEpisode(BRANCH_A, "active");
  await insertEpisode(BRANCH_A, "discharged");
  await insertEpisode(BRANCH_A, "on_hold");
  // Sessions: 3 present (one with adverse reaction), 1 no_show, 1 cancelled.
  await insertSessionNote(BRANCH_A, epA1, PHYSIO_A, "present", 4, false);
  await insertSessionNote(BRANCH_A, epA1, PHYSIO_A, "present", 4, false);
  await insertSessionNote(BRANCH_A, epA1, PHYSIO_A, "present", 4, true);
  await insertSessionNote(BRANCH_A, epA1, PHYSIO_A, "no_show", null, false);
  await insertSessionNote(BRANCH_A, epA1, PHYSIO_A, "cancelled", null, false);

  // ── Branch B — other branch, same org ───────────────────────────
  // Referrals: 3 pending, 1 accepted (all new in period).
  await insertReferral(BRANCH_B, "pending");
  await insertReferral(BRANCH_B, "pending");
  await insertReferral(BRANCH_B, "pending");
  await insertReferral(BRANCH_B, "accepted");
  // Episodes: 1 active.
  const epB1 = await insertEpisode(BRANCH_B, "active");
  // Sessions: 2 present (one with adverse reaction), 2 no_show.
  await insertSessionNote(BRANCH_B, epB1, PHYSIO_B, "present", 6, false);
  await insertSessionNote(BRANCH_B, epB1, PHYSIO_B, "present", 6, true);
  await insertSessionNote(BRANCH_B, epB1, PHYSIO_B, "no_show", null, false);
  await insertSessionNote(BRANCH_B, epB1, PHYSIO_B, "no_show", null, false);

  // Auth users + sessions. The branch-A user gets `physiotherapist` (a
  // non-admin role) so getUserBranchScope falls back to
  // `auth_users.branch_id`. The org-admin user gets the all-branches
  // shortcut directly in resolveRequestBranchScope.
  await insertUser(USER_BRANCH_A, `physum-a-${TAG}`, "physiotherapist", BRANCH_A);
  await insertUser(USER_ORG_ADMIN, `physum-org-${TAG}`, "org_admin", null);
  branchASessionId = await insertSession(USER_BRANCH_A, BRANCH_A);
  orgAdminSessionId = await insertSession(USER_ORG_ADMIN, null);

  branchAToken = jwt.sign(
    {
      userId: USER_BRANCH_A,
      username: `physum-a-${TAG}`,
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
      username: `physum-org-${TAG}`,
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
  // Belt-and-braces: delete any row scoped to our test org so a previously
  // aborted run can't leak into the next one.
  await db
    .execute(sql`DELETE FROM physio_session_notes WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM physio_referrals WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM org_settings WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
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

describe("Task #1271 — /physio/reports/summary branch isolation", () => {
  it("branch-scoped therapist sees only their own branch's counts on every section", async () => {
    const res = await request()
      .get("/api/physio/reports/summary")
      .set("Authorization", `Bearer ${branchAToken}`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);

    // referrals — only branch A's 2 pending / 1 accepted / 1 in_progress.
    // If branch B leaked, pending would jump to 5 and accepted to 2.
    expect(res.body.referrals).toMatchObject({
      pending: 2,
      accepted: 1,
      inProgress: 1,
      newInPeriod: 4,
    });

    // episodes — only branch A's 2 active / 1 discharged / 1 on_hold.
    expect(res.body.episodes).toMatchObject({
      active: 2,
      discharged: 1,
      onHold: 1,
    });

    // sessions — only branch A's 3 present / 1 no_show / 1 cancelled (total 5).
    expect(res.body.sessions).toMatchObject({
      total: 5,
      attended: 3,
      noShows: 1,
      cancelled: 1,
    });

    // safety alerts — only branch A's single adverse-reaction session.
    expect(res.body.safety).toMatchObject({ openAlerts: 1 });
  });

  it("org_admin sees both branches merged on every section", async () => {
    const res = await request()
      .get("/api/physio/reports/summary")
      .set("Authorization", `Bearer ${orgAdminToken}`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);

    // referrals — union: 2+3 pending, 1+1 accepted, 1 in_progress, 8 new.
    expect(res.body.referrals).toMatchObject({
      pending: 5,
      accepted: 2,
      inProgress: 1,
      newInPeriod: 8,
    });

    // episodes — union: 2+1 active, 1 discharged, 1 on_hold.
    expect(res.body.episodes).toMatchObject({
      active: 3,
      discharged: 1,
      onHold: 1,
    });

    // sessions — union: 3+2 present, 1+2 no_show, 1 cancelled (total 9).
    expect(res.body.sessions).toMatchObject({
      total: 9,
      attended: 5,
      noShows: 3,
      cancelled: 1,
    });

    // safety alerts — union: branch A's + branch B's adverse-reaction sessions.
    expect(res.body.safety).toMatchObject({ openAlerts: 2 });
  });
});
