/**
 * Physiotherapy discharge letter — print/email integration tests
 * (Task #1090).
 *
 * Covers the two `/physio/discharge/:id/{letter,email-letter}` routes
 * end-to-end against a real Postgres + supertest, with the SMTP
 * transport stubbed so no actual mail is sent. Fixtures are namespaced
 * into the 1_090_xxx ID range so cleanup is precise and we don't
 * collide with sibling tests.
 *
 * What we assert:
 *   • GET letter — happy-path HTML/text generation (brand header,
 *     patient name + MRN, episode + diagnosis, outcome summary,
 *     recommendations) plus the recipient resolution payload
 *     (patient + referring doctor, including their resolved emails).
 *   • GET letter — 422 ASSESSMENT_INCOMPLETE when the `outcome_summary`
 *     is blank, mirroring the server-side gate the UI checkbox copies.
 *   • POST email-letter — 503 EMAIL_NOT_CONFIGURED when SMTP env vars
 *     aren't set (per-call override of `isEmailConfigured`).
 *   • POST email-letter — 422 MISSING_RECIPIENT_EMAIL when the only
 *     ticked recipient (`toPatient`) has no email on file and no
 *     additionalEmails fall back.
 *   • POST email-letter — 400 INVALID_EMAIL when an additionalEmails
 *     entry doesn't look like an email address.
 *   • POST email-letter — 400 NO_RECIPIENTS when nothing was ticked
 *     and no extras supplied.
 *   • POST email-letter — happy-path 200: `sendMail` is called exactly
 *     once with the deduped lower-cased union of patient + referring
 *     doctor + extras, and the response surfaces the resolved
 *     recipients list.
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

import { ensurePhysioTables } from "../services/physio/bootstrap";
import { updatePhysioSettings } from "../services/physio/settings";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1090_${process.pid}`;

const ORG_ID = 1_090_001;
const BRANCH_ID = 1_090_991;
const DEPT_ID = 1_090_501;
const REFERRING_DOC_ID = 1_090_701;
const PHYSIO_DOC_ID = 1_090_702;
const PATIENT_ID = 1_090_801;
const USER_ID = 1_090_601;

let app: any;
let request: any;
let token = "";
let sessionId = 0;
let brandName = "Test Clinic";

// IDs of rows we create per-test so afterEach can clean them up
// without leaking across tests.
let episodeId = 0;
let referralId = 0;
let dischargeId = 0;

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();

  // The original org_settings table was a single-row config and didn't
  // have an `org_id` column. Multi-tenant addons (physio, mch, vc) all
  // expect to read/write per-org rows keyed on org_id, so make sure
  // the column + uniqueness exist before seeding. ALTER ... IF NOT
  // EXISTS makes this safe to run on every test boot.
  await db.execute(sql`
    ALTER TABLE org_settings
      ADD COLUMN IF NOT EXISTS org_id INTEGER;
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS org_settings_org_id_uq
      ON org_settings(org_id);
  `);

  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Test Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);

  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, email, license_number, is_available, org_id)
    VALUES (${REFERRING_DOC_ID}, 'Refer', 'Ringer', 'Orthopaedics', ${DEPT_ID}, '+10000001090',
            ${`refer-${TAG}@test.local`}, ${`REF-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, email, license_number, is_available, org_id)
    VALUES (${PHYSIO_DOC_ID}, 'Phys', 'IO', 'Physiotherapy', ${DEPT_ID}, '+10000001091',
            NULL, ${`PHY-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);

  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`PHY-MRN-${TAG}`}, 'Pat', 'Test', '1990-01-01',
            'other', '+19999991090', ${`pat-${TAG}@test.local`}, 'active')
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
  // letter builder. We don't want to stomp on whatever brand fixture
  // other tests rely on, so insert one only if no org-scope row
  // exists, then capture the resolved brand name for assertions.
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
    brandName = "Test Clinic";
  } else {
    const spec = (existing as any).rows[0].spec ?? {};
    brandName = typeof spec.brandName === "string" && spec.brandName.length > 0
      ? spec.brandName
      : "MedCore Hospital";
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

interface DischargeOptions {
  outcomeSummary?: string | null;
  letterSent?: boolean;
}

async function createDischarge(opts: DischargeOptions = {}): Promise<void> {
  const { outcomeSummary = "Returned to running pain-free.", letterSent = false } = opts;
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_discharge_assessments
      (org_id, episode_id, patient_id, physio_id, discharge_reason,
       total_sessions_attended, final_pain_score, outcome_summary,
       goals_achieved, recommendations, discharge_hep_prescribed,
       return_if_needed, discharge_letter_sent)
    VALUES
      (${ORG_ID}, ${episodeId}, ${PATIENT_ID}, ${PHYSIO_DOC_ID}, 'goals_met',
       12, 2, ${outcomeSummary},
       ${JSON.stringify(["Walk pain-free", "Climb stairs"])}::jsonb, ${"Continue HEP for 4 weeks."},
       true, true, ${letterSent})
    RETURNING id
  `);
  dischargeId = (r as any).rows[0].id;
}

async function clearPerTestState(): Promise<void> {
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

  // Auth user + active session are required by the JWT middleware,
  // which looks up `auth_sessions` by sessionId on every request. The
  // user FKs into `auth_branches` so seed that first.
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
  // Reset patient email to a known value before each test (one test
  // nulls it out to exercise MISSING_RECIPIENT_EMAIL).
  await db.execute(sql`
    UPDATE patients SET email = ${`pat-${TAG}@test.local`} WHERE id = ${PATIENT_ID};
  `);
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

describe("Task #1090 — GET /physio/discharge/:id/letter", () => {
  it("renders branded HTML/text with patient + referring doctor recipient resolution", async () => {
    await createReferralAndEpisode();
    await createDischarge();

    const res = await request()
      .get(`/api/physio/discharge/${dischargeId}/letter`)
      .set("Authorization", auth());

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(typeof res.body.html).toBe("string");
    expect(typeof res.body.text).toBe("string");

    // Brand header, patient identity, episode metadata.
    expect(res.body.html).toContain(brandName);
    expect(res.body.html).toContain("Pat Test");
    expect(res.body.html).toContain(`PHY-MRN-${TAG}`);
    expect(res.body.html).toContain("Post-op ACL reconstruction");
    // Free-text fields rendered into the body.
    expect(res.body.html).toContain("Returned to running pain-free.");
    expect(res.body.html).toContain("Continue HEP for 4 weeks.");
    // Goals achieved bullet.
    expect(res.body.html).toContain("Walk pain-free");
    // Discharge reason mapped to its label.
    expect(res.body.html).toContain("Goals met");
    // Referring doctor surfaced in the "Copy to" footer.
    expect(res.body.html).toContain("Dr. Refer Ringer");

    // Plain-text mirror has the key fields too.
    expect(res.body.text).toContain(brandName);
    expect(res.body.text).toContain("Pat Test");
    expect(res.body.text).toContain("Goals met");
    expect(res.body.text).toContain("Returned to running pain-free.");

    expect(res.body.subject).toBe(
      `${brandName}: Physiotherapy discharge letter — Pat Test`,
    );

    // Recipient resolution: patient + referring doctor, with emails.
    expect(res.body.recipients.patient).toEqual({
      name: "Pat Test",
      email: `pat-${TAG}@test.local`,
    });
    expect(res.body.recipients.referringDoctor).toEqual({
      name: "Dr. Refer Ringer",
      email: `refer-${TAG}@test.local`,
    });
  });

  it("escapes user-supplied free-text to prevent HTML injection", async () => {
    await createReferralAndEpisode();
    await createDischarge({ outcomeSummary: "<script>alert(1)</script> finished" });

    const res = await request()
      .get(`/api/physio/discharge/${dischargeId}/letter`)
      .set("Authorization", auth());

    expect(res.status).toBe(200);
    // Escaped form is present, raw form is not.
    expect(res.body.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(res.body.html).not.toContain("<script>alert(1)</script>");
  });

  it("returns 422 ASSESSMENT_INCOMPLETE when outcome_summary is blank", async () => {
    await createReferralAndEpisode();
    await createDischarge({ outcomeSummary: null });

    const res = await request()
      .get(`/api/physio/discharge/${dischargeId}/letter`)
      .set("Authorization", auth());

    expect(res.status).toBe(422);
    expect(res.body.code).toBe("ASSESSMENT_INCOMPLETE");
  });
});

describe("Task #1090 — POST /physio/discharge/:id/email-letter", () => {
  it("returns 503 EMAIL_NOT_CONFIGURED when SMTP isn't set up", async () => {
    await createReferralAndEpisode();
    await createDischarge();
    isEmailConfiguredMock.mockReturnValue(false);

    const res = await request()
      .post(`/api/physio/discharge/${dischargeId}/email-letter`)
      .set("Authorization", auth())
      .send({ toPatient: true });

    expect(res.status).toBe(503);
    expect(res.body.code).toBe("EMAIL_NOT_CONFIGURED");
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("returns 422 MISSING_RECIPIENT_EMAIL when the ticked recipient has no email", async () => {
    await createReferralAndEpisode();
    await createDischarge();
    // Patient on the discharge has no email.
    await db.execute(sql`UPDATE patients SET email = NULL WHERE id = ${PATIENT_ID};`);

    const res = await request()
      .post(`/api/physio/discharge/${dischargeId}/email-letter`)
      .set("Authorization", auth())
      .send({ toPatient: true });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe("MISSING_RECIPIENT_EMAIL");
    expect(res.body.missing).toEqual(["patient"]);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("returns 400 INVALID_EMAIL when additionalEmails contains a malformed address", async () => {
    await createReferralAndEpisode();
    await createDischarge();

    const res = await request()
      .post(`/api/physio/discharge/${dischargeId}/email-letter`)
      .set("Authorization", auth())
      .send({ additionalEmails: ["not-an-email"] });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_EMAIL");
    expect(res.body.email).toBe("not-an-email");
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("returns 400 NO_RECIPIENTS when nothing is ticked and no extras supplied", async () => {
    await createReferralAndEpisode();
    await createDischarge();

    const res = await request()
      .post(`/api/physio/discharge/${dischargeId}/email-letter`)
      .set("Authorization", auth())
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("NO_RECIPIENTS");
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("happy path — sends one mail with deduped lowercased recipients", async () => {
    await createReferralAndEpisode();
    await createDischarge();

    const res = await request()
      .post(`/api/physio/discharge/${dischargeId}/email-letter`)
      .set("Authorization", auth())
      .send({
        toPatient: true,
        toReferringDoctor: true,
        // Same patient email re-pasted in mixed case + a fresh extra:
        // the dedupe step should collapse it down to one address.
        additionalEmails: [
          `Pat-${TAG}@TEST.LOCAL`,
          `extra-${TAG}@test.local`,
          "  ",
        ],
      });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.sent).toBe(true);
    expect(res.body.missing).toEqual([]);

    const expectedTo = [
      `pat-${TAG}@test.local`,
      `refer-${TAG}@test.local`,
      `extra-${TAG}@test.local`,
    ];
    expect(res.body.recipients.sort()).toEqual([...expectedTo].sort());

    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const firstCall = sendMailMock.mock.calls[0] as unknown as [
      { to: string[]; subject: string; text: string; html: string },
    ];
    const sent = firstCall[0];
    expect(sent.to.sort()).toEqual([...expectedTo].sort());
    expect(sent.subject).toBe(
      `${brandName}: Physiotherapy discharge letter — Pat Test`,
    );
    expect(sent.text).toContain("Pat Test");
    expect(sent.html).toContain(brandName);
  });
});
