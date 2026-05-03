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
};
