/**
 * OTP send + verify helpers for the public patient portal (Task #958).
 * `vc_join_otp` stores SHA-256 of the code (never plaintext), TTL 10min,
 * 5 attempts. `dispatchOtp()` is the provider seam; in non-production
 * the code is also returned to the route so QA/e2e can skip the gateway.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import crypto from "node:crypto";

import { ensureVcTables } from "./bootstrap";

export type OtpChannel = "sms" | "whatsapp" | "email";

const OTP_TTL_SECONDS = 10 * 60;
const OTP_LENGTH = 6;
const MAX_ATTEMPTS = 5;

function generateCode(): string {
  // 6 random digits with leading zeros preserved. crypto.randomInt is
  // uniform; .padStart guards against 000123 collapsing to "123".
  return crypto.randomInt(0, 1_000_000).toString().padStart(OTP_LENGTH, "0");
}

function hashCode(code: string): string {
  return crypto.createHash("sha256").update(code, "utf8").digest("hex");
}

export interface SendOtpInput {
  orgId: number;
  branchId: number | null;
  appointmentId: number;
  patientId: number;
  channel: OtpChannel;
  destination: string;
}

export interface SendOtpResult {
  otpId: number;
  expiresAt: Date;
  /**
   * In dev/test the plaintext code is returned so the client can
   * auto-fill or e2e tests can read it. ALWAYS undefined in production.
   */
  devCode?: string;
}

/**
 * Provider-agnostic dispatch seam. In a real deployment this would
 * call Twilio / WhatsApp Business / SMTP; here we just record the
 * attempt and log it. Returns true if the provider accepted the
 * message, false otherwise.
 */
async function dispatchOtp(opts: {
  channel: OtpChannel;
  destination: string;
  code: string;
  orgId: number;
  appointmentId: number;
  patientId: number;
  branchId: number | null;
}): Promise<boolean> {
  const masked = opts.destination.replace(/.(?=.{2})/g, "*");
  console.log(
    `[VC Portal OTP] send channel=${opts.channel} to=${masked} appt=${opts.appointmentId}`,
  );
  // Record the attempt in vc_notifications_log so the operations team
  // can see delivery activity from the admin UI without grep-ing pod
  // logs. We intentionally do NOT store the code itself — the column
  // `meta` is a free-form JSONB so we just leave a marker.
  try {
    await db.execute(sql`
      INSERT INTO vc_notifications_log (
        org_id, branch_id, appointment_id, patient_id,
        notification_type, channel, status, recipient, payload, sent_at
      ) VALUES (
        ${opts.orgId}, ${opts.branchId}, ${opts.appointmentId}, ${opts.patientId},
        'portal_join_otp', ${opts.channel}, 'sent', ${opts.destination},
        ${sql`${JSON.stringify({ code_length: OTP_LENGTH })}::jsonb`}, NOW()
      );
    `);
  } catch (e) {
    // The notifications table may not have all the columns we wrote
    // to in older deployments; don't fail the OTP just because the
    // audit trail couldn't be written.
    console.warn("[VC Portal OTP] failed to write notifications_log row:", e);
  }
  return true;
}

