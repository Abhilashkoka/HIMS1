/**
 * Physiotherapy & Rehab addon — frontend API helpers.
 *
 * Thin wrappers around fetch using the existing `authFetch` helper.
 * Each phase's pages call into here so all physio API URL strings
 * live in one place. Types reflect the API row shapes (loose `unknown`
 * for JSON columns; refine when each phase wires AI panels).
 */
import { authFetch } from "./authFetch";

export type ReferralSource = "opd" | "ipd" | "external" | "self" | "er";
export type ReferralUrgency = "immediate" | "urgent" | "routine";
export type ReferralStatus =
  | "pending"
  | "accepted"
  | "in_progress"
  | "discharged"
  | "cancelled";

export interface PhysioReferral {
  id: number;
  orgId: number;
  branchId: number | null;
  patientId: number;
  uhid: string | null;
  referralNumber: string | null;
  referralSource: ReferralSource;
  referringDoctorId: number | null;
  referringDept: string | null;
  ipdAdmissionId: number | null;
  surgeryId: number | null;
  diagnosis: string | null;
  icd10Code: string | null;
  referralReason: string | null;
  urgency: ReferralUrgency;
  precautions: string | null;
  contraindications: string | null;
  weightBearingStatus: string | null;
  referralStatus: ReferralStatus;
  assignedPhysioId: number | null;
  acceptedAt: string | null;
  firstSessionAt: string | null;
  dischargedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type EpisodeType = "outpatient" | "inpatient" | "tele" | "home";
export type EpisodeStatus = "active" | "on_hold" | "discharged" | "transferred";

export interface PhysioEpisode {
  id: number;
  orgId: number;
  branchId: number | null;
  patientId: number;
  referralId: number | null;
  episodeNumber: string | null;
  episodeType: EpisodeType;
  ipdAdmissionId: number | null;
  primaryPhysioId: number | null;
  episodeStatus: EpisodeStatus;
  startDate: string | null;
  dischargeDate: string | null;
  diagnosis: string | null;
  icd10Primary: string | null;
  bodyRegion: string | null;
  totalSessionsPlanned: number | null;
  sessionsCompleted: number;
  sessionsCancelled: number;
  sessionsNoShow: number;
  createdAt: string;
  updatedAt: string;
}

async function jsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      /* noop */
    }
    const code =
      (body as any)?.code ?? `HTTP_${res.status}`;
    const message =
      (body as any)?.message ?? `${res.status} ${res.statusText}`;
    throw Object.assign(new Error(`${code}: ${message}`), { status: res.status, body });
  }
  return res.json() as Promise<T>;
}

