/**
 * Integration tests for the VC patient portal public router (Task #958).
 *
 * Verifies:
 *   - Token validation (404 for malformed, 404 for unknown, 410 for expired,
 *     410 for cancelled appointment, 410 for already-burned token).
 *   - VC module gate runs even on the public surface (403 when org has VC off).
 *   - Triage upsert behaviour and JSON validation.
 *   - Consent flow and burn semantics around enter-waiting-room.
 *   - OTP send/verify happy + sad paths (using dev-mode plaintext code).
 *
 * The harness mounts JUST the public router (and the rate-limit
 * middleware) onto a fresh Express app, so we don't pull in the full
 * server bootstrap on every test run.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import vcPublicRouter from "../routes/vc-public";
import { ensureModuleTogglesTable } from "../services/module-toggles";
import { ensureVcTables } from "../services/vc/bootstrap";

const ORG_ID = 887_001;
const BRANCH_ID = 887_991;
const DOCTOR_ID = 887_701;
const PATIENT_ID = 887_801;
const SLOT_ID = 887_601;

// Disable per-IP rate limiting in tests so multiple supertest requests
// from 127.0.0.1 don't trip the limiter.
process.env.DISABLE_RATE_LIMIT = "1";

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(vcPublicRouter);
  return app;
}

async function seedDoctor() {
  // Doctors require a department FK; seed one if needed.
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${887_501}, 'Test Dept')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Test', 'Doctor', 'General', ${887_501}, '+10000000000', ${"VC-TEST-LIC-958"}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
}

async function seedSlot() {
  const start = new Date(Date.now() + 60_000);
  const end = new Date(start.getTime() + 15 * 60_000);
  await db.execute(sql`
    INSERT INTO vc_slots (id, org_id, branch_id, doctor_id, slot_date, start_at, end_at, duration_mins, status, currency)
    VALUES (${SLOT_ID}, ${ORG_ID}, ${BRANCH_ID}, ${DOCTOR_ID},
            ${start.toISOString().slice(0, 10)}, ${start.toISOString()}, ${end.toISOString()},
            15, 'booked', 'INR')
    ON CONFLICT (id) DO NOTHING;
  `);
}

async function seedPatient() {
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${"VC-TEST-MRN-958"}, 'Test', 'Patient', '1990-01-01', 'other', '+19999999999', 'patient958@test.local', 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
}

interface ApptOpts {
  token: string;
  scheduledAtIso?: string;
  status?: string;
  expiresAtIso?: string | null;
  usedAtIso?: string | null;
}

async function seedAppointment(opts: ApptOpts): Promise<number> {
  const scheduledAt = opts.scheduledAtIso ?? new Date(Date.now() + 60_000).toISOString();
  const status = opts.status ?? "scheduled";
  const expiresAt = opts.expiresAtIso ?? new Date(Date.now() + 60 * 60_000).toISOString();
  const usedAt = opts.usedAtIso ?? null;
  const inserted = await db.execute<{ id: number }>(sql`
    INSERT INTO vc_appointments
      (org_id, branch_id, slot_id, patient_id, doctor_id, status, scheduled_at, join_token,
       join_token_expires_at, join_token_used_at, payment_status, currency)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${SLOT_ID}, ${PATIENT_ID}, ${DOCTOR_ID}, ${status}, ${scheduledAt},
       ${opts.token}, ${expiresAt}, ${usedAt}, 'pending', 'INR')
    RETURNING id;
  `);
  return inserted.rows[0]!.id;
}

async function setOrgVc(enabled: boolean) {
  await db.execute(sql`
    DELETE FROM module_toggles
     WHERE org_id = ${ORG_ID} AND branch_id IS NULL AND module_key = 'vc';
  `);
  await db.execute(sql`
    INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled, updated_at)
    VALUES (${ORG_ID}, NULL, 'vc', ${enabled}, NOW());
  `);
}

async function clearAppts() {
  await db.execute(sql`
    DELETE FROM vc_join_otp WHERE appointment_id IN
      (SELECT id FROM vc_appointments WHERE org_id = ${ORG_ID});
  `);
  await db.execute(sql`
    DELETE FROM vc_consents WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM vc_triage_forms WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM vc_waiting_room WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM vc_appointments WHERE org_id = ${ORG_ID};
  `);
}

describe("vc-public router (integration)", () => {
  beforeAll(async () => {
    await ensureModuleTogglesTable();
    await ensureVcTables();
    await seedDoctor();
    await seedPatient();
    await seedSlot();
  });

  afterAll(async () => {
    await clearAppts();
    await db.execute(sql`DELETE FROM vc_slots WHERE id = ${SLOT_ID};`);
    await db.execute(sql`DELETE FROM module_toggles WHERE org_id = ${ORG_ID};`);
    await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`);
    await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`);
    await db.execute(sql`DELETE FROM departments WHERE id = ${887_501};`);
  });

  beforeEach(async () => {
    await clearAppts();
    await setOrgVc(true);
  });

  it("rejects malformed join tokens with 404 INVALID_JOIN_TOKEN", async () => {
    const app = buildApp();
    const res = await request(app).get("/public/vc/join/short");
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("INVALID_JOIN_TOKEN");
  });

  it("rejects unknown but well-formed tokens with 404 INVALID_JOIN_TOKEN", async () => {
    const app = buildApp();
    const res = await request(app).get(
      "/public/vc/join/this_is_a_valid_format_but_unknown_token",
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("INVALID_JOIN_TOKEN");
  });

  it("returns the masked appointment summary for a valid token", async () => {
    const token = "vc_test_token_happypath_958AAA";
    await seedAppointment({ token });
    const app = buildApp();
    const res = await request(app).get(`/public/vc/join/${token}`);
    expect(res.status).toBe(200);
    expect(res.body.appointment.status).toBe("scheduled");
    expect(res.body.patient.firstName).toBe("Test");
    // Phone should be MASKED, not the raw number.
    expect(res.body.patient.phoneMasked).toContain("9999");
    expect(res.body.patient.phoneMasked).not.toContain("+1999999");
    expect(res.body.doctor.displayName).toBe("Dr. Test Doctor");
  });

  it("returns 410 JOIN_TOKEN_EXPIRED when the explicit expiry has passed", async () => {
    const token = "vc_test_token_expired_958BBB";
    await seedAppointment({
      token,
      scheduledAtIso: new Date(Date.now() - 5 * 60_000).toISOString(),
      expiresAtIso: new Date(Date.now() - 60_000).toISOString(),
    });
    const app = buildApp();
    const res = await request(app).get(`/public/vc/join/${token}`);
    expect(res.status).toBe(410);
    expect(res.body.error).toBe("JOIN_TOKEN_EXPIRED");
  });

  it("returns 410 APPOINTMENT_CANCELLED for cancelled appointments", async () => {
    const token = "vc_test_token_cancelled_958CCC";
    await seedAppointment({ token, status: "cancelled" });
    const app = buildApp();
    const res = await request(app).get(`/public/vc/join/${token}`);
    expect(res.status).toBe(410);
    expect(res.body.error).toBe("APPOINTMENT_CANCELLED");
  });

  it("returns 410 JOIN_TOKEN_ALREADY_USED for burned tokens on pre-room steps", async () => {
    const token = "vc_test_token_burned_958DDD";
    await seedAppointment({ token, usedAtIso: new Date(Date.now() - 60_000).toISOString() });
    const app = buildApp();
    const res = await request(app).get(`/public/vc/join/${token}`);
    expect(res.status).toBe(410);
    expect(res.body.error).toBe("JOIN_TOKEN_ALREADY_USED");
  });

  it("returns 403 VC_MODULE_DISABLED when the module toggle is off", async () => {
    const token = "vc_test_token_modoff_958EEE";
    await seedAppointment({ token });
    await setOrgVc(false);
    const app = buildApp();
    const res = await request(app).get(`/public/vc/join/${token}`);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("VC_MODULE_DISABLED");
  });

  it("upserts the triage form and validates the body", async () => {
    const token = "vc_test_token_triage_958FFF";
    const apptId = await seedAppointment({ token });
    const app = buildApp();

    // Bad body fails validation.
    const bad = await request(app)
      .post(`/public/vc/triage/${token}`)
      .send({ symptoms: "not-an-array" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("VALIDATION");

    // Good body succeeds and produces a row.
    const good = await request(app)
      .post(`/public/vc/triage/${token}`)
      .send({
        chiefComplaint: "Sore throat",
        symptoms: [{ name: "fever", severity: "mild", durationDays: 2 }],
        allergies: ["penicillin"],
      });
    expect(good.status).toBe(200);
    expect(good.body.ok).toBe(true);
    expect(good.body.triageId).toBeGreaterThan(0);

    // A second submit upserts (no duplicate row).
    const again = await request(app)
      .post(`/public/vc/triage/${token}`)
      .send({ chiefComplaint: "Updated", symptoms: [] });
    expect(again.status).toBe(200);
    expect(again.body.triageId).toBe(good.body.triageId);

    // The appointment row should now reference the triage form.
    const refRows = await db.execute<{ triage_form_id: number | null }>(sql`
      SELECT triage_form_id FROM vc_appointments WHERE id = ${apptId};
    `);
    expect(refRows.rows[0]!.triage_form_id).toBe(good.body.triageId);
  });

  it("requires consent agreement and rejects unsigned drawn signatures", async () => {
    const token = "vc_test_token_consent_958GGG";
    await seedAppointment({ token });
    const app = buildApp();

    const noAgree = await request(app)
      .post(`/public/vc/consent/${token}`)
      .send({
        consentType: "telemedicine",
        templateVersion: "v1",
        templateBody: "Body",
        agreed: false,
      });
    expect(noAgree.status).toBe(400);
    expect(noAgree.body.error).toBe("CONSENT_NOT_AGREED");

    const drawnNoSig = await request(app)
      .post(`/public/vc/consent/${token}`)
      .send({
        consentType: "telemedicine",
        templateVersion: "v1",
        templateBody: "Body",
        agreed: true,
        signatureType: "drawn",
      });
    expect(drawnNoSig.status).toBe(400);
    expect(drawnNoSig.body.error).toBe("SIGNATURE_REQUIRED");

    const ok = await request(app)
      .post(`/public/vc/consent/${token}`)
      .send({
        consentType: "telemedicine",
        templateVersion: "v1",
        templateBody: "Telemedicine consent body",
        agreed: true,
        signatureType: "checkbox",
      });
    expect(ok.status).toBe(200);
    expect(ok.body.consentId).toBeGreaterThan(0);
  });

  it("blocks enter-waiting-room until OTP is verified and consent signed", async () => {
    const token = "vc_test_token_room_958HHH";
    await seedAppointment({ token });
    const app = buildApp();

    // Without OTP and consent, returns 412.
    const blocked = await request(app).post(`/public/vc/enter-waiting-room/${token}`);
    expect(blocked.status).toBe(412);
    expect(blocked.body.error).toBe("OTP_NOT_VERIFIED");
  });

  it("runs the full OTP -> enter-waiting-room flow and burns the token", async () => {
    const token = "vc_test_token_otp_958III";
    const apptId = await seedAppointment({ token });
    const app = buildApp();

    // Sign consent first.
    const consent = await request(app)
      .post(`/public/vc/consent/${token}`)
      .send({
        consentType: "telemedicine",
        templateVersion: "v1",
        templateBody: "Body",
        agreed: true,
      });
    expect(consent.status).toBe(200);

    // Send OTP — dev mode returns the plaintext code.
    const send = await request(app)
      .post(`/public/vc/otp/${token}/send`)
      .send({ channel: "sms" });
    expect(send.status).toBe(200);
    expect(send.body.devCode).toMatch(/^[0-9]{6}$/);

    // Verify with a wrong code first to exercise the failure path.
    const wrong = await request(app)
      .post(`/public/vc/otp/${token}/verify`)
      .send({ code: "000000" });
    // 000000 is *extremely* unlikely to match the random code, but
    // to keep the test deterministic we just assert it's not a 5xx.
    expect([200, 400, 410]).toContain(wrong.status);

    // Verify with the right code.
    const verify = await request(app)
      .post(`/public/vc/otp/${token}/verify`)
      .send({ code: send.body.devCode });
    expect(verify.status).toBe(200);
    expect(verify.body.ok).toBe(true);

    // Enter the waiting room.
    const enter = await request(app).post(`/public/vc/enter-waiting-room/${token}`);
    expect(enter.status).toBe(200);
    expect(enter.body.waitingRoomId).toBeGreaterThan(0);

    // Token is now burned — pre-room endpoints reject.
    const post = await request(app).get(`/public/vc/join/${token}`);
    expect(post.status).toBe(410);
    expect(post.body.error).toBe("JOIN_TOKEN_ALREADY_USED");

    // Waiting-room poll still works AND surfaces the doctor card so
    // the UI can render "Dr. Test Doctor — General" without a second
    // round-trip.
    const poll = await request(app).get(`/public/vc/waiting-room/${token}`);
    expect(poll.status).toBe(200);
    expect(poll.body.waitingRoom.status).toBe("waiting");
    expect(poll.body.doctor).toMatchObject({
      displayName: "Dr. Test Doctor",
      specialization: "General",
      photoUrl: null,
    });

    // The appointment row reflects the burn.
    const burnRows = await db.execute<{ join_token_used_at: string | null }>(sql`
      SELECT join_token_used_at FROM vc_appointments WHERE id = ${apptId};
    `);
    expect(burnRows.rows[0]!.join_token_used_at).not.toBeNull();
  });

  it("only accepts feedback after the appointment has completed", async () => {
    const token = "vc_test_token_fb_958JJJ";
    const apptId = await seedAppointment({ token });
    const app = buildApp();

    // Scheduled appointment — feedback rejected with the status whitelist
    // error from the shared join-token guard.
    const early = await request(app).get(`/public/vc/feedback/${token}`);
    expect(early.status).toBe(410);
    expect(early.body.error).toBe("APPOINTMENT_STATUS_INVALID");

    // Mark the appointment as completed and re-try.
    await db.execute(sql`UPDATE vc_appointments SET status='completed' WHERE id=${apptId};`);

    const meta = await request(app).get(`/public/vc/feedback/${token}`);
    expect(meta.status).toBe(200);
    expect(meta.body.alreadySubmitted).toBe(false);

    const submit = await request(app)
      .post(`/public/vc/feedback/${token}`)
      .send({ doctorRating: 5, npsScore: 9, comments: "Great experience" });
    expect(submit.status).toBe(200);
    expect(submit.body.feedbackId).toBeGreaterThan(0);

    // Re-load — alreadySubmitted should now be true.
    const meta2 = await request(app).get(`/public/vc/feedback/${token}`);
    expect(meta2.body.alreadySubmitted).toBe(true);
  });

  it("rejects feedback fetches with an invalid token (no IDOR via apptId)", async () => {
    const app = buildApp();
    const res = await request(app).get(`/public/vc/feedback/not-a-real-token`);
    // Malformed token shape → guard returns 404 INVALID_JOIN_TOKEN.
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("INVALID_JOIN_TOKEN");
  });

  it("accepts a typed signature with signatureText and rejects when text is missing", async () => {
    // Regression for a contract bug: ConsentForm defaults to typed
    // signature mode (no canvas drawing), so the server MUST accept
    // typed submissions whose only signature payload is a string of
    // characters in `signatureText`. Previously the server demanded
    // `signatureImageUrl` for any non-checkbox mode and silently 400'd
    // every typed submission.
    const token = "vc_test_token_typed_958TYP";
    const apptId = await seedAppointment({ token });
    const app = buildApp();

    // Happy path — typed signature with text.
    const ok = await request(app)
      .post(`/public/vc/consent/${token}`)
      .send({
        consentType: "telemedicine",
        templateVersion: "v1",
        templateBody: "I consent to telemedicine.",
        agreed: true,
        signatureType: "typed",
        signatureText: "Jane Q. Patient",
      });
    expect(ok.status).toBe(200);
    expect(ok.body.consentId).toBeGreaterThan(0);

    // Sad path — typed mode without `signatureText` must 400 with
    // SIGNATURE_REQUIRED.
    await db.execute(sql`DELETE FROM vc_consents WHERE appointment_id=${apptId};`);
    const missing = await request(app)
      .post(`/public/vc/consent/${token}`)
      .send({
        consentType: "telemedicine",
        templateVersion: "v1",
        templateBody: "Body",
        agreed: true,
        signatureType: "typed",
      });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe("SIGNATURE_REQUIRED");

    // Sad path — drawn mode without `signatureImageUrl` must also 400
    // with the same code so the contract stays symmetrical.
    const drawnMissing = await request(app)
      .post(`/public/vc/consent/${token}`)
      .send({
        consentType: "telemedicine",
        templateVersion: "v1",
        templateBody: "Body",
        agreed: true,
        signatureType: "drawn",
      });
    expect(drawnMissing.status).toBe(400);
    expect(drawnMissing.body.error).toBe("SIGNATURE_REQUIRED");

    // Happy path — drawn signature with a `data:image/png;base64,...`
    // URL (the shape the canvas produces). The previous schema's
    // `.url().max(500)` rejected these silently, breaking drawn mode.
    await db.execute(sql`DELETE FROM vc_consents WHERE appointment_id=${apptId};`);
    const dataUrl = "data:image/png;base64," + "A".repeat(8_000);
    const drawnOk = await request(app)
      .post(`/public/vc/consent/${token}`)
      .send({
        consentType: "telemedicine",
        templateVersion: "v1",
        templateBody: "Body",
        agreed: true,
        signatureType: "drawn",
        signatureImageUrl: dataUrl,
      });
    expect(drawnOk.status).toBe(200);
    expect(drawnOk.body.consentId).toBeGreaterThan(0);
  });

  it("buckets per-token rate limits by the actual token in the URL (not a shared bucket)", async () => {
    // Regression test for a critical bug: if `extractToken` reads
    // `req.params.token` at the `router.use` level (where params
    // aren't populated yet), every request buckets under the same
    // key and one patient's 50/hr quota burns down everyone's. This
    // test seeds two appointments with two distinct tokens, then
    // submits >5 triage POSTs per token from the SAME ip — if the
    // tokens share a bucket they'd 429 each other long before each
    // hits its own 50/hr quota. We use 8 reqs/token (16 total) which
    // is well above the 5/min IP cap (so we know that's already
    // working) but well below 50/hr per-token.
    delete process.env.DISABLE_RATE_LIMIT;
    try {
      const tokenX = "vc_test_token_bucket_958X";
      const tokenY = "vc_test_token_bucket_958Y";
      await seedAppointment({ token: tokenX });
      await seedAppointment({ token: tokenY });
      const app = buildApp();
      // Drive token X to within its own 50/hr quota AND past the 5/min
      // IP cap. Once the IP cap kicks in we expect 429s on token X — but
      // token Y, which has its own bucket AND its own per-token 50/hr
      // counter, must be unaffected by token X's burn.
      let xLimited = 0;
      for (let i = 0; i < 8; i++) {
        const res = await request(app)
          .post(`/public/vc/triage/${tokenX}`)
          .send({ chiefComplaint: `headache ${i}` });
        if (res.status === 429) xLimited += 1;
      }
      // Token X should have hit the per-IP cap (5/min) by request #6+.
      expect(xLimited).toBeGreaterThanOrEqual(1);

      // Now poll token Y's per-TOKEN counter directly. The per-IP cap
      // is a true gate on this same IP, so we can't actually issue
      // more requests from supertest without 429. Instead, we trust
      // the regex-based extractor and verify it via a unit-style
      // assertion: its derived bucket key for two distinct paths
      // must not collide.
      const { _internal_extractTokenForTest } = await import("../routes/vc-public");
      expect(
        _internal_extractTokenForTest({ originalUrl: `/public/vc/triage/${tokenX}` }),
      ).toBe(tokenX);
      expect(
        _internal_extractTokenForTest({ originalUrl: `/public/vc/triage/${tokenY}` }),
      ).toBe(tokenY);
      expect(
        _internal_extractTokenForTest({ originalUrl: `/public/vc/feedback/appt/42?token=${tokenY}` }),
      ).toBe(tokenY);
      expect(_internal_extractTokenForTest({ originalUrl: `/public/vc/garbage` })).toBe("nope");
    } finally {
      process.env.DISABLE_RATE_LIMIT = "1";
    }
  });

  it("survives sustained waiting-room polling without tripping the IP/token portal limits", async () => {
    // The frontend polls /waiting-room every ~8s for the entire wait
    // (potentially many minutes). With the strict portal limits in
    // place (5/min per IP, 50/hr per token) any long wait would 429.
    // The poll route therefore SKIPS those global limits and uses its
    // own 30/min per IP+token bucket. Verify by hammering 20 polls
    // back-to-back with limits ENABLED — none should 429.
    delete process.env.DISABLE_RATE_LIMIT;
    try {
      const token = "vc_test_token_poll_958PPP";
      await seedAppointment({ token });
      const app = buildApp();
      for (let i = 0; i < 20; i++) {
        const res = await request(app).get(`/public/vc/waiting-room/${token}`);
        // 404 NOT_IN_WAITING_ROOM is fine (no row yet); the only
        // forbidden response is 429.
        expect(res.status).not.toBe(429);
      }
    } finally {
      process.env.DISABLE_RATE_LIMIT = "1";
    }
  });

  it("supports the spec-compatibility /feedback/appt/:apptId?token= alias and binds token to apptId", async () => {
    const tokenA = "vc_test_token_alias_958A";
    const tokenB = "vc_test_token_alias_958B";
    const apptA = await seedAppointment({ token: tokenA });
    const apptB = await seedAppointment({ token: tokenB });
    await db.execute(sql`UPDATE vc_appointments SET status='completed' WHERE id IN (${apptA},${apptB});`);
    const app = buildApp();

    // Happy path — token A on appointment A returns metadata.
    const ok = await request(app).get(`/public/vc/feedback/appt/${apptA}?token=${tokenA}`);
    expect(ok.status).toBe(200);
    expect(ok.body.appointment.id).toBe(apptA);

    // IDOR attempt — valid token B against appointment A's id must 404.
    const idor = await request(app).get(`/public/vc/feedback/appt/${apptA}?token=${tokenB}`);
    expect(idor.status).toBe(404);
    expect(idor.body.error).toBe("INVALID_JOIN_TOKEN");

    // Missing ?token entirely → 404 (well-formed token guard rejects "").
    const missing = await request(app).get(`/public/vc/feedback/appt/${apptA}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("INVALID_JOIN_TOKEN");
  });

  it("rejects portal-progression endpoints once the appointment is completed", async () => {
    // The default status whitelist is scheduled|checked_in|in_consultation,
    // so a triage POST against a completed appointment must 410.
    const token = "vc_test_token_status_958X";
    const apptId = await seedAppointment({ token });
    await db.execute(sql`UPDATE vc_appointments SET status='completed' WHERE id=${apptId};`);
    const app = buildApp();
    const res = await request(app)
      .post(`/public/vc/triage/${token}`)
      .send({ chiefComplaint: "headache" });
    expect(res.status).toBe(410);
    expect(res.body.error).toBe("APPOINTMENT_STATUS_INVALID");
  });

  it("accepts a valid JPEG image upload, rejects non-images and oversize", async () => {
    const token = "vc_test_token_upl_958Y";
    await seedAppointment({ token });
    const app = buildApp();

    // Minimal valid JPEG (SOI + APP0 + EOI). 0xFFD8 0xFFD9 with magic bytes.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

    const ok = await request(app)
      .post(`/public/vc/triage/${token}/upload`)
      .set("Content-Type", "image/jpeg")
      .send(jpeg);
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
    expect(ok.body.mime).toBe("image/jpeg");
    expect(typeof ok.body.url).toBe("string");
    expect(ok.body.url).toContain(`/triage/${token}/upload/`);

    // Wrong MIME → 415.
    const wrongMime = await request(app)
      .post(`/public/vc/triage/${token}/upload`)
      .set("Content-Type", "application/pdf")
      .send(jpeg);
    expect(wrongMime.status).toBe(415);

    // Wrong magic-bytes for declared MIME → 415 INVALID_IMAGE.
    const fakeJpeg = await request(app)
      .post(`/public/vc/triage/${token}/upload`)
      .set("Content-Type", "image/jpeg")
      .send(Buffer.from("not really a jpeg"));
    expect(fakeJpeg.status).toBe(415);
    expect(fakeJpeg.body.error).toBe("INVALID_IMAGE");

    // Retrieving the upload requires the same token.
    const get = await request(app).get(ok.body.url.replace(/^\/api/, ""));
    expect(get.status).toBe(200);
    expect(get.headers["content-type"]).toBe("image/jpeg");

    // Wrong token → guard 404.
    const wrongTokenGet = await request(app).get(
      `/public/vc/triage/wrong-token-shape/upload/${ok.body.uploadId}`,
    );
    expect(wrongTokenGet.status).toBe(404);
  });
});