export async function sendJoinOtp(input: SendOtpInput): Promise<SendOtpResult> {
  await ensureVcTables();
  const code = generateCode();
  const codeHash = hashCode(code);
  const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000);

  // Invalidate any existing un-verified OTP for this appointment so
  // an attacker who shoulder-surfs an old code can't replay it.
  await db.execute(sql`
    UPDATE vc_join_otp
       SET expires_at = NOW() - INTERVAL '1 second'
     WHERE appointment_id = ${input.appointmentId}
       AND verified_at IS NULL;
  `);

  const inserted = await db.execute<{ id: number }>(sql`
    INSERT INTO vc_join_otp (
      org_id, branch_id, appointment_id, patient_id,
      channel, destination, code_hash, max_attempts, expires_at
    ) VALUES (
      ${input.orgId}, ${input.branchId}, ${input.appointmentId}, ${input.patientId},
      ${input.channel}, ${input.destination}, ${codeHash}, ${MAX_ATTEMPTS}, ${expiresAt}
    )
    RETURNING id;
  `);
  const row = inserted.rows[0];
  if (!row) throw new Error("Failed to persist VC join OTP");

  await dispatchOtp({
    channel: input.channel,
    destination: input.destination,
    code,
    orgId: input.orgId,
    appointmentId: input.appointmentId,
    patientId: input.patientId,
    branchId: input.branchId,
  });

  return {
    otpId: row.id,
    expiresAt,
    devCode: process.env.NODE_ENV === "production" ? undefined : code,
  };
}

export type VerifyOtpOutcome =
  | { ok: true }
  | { ok: false; code: "OTP_NOT_FOUND" | "OTP_EXPIRED" | "OTP_LOCKED" | "OTP_INVALID"; remainingAttempts?: number };

export async function verifyJoinOtp(
  appointmentId: number,
  submittedCode: string,
): Promise<VerifyOtpOutcome> {
  await ensureVcTables();
  if (!/^[0-9]{6}$/.test(submittedCode)) {
    return { ok: false, code: "OTP_INVALID" };
  }
  // Look up the LATEST unverified OTP for this appointment. There is
  // only ever one because `sendJoinOtp` invalidates older rows, but
  // we still ORDER BY for safety against races.
  const found = await db.execute<{
    id: number;
    code_hash: string;
    attempts: number;
    max_attempts: number;
    expires_at: string | Date;
  }>(sql`
    SELECT id, code_hash, attempts, max_attempts, expires_at
      FROM vc_join_otp
     WHERE appointment_id = ${appointmentId}
       AND verified_at IS NULL
     ORDER BY id DESC
     LIMIT 1;
  `);
  const row = found.rows[0];
  if (!row) return { ok: false, code: "OTP_NOT_FOUND" };

  const expiresAt = row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at);
  if (expiresAt.getTime() <= Date.now()) {
    return { ok: false, code: "OTP_EXPIRED" };
  }
  if (row.attempts >= row.max_attempts) {
    return { ok: false, code: "OTP_LOCKED" };
  }

  const submittedHash = hashCode(submittedCode);
  // Constant-time compare — Buffer.from(...).length differs would throw,
  // so we explicitly equal-length-check first (both are SHA-256 hex
  // so they're always 64 chars, but be defensive).
  const a = Buffer.from(submittedHash);
  const b = Buffer.from(row.code_hash);
  const match = a.length === b.length && crypto.timingSafeEqual(a, b);

  if (match) {
    await db.execute(sql`
      UPDATE vc_join_otp
         SET verified_at = NOW()
       WHERE id = ${row.id};
    `);
    return { ok: true };
  }

  // Bump attempts and surface remaining tries so the UI can warn.
  await db.execute(sql`
    UPDATE vc_join_otp
       SET attempts = attempts + 1
     WHERE id = ${row.id};
  `);
  const remaining = Math.max(0, row.max_attempts - (row.attempts + 1));
  return { ok: false, code: "OTP_INVALID", remainingAttempts: remaining };
}

/**
 * Has the latest OTP for this appointment been verified? Used by the
 * waiting-room enter endpoint as a precondition so the patient can't
 * skip the OTP step by directly POSTing to enter-waiting-room.
 */
export async function isJoinOtpVerified(appointmentId: number): Promise<boolean> {
  await ensureVcTables();
  const found = await db.execute<{ verified_at: string | Date | null }>(sql`
    SELECT verified_at
      FROM vc_join_otp
     WHERE appointment_id = ${appointmentId}
     ORDER BY id DESC
     LIMIT 1;
  `);
  const row = found.rows[0];
  return !!row && !!row.verified_at;
}