export const physioApi = {
  // Referrals
  listReferrals: async (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    const q = qs.toString();
    const res = await authFetch(`/api/physio/referrals${q ? `?${q}` : ""}`);
    return jsonOrThrow<{ referrals: PhysioReferral[]; limit: number; offset: number }>(res);
  },
  queueReferrals: async () => {
    const res = await authFetch(`/api/physio/referrals/queue`);
    return jsonOrThrow<{ referrals: PhysioReferral[] }>(res);
  },
  getReferral: async (id: number) =>
    jsonOrThrow<PhysioReferral>(await authFetch(`/api/physio/referrals/${id}`)),
  createReferral: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioReferral>(
      await authFetch(`/api/physio/referrals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  updateReferral: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioReferral>(
      await authFetch(`/api/physio/referrals/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  acceptReferral: async (id: number, assignedPhysioId: number) =>
    jsonOrThrow<PhysioReferral>(
      await authFetch(`/api/physio/referrals/${id}/accept`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assignedPhysioId }),
      }),
    ),

  // Episodes
  listEpisodes: async (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    const q = qs.toString();
    const res = await authFetch(`/api/physio/episodes${q ? `?${q}` : ""}`);
    return jsonOrThrow<{ episodes: PhysioEpisode[]; limit: number; offset: number }>(res);
  },
  getEpisode: async (id: number) =>
    jsonOrThrow<PhysioEpisode>(await authFetch(`/api/physio/episodes/${id}`)),
  episodesForPatient: async (patientId: number) =>
    jsonOrThrow<{ episodes: PhysioEpisode[] }>(
      await authFetch(`/api/physio/episodes/patient/${patientId}`),
    ),
  createEpisode: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioEpisode>(
      await authFetch(`/api/physio/episodes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  setEpisodeStatus: async (
    id: number,
    body: { episodeStatus: EpisodeStatus; dischargeDate?: string },
  ) =>
    jsonOrThrow<PhysioEpisode>(
      await authFetch(`/api/physio/episodes/${id}/status`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),

  // Assessments (Phase 2)
  listAssessments: async (episodeId: number) =>
    jsonOrThrow<{ assessments: PhysioAssessment[] }>(
      await authFetch(`/api/physio/assessments/episode/${episodeId}`),
    ),
  getAssessment: async (id: number) =>
    jsonOrThrow<PhysioAssessment>(await authFetch(`/api/physio/assessments/${id}`)),
  createAssessment: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioAssessment>(
      await authFetch(`/api/physio/assessments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  updateAssessment: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioAssessment>(
      await authFetch(`/api/physio/assessments/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  signAssessment: async (id: number) =>
    jsonOrThrow<PhysioAssessment>(
      await authFetch(`/api/physio/assessments/${id}/sign`, { method: "POST" }),
    ),

  // Treatment Plans (Phase 3)
  listPlans: async (episodeId: number) =>
    jsonOrThrow<{ plans: PhysioPlan[] }>(
      await authFetch(`/api/physio/plans/episode/${episodeId}`),
    ),
  getPlan: async (id: number) =>
    jsonOrThrow<PhysioPlan>(await authFetch(`/api/physio/plans/${id}`)),
  createPlan: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioPlan>(
      await authFetch(`/api/physio/plans`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  updatePlan: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioPlan>(
      await authFetch(`/api/physio/plans/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  consentPlan: async (id: number, consent: boolean) =>
    jsonOrThrow<PhysioPlan>(
      await authFetch(`/api/physio/plans/${id}/consent`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ consent }),
      }),
    ),
  cancelPlan: async (id: number) =>
    jsonOrThrow<PhysioPlan>(
      await authFetch(`/api/physio/plans/${id}/cancel`, { method: "POST" }),
    ),

  // Session Notes (Phase 4)
  listSessions: async (episodeId: number) =>
    jsonOrThrow<{ sessions: PhysioSession[] }>(
      await authFetch(`/api/physio/sessions/episode/${episodeId}`),
    ),
  getSession: async (id: number) =>
    jsonOrThrow<PhysioSession>(await authFetch(`/api/physio/sessions/${id}`)),
  createSession: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioSession>(
      await authFetch(`/api/physio/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  updateSession: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioSession>(
      await authFetch(`/api/physio/sessions/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  signSession: async (id: number) =>
    jsonOrThrow<PhysioSession>(
      await authFetch(`/api/physio/sessions/${id}/sign`, { method: "POST" }),
    ),
};

// ── Phase 2 — Assessments ────────────────────────────────────────
export type AssessmentType = "initial" | "progress" | "discharge";
export interface PhysioAssessment {
  id: number;
  orgId: number;
  episodeId: number;
  patientId: number;
  physioId: number | null;
  assessmentDate: string;
  assessmentType: AssessmentType;
  chiefComplaint: string | null;
  onsetDate: string | null;
  onsetType: string | null;
  durationWeeks: number | null;
  painScoreNrs: number | null;
  bodyChartData: unknown;
  aggravatingFactors: string | null;
  easingFactors: string | null;
  redFlags: unknown;
  yellowFlags: unknown;
  posturalFindings: string | null;
  gaitFindings: string | null;
  romMeasurements: unknown;
  strengthTesting: unknown;
  specialTests: unknown;
  functionalScores: unknown;
  clinicalImpression: string | null;
  physioDiagnosis: string | null;
  icd10Suggestion: string | null;
  precautions: string | null;
  contraindications: string | null;
  signedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ── Phase 3 — Treatment Plans ───────────────────────────────────
export type PlanStatus = "active" | "completed" | "cancelled";
export interface PhysioPlan {
  id: number;
  orgId: number;
  episodeId: number;
  patientId: number;
  physioId: number | null;
  planVersion: number;
  planStatus: PlanStatus;
  problemsList: unknown;
  shortTermGoals: unknown;
  longTermGoals: unknown;
  plannedInterventions: unknown;
  sessionFrequency: number | null;
  programmeDurationWeeks: number | null;
  totalSessionsPlanned: number | null;
  reviewIntervalSessions: number;
  hepIncluded: boolean;
  precautions: string | null;
  patientConsent: boolean;
  patientConsentAt: string | null;
  aiPlanGenerated: boolean;
  aiPlanDraft: unknown;
  therapistModified: boolean;
  ipdProtocolId: number | null;
  ipdCurrentPhase: number | null;
  createdAt: string;
  updatedAt: string;
}

// ── Phase 4 — Session Notes ─────────────────────────────────────
export type AttendanceStatus = "present" | "cancelled" | "no_show" | "late_cancel";
export type HepCompliance = "done" | "partial" | "not_done" | "no_hep";
export type ProgressStatus = "on_track" | "ahead" | "behind" | "plateau" | "deteriorating";
export interface PhysioSession {
  id: number;
  orgId: number;
  branchId: number | null;
  episodeId: number;
  patientId: number;
  physioId: number | null;
  planId: number | null;
  sessionNumber: number | null;
  sessionDate: string | null;
  sessionTime: string | null;
  durationMinutes: number | null;
  attendanceStatus: AttendanceStatus;
  cancellationReason: string | null;
  painScore: number | null;
  hepCompliance: HepCompliance | null;
  subjectiveNotes: string | null;
  responseToTreatment: string | null;
  adverseReaction: boolean;
  adverseReactionDetail: string | null;
  assessmentNotes: string | null;
  progressStatus: ProgressStatus | null;
  planNextSession: string | null;
  soapSubjective: string | null;
  soapObjective: string | null;
  soapAssessment: string | null;
  soapPlan: string | null;
  aiSoapGenerated: boolean;
  aiSoapConfirmed: boolean;
  signedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
