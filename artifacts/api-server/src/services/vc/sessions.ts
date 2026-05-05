/**
 * VC session lifecycle service (Task #959 §5).
 *
 * State machine:
 *   scheduled → waiting → active → completed
 *                                ↘ dropped
 *                                ↘ no_show
 *
 * `endSession()` performs the terminal transition. The realtime
 * `vc.session.completed` emit ONLY fires on the canonical completed
 * transition — dropped/no_show do NOT emit so downstream MedASR /
 * clinical-summary workers don't process aborted calls.
 */
import { randomBytes } from "crypto";
import {
  db,
  vcSessionsTable,
  vcAppointmentsTable,
  vcWaitingRoomTable,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import emitter from "../../realtime/realtimeEmitter";

export type VcSessionStatus =
  | "scheduled"
  | "waiting"
  | "active"
  | "completed"
  | "dropped"
  | "no_show";

export type VcModality = "video" | "audio" | "chat";

export type VcSessionEndReason =
  | "doctor_ended"
  | "patient_ended"
  | "network_dropped"
  | "no_show_timeout";

export const ALLOWED_TRANSITIONS: Record<VcSessionStatus, VcSessionStatus[]> = {
  scheduled: ["waiting", "no_show"],
  waiting: ["active", "no_show", "dropped"],
  active: ["completed", "dropped"],
  completed: [],
  dropped: [],
  no_show: [],
};

export function canTransition(from: VcSessionStatus, to: VcSessionStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function generateRoomId(): string {
  return randomBytes(18).toString("base64url");
}

export interface VcSessionRow {
  id: number;
  orgId: number;
  branchId: number | null;
  appointmentId: number;
  roomId: string;
  status: VcSessionStatus;
  activeModality: VcModality;
  patientJoinedAt: Date | null;
  doctorJoinedAt: Date | null;
  startedAt: Date | null;
  endedAt: Date | null;
  durationSecs: number | null;
  failureReason: string | null;
  technicalIssues: unknown;
  reconnectUntilAt: Date | null;
}

function mapRow(r: Record<string, unknown>): VcSessionRow {
  return {
    id: Number(r["id"]),
    orgId: Number(r["org_id"]),
    branchId: r["branch_id"] == null ? null : Number(r["branch_id"]),
    appointmentId: Number(r["appointment_id"]),
    roomId: String(r["room_id"]),
    status: String(r["status"]) as VcSessionStatus,
    activeModality: String(r["active_modality"] ?? "video") as VcModality,
    patientJoinedAt: r["patient_joined_at"] ? new Date(r["patient_joined_at"] as string) : null,
    doctorJoinedAt: r["doctor_joined_at"] ? new Date(r["doctor_joined_at"] as string) : null,
    startedAt: r["started_at"] ? new Date(r["started_at"] as string) : null,
    endedAt: r["ended_at"] ? new Date(r["ended_at"] as string) : null,
    durationSecs: r["duration_secs"] == null ? null : Number(r["duration_secs"]),
    failureReason: r["failure_reason"] == null ? null : String(r["failure_reason"]),
    technicalIssues: r["technical_issues"] ?? [],
    reconnectUntilAt: r["reconnect_until_at"]
      ? new Date(r["reconnect_until_at"] as string)
      : null,
  };
}

export async function getSessionByAppointment(
  appointmentId: number,
): Promise<VcSessionRow | null> {
  const found = await db.execute(sql`
    SELECT * FROM vc_sessions
     WHERE appointment_id = ${appointmentId}
     ORDER BY id DESC
     LIMIT 1;
  `);
  const row = found.rows[0];
  return row ? mapRow(row as Record<string, unknown>) : null;
}

export async function getSessionById(id: number): Promise<VcSessionRow | null> {
  const found = await db.execute(sql`SELECT * FROM vc_sessions WHERE id = ${id} LIMIT 1;`);
  const row = found.rows[0];
  return row ? mapRow(row as Record<string, unknown>) : null;
}

export interface StartSessionResult {
  session: VcSessionRow;
  created: boolean;
}

export async function startSessionForAppointment(input: {
  orgId: number;
  branchId: number | null;
  appointmentId: number;
  startedByUserId: number | null;
}): Promise<
  | { ok: true; result: StartSessionResult }
  | { ok: false; reason: "APPOINTMENT_NOT_FOUND" | "SESSION_ENDED" | "APPOINTMENT_CANCELLED" }
> {
  const apptRow = await db.execute<{
    id: number;
    org_id: number;
    branch_id: number | null;
    status: string;
    doctor_id: number;
    patient_id: number;
  }>(sql`
    SELECT id, org_id, branch_id, status, doctor_id, patient_id
      FROM vc_appointments
     WHERE id = ${input.appointmentId} AND org_id = ${input.orgId}
     LIMIT 1;
  `);
  const appt = apptRow.rows[0];
  if (!appt) return { ok: false, reason: "APPOINTMENT_NOT_FOUND" };
  if (appt.status === "cancelled") return { ok: false, reason: "APPOINTMENT_CANCELLED" };

  const existing = await getSessionByAppointment(input.appointmentId);
  if (existing) {
    if (
      existing.status === "completed" ||
      existing.status === "dropped" ||
      existing.status === "no_show"
    ) {
      return { ok: false, reason: "SESSION_ENDED" };
    }
    return { ok: true, result: { session: existing, created: false } };
  }

  const roomId = generateRoomId();
  const inserted = await db.execute(sql`
    INSERT INTO vc_sessions
      (org_id, branch_id, appointment_id, room_id, status, active_modality)
    VALUES
      (${input.orgId}, ${input.branchId}, ${input.appointmentId}, ${roomId}, 'waiting', 'video')
    RETURNING *;
  `);
  await db
    .update(vcAppointmentsTable)
    .set({ status: "in_consultation", updatedAt: new Date() })
    .where(
      and(
        eq(vcAppointmentsTable.id, input.appointmentId),
        eq(vcAppointmentsTable.orgId, input.orgId),
      ),
    );

  const row = mapRow(inserted.rows[0] as Record<string, unknown>);
  return { ok: true, result: { session: row, created: true } };
}

/**
 * Mark a peer joined; updates the role-specific timestamp column.
 * Auto-promotes waiting → active once both sides are present.
 */
export async function recordPeerJoin(
  sessionId: number,
  role: "patient" | "doctor",
): Promise<VcSessionRow | null> {
  if (role === "patient") {
    await db.execute(sql`
      UPDATE vc_sessions
         SET patient_joined_at = COALESCE(patient_joined_at, NOW()),
             updated_at = NOW()
       WHERE id = ${sessionId};
    `);
  } else {
    await db.execute(sql`
      UPDATE vc_sessions
         SET doctor_joined_at = COALESCE(doctor_joined_at, NOW()),
             updated_at = NOW()
       WHERE id = ${sessionId};
    `);
  }
  const after = await getSessionById(sessionId);
  if (
    after &&
    after.status === "waiting" &&
    after.patientJoinedAt &&
    after.doctorJoinedAt
  ) {
    await transitionTo(sessionId, "active");
    return await getSessionById(sessionId);
  }
  return after;
}

export interface TransitionOptions {
  failureReason?: string;
}

/**
 * Apply a status transition with safety check. All values are
 * parameterized through drizzle's update builder.
 */
export async function transitionTo(
  sessionId: number,
  to: VcSessionStatus,
  opts: TransitionOptions = {},
): Promise<VcSessionRow | null> {
  const current = await getSessionById(sessionId);
  if (!current) return null;
  if (current.status === to) return current;
  if (!canTransition(current.status, to)) return null;

  const now = new Date();
  const updates: Partial<typeof vcSessionsTable.$inferInsert> = {
    status: to,
    updatedAt: now,
  };
  if (to === "active" && !current.startedAt) {
    updates.startedAt = now;
  }
  const isTerminal = to === "completed" || to === "dropped" || to === "no_show";
  if (isTerminal) {
    updates.endedAt = now;
  }
  if (opts.failureReason !== undefined) {
    updates.failureReason = opts.failureReason;
  }

  await db
    .update(vcSessionsTable)
    .set(updates)
    .where(eq(vcSessionsTable.id, sessionId));

  if (isTerminal && current.startedAt) {
    await db.execute(sql`
      UPDATE vc_sessions
         SET duration_secs = EXTRACT(EPOCH FROM (NOW() - started_at))::INTEGER
       WHERE id = ${sessionId} AND started_at IS NOT NULL;
    `);
  }
  return await getSessionById(sessionId);
}

/** Append a fallback entry to `technical_issues` and flip modality. */
export async function appendTechnicalIssue(
  sessionId: number,
  entry: { reason: string; from: VcModality; to: VcModality },
): Promise<void> {
  await db.execute(sql`
    UPDATE vc_sessions
       SET technical_issues = COALESCE(technical_issues, '[]'::jsonb)
                              || ${JSON.stringify({ ...entry, atIso: new Date().toISOString() })}::jsonb,
           active_modality = ${entry.to},
           updated_at = NOW()
     WHERE id = ${sessionId};
  `);
}

export async function startReconnectWindow(sessionId: number, secs = 60): Promise<void> {
  await db.execute(sql`
    UPDATE vc_sessions
       SET reconnect_until_at = NOW() + (${secs} || ' seconds')::interval,
           updated_at = NOW()
     WHERE id = ${sessionId};
  `);
}

export async function clearReconnectWindow(sessionId: number): Promise<void> {
  await db.execute(sql`
    UPDATE vc_sessions
       SET reconnect_until_at = NULL,
           updated_at = NOW()
     WHERE id = ${sessionId};
  `);
}

/**
 * Terminal transition. The realtime `vc.session.completed` emit ONLY
 * fires when the resulting status is `completed` — dropped/no_show
 * do NOT emit, since downstream consumers (MedASR transcript, summary)
 * shouldn't process aborted calls.
 */
export async function endSession(input: {
  sessionId: number;
  reason: VcSessionEndReason;
  endedByUserId: number | null;
}): Promise<
  | { ok: true; session: VcSessionRow }
  | { ok: false; reason: "SESSION_NOT_FOUND" | "INVALID_TRANSITION" }
> {
  const cur = await getSessionById(input.sessionId);
  if (!cur) return { ok: false, reason: "SESSION_NOT_FOUND" };

  const target: VcSessionStatus =
    input.reason === "no_show_timeout"
      ? "no_show"
      : input.reason === "network_dropped"
        ? "dropped"
        : "completed";

  if (!canTransition(cur.status, target) && cur.status !== target) {
    return { ok: false, reason: "INVALID_TRANSITION" };
  }

  const updated = cur.status === target
    ? cur
    : await transitionTo(input.sessionId, target, { failureReason: input.reason });
  if (!updated) return { ok: false, reason: "INVALID_TRANSITION" };

  await db
    .update(vcWaitingRoomTable)
    .set({ status: "completed", leftAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(vcWaitingRoomTable.appointmentId, updated.appointmentId),
        eq(vcWaitingRoomTable.status, "admitted"),
      ),
    );

  if (target === "completed") {
    await db
      .update(vcAppointmentsTable)
      .set({ status: "completed", updatedAt: new Date() })
      .where(eq(vcAppointmentsTable.id, updated.appointmentId));
  } else if (target === "no_show") {
    await db
      .update(vcAppointmentsTable)
      .set({
        status: "no_show",
        noShowMarkedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(vcAppointmentsTable.id, updated.appointmentId));
  }

  // Only emit on the happy-path terminal state. dropped / no_show
  // do not produce a recording worth transcribing.
  if (updated.status === "completed") {
    try {
      emitter.emitChange("vc.session.completed", {
        sessionId: updated.id,
        orgId: updated.orgId,
        branchId: updated.branchId,
        appointmentId: updated.appointmentId,
        status: updated.status,
        endedReason: input.reason,
        endedByUserId: input.endedByUserId,
        durationSecs: updated.durationSecs,
      });
    } catch (e) {
      console.error("[vc/sessions] realtime emit failed:", e);
    }
  }

  return { ok: true, session: updated };
}

/**
 * Recording is double-gated: org_settings.vc_ai_ambient_scribe AND
 * a vc_consents row with recording_consent=TRUE for the appointment.
 */
export async function isRecordingPermitted(
  orgId: number,
  appointmentId: number,
): Promise<{ allowed: boolean; reason?: "ORG_TOGGLE_OFF" | "PATIENT_CONSENT_MISSING" }> {
  // Per-tenant lookup keys on `org_settings.org_id` (the multi-tenant
  // discriminator established by migration `0005_org_settings_org_id.sql`).
  // `org_settings.id` is a surrogate PK only and MUST NOT be used as a
  // tenant key — see Task #1148.
  const orgRow = await db.execute<{ vc_ai_ambient_scribe: boolean | null }>(sql`
    SELECT COALESCE(vc_ai_ambient_scribe, FALSE) AS vc_ai_ambient_scribe
      FROM org_settings
     WHERE org_id = ${orgId}
     LIMIT 1;
  `);
  if (!orgRow.rows[0]?.vc_ai_ambient_scribe) {
    return { allowed: false, reason: "ORG_TOGGLE_OFF" };
  }
  const consentRow = await db.execute<{ recording_consent: boolean | null }>(sql`
    SELECT recording_consent
      FROM vc_consents
     WHERE appointment_id = ${appointmentId}
       AND agreed = TRUE
     ORDER BY id DESC
     LIMIT 1;
  `);
  if (!consentRow.rows[0]?.recording_consent) {
    return { allowed: false, reason: "PATIENT_CONSENT_MISSING" };
  }
  return { allowed: true };
}
