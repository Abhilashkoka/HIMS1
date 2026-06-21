/**
 * VC compliance-log helper (Task #960).
 *
 * Single insertion path used by every Task #960 surface — pipeline
 * steps, in-call AI route handlers, prescription-compliance gate —
 * so the audit trail is uniform. The table is created by the VC
 * Drizzle migration (lib/db/drizzle/0008_vc_bootstrap.sql) and is
 * intentionally append-only; no caller updates rows after insertion.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

export type VcComplianceSeverity = "info" | "warning" | "critical";

export interface VcComplianceLogInput {
  orgId: number;
  branchId?: number | null;
  eventType: string;
  severity?: VcComplianceSeverity;
  appointmentId?: number | null;
  sessionId?: number | null;
  patientId?: number | null;
  doctorId?: number | null;
  actorUserId?: number | null;
  actorRole?: string | null;
  subject?: string | null;
  description?: string | null;
  meta?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/**
 * Append a row to vc_compliance_log. Never throws — compliance
 * logging must never block the calling business operation.
 */
export async function logVcCompliance(input: VcComplianceLogInput): Promise<number | null> {
  try {
    const r = await db.execute<{ id: number }>(sql`
      INSERT INTO vc_compliance_log
        (org_id, branch_id, event_type, severity, appointment_id, session_id,
         patient_id, doctor_id, actor_user_id, actor_role,
         subject, description, ip_address, user_agent, meta)
      VALUES
        (${input.orgId}, ${input.branchId ?? null},
         ${input.eventType}, ${input.severity ?? "info"},
         ${input.appointmentId ?? null}, ${input.sessionId ?? null},
         ${input.patientId ?? null}, ${input.doctorId ?? null},
         ${input.actorUserId ?? null}, ${input.actorRole ?? null},
         ${input.subject ?? null}, ${input.description ?? null},
         ${input.ipAddress ?? null}, ${input.userAgent ?? null},
         ${input.meta ? sql`${JSON.stringify(input.meta)}::jsonb` : sql`NULL`})
      RETURNING id;
    `);
    return r.rows[0]?.id ?? null;
  } catch (e) {
    console.error("[vc/compliance] insert failed:", e);
    return null;
  }
}
