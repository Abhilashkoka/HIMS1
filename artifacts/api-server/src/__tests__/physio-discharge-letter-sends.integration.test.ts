/**
 * Physiotherapy discharge-letter email audit trail — regression test.
 *
 * Emailing a discharge letter must record exactly one audit row in
 * `physio_discharge_letter_sends` per send attempt (NOT per recipient),
 * capturing the structured `recipients` jsonb (role/name/email), the
 * deduped `recipient_emails`, and the success/failure outcome — so the
 * discharge screen can show who was already emailed and clinicians can
 * avoid double-sending. Nothing guarded that behaviour, so a refactor
 * of the `email-letter` route could silently drop the audit insert.
 *
 * Against a real Postgres + supertest (SMTP transport stubbed) we:
 *   • POST `/physio/discharge/:id/email-letter` and assert it inserts a
 *     row with the right `recipients` roles/emails, `success = true`,
 *     and that `GET .../letter-sends` returns it newest-first;
 *   • force `sendMail` to throw and assert the route records a row with
 *     `success = false` and a non-empty `error_message`.
 *
 * Fixtures are namespaced into the 1_101_xxx ID range so cleanup is
 * precise and we don't collide with the sibling 1_090 / 1_100 suites.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// IMPORTANT: the email mock must be hoisted *before* `app` is imported
// (Vitest already hoists `vi.mock`, but we read these fns from
// `../services/email` after import so per-test overrides work).
const isEmailConfiguredMock = vi.fn((): boolean => true);
const sendMailMock = vi.fn(async (_msg: unknown): Promise<boolean> => true);

vi.mock("../services/email", () => ({
  isEmailConfigured: () => isEmailConfiguredMock(),
  sendMail: (msg: unknown) => sendMailMock(msg),
  getMailTransport: () => null,
}));

import { updatePhysioSettings } from "../services/physio/settings";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1101_${process.pid}`;

const ORG_ID = 1_101_001;
const BRANCH_ID = 1_101_991;
const DEPT_ID = 1_101_501;
const REFERRING_DOC_ID = 1_101_701;
const PHYSIO_DOC_ID = 1_101_702;
const PATIENT_ID = 1_101_801;
const USER_ID = 1_101_601;

const PATIENT_EMAIL = `pat-${TAG}@test.local`;
const REFERRING_EMAIL = `refer-${TAG}@test.local`;

let app: any;
let request: any;
let token = "";
let sessionId = 0;

let episodeId = 0;
let referralId = 0;
let dischargeId = 0;

async function seedFixtures(): Promise<void> {
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Test Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);

  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, email, license_number, is_available, org_id)
    VALUES (${REFERRING_DOC_ID}, 'Refer', 'Ringer', 'Orthopaedics', ${DEPT_ID}, '+10000001101',
            ${REFERRING_EMAIL}, ${`REF-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, email, license_number, is_available, org_id)
    VALUES (${PHYSIO_DOC_ID}, 'Phys', 'IO', 'Physiotherapy', ${DEPT_ID}, '+10000001102',
            NULL, ${`PHY-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);

  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`PHY-MRN-${TAG}`}, 'Pat', 'Test', '1990-01-01',
            'other', '+19999991101', ${PATIENT_EMAIL}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);

  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await updatePhysioSettings(ORG_ID, {
    physioModuleEnabled: true,
    actingUserId: USER_ID,
  });

  // Brand name is read from `branding_settings` by the discharge
  // letter builder. Don't stomp on whatever brand fixture other tests
  // rely on — insert one only if no org-scope row exists.
  const existing = await db.execute<{ id: number; spec: any }>(sql`
    SELECT id, spec FROM branding_settings
     WHERE scope = 'organization' AND scope_id IS NULL
     LIMIT 1
  `);
  if ((existing as any).rows.length === 0) {
    await db.execute(sql`
      INSERT INTO branding_settings (scope, scope_id, spec, locked, updated_at)
      VALUES ('organization', NULL,
              ${JSON.stringify({ brandName: "Test Clinic", brandTagline: "Care for all", primary: "#1A8FCF" })}::jsonb,
              false, NOW())
    `);
  }
}

async function createReferralAndEpisode(): Promise<void> {
  const ref = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_referrals
      (org_id, branch_id, patient_id, referral_source, referring_doctor_id, referral_status, urgency, diagnosis)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, 'opd', ${REFERRING_DOC_ID}, 'accepted', 'routine',
       ${"Post-op ACL reconstruction"})
    RETURNING id
  `);
  referralId = (ref as any).rows[0].id;

  const ep = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, referral_id, episode_type, episode_status,
       start_date, primary_physio_id, diagnosis, total_sessions_planned, sessions_completed)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, ${referralId}, 'outpatient', 'discharged',
       CURRENT_DATE - INTERVAL '30 days', ${PHYSIO_DOC_ID},
       ${"Post-op ACL reconstruction"}, 14, 12)
    RETURNING id
  `);
  episodeId = (ep as any).rows[0].id;
}

async function createDischarge(): Promise<void> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_discharge_assessments
      (org_id, episode_id, patient_id, physio_id, discharge_reason,
       total_sessions_attended, final_pain_score, outcome_summary,
       goals_achieved, recommendations, discharge_hep_prescribed,
       return_if_needed, discharge_letter_sent, discharge_date)
    VALUES
      (${ORG_ID}, ${episodeId}, ${PATIENT_ID}, ${PHYSIO_DOC_ID}, 'goals_met',
       12, 2, ${"Returned to running pain-free."},
       ${JSON.stringify(["Walk pain-free", "Climb stairs"])}::jsonb, ${"Continue HEP for 4 weeks."},
       true, true, false, '2026-06-21')
    RETURNING id
  `);
  dischargeId = (r as any).rows[0].id;
}

async function clearPerTestState(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_discharge_letter_sends WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_discharge_assessments WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_referrals WHERE org_id = ${ORG_ID};`);
  episodeId = 0;
  referralId = 0;
  dischargeId = 0;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
  await seedFixtures();

  await db.execute(sql`
    INSERT INTO auth_branches (id, code, name, branch_type, is_active)
    VALUES (${BRANCH_ID}, ${`PHY-BR-${TAG}`}, ${`Physio Test Branch ${TAG}`}, 'branch', true)
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO auth_users (id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${USER_ID}, ${`phy-${TAG}`}, 'x', 'Physio Test', 'physiotherapist',
            ${BRANCH_ID}, true)
    ON CONFLICT (id) DO NOTHING;
  `);
  const sessRow = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${USER_ID}, ${BRANCH_ID}, NOW(), NOW() + INTERVAL '1 hour', true)
    RETURNING id
  `);
  sessionId = Number((sessRow as any).rows[0].id);

  token = jwt.sign(
    {
      userId: USER_ID,
      username: `phy-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_ID,
      orgId: ORG_ID,
      sessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

beforeEach(async () => {
  await clearPerTestState();
  isEmailConfiguredMock.mockReset();
  isEmailConfiguredMock.mockReturnValue(true);
  sendMailMock.mockReset();
  sendMailMock.mockResolvedValue(true);
});

afterAll(async () => {
  await clearPerTestState();
  await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId};`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_users WHERE id = ${USER_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM doctors WHERE id IN (${REFERRING_DOC_ID}, ${PHYSIO_DOC_ID});`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
});

const auth = () => `Bearer ${token}`;

describe("POST /physio/discharge/:id/email-letter — audit trail", () => {
  it("records a success row with structured recipients and lists it via letter-sends", async () => {
    await createReferralAndEpisode();
    await createDischarge();

    const res = await request()
      .post(`/api/physio/discharge/${dischargeId}/email-letter`)
      .set("Authorization", auth())
      .send({ toPatient: true, toReferringDoctor: true });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.sent).toBe(true);
    expect(sendMailMock).toHaveBeenCalledTimes(1);

    // One audit row per send attempt (not per recipient).
    const rows = await db.execute<{
      discharge_id: number;
      episode_id: number;
      recipients: any;
      recipient_emails: string[] | null;
      success: boolean;
      error_message: string | null;
      sent_by: number | null;
    }>(sql`
      SELECT discharge_id, episode_id, recipients, recipient_emails,
             success, error_message, sent_by
        FROM physio_discharge_letter_sends
       WHERE org_id = ${ORG_ID}
    `);
    expect((rows as any).rows).toHaveLength(1);
    const row = (rows as any).rows[0];

    expect(Number(row.discharge_id)).toBe(dischargeId);
    expect(Number(row.episode_id)).toBe(episodeId);
    expect(row.success).toBe(true);
    expect(row.error_message).toBeNull();
    expect(Number(row.sent_by)).toBe(USER_ID);

    // The structured recipients jsonb carries role/name/email per
    // recipient, so the UI can read back "to patient, to Dr Ringer".
    const recipients = (
      typeof row.recipients === "string" ? JSON.parse(row.recipients) : row.recipients
    ) as Array<{ role: string; name: string | null; email: string }>;
    const byRole = Object.fromEntries(recipients.map((r) => [r.role, r]));
    expect(byRole["patient"]).toMatchObject({ role: "patient", email: PATIENT_EMAIL });
    expect(byRole["patient"].name).toBe("Pat Test");
    expect(byRole["referring_doctor"]).toMatchObject({
      role: "referring_doctor",
      email: REFERRING_EMAIL,
    });
    expect(byRole["referring_doctor"].name).toBe("Dr. Refer Ringer");

    // The deduped send list holds both addresses.
    expect(row.recipient_emails).toEqual(
      expect.arrayContaining([PATIENT_EMAIL, REFERRING_EMAIL]),
    );

    // And the read-back endpoint surfaces the same row.
    const listRes = await request()
      .get(`/api/physio/discharge/${dischargeId}/letter-sends`)
      .set("Authorization", auth());
    expect(listRes.status, JSON.stringify(listRes.body)).toBe(200);
    expect(Array.isArray(listRes.body.sends)).toBe(true);
    expect(listRes.body.sends).toHaveLength(1);
    expect(listRes.body.sends[0]).toMatchObject({
      dischargeId,
      success: true,
    });
    expect(listRes.body.sends[0].recipients).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "patient", email: PATIENT_EMAIL }),
        expect.objectContaining({ role: "referring_doctor", email: REFERRING_EMAIL }),
      ]),
    );
  });

  it("returns multiple sends newest-first", async () => {
    await createReferralAndEpisode();
    await createDischarge();

    // First send — only the patient.
    const first = await request()
      .post(`/api/physio/discharge/${dischargeId}/email-letter`)
      .set("Authorization", auth())
      .send({ toPatient: true });
    expect(first.status, JSON.stringify(first.body)).toBe(200);

    // Nudge the clock so the second row sorts strictly after the first
    // even on coarse timestamp resolution.
    await db.execute(sql`
      UPDATE physio_discharge_letter_sends
         SET sent_at = sent_at - INTERVAL '1 minute'
       WHERE org_id = ${ORG_ID}
    `);

    // Second send — the referring doctor.
    const second = await request()
      .post(`/api/physio/discharge/${dischargeId}/email-letter`)
      .set("Authorization", auth())
      .send({ toReferringDoctor: true });
    expect(second.status, JSON.stringify(second.body)).toBe(200);

    const listRes = await request()
      .get(`/api/physio/discharge/${dischargeId}/letter-sends`)
      .set("Authorization", auth());
    expect(listRes.status, JSON.stringify(listRes.body)).toBe(200);
    expect(listRes.body.sends).toHaveLength(2);

    // Newest first: the referring-doctor send (most recent) leads.
    const [newest, oldest] = listRes.body.sends;
    expect(newest.recipients[0].role).toBe("referring_doctor");
    expect(oldest.recipients[0].role).toBe("patient");
    expect(new Date(newest.sentAt).getTime()).toBeGreaterThanOrEqual(
      new Date(oldest.sentAt).getTime(),
    );
  });

  it("records a failure row with an error_message when sendMail throws", async () => {
    await createReferralAndEpisode();
    await createDischarge();

    sendMailMock.mockRejectedValueOnce(new Error("SMTP connection refused"));

    const res = await request()
      .post(`/api/physio/discharge/${dischargeId}/email-letter`)
      .set("Authorization", auth())
      .send({ toPatient: true });

    // The route re-throws after logging, so the caller sees a 500.
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("PHYSIO_DISCHARGE_EMAIL_FAILED");

    const rows = await db.execute<{
      success: boolean;
      error_message: string | null;
    }>(sql`
      SELECT success, error_message
        FROM physio_discharge_letter_sends
       WHERE org_id = ${ORG_ID}
    `);
    expect((rows as any).rows).toHaveLength(1);
    const row = (rows as any).rows[0];
    expect(row.success).toBe(false);
    expect(typeof row.error_message).toBe("string");
    expect(row.error_message).toContain("SMTP connection refused");

    // The failure is also visible via the read-back endpoint.
    const listRes = await request()
      .get(`/api/physio/discharge/${dischargeId}/letter-sends`)
      .set("Authorization", auth());
    expect(listRes.status).toBe(200);
    expect(listRes.body.sends).toHaveLength(1);
    expect(listRes.body.sends[0]).toMatchObject({ success: false });
    expect(listRes.body.sends[0].errorMessage).toContain("SMTP connection refused");
  });
});
