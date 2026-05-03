/**
 * `requireValidJoinToken` — auth replacement for the public patient
 * portal (Task #958). Looks up the appointment by token, rejects if
 * missing/cancelled/expired/burned, confirms the VC module is enabled
 * for the org/branch, and stashes the appointment on `req.vcPortalAppt`.
 * Pre-waiting-room steps reject burned tokens; waiting-room poll and
 * feedback pass `allowBurned: true` so the URL keeps working post-burn.
 */
import { type Request, type Response, type NextFunction } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveModuleEnabled } from "../services/module-toggles";
import { ensureVcTables } from "../services/vc/bootstrap";

export interface VcPortalAppointment {
  id: number;
  orgId: number;
  branchId: number | null;
  patientId: number;
  doctorId: number;
  slotId: number;
  status: string;
  scheduledAt: Date;
  joinToken: string;
  joinTokenExpiresAt: Date | null;
  joinTokenUsedAt: Date | null;
  /** Task #975 — surfaced to handlers so the join landing can show
   *  the "Pay now" CTA and the payment-intent endpoint can refuse
   *  to charge an already-paid / covered appointment. */
  paymentStatus: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      vcPortalAppt?: VcPortalAppointment;
    }
  }
}

interface GuardOptions {
  /**
   * If true, a join token whose `joinTokenUsedAt` is set still passes.
   * Default false (pre-waiting-room steps reject burned tokens).
   */
  allowBurned?: boolean;
  /**
   * Whitelist of appointment statuses the caller will accept. When
   * omitted, defaults to the pre-consult progression set
   * (scheduled/checked_in/in_consultation). The feedback router opts in
   * to the post-consult set via `["completed","ended","no_show"]`.
   *
   * Statuses outside the list yield a 410
   * `APPOINTMENT_STATUS_INVALID` so the patient gets a clear "this
   * link is not usable for this step" error rather than a generic 403.
   */
  allowedStatuses?: readonly string[];
  /**
   * Task #975 — when true, an appointment whose upfront payment is
   * still `pending` / `payment_failed` is allowed through. Used by
   * the join landing page (so the patient can see the fee and the
   * "Pay now" CTA) and by the public payment-intent endpoint (which
   * itself MUST be reachable for unpaid bookings — that's the whole
   * point). All other portal steps default to `false` so triage /
   * consent / OTP / waiting-room remain gated on payment.
   */
  allowUnpaid?: boolean;
}

/** Default whitelist for portal pre-consult progression. */
const DEFAULT_PORTAL_STATUSES = [
  "scheduled",
  "checked_in",
  "in_consultation",
] as const;

/**
 * Token format guard. The staff side generates URL-safe base64 of
 * cryptographic random bytes, so the legal alphabet is `[A-Za-z0-9_-]`
 * with a length comfortably under 80 chars. Reject anything else
 * before hitting the DB so we don't waste a query on obvious junk.
 */
function isWellFormedToken(token: string): boolean {
  return typeof token === "string" && token.length > 8 && token.length <= 80 && /^[A-Za-z0-9_-]+$/.test(token);
}

/**
 * 24h after scheduled_at, the token stops working even if
 * `join_token_expires_at` is NULL. Belt-and-braces against the staff
 * app forgetting to set the column.
 */
const HARD_EXPIRY_HOURS = 24;

