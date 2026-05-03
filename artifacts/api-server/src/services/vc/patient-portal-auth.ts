/**
 * Patient-portal authentication helpers.
 *
 * Issues a short-lived JWT bound to a patient_id/org_id pair after a
 * one-time-code verification on the patient's registered phone or
 * email. The token is presented as `Authorization: Bearer ...` to the
 * same `/vc/subscriptions/*` endpoints staff use; the
 * `requireStaffOrPatientPortal` middleware demuxes by the `kind` claim.
 *
 * The OTP is keyed by (org_id, patient_id) and stored in
 * `vc_patient_portal_otp` — a small dedicated table independent of the
 * appointment-bound `vc_join_otp` flow.
 *
 * dev/test note: when `NODE_ENV !== "production"` the plaintext code
 * is surfaced back to the API caller so e2e harnesses can complete the
 * flow without poking the SMS provider.
 */
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensureVcTables } from "./bootstrap";

const OTP_TTL_SECONDS = 10 * 60;
const OTP_LENGTH = 6;
const MAX_ATTEMPTS = 5;
const TOKEN_TTL_SECONDS = 60 * 60;

/**
 * Resolve the JWT secret. Fails closed when SESSION_SECRET is unset
 * outside development so a misconfigured production deployment cannot
 * be tricked into accepting forged portal tokens signed under a
 * predictable fallback.
 */
function getJwtSecret(): string {
  const s = process.env.SESSION_SECRET;
  if (s && s.length >= 16) return s;
  if (process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET is required to sign/verify patient-portal tokens");
  }
  return "fallback-dev-secret-do-not-use-in-prod";
}

export type PortalChannel = "sms" | "whatsapp" | "email";

export interface PatientPortalTokenClaims {
  kind: "patient_portal";
  patientId: number;
  orgId: number;
  branchId: number | null;
  iat?: number;
  exp?: number;
}

export function signPatientPortalToken(
  claims: Omit<PatientPortalTokenClaims, "kind" | "iat" | "exp">,
): { token: string; expiresAt: Date } {
  const expiresAt = new Date(Date.now() + TOKEN_TTL_SECONDS * 1000);
  const token = jwt.sign(
    {
      kind: "patient_portal" as const,
      patientId: claims.patientId,
      orgId: claims.orgId,
      branchId: claims.branchId,
    },
    getJwtSecret(),
    { expiresIn: TOKEN_TTL_SECONDS },
  );
  return { token, expiresAt };
}

export function verifyPatientPortalToken(token: string): PatientPortalTokenClaims | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as PatientPortalTokenClaims;
    if (decoded?.kind !== "patient_portal") return null;
    if (typeof decoded.patientId !== "number" || decoded.patientId <= 0) return null;
    if (typeof decoded.orgId !== "number" || decoded.orgId <= 0) return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Confirms the token's patient row still exists, is active, and is
 * pinned to the token's org. This runs on every authenticated request
 * so a deactivated/transferred patient cannot keep using a previously
 * issued JWT for the remainder of its 1h TTL.
 */
export async function assertPatientStillActive(
  patientId: number,
  orgId: number,
): Promise<boolean> {
  const r = await db.execute<{ id: number }>(sql`
    SELECT id FROM patients
     WHERE id = ${patientId}
       AND COALESCE(status, 'active') = 'active'
       AND (org_id IS NULL OR org_id = ${orgId})
     LIMIT 1;
  `);
  return r.rows.length > 0;
}

function generateCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(OTP_LENGTH, "0");
}

function hashCode(code: string): string {
  return crypto.createHash("sha256").update(code, "utf8").digest("hex");
}

interface PatientLookup {
  id: number;
  orgId: number;
  branchId: number | null;
  phone: string | null;
  email: string | null;
}

/**
 * Look up the patient row by org-scoped phone (or email) so an attacker
 * can't enumerate patients across orgs by guessing identifiers.
 */
