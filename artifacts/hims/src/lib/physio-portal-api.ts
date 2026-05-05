/**
 * Physio patient portal — fetch helpers (Task #1009).
 *
 * Mirrors `vc-portal/portalApi.ts` but for the HEP/progress portal.
 * The patient is unauthenticated; the URL token is the only proof of
 * access, so we send `credentials: "omit"` to avoid leaking any stale
 * staff auth cookie if the same browser previously signed in.
 */
function withBase(path: string): string {
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/+$/, "");
  return `${base}/${path.replace(/^\/+/, "")}`;
}

export interface PortalApiError {
  status: number;
  code: string;
  message?: string;
}

async function readError(res: Response): Promise<PortalApiError> {
  let body: { code?: string; error?: string; message?: string } = {};
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  return {
    status: res.status,
    code: body?.code ?? body?.error ?? `HTTP_${res.status}`,
    message: body?.message,
  };
}

export async function physioPortalGet<T>(path: string): Promise<T> {
  const res = await fetch(withBase(path), { credentials: "omit" });
  if (!res.ok) throw await readError(res);
  return res.json() as Promise<T>;
}

export async function physioPortalPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(withBase(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw await readError(res);
  return res.json() as Promise<T>;
}

// ── Response shapes ─────────────────────────────────────────────
import type {
  PhysioHep,
  PhysioHepExercise,
  PhysioHepComplianceLog,
  OutcomeScoreName,
  OutcomeMeasurementPoint,
} from "./physio-api";

export interface PhysioPortalHepResponse {
  hep: Pick<
    PhysioHep,
    | "id"
    | "hepName"
    | "hepVersion"
    | "hepStatus"
    | "issuedDate"
    | "validUntil"
    | "overallFrequency"
    | "specialInstructions"
  >;
  patient: { firstName: string } | null;
  exercises: PhysioHepExercise[];
  recentLogs: PhysioHepComplianceLog[];
}

export interface PhysioPortalAppointment {
  id: number;
  sessionDate: string | null;
  sessionTime: string | null;
  attendanceStatus: string | null;
}
export interface PhysioPortalAppointmentsResponse {
  appointments: PhysioPortalAppointment[];
}

/** Patient self-service appointments (Task #1081). */
export interface PhysioPortalMyAppointment {
  id: number;
  appointmentDate: string | null;
  startTime: string | null;
  endTime: string | null;
  appointmentType: string | null;
  appointmentStatus: string | null;
  patientConfirmedAt: string | null;
  rescheduleRequestedAt: string | null;
  rescheduleRequestReason: string | null;
  noShowRiskScore?: number | null;
}
export interface PhysioPortalMyAppointmentsResponse {
  patient: { firstName: string } | null;
  upcoming: PhysioPortalMyAppointment[];
  past: PhysioPortalMyAppointment[];
}
export interface PhysioPortalAppointmentActionResponse {
  appointment: PhysioPortalMyAppointment;
}

export interface PhysioPortalProgressResponse {
  episode: {
    id: number;
    episodeNumber: string | null;
    startDate: string | null;
    totalSessionsPlanned: number | null;
    sessionsCompleted: number;
    sessionsCancelled: number;
    sessionsNoShow: number;
  } | null;
  outcomes: {
    id: number;
    scoreName: OutcomeScoreName;
    measurementPoint: OutcomeMeasurementPoint | null;
    scoreDate: string;
    rawScore: string | null;
    maxScore: string | null;
    percentageScore: string | null;
  }[];
  sessions: {
    id: number;
    sessionNumber: number | null;
    sessionDate: string | null;
    attendanceStatus: string | null;
  }[];
}