export function requireValidJoinToken(opts: GuardOptions = {}) {
  const allowBurned = opts.allowBurned === true;
  const allowUnpaid = opts.allowUnpaid === true;
  const allowedStatuses = opts.allowedStatuses ?? DEFAULT_PORTAL_STATUSES;
  return async function guard(req: Request, res: Response, next: NextFunction) {
    try {
      await ensureVcTables();
      // Token can ride in either `:token` route param (the canonical
      // shape, e.g. `/feedback/:token`) OR a `?token=` query string
      // (the spec-compatibility shape, e.g. `/feedback/:apptId?token=`).
      // Either way the actual security check is the same — the URL
      // shape just lets staff-app links keep working without a 30x.
      const tokenParam = (req.params.token ?? "").toString();
      const tokenQuery = (
        typeof req.query.token === "string" ? req.query.token : ""
      ).toString();
      const token = tokenParam || tokenQuery;
      if (!isWellFormedToken(token)) {
        return res.status(404).json({ error: "INVALID_JOIN_TOKEN" });
      }

      const found = await db.execute<{
        id: number;
        org_id: number;
        branch_id: number | null;
        patient_id: number;
        doctor_id: number;
        slot_id: number;
        status: string;
        scheduled_at: string | Date;
        join_token: string;
        join_token_expires_at: string | Date | null;
        join_token_used_at: string | Date | null;
        payment_status: string;
      }>(sql`
        SELECT id, org_id, branch_id, patient_id, doctor_id, slot_id,
               status, scheduled_at, join_token, join_token_expires_at, join_token_used_at,
               payment_status
          FROM vc_appointments
         WHERE join_token = ${token}
         LIMIT 1;
      `);
      const row = found.rows[0];
      if (!row) {
        return res.status(404).json({ error: "INVALID_JOIN_TOKEN" });
      }

      const scheduledAt = row.scheduled_at instanceof Date ? row.scheduled_at : new Date(row.scheduled_at);
      const explicitExpiry = row.join_token_expires_at
        ? row.join_token_expires_at instanceof Date
          ? row.join_token_expires_at
          : new Date(row.join_token_expires_at)
        : null;
      const fallbackExpiry = new Date(scheduledAt.getTime() + HARD_EXPIRY_HOURS * 60 * 60 * 1000);
      const expiresAt = explicitExpiry && explicitExpiry < fallbackExpiry ? explicitExpiry : fallbackExpiry;

      if (Date.now() > expiresAt.getTime()) {
        return res.status(410).json({ error: "JOIN_TOKEN_EXPIRED" });
      }
      if (row.status === "cancelled") {
        return res.status(410).json({ error: "APPOINTMENT_CANCELLED" });
      }
      // Task #975 — gate the public portal on the upfront payment.
      // Only `paid` and `covered_by_subscription` appointments may
      // progress through triage/consent/OTP/waiting-room. `pending`
      // (awaiting payment) and `payment_failed` are blocked with a
      // 402 so the patient app can route them to checkout. Routes
      // that need to operate BEFORE payment (the join landing and
      // the payment-intent endpoint itself) opt out via allowUnpaid.
      const paymentStatus = String(row.payment_status ?? "pending");
      if (
        !allowUnpaid &&
        paymentStatus !== "paid" &&
        paymentStatus !== "covered_by_subscription"
      ) {
        return res.status(402).json({
          error: "PAYMENT_REQUIRED",
          paymentStatus,
          appointmentId: row.id,
        });
      }
      // Status whitelist — keeps a "scheduled" portal link from working
      // after the appointment has flipped to "completed", and vice-versa
      // for the post-consult feedback link.
      if (!allowedStatuses.includes(row.status)) {
        return res
          .status(410)
          .json({ error: "APPOINTMENT_STATUS_INVALID", status: row.status });
      }

      const usedAt = row.join_token_used_at
        ? row.join_token_used_at instanceof Date
          ? row.join_token_used_at
          : new Date(row.join_token_used_at)
        : null;
      if (usedAt && !allowBurned) {
        return res.status(410).json({ error: "JOIN_TOKEN_ALREADY_USED" });
      }

      // If the route shape pins an explicit `:apptId`, the token must
      // belong to that appointment. Without this check, a route like
      // `/feedback/:apptId?token=...` would let any valid token unlock
      // any appointment-id (the very IDOR we're guarding against).
      const apptIdParam = req.params.apptId ?? req.params.appointmentId;
      if (apptIdParam !== undefined) {
        const expected = Number(apptIdParam);
        if (!Number.isFinite(expected) || expected !== row.id) {
          return res.status(404).json({ error: "INVALID_JOIN_TOKEN" });
        }
      }

      const moduleEnabled = await resolveModuleEnabled(row.org_id, row.branch_id, "vc");
      if (!moduleEnabled) {
        return res.status(403).json({ error: "VC_MODULE_DISABLED" });
      }

      req.vcPortalAppt = {
        id: row.id,
        orgId: row.org_id,
        branchId: row.branch_id,
        patientId: row.patient_id,
        doctorId: row.doctor_id,
        slotId: row.slot_id,
        status: row.status,
        scheduledAt,
        joinToken: row.join_token,
        joinTokenExpiresAt: explicitExpiry,
        joinTokenUsedAt: usedAt,
        paymentStatus,
      };
      next();
      return;
    } catch (e) {
      console.error("[vc-public-token] guard failed:", e);
      res.status(500).json({ error: "JOIN_TOKEN_LOOKUP_FAILED" });
      return;
    }
  };
}