export async function findPatientForPortal(opts: {
  orgId: number;
  phone?: string;
  email?: string;
}): Promise<PatientLookup | null> {
  const { orgId } = opts;
  const phone = (opts.phone ?? "").trim();
  const email = (opts.email ?? "").trim().toLowerCase();
  if (!phone && !email) return null;

  const found = await db.execute<{
    id: number;
    org_id: number | null;
    branch_id: number | null;
    phone: string | null;
    email: string | null;
  }>(sql`
    SELECT id, org_id, branch_id, phone, email
      FROM patients
     WHERE (
            (${phone}::text <> '' AND phone = ${phone})
         OR (${email}::text <> '' AND lower(email) = ${email})
           )
       AND (org_id IS NULL OR org_id = ${orgId})
       AND COALESCE(status, 'active') = 'active'
     ORDER BY (org_id = ${orgId})::int DESC, id DESC
     LIMIT 1;
  `);
  const row = found.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    orgId: row.org_id ?? orgId,
    branchId: row.branch_id ?? null,
    phone: row.phone,
    email: row.email,
  };
}

export interface SendPortalOtpResult {
  ok: true;
  channel: PortalChannel;
  destinationMasked: string;
  expiresAt: Date;
  devCode?: string;
}

export async function sendPatientPortalOtp(input: {
  orgId: number;
  patient: PatientLookup;
  channel: PortalChannel;
}): Promise<SendPortalOtpResult> {
  await ensureVcTables();
  const channel = input.channel;
  const destination =
    channel === "email" ? input.patient.email ?? "" : input.patient.phone ?? "";
  if (!destination) {
    throw new Error("DESTINATION_NOT_ON_FILE");
  }
  const code = generateCode();
  const codeHash = hashCode(code);
  const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000);

  // Burn any in-flight OTP for this (org, patient) so an attacker who
  // shoulder-surfs a stale code can't replay it after the patient
  // requests a fresh one.
  await db.execute(sql`
    UPDATE vc_patient_portal_otp
       SET expires_at = NOW() - INTERVAL '1 second'
     WHERE org_id = ${input.orgId}
       AND patient_id = ${input.patient.id}
       AND verified_at IS NULL;
  `);

  await db.execute(sql`
    INSERT INTO vc_patient_portal_otp (
      org_id, patient_id, channel, destination, code_hash, max_attempts, expires_at
    ) VALUES (
      ${input.orgId}, ${input.patient.id}, ${channel}, ${destination},
      ${codeHash}, ${MAX_ATTEMPTS}, ${expiresAt}
    );
  `);

  const masked = destination.replace(/.(?=.{2})/g, "*");
  console.log(`[VC Portal Login OTP] send channel=${channel} to=${masked} patient=${input.patient.id}`);

  return {
    ok: true,
    channel,
    destinationMasked:
      channel === "email"
        ? destination.replace(/(.).+(@.+)/, "$1•••$2")
        : `••• ••• ${destination.slice(-4)}`,
    expiresAt,
    devCode: process.env.NODE_ENV === "production" ? undefined : code,
  };
}

export type VerifyPortalOtpOutcome =
  | { ok: true }
  | { ok: false; code: "OTP_NOT_FOUND" | "OTP_EXPIRED" | "OTP_LOCKED" | "OTP_INVALID"; remainingAttempts?: number };

export async function verifyPatientPortalOtp(
  orgId: number,
  patientId: number,
  submittedCode: string,
): Promise<VerifyPortalOtpOutcome> {
  await ensureVcTables();
  if (!/^[0-9]{6}$/.test(submittedCode)) {
    return { ok: false, code: "OTP_INVALID" };
  }
  const found = await db.execute<{
    id: number;
    code_hash: string;
    attempts: number;
    max_attempts: number;
    expires_at: string | Date;
  }>(sql`
    SELECT id, code_hash, attempts, max_attempts, expires_at
      FROM vc_patient_portal_otp
     WHERE org_id = ${orgId}
       AND patient_id = ${patientId}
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
  const a = Buffer.from(submittedHash);
  const b = Buffer.from(row.code_hash);
  const match = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (match) {
    await db.execute(sql`
      UPDATE vc_patient_portal_otp
         SET verified_at = NOW()
       WHERE id = ${row.id};
    `);
    return { ok: true };
  }
  await db.execute(sql`
    UPDATE vc_patient_portal_otp
       SET attempts = attempts + 1
     WHERE id = ${row.id};
  `);
  const remaining = Math.max(0, row.max_attempts - (row.attempts + 1));
  return { ok: false, code: "OTP_INVALID", remainingAttempts: remaining };
}
