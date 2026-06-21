/**
 * Physiotherapy HEP delivery integration test (Task #1077).
 *
 * Verifies that POST /api/physio/hep/:id/send actually dispatches the
 * patient-portal link instead of just flipping the `sent_to_patient`
 * flag. The matrix we cover:
 *   1. WhatsApp succeeds → SMS not invoked, audit row delivered=true,
 *      response.delivery.sentChannel === "whatsapp", URL points at
 *      /physio/portal/hep/<token>.
 *   2. WhatsApp fails → SMS fallback fires and delivers, audit logs
 *      both attempts, response.delivery.sentChannel === "sms".
 *   3. WhatsApp consent off but SMS consent on → WhatsApp is skipped
 *      (no provider call), SMS delivers.
 *   4. The endpoint stays idempotent so the "Resend link" button can
 *      call it again — second call still succeeds, appends a fresh
 *      audit row, and keeps `sent_to_patient` true.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";
import {
  setWhatsAppProvider,
  resetWhatsAppProvider,
} from "../services/vc/notifications-dispatcher";
import { setSmsProvider, resetSmsProvider } from "../services/vc/sms-provider";
import { signHepToken } from "../routes/physio-public";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1077_${process.pid}`;

const ORG_ID = 1_077_001;
const BRANCH_ID = 1_077_991;
const DOCTOR_ID = 1_077_701;
const PATIENT_ID = 1_077_801;
const DEPT_ID = 1_077_501;

let app: any;
let request: any;
let token = "";
let userId = 0;
let sessionId = 0;

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio HEP Send ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Phys', 'IO', 'Physiotherapy', ${DEPT_ID}, '+10000001077',
            ${`PHY-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status,
                          sms_consent, whatsapp_consent)
    VALUES (${PATIENT_ID}, ${`PHY-MRN-${TAG}`}, 'Asha', 'Patient', '1990-01-01',
            'other', '+19999991077', ${`p1077@test.local`}, 'active', true, true)
    ON CONFLICT (id) DO UPDATE SET
      sms_consent = EXCLUDED.sms_consent,
      whatsapp_consent = EXCLUDED.whatsapp_consent,
      phone = EXCLUDED.phone,
      first_name = EXCLUDED.first_name;
  `);
  // The /physio/* routers sit behind `physioFeatureGuard`, which 403s
  // with PHYSIO_MODULE_DISABLED unless the org has the addon turned on.
  // Upsert by org_id (the per-tenant key normalised in Task #1148) so the
  // gate lets the send route through. The JWT carries a null branchId, so
  // an empty physio_enabled_branches list passes the branch sub-check.
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled, physio_enabled_branches)
    VALUES (${ORG_ID}, true, '[]'::jsonb)
    ON CONFLICT (org_id) DO UPDATE
      SET physio_module_enabled  = EXCLUDED.physio_module_enabled,
          physio_enabled_branches = EXCLUDED.physio_enabled_branches
  `);
}

async function setPatientConsents(opts: { whatsapp: boolean; sms: boolean }): Promise<void> {
  await db.execute(sql`
    UPDATE patients
       SET whatsapp_consent = ${opts.whatsapp},
           sms_consent      = ${opts.sms}
     WHERE id = ${PATIENT_ID}
  `);
}

async function setPatientPhone(phone: string | null): Promise<void> {
  await db.execute(sql`
    UPDATE patients SET phone = ${phone} WHERE id = ${PATIENT_ID}
  `);
}

async function createEpisode(): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status, start_date, primary_physio_id)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, 'outpatient', 'active', CURRENT_DATE, ${DOCTOR_ID})
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function createHep(episodeId: number): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_hep_programs
      (org_id, episode_id, patient_id, physio_id, hep_name, hep_version, hep_status,
       sent_to_patient)
    VALUES
      (${ORG_ID}, ${episodeId}, ${PATIENT_ID}, ${DOCTOR_ID}, ${`Knee Recovery ${TAG}`},
       1, 'active', false)
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function clearOrgState(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_hep_compliance_logs
                        WHERE hep_id IN (SELECT id FROM physio_hep_programs WHERE org_id = ${ORG_ID});`);
  await db.execute(sql`DELETE FROM physio_hep_exercises
                        WHERE hep_id IN (SELECT id FROM physio_hep_programs WHERE org_id = ${ORG_ID});`);
  await db.execute(sql`DELETE FROM physio_hep_programs WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`);
}

async function fetchAuditRows(episodeId: number) {
  const r = await db.execute(sql`
    SELECT channel, delivered, message
      FROM physio_notifications_log
     WHERE org_id = ${ORG_ID}
       AND episode_id = ${episodeId}
       AND notification_type = 'physio_hep_sent'
     ORDER BY id ASC
  `);
  return (r as unknown as { rows: Array<{ channel: string; delivered: boolean; message: string | null }> }).rows;
}

beforeAll(async () => {
  // The dispatch helper falls back to REPLIT_DEV_DOMAIN if PUBLIC_BASE_URL
  // is unset, but tests should not depend on the host env so we pin one.
  process.env["PUBLIC_BASE_URL"] = "https://hep.test.local";
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
  await seedFixtures();

  // requireAuth needs a real auth_users + auth_sessions row backing the
  // JWT, so we provision one rather than minting an unbacked token.
  const u = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`phy-${TAG}`}, 'x', 'Physio Send', 'physiotherapist', NULL, true)
    RETURNING id
  `);
  userId = Number(u.rows[0]!.id);
  const s = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  sessionId = Number(s.rows[0]!.id);
  token = jwt.sign(
    {
      userId,
      username: `phy-${TAG}`,
      role: "physiotherapist",
      branchId: null,
      orgId: ORG_ID,
      sessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

beforeEach(async () => {
  await clearOrgState();
  await setPatientConsents({ whatsapp: true, sms: true });
  resetWhatsAppProvider();
  resetSmsProvider();
});

afterAll(async () => {
  resetWhatsAppProvider();
  resetSmsProvider();
  await clearOrgState();
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
});

describe("Task #1077 — physio HEP send dispatches patient link", () => {
  it("delivers via WhatsApp when consent + provider succeed", async () => {
    const episodeId = await createEpisode();
    const hepId = await createHep(episodeId);

    const wa = vi.fn().mockResolvedValue({ ok: true, providerMessageId: "wa-1" });
    const sms = vi.fn();
    setWhatsAppProvider({ send: wa });
    setSmsProvider({ send: sms });

    const res = await request()
      .post(`/api/physio/hep/${hepId}/send`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.sentToPatient).toBe(true);
    expect(res.body.delivery.sentChannel).toBe("whatsapp");
    expect(wa).toHaveBeenCalledTimes(1);
    expect(sms).not.toHaveBeenCalled();

    const call = wa.mock.calls[0]![0] as { to: string; body: string };
    expect(call.to).toBe("+19999991077");
    const expectedToken = signHepToken(hepId);
    expect(call.body).toContain(`https://hep.test.local/physio/portal/hep/${expectedToken}`);
    expect(call.body).toContain("Asha");

    const rows = await fetchAuditRows(episodeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.channel).toBe("whatsapp");
    expect(rows[0]!.delivered).toBe(true);
  });

  it("falls back to SMS when WhatsApp provider rejects the message", async () => {
    const episodeId = await createEpisode();
    const hepId = await createHep(episodeId);

    const wa = vi.fn().mockResolvedValue({ ok: false, error: "wa down" });
    const sms = vi.fn().mockResolvedValue({ ok: true, providerMessageId: "sms-1" });
    setWhatsAppProvider({ send: wa });
    setSmsProvider({ send: sms });

    const res = await request()
      .post(`/api/physio/hep/${hepId}/send`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.delivery.sentChannel).toBe("sms");
    expect(wa).toHaveBeenCalledTimes(1);
    expect(sms).toHaveBeenCalledTimes(1);

    const rows = await fetchAuditRows(episodeId);
    expect(rows.map((r) => r.channel)).toEqual(["whatsapp", "sms"]);
    expect(rows[0]!.delivered).toBe(false);
    expect(rows[1]!.delivered).toBe(true);
  });

  it("skips WhatsApp when patient hasn't consented and uses SMS", async () => {
    await setPatientConsents({ whatsapp: false, sms: true });
    const episodeId = await createEpisode();
    const hepId = await createHep(episodeId);

    const wa = vi.fn();
    const sms = vi.fn().mockResolvedValue({ ok: true, providerMessageId: "sms-2" });
    setWhatsAppProvider({ send: wa });
    setSmsProvider({ send: sms });

    const res = await request()
      .post(`/api/physio/hep/${hepId}/send`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.delivery.sentChannel).toBe("sms");
    expect(wa).not.toHaveBeenCalled();
    expect(sms).toHaveBeenCalledTimes(1);

    const rows = await fetchAuditRows(episodeId);
    expect(rows.map((r) => r.channel)).toEqual(["whatsapp", "sms"]);
    expect(rows[0]!.delivered).toBe(false); // skipped audit row
    expect(rows[1]!.delivered).toBe(true);
  });

  it("skips both channels and audits 'invalid_phone' for a stale phone number", async () => {
    // A non-empty but garbage phone (no "+", letters) must be rejected
    // before any provider call so we don't burn a real send + bury the
    // cause under a generic provider error.
    await setPatientPhone("not-a-phone");
    const episodeId = await createEpisode();
    const hepId = await createHep(episodeId);

    const wa = vi.fn();
    const sms = vi.fn();
    setWhatsAppProvider({ send: wa });
    setSmsProvider({ send: sms });

    const res = await request()
      .post(`/api/physio/hep/${hepId}/send`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.sentToPatient).toBe(true);
    expect(res.body.delivery.sentChannel).toBeNull();
    // Neither provider should have been contacted.
    expect(wa).not.toHaveBeenCalled();
    expect(sms).not.toHaveBeenCalled();

    const attempts = res.body.delivery.attempts as Array<{
      channel: string;
      skipped?: string;
      error?: string;
    }>;
    expect(attempts.map((a) => a.channel)).toEqual(["whatsapp", "sms"]);
    expect(attempts.every((a) => a.skipped === "invalid_phone")).toBe(true);

    const rows = await fetchAuditRows(episodeId);
    expect(rows.map((r) => r.channel)).toEqual(["whatsapp", "sms"]);
    expect(rows.every((r) => !r.delivered)).toBe(true);
    // The audit message must name the real cause (bad number on file),
    // not regress to a noisy generic provider error.
    expect(rows.every((r) => /not a valid number/i.test(r.message ?? ""))).toBe(true);

    // Restore the valid phone so later tests are unaffected.
    await setPatientPhone("+19999991077");
  });

  it("skips both channels and audits 'no_phone' for a blank phone number", async () => {
    await setPatientPhone("   ");
    const episodeId = await createEpisode();
    const hepId = await createHep(episodeId);

    const wa = vi.fn();
    const sms = vi.fn();
    setWhatsAppProvider({ send: wa });
    setSmsProvider({ send: sms });

    const res = await request()
      .post(`/api/physio/hep/${hepId}/send`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.delivery.sentChannel).toBeNull();
    expect(wa).not.toHaveBeenCalled();
    expect(sms).not.toHaveBeenCalled();

    const attempts = res.body.delivery.attempts as Array<{ skipped?: string }>;
    expect(attempts.every((a) => a.skipped === "no_phone")).toBe(true);

    await setPatientPhone("+19999991077");
  });

  it("is idempotent so 'Resend link' can call /send again", async () => {
    const episodeId = await createEpisode();
    const hepId = await createHep(episodeId);

    const wa = vi.fn().mockResolvedValue({ ok: true, providerMessageId: "wa-x" });
    setWhatsAppProvider({ send: wa });
    setSmsProvider({ send: vi.fn() });

    const first = await request()
      .post(`/api/physio/hep/${hepId}/send`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(first.status).toBe(200);
    expect(first.body.sentToPatient).toBe(true);

    const second = await request()
      .post(`/api/physio/hep/${hepId}/send`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(second.status).toBe(200);
    expect(second.body.sentToPatient).toBe(true);
    expect(second.body.delivery.sentChannel).toBe("whatsapp");

    expect(wa).toHaveBeenCalledTimes(2);
    const rows = await fetchAuditRows(episodeId);
    // Two successful WhatsApp dispatches → two audit rows.
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.channel === "whatsapp" && r.delivered)).toBe(true);
  });
});
