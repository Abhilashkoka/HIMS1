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
  specialty: string | null;
  totalSessionsPlanned: number | null;
  sessionsCompleted: number;
  sessionsCancelled: number;
  sessionsNoShow: number;
  progressStatus: ProgressStatus | null;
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

/**
 * Walk a zod `error.format()` tree and collect every field path that
 * has a `_errors` entry. The root-level errors (paths with no key) are
 * returned as `"(body)"` so the user still sees something useful.
 */
function collectInvalidFieldPaths(
  details: unknown,
  prefix: string[] = [],
): string[] {
  if (!details || typeof details !== "object") return [];
  const out: string[] = [];
  const node = details as Record<string, unknown>;
  const ownErrors = node._errors;
  if (Array.isArray(ownErrors) && ownErrors.length > 0) {
    out.push(prefix.length === 0 ? "(body)" : prefix.join("."));
  }
  for (const [key, child] of Object.entries(node)) {
    if (key === "_errors") continue;
    out.push(...collectInvalidFieldPaths(child, [...prefix, key]));
  }
  return out;
}

/**
 * Build a human-readable toast description for a save failure. When
 * the API rejected the payload with `{ code: "INVALID_BODY", details }`,
 * we surface the offending field path(s) so a clinician (and the next
 * code reviewer) can see at a glance which field the server choked on
 * — instead of the bare "400 Bad Request" we used to show.
 */
export function describePhysioSaveError(err: unknown): string {
  const error = err as
    | (Error & { body?: { code?: string; details?: unknown; message?: string } })
    | undefined;
  const body = error?.body;
  if (body?.code === "INVALID_BODY") {
    const fields = Array.from(new Set(collectInvalidFieldPaths(body.details)));
    if (fields.length > 0) {
      // Cap the list so a giant zod tree doesn't blow up the toast.
      const shown = fields.slice(0, 5).join(", ");
      const more = fields.length > 5 ? ` (+${fields.length - 5} more)` : "";
      return `Server rejected: ${shown}${more}`;
    }
    if (typeof body.message === "string" && body.message.length > 0) {
      return `Server rejected request: ${body.message}`;
    }
    return "Server rejected the request body.";
  }
  return error?.message ?? "Unknown error";
}

// ── Task #1071 — patient-scoped physio bill listing ─────────────
/**
 * One physio bill row returned by `physioApi.listPatientBills`. Backed
 * by `patient_bills` rows of type `physio_session` or `physio_package`.
 * Money columns are serialized as strings by the DB driver (numeric
 * columns), so the UI parses them with `Number(...)`. Package rows carry
 * the originating package's consumption counters so the table can show
 * "X of Y sessions consumed".
 */
export interface PhysioPatientBill {
  id: number;
  billNumber: string | null;
  billType: "physio_session" | "physio_package";
  subtotal: string | null;
  discountAmount: string | null;
  gstAmount: string | null;
  netAmount: string | null;
  amountPaid: string | null;
  balanceDue: string | null;
  paymentStatus: string | null;
  isCancelled: boolean | null;
  createdAt: string | null;
  items: unknown;
  packageId: number | null;
  packageName: string | null;
  packageTotalSessions: number | null;
  packageSessionsUsed: number | null;
  packageStatus: string | null;
}

export const physioApi = {
  // Task #1071 — every physio_session + physio_package bill for a
  // patient, surfaced in the episode "Bills" tab for review / reprint.
  listPatientBills: async (patientId: number) =>
    jsonOrThrow<{ bills: PhysioPatientBill[] }>(
      await authFetch(`/api/physio/billing/patient/${patientId}`),
    ),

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
  // Referral counts per UI source tab, server-side aggregated so the
  // queue tabs stay accurate under pagination (the list only fetches
  // the visible page). Accepts the same status/urgency filters as the
  // list so the counts track the active status filter.
  referralSourceCounts: async (
    params: Record<string, string | number | undefined> = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    const q = qs.toString();
    const res = await authFetch(`/api/physio/referrals/source-counts${q ? `?${q}` : ""}`);
    return jsonOrThrow<{ counts: { all: number; opd: number; ipd: number; walk_in: number } }>(res);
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

  // ── Phase 5 — Progress Reviews ────────────────────────────────
  // `pending` is the next scheduled placeholder review (or null if
  // none is currently scheduled — e.g. discharged episode). It is
  // returned alongside the completed history so the episode page
  // can show the next-due date without an extra round-trip.
  listReviews: async (episodeId: number) =>
    jsonOrThrow<{ reviews: PhysioProgressReview[]; pending: PhysioProgressReview | null }>(
      await authFetch(`/api/physio/reviews/episode/${episodeId}`),
    ),
  getReview: async (id: number) =>
    jsonOrThrow<PhysioProgressReview>(await authFetch(`/api/physio/reviews/${id}`)),
  createReview: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioProgressReview>(
      await authFetch(`/api/physio/reviews`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  updateReview: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioProgressReview>(
      await authFetch(`/api/physio/reviews/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  rescheduleReview: async (id: number, scheduledDate: string) =>
    jsonOrThrow<PhysioProgressReview>(
      await authFetch(`/api/physio/reviews/${id}/reschedule`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scheduledDate }),
      }),
    ),
  // Task #1120 — pending reviews scoped to the caller's caseload, used
  // by the physio dashboard "Next reviews due" widget. Returned in
  // `scheduled_date` order so the most overdue rows render first.
  upcomingReviews: async (limit = 10) =>
    jsonOrThrow<{ reviews: PhysioUpcomingReview[] }>(
      await authFetch(`/api/physio/reviews/upcoming?limit=${limit}`),
    ),
  /**
   * Task #1158 — list every overdue physio review for a clinician's
   * caseload. The default `physioId=me` matches the JWT user; pass
   * `"all"` to opt into the org-wide view (managers / coordinators).
   *
   * Complementary to `upcomingReviews`: this returns only the strictly
   * overdue rows (the J4 cron set), with org/branch scope, used by the
   * dashboard "Reviews due" triage card that deep-links into each
   * episode's Progress tab.
   */
  listOverdueReviews: async (
    physioId: number | "me" | "all" = "me",
  ) =>
    jsonOrThrow<PhysioOverdueReviewList>(
      await authFetch(
        `/api/physio/reviews/overdue?physioId=${encodeURIComponent(String(physioId))}`,
      ),
    ),

  // ── Task #1157 — review-due snooze (per physio + episode) ─────
  // The snooze parks the J4 `physio_review_due` reminder for `days`
  // calendar days. `getReviewSnooze` returns null when no active
  // snooze exists (or when one expired and was never replaced).
  getReviewSnooze: async (episodeId: number) =>
    jsonOrThrow<{
      snooze:
        | {
            orgId: number;
            physioId: number;
            episodeId: number;
            snoozedUntil: string;
            reason: string | null;
            createdAt: string;
          }
        | null;
      allowedDays: number[];
    }>(await authFetch(`/api/physio/reviews/${episodeId}/snooze`)),
  snoozeReview: async (episodeId: number, days: number, reason?: string) =>
    jsonOrThrow<{
      snooze: {
        orgId: number;
        physioId: number;
        episodeId: number;
        snoozedUntil: string;
        reason: string | null;
        createdAt: string;
      };
      allowedDays: number[];
    }>(
      await authFetch(`/api/physio/reviews/${episodeId}/snooze`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ days, ...(reason ? { reason } : {}) }),
      }),
    ),
  clearReviewSnooze: async (episodeId: number) =>
    jsonOrThrow<{ ok: true }>(
      await authFetch(`/api/physio/reviews/${episodeId}/snooze`, {
        method: "DELETE",
      }),
    ),

  // ── Task #1249 — admin: active snoozes across the team ─────────
  // Org/branch admins list every currently-active review snooze
  // (snoozed_until > NOW()) for their org/branch scope, and can
  // clear one from the row. Backed by `GET /physio/admin/snoozes`
  // and `DELETE /physio/admin/snoozes/:physioId/:episodeId`.
  listActiveSnoozes: async () =>
    jsonOrThrow<PhysioActiveSnoozeList>(
      await authFetch(`/api/physio/admin/snoozes`),
    ),
  clearTeamSnooze: async (physioId: number, episodeId: number) =>
    jsonOrThrow<{ ok: true }>(
      await authFetch(
        `/api/physio/admin/snoozes/${physioId}/${episodeId}`,
        { method: "DELETE" },
      ),
    ),

  // ── Phase 6 — HEP ─────────────────────────────────────────────
  listHeps: async (episodeId: number) =>
    jsonOrThrow<{ heps: PhysioHep[] }>(
      await authFetch(`/api/physio/hep/episode/${episodeId}`),
    ),
  getHep: async (id: number) =>
    jsonOrThrow<PhysioHep & { exercises: PhysioHepExercise[] }>(
      await authFetch(`/api/physio/hep/${id}`),
    ),
  createHep: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioHep>(
      await authFetch(`/api/physio/hep`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  updateHep: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioHep>(
      await authFetch(`/api/physio/hep/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  sendHep: async (id: number) =>
    jsonOrThrow<PhysioHep & { delivery?: HepDeliveryResult }>(
      await authFetch(`/api/physio/hep/${id}/send`, { method: "POST" }),
    ),
  cancelHep: async (id: number) =>
    jsonOrThrow<PhysioHep>(
      await authFetch(`/api/physio/hep/${id}/cancel`, { method: "POST" }),
    ),
  listHepCompliance: async (id: number) =>
    jsonOrThrow<{ logs: PhysioHepComplianceLog[] }>(
      await authFetch(`/api/physio/hep/${id}/compliance`),
    ),
  // Task #1108 — every patient-link dispatch attempt for this HEP's
  // episode/patient (one row per channel per send/resend), newest
  // first, for the builder's "Delivery history" section.
  listHepDeliveries: async (id: number) =>
    jsonOrThrow<{ deliveries: HepDeliveryLogEntry[] }>(
      await authFetch(`/api/physio/hep/${id}/delivery`),
    ),
  logHepCompliance: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioHepComplianceLog>(
      await authFetch(`/api/physio/hep/${id}/compliance`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),

  // ── Phase 7 — Discharge ───────────────────────────────────────
  getDischarge: async (episodeId: number) =>
    jsonOrThrow<{ discharge: PhysioDischargeAssessment | null }>(
      await authFetch(`/api/physio/discharge/episode/${episodeId}`),
    ),
  getDischargeById: async (id: number) =>
    jsonOrThrow<PhysioDischargeAssessment>(await authFetch(`/api/physio/discharge/${id}`)),
  createDischarge: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioDischargeAssessment>(
      await authFetch(`/api/physio/discharge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  updateDischarge: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioDischargeAssessment>(
      await authFetch(`/api/physio/discharge/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  sendDischargeLetter: async (id: number) =>
    jsonOrThrow<PhysioDischargeAssessment>(
      await authFetch(`/api/physio/discharge/${id}/send-letter`, { method: "POST" }),
    ),
  getDischargeLetter: async (id: number) =>
    jsonOrThrow<{
      html: string;
      text: string;
      subject: string;
      recipients: {
        patient: { name: string; email: string | null } | null;
        referringDoctor: { name: string; email: string | null } | null;
      };
    }>(await authFetch(`/api/physio/discharge/${id}/letter`)),
  // Returns the rendered discharge letter as a PDF blob along with
  // the server-suggested filename (read from Content-Disposition so
  // the browser saves it as e.g. `discharge-letter-smith-jane-2026-05-05.pdf`).
  // Errors come back as JSON, so on a non-2xx we still try to parse
  // the body and surface the same `{code, message}` shape callers
  // already handle for the JSON letter endpoint.
  getDischargeLetterPdf: async (
    id: number,
  ): Promise<{ blob: Blob; filename: string }> => {
    const res = await authFetch(`/api/physio/discharge/${id}/letter.pdf`);
    if (!res.ok) {
      let body: { code?: string; message?: string } | undefined;
      try { body = await res.json(); } catch { /* non-JSON */ }
      const err = new Error(body?.message ?? `HTTP_${res.status}`) as Error & {
        body?: { code?: string; message?: string };
        status?: number;
      };
      err.body = body;
      err.status = res.status;
      throw err;
    }
    const disposition = res.headers.get("content-disposition") ?? "";
    const m = disposition.match(/filename="?([^";]+)"?/i);
    const filename = m?.[1] ?? `discharge-letter-${id}.pdf`;
    const blob = await res.blob();
    return { blob, filename };
  },
  emailDischargeLetter: async (
    id: number,
    body: {
      toPatient?: boolean;
      toReferringDoctor?: boolean;
      additionalEmails?: string[];
    },
  ) =>
    jsonOrThrow<{ sent: true; recipients: string[]; missing: string[]; attachment?: string }>(
      await authFetch(`/api/physio/discharge/${id}/email-letter`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  // Audit trail of discharge-letter emails for a discharge, newest
  // first. Visible to anyone with view access to the discharge so the
  // PhysioDischarge screen can show who has already been emailed.
  listDischargeLetterSends: async (id: number) =>
    jsonOrThrow<{ sends: PhysioDischargeLetterSend[] }>(
      await authFetch(`/api/physio/discharge/${id}/letter-sends`),
    ),

  // ── Phase 8 — Outcome Scores ──────────────────────────────────
  listOutcomes: async (episodeId: number) =>
    jsonOrThrow<{ outcomes: PhysioOutcomeScore[] }>(
      await authFetch(`/api/physio/outcomes/episode/${episodeId}`),
    ),
  getOutcome: async (id: number) =>
    jsonOrThrow<PhysioOutcomeScore>(await authFetch(`/api/physio/outcomes/${id}`)),
  createOutcome: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioOutcomeScore>(
      await authFetch(`/api/physio/outcomes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  updateOutcome: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioOutcomeScore>(
      await authFetch(`/api/physio/outcomes/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  deleteOutcome: async (id: number) => {
    const res = await authFetch(`/api/physio/outcomes/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) throw new Error(`HTTP_${res.status}`);
  },

  // ── Phase 9 — Exercise Library + Protocols ────────────────────
  listLibraryExercises: async (params: { q?: string; bodyRegion?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v) qs.set(k, String(v));
    }
    const q = qs.toString();
    return jsonOrThrow<{ exercises: PhysioExerciseLibrary[] }>(
      await authFetch(`/api/physio/library/exercises${q ? `?${q}` : ""}`),
    );
  },
  createLibraryExercise: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioExerciseLibrary>(
      await authFetch(`/api/physio/library/exercises`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  updateLibraryExercise: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioExerciseLibrary>(
      await authFetch(`/api/physio/library/exercises/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  deleteLibraryExercise: async (id: number) => {
    const res = await authFetch(`/api/physio/library/exercises/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) throw new Error(`HTTP_${res.status}`);
  },
  listProtocols: async () =>
    jsonOrThrow<{ protocols: PhysioRehabProtocol[] }>(
      await authFetch(`/api/physio/library/protocols`),
    ),
  createProtocol: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioRehabProtocol>(
      await authFetch(`/api/physio/library/protocols`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),

  // ── Phase 10 — AI proxy ─────────────────────────────────────────
  ai: async <T = unknown>(fn: string, body: Record<string, unknown>) => {
    const res = await authFetch(`/api/physio/ai/${fn}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    return jsonOrThrow<{ data: T; source: string; modelUsed: string; latencyMs: number }>(res);
  },
  aiHealth: async () =>
    jsonOrThrow<{ reachable: boolean; latencyMs: number | null; url: string; info: unknown; error: string | null }>(
      await authFetch(`/api/physio/ai/health`),
    ),

  // ── Phase 12 — Reports ──────────────────────────────────────────
  reportSummary: async (period: { from?: string; to?: string } = {}) => {
    const qs = buildQs(period);
    return jsonOrThrow<PhysioReportSummary>(
      await authFetch(`/api/physio/reports/summary${qs}`),
    );
  },
  reportOutcomes: async (period: { from?: string; to?: string } = {}) =>
    jsonOrThrow<PhysioReportOutcomes>(
      await authFetch(`/api/physio/reports/outcomes${buildQs(period)}`),
    ),
  reportAttendance: async (period: { from?: string; to?: string } = {}) =>
    jsonOrThrow<PhysioReportAttendance>(
      await authFetch(`/api/physio/reports/attendance${buildQs(period)}`),
    ),
  reportIpdRehab: async (period: { from?: string; to?: string } = {}) =>
    jsonOrThrow<PhysioReportIpdRehab>(
      await authFetch(`/api/physio/reports/ipd-rehab${buildQs(period)}`),
    ),
  reportHepCompliance: async (period: { from?: string; to?: string } = {}) =>
    jsonOrThrow<PhysioReportHep>(
      await authFetch(`/api/physio/reports/hep-compliance${buildQs(period)}`),
    ),
  reportPhysioPerformance: async (period: { from?: string; to?: string } = {}) =>
    jsonOrThrow<PhysioReportPerformance>(
      await authFetch(`/api/physio/reports/physio-performance${buildQs(period)}`),
    ),
  reportAiWeekly: async (period: { from?: string; to?: string } = {}) =>
    jsonOrThrow<PhysioReportAiWeekly>(
      await authFetch(`/api/physio/reports/ai-weekly${buildQs(period)}`),
    ),

  // ── Physio module settings (master / IPD / HEP / tele toggles) ──
  // Full settings — requires `physio_settings` view permission.
  getSettings: async () =>
    jsonOrThrow<PhysioModuleSettings>(await authFetch(`/api/physio/settings`)),
  // Lightweight integration flags — accessible to any authenticated user.
  // Use this when a clinical surface (e.g. IPD bed record) needs to know
  // whether to surface the physio integration without requiring the
  // settings management permission.
  getIntegrationFlags: async () =>
    jsonOrThrow<{
      physioModuleEnabled: boolean;
      physioIpdIntegration: boolean;
      physioHepPortalEnabled: boolean;
      physioTelePhysioEnabled: boolean;
    }>(await authFetch(`/api/physio/settings/integration-flags`)),
  // Lightweight outcome-score config — accessible to any authenticated
  // user. Used by clinical surfaces (Initial Assessment, Outcome
  // Tracker) to filter the instrument dropdown to admin-enabled
  // instruments without requiring `physio_settings` view permission.
  getOutcomeScoreConfig: async () =>
    jsonOrThrow<{ physioOutcomeScoreConfig: PhysioOutcomeScoreConfig }>(
      await authFetch(`/api/physio/settings/outcome-score-config`),
    ),
  // Patch a subset of the physio module settings. The server's PUT body
  // schema is `.strict()` so unknown keys 400. Filter `undefined` out
  // here so an absent field never overwrites an existing value.
  updateSettings: async (patch: PhysioSettingsUpdate) => {
    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) body[k] = v;
    }
    return jsonOrThrow<PhysioModuleSettings>(
      await authFetch(`/api/physio/settings`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  },

  // ── Phase 11 — IPD Rehab Orders ──────────────────────────────────
  listIpdOrders: async (status?: PhysioIpdOrderStatus) => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    return jsonOrThrow<{ orders: PhysioIpdRehabOrder[] }>(
      await authFetch(`/api/physio/ipd-orders${qs}`),
    );
  },
  getIpdOrder: async (id: number) =>
    jsonOrThrow<PhysioIpdOrderDetail>(await authFetch(`/api/physio/ipd-orders/${id}`)),
  getIpdOrderByAdmission: async (admissionId: number) =>
    jsonOrThrow<PhysioIpdOrderDetail>(
      await authFetch(`/api/physio/ipd-orders/by-admission/${admissionId}`),
    ),
  createIpdOrder: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioIpdRehabOrder>(
      await authFetch(`/api/physio/ipd-orders`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  advanceIpdOrderPhase: async (id: number, body: PhysioAdvancePhaseInput) =>
    jsonOrThrow<{ order: PhysioIpdRehabOrder; pendingSignoff: boolean }>(
      await authFetch(`/api/physio/ipd-orders/${id}/advance-phase`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  signOffIpdOrderPhase: async (id: number, body: { approve: boolean; notes?: string }) =>
    jsonOrThrow<{ order: PhysioIpdRehabOrder; approved: boolean }>(
      await authFetch(`/api/physio/ipd-orders/${id}/sign-off-phase`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  listIpdOrderAlerts: async (id: number) =>
    jsonOrThrow<{ alerts: PhysioIpdSurgeonAlert[] }>(
      await authFetch(`/api/physio/ipd-orders/${id}/alerts`),
    ),
  createIpdOrderAlert: async (id: number, body: PhysioCreateAlertInput) =>
    jsonOrThrow<PhysioIpdSurgeonAlert>(
      await authFetch(`/api/physio/ipd-orders/${id}/alerts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  acknowledgeIpdOrderAlert: async (orderId: number, alertId: number) =>
    jsonOrThrow<{ alert: PhysioIpdSurgeonAlert; alreadyAcknowledged: boolean }>(
      await authFetch(`/api/physio/ipd-orders/${orderId}/alerts/${alertId}/ack`, {
        method: "POST",
      }),
    ),

  // ── Phase 13 — Appointments ─────────────────────────────────────
  listAppointments: async (
    params: Record<string, string | number | undefined> = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    const q = qs.toString();
    return jsonOrThrow<{ appointments: PhysioAppointment[]; limit: number; offset: number }>(
      await authFetch(`/api/physio/appointments${q ? `?${q}` : ""}`),
    );
  },
  getAppointment: async (id: number) =>
    jsonOrThrow<PhysioAppointment>(await authFetch(`/api/physio/appointments/${id}`)),
  createAppointment: async (body: Record<string, unknown>) =>
    jsonOrThrow<PhysioAppointment>(
      await authFetch(`/api/physio/appointments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  updateAppointment: async (id: number, body: Record<string, unknown>) =>
    jsonOrThrow<PhysioAppointment>(
      await authFetch(`/api/physio/appointments/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  cancelAppointment: async (id: number, cancellationReason?: string) =>
    jsonOrThrow<PhysioAppointment>(
      await authFetch(`/api/physio/appointments/${id}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(cancellationReason ? { cancellationReason } : {}),
      }),
    ),

  // ── Task #1104 — coordinator "waiting to reschedule" queue ──────
  // Open reschedule requests: scheduled appointments where the patient
  // asked (via the public portal) for a different slot and a
  // coordinator hasn't actioned it yet.
  rescheduleQueue: async () =>
    jsonOrThrow<{ appointments: PhysioAppointment[]; count: number }>(
      await authFetch(`/api/physio/appointments/reschedule-queue`),
    ),
  // "Mark handled" — clears the reschedule request fields so the row
  // drops out of the coordinator queue.
  clearReschedule: async (id: number) =>
    jsonOrThrow<PhysioAppointment>(
      await authFetch(`/api/physio/appointments/${id}/clear-reschedule`, {
        method: "POST",
      }),
    ),

  // ── Task #1139 — late check-in rollups ─────────────────────────
  /**
   * Aggregated late check-in data for the dashboard's "By therapist"
   * view + sparkline. Same source as the per-row drill-down
   * (`physio_appointments.late_by_minutes IS NOT NULL` and > 0) but
   * grouped by therapist (for the requested date range) and by day
   * (for the trailing N-day trend).
   */
  lateCheckinSummary: async (
    params: { from?: string; to?: string; trendDays?: number } = {},
  ) => {
    const qs = new URLSearchParams();
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    if (params.trendDays != null) qs.set("trendDays", String(params.trendDays));
    const q = qs.toString();
    return jsonOrThrow<PhysioLateCheckinSummary>(
      await authFetch(`/api/physio/reports/late-checkins${q ? `?${q}` : ""}`),
    );
  },

  // ── Section 11 — Billing packages rollup ────────────────────────
  /**
   * Manager rollup for the dashboard's package-usage widget:
   * active-package count, packages expiring in the next 14 days, total
   * sessions still owed, current-month physio revenue, plus the active
   * packages (soonest-expiring first) for the drill-down list.
   */
  packageStats: async () =>
    jsonOrThrow<PhysioPackageStats>(
      await authFetch(`/api/physio/packages/stats`),
    ),
};

// ── Module settings ─────────────────────────────────────────────
/**
 * Mirrors `PhysioSettings` from
 * `artifacts/api-server/src/services/physio/settings.ts`. Keep the two
 * shapes in sync — the settings page on the frontend assumes every
 * field listed here is returned by `GET /api/physio/settings` and
 * accepted by `PUT /api/physio/settings` (modulo the read-only audit
 * fields, which the server rejects in the strict body schema).
 */
export interface PhysioBillingRates {
  initial_assessment: number;
  treatment_session: number;
  progress_review: number;
  discharge_assessment: number;
  tele_physio_session: number;
  ipd_session: number;
}

export const PHYSIO_BILLING_RATE_KEYS: (keyof PhysioBillingRates)[] = [
  "initial_assessment",
  "treatment_session",
  "progress_review",
  "discharge_assessment",
  "tele_physio_session",
  "ipd_session",
];

export type PhysioOutcomeScoreConfig = Record<string, string[]>;

/**
 * Curated list of the canonical outcome instruments admins can enable
 * per specialty, paired with a friendly label for the Settings
 * multi-select. This is the single source of truth that drives the
 * Settings picker — there is no longer a free-text input, so admins
 * can only enable instruments the assessment + tracker dropdowns
 * actually understand. "other" is handled separately (custom labels),
 * so it is intentionally excluded here.
 */
export const OUTCOME_INSTRUMENT_OPTIONS: ReadonlyArray<{
  code: Exclude<OutcomeScoreName, "other">;
  label: string;
}> = [
  { code: "NPRS", label: "Numeric Pain Rating Scale (NPRS)" },
  { code: "KOOS", label: "Knee Injury & Osteoarthritis Outcome Score (KOOS)" },
  { code: "HOOS", label: "Hip Disability & Osteoarthritis Outcome Score (HOOS)" },
  { code: "OKS", label: "Oxford Knee Score (OKS)" },
  { code: "WOMAC", label: "WOMAC Osteoarthritis Index (WOMAC)" },
  { code: "DASH", label: "Disabilities of Arm, Shoulder & Hand (DASH)" },
  { code: "NDI", label: "Neck Disability Index (NDI)" },
  { code: "ODI", label: "Oswestry Disability Index (ODI)" },
  { code: "LEFS", label: "Lower Extremity Functional Scale (LEFS)" },
  { code: "TUG", label: "Timed Up and Go (TUG)" },
  { code: "BBS", label: "Berg Balance Scale (BBS)" },
  { code: "Barthel", label: "Barthel Index (Barthel)" },
  { code: "MAS", label: "Modified Ashworth Scale (MAS)" },
  { code: "PSFS", label: "Patient-Specific Functional Scale (PSFS)" },
];

/** Canonical instrument codes, indexed lowercase for tolerant lookup. */
const CANONICAL_INSTRUMENTS: OutcomeScoreName[] = [
  "NPRS", "KOOS", "OKS", "DASH", "NDI", "ODI", "LEFS", "TUG", "BBS",
  "HOOS", "WOMAC", "Barthel", "MAS", "PSFS", "other",
];
const CANONICAL_BY_LOWER = new Map<string, OutcomeScoreName>(
  CANONICAL_INSTRUMENTS.map((n) => [n.toLowerCase(), n]),
);

/**
 * Custom (admin-named) instruments are stored as `other:<display name>`
 * so they round-trip a human label while still collapsing to the
 * canonical `other` code for the assessment + tracker dropdowns.
 */
export const CUSTOM_INSTRUMENT_PREFIX = "other:";

/** True when a stored config entry is a custom `other:<label>` value. */
export function isCustomInstrument(raw: string): boolean {
  return raw.trim().toLowerCase().startsWith(CUSTOM_INSTRUMENT_PREFIX);
}

/** Encode an admin-entered display name as a custom instrument value. */
export function formatCustomInstrument(label: string): string {
  return `${CUSTOM_INSTRUMENT_PREFIX}${label.trim()}`;
}

/** Extract the display name from a custom `other:<label>` config entry. */
export function customInstrumentLabel(raw: string): string {
  const trimmed = raw.trim();
  const idx = trimmed.indexOf(":");
  return idx === -1 ? trimmed : trimmed.slice(idx + 1).trim();
}

/**
 * Map a stored config entry to its canonical `OutcomeScoreName`.
 *
 * The Settings UI now only emits canonical codes (e.g. `NPRS`) and
 * custom `other:<label>` values, so this is a straightforward lookup —
 * the previous free-text alias map is gone. Custom entries collapse to
 * `other`; anything else that is not a recognised canonical code
 * returns `null` (and is therefore ignored by the dropdown filter).
 */
function normaliseInstrument(raw: string): OutcomeScoreName | null {
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith(CUSTOM_INSTRUMENT_PREFIX)) return "other";
  return CANONICAL_BY_LOWER.get(trimmed.toLowerCase()) ?? null;
}

/**
 * Resolve the set of canonical `OutcomeScoreName` codes enabled for
 * `specialty` under the org's outcome-score config.
 *
 * Returns:
 *  - `null` when the caller should NOT filter (no config loaded, no
 *    specialty selected, or the specialty key is missing from the
 *    config entirely — treated as "unknown, fall back to unfiltered").
 *  - An empty `Set` when the specialty key is present but explicitly
 *    has zero enabled instruments — the admin has disabled them all
 *    and the dropdown must show nothing for this specialty.
 *  - A non-empty `Set` when at least one canonical instrument is
 *    enabled.
 */
export function resolveEnabledInstruments(
  config: PhysioOutcomeScoreConfig | null | undefined,
  specialty: string | null | undefined,
): Set<OutcomeScoreName> | null {
  if (!config || !specialty) return null;
  if (!Object.prototype.hasOwnProperty.call(config, specialty)) return null;
  const list = config[specialty];
  if (!Array.isArray(list)) return null;
  const out = new Set<OutcomeScoreName>();
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const canonical = normaliseInstrument(raw);
    if (canonical) out.add(canonical);
  }
  return out;
}

/**
 * Union of all canonical instruments enabled across every specialty
 * in the org config. Used as the default narrow when the user has not
 * picked a specialty filter — anything not enabled in any specialty
 * is hidden from the dropdown.
 *
 * Returns:
 *  - `null` only when no config is loaded at all (caller falls back
 *    to unfiltered).
 *  - An empty `Set` when a config exists but resolves to no canonical
 *    instruments (admin saved an empty config, or every entry is an
 *    unrecognised free-text label) — strict deny, NOT a fallback.
 *  - A non-empty `Set` of every canonical instrument enabled anywhere.
 */
export function unionEnabledInstruments(
  config: PhysioOutcomeScoreConfig | null | undefined,
): Set<OutcomeScoreName> | null {
  if (!config) return null;
  const out = new Set<OutcomeScoreName>();
  for (const list of Object.values(config)) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (typeof raw !== "string") continue;
      const canonical = normaliseInstrument(raw);
      if (canonical) out.add(canonical);
    }
  }
  return out;
}

/**
 * Canonical clinical-specialty categories the outcome-instrument
 * config is typically keyed by. Used purely as the target of the
 * episode → specialty derivation; the admin config keys are still
 * free-text so derivation always re-matches against the *actual*
 * configured keys (see `deriveEpisodeSpecialty`).
 */
type SpecialtyCategory =
  | "neurological"
  | "vestibular"
  | "cardiopulmonary"
  | "oncology"
  | "womens_health"
  | "paediatric"
  | "geriatric"
  | "sports"
  | "musculoskeletal";

/**
 * Best-effort classification of an episode's clinical condition into a
 * coarse specialty category from its free-text signals (body region,
 * physio/medical diagnosis, ICD-10 primary code). Returns `null` when
 * nothing matches confidently so the caller can fall back to the
 * unfiltered union.
 *
 * The returned category is a *slug* — it is never surfaced directly to
 * the user. `deriveEpisodeSpecialty` re-matches it (exact, then
 * substring either direction) against the org's actually-configured
 * specialty keys, so a category with no matching configured key simply
 * fails open (dropdown stays on the union default). That means it is
 * always safe to return a more specific category here: a slug the org
 * doesn't use just resolves to "" rather than hiding instruments.
 *
 * The slugs mirror the keys in the api-server
 * `DEFAULT_PHYSIO_OUTCOME_SCORE_CONFIG` (musculoskeletal, neurological,
 * cardiopulmonary, paediatric, geriatric, sports …) and add a few
 * clinician-reviewed sub-specialties (vestibular, oncology,
 * womens_health) that orgs commonly configure as separate keys.
 *
 * Order matters — more specific categories are tested before the broad
 * musculoskeletal bucket so mixed-signal diagnoses resolve sensibly:
 *  - A *central* neuro cause wins first, so "post-stroke vertigo" reads
 *    neurological even though it also has a vestibular word, and
 *    "post-stroke shoulder" reads neurological, not MSK.
 *  - Isolated peripheral vertigo/BPPV (no central signal) then falls to
 *    vestibular instead of being swept into the MSK catch-all.
 *  - "Post-mastectomy lymphoedema with shoulder stiffness" reads
 *    oncology (cancer-rehab) ahead of the MSK shoulder signal.
 *  - Geriatric requires an explicit falls/frailty signal (never bare
 *    "elderly"/"deconditioning"), so an older patient's knee OA stays
 *    musculoskeletal rather than being pulled into geriatric.
 *  - Women's-health uses specific phrases ("pelvic floor", not bare
 *    "pelvic"), so a pelvic *fracture* still reads musculoskeletal.
 */
function categoriseCondition(episode: {
  bodyRegion?: string | null;
  diagnosis?: string | null;
  icd10Primary?: string | null;
}): SpecialtyCategory | null {
  const text = `${episode.bodyRegion ?? ""} ${episode.diagnosis ?? ""}`
    .toLowerCase();
  const icd = (episode.icd10Primary ?? "").trim().toUpperCase();
  const icdLetter = icd.charAt(0);
  // Numeric portion of the chapter (e.g. "I63" → 63) for ranges that
  // split a single ICD letter across specialties.
  const icdNum = Number(icd.slice(1, 3).replace(/[^0-9]/g, ""));
  const inIcdRange = (lo: number, hi: number) =>
    Number.isFinite(icdNum) && icdNum >= lo && icdNum <= hi;
  // Prefix match on the full 3-char code (e.g. "N81", "R54") for
  // single-code mappings that don't cover a whole letter chapter.
  const icdStarts = (...codes: string[]) =>
    codes.some((c) => icd.startsWith(c));

  const has = (...words: string[]) => words.some((w) => text.includes(w));

  // 1. Neurological — ICD G chapter, or cerebrovascular I60–I69. Tested
  // first so any central-nervous-system signal outranks the more
  // peripheral vestibular/MSK signals it often co-occurs with.
  if (
    icdLetter === "G" ||
    (icdLetter === "I" && inIcdRange(60, 69)) ||
    has(
      "stroke", "cva", "cerebrovascular", "hemiplegia", "hemiparesis",
      "paraplegia", "quadriplegia", "tetraplegia", "spinal cord",
      "parkinson", "multiple sclerosis", "neuro", "bell's palsy",
      "guillain", "tbi", "traumatic brain", "ataxia", "neuropathy",
      "myelopathy", "radiculopathy", "facial palsy", "neuromuscular",
      "motor neuron", "myasthenia",
    )
  ) {
    return "neurological";
  }

  // 2. Vestibular — peripheral balance disorders (ICD H81–H83). Sits
  // after neurological so a central cause (e.g. post-stroke vertigo)
  // still reads neurological, while isolated BPPV/labyrinthitis routes
  // to dedicated vestibular rehab instead of the MSK catch-all.
  if (
    (icdLetter === "H" && inIcdRange(81, 83)) ||
    has(
      "vestibular", "vertigo", "bppv", "benign paroxysmal positional",
      "labyrinthitis", "meniere", "ménière", "dizziness", "disequilibrium",
    )
  ) {
    return "vestibular";
  }

  // 3. Cardiopulmonary — ICD I00–I52 (cardiac) or J chapter (respiratory).
  if (
    icdLetter === "J" ||
    (icdLetter === "I" && inIcdRange(0, 52)) ||
    has(
      "cardiac", "cardio", "heart", "copd", "respiratory", "pulmonary",
      "pneumonia", "asthma", "bronchitis", "chest", "post-cabg", "cabg",
      "thoracic surgery", "heart failure", "myocardial", "post-mi",
      "pleural effusion", "ventilator", "tracheostomy",
    )
  ) {
    return "cardiopulmonary";
  }

  // 4. Oncology-rehab — ICD C chapter (malignant neoplasms) plus common
  // cancer-rehab presentations. Tested before women's-health/MSK so e.g.
  // post-mastectomy lymphoedema (a breast-cancer sequel with shoulder
  // signs) reads oncology rather than women's-health or MSK.
  if (
    icdLetter === "C" ||
    has(
      "cancer", "oncolog", "malignan", "tumour", "tumor", "neoplasm",
      "carcinoma", "sarcoma", "lymphoma", "leukaemia", "leukemia",
      "metasta", "chemotherapy", "radiotherapy", "mastectomy",
      "lymphoedema", "lymphedema", "post-cancer", "palliative",
    )
  ) {
    return "oncology";
  }

  // 5. Women's health — ICD O chapter (pregnancy/childbirth/puerperium)
  // or genital prolapse (N81). Uses specific phrases ("pelvic floor",
  // not bare "pelvic") so a pelvic fracture/girdle injury stays MSK.
  if (
    icdLetter === "O" ||
    icdStarts("N81") ||
    has(
      "pelvic floor", "pelvic organ prolapse", "antenatal", "prenatal",
      "postnatal", "postpartum", "post-partum", "peripartum",
      "pregnancy-related", "pregnancy related", "diastasis recti",
      "rectus diastasis", "perineal", "obstetric", "urinary incontinence",
      "stress incontinence", "pelvic girdle pain", "symphysis pubis",
    )
  ) {
    return "womens_health";
  }

  // 6. Paediatric.
  if (
    has(
      "paediatric", "pediatric", "child", "infant", "developmental delay",
      "cerebral palsy", "torticollis", "erb's palsy", "spina bifida",
      "down syndrome", "talipes", "clubfoot",
    )
  ) {
    return "paediatric";
  }

  // 7. Geriatric — falls/frailty in older adults (ICD R54 age-related
  // debility). Deliberately requires an explicit falls/frailty signal
  // and avoids bare "elderly"/"deconditioning" so an older patient's
  // ortho complaint isn't pulled out of the musculoskeletal bucket.
  if (
    icdStarts("R54") ||
    has(
      "geriatric", "frailty", "frail", "recurrent falls", "fall risk",
      "falls risk", "history of falls", "age-related decline", "sarcopenia",
    )
  ) {
    return "geriatric";
  }

  // 8. Sports.
  if (
    has(
      "sport", "athlete", "acl", "meniscus", "rotator cuff tear",
      "hamstring strain", "tendinopathy", "ankle sprain", "return to play",
      "return to sport", "overuse injury", "mcl tear", "acl reconstruction",
    )
  ) {
    return "sports";
  }

  // 9. Musculoskeletal — ICD M chapter, injury S/T chapters, or any of
  // the common MSK body regions / keywords. This is the broad default
  // catch for ortho/MSK presentations.
  if (
    icdLetter === "M" ||
    icdLetter === "S" ||
    icdLetter === "T" ||
    has(
      "cervical", "neck", "shoulder", "elbow", "wrist", "hand", "lumbar",
      "back", "spine", "hip", "knee", "ankle", "foot", "joint", "muscle",
      "ligament", "tendon", "fracture", "osteoarthritis", "arthritis",
      "msk", "musculoskeletal", "orthopaedic", "orthopedic",
      "sprain", "strain",
    )
  ) {
    return "musculoskeletal";
  }

  return null;
}

/**
 * Resolve the specialty key to pre-select in the outcome-instrument
 * dropdown for an episode, matched against the org's *actual*
 * configured specialty keys (`availableSpecialties`).
 *
 * Precedence:
 *  1. An explicit `episode.specialty` (admin-tagged on the episode).
 *  2. A category derived from body region / diagnosis / ICD-10.
 *
 * Each candidate is matched case-insensitively against the configured
 * keys (exact first, then substring either direction) so a derived
 * "musculoskeletal" still selects an admin key like "Musculoskeletal"
 * or "msk". Returns `""` when nothing matches — the caller then leaves
 * the dropdown on "All enabled instruments" (the safe union default),
 * so derivation can never hide instruments the admin enabled.
 */
export function deriveEpisodeSpecialty(
  episode:
    | {
        specialty?: string | null;
        bodyRegion?: string | null;
        diagnosis?: string | null;
        icd10Primary?: string | null;
      }
    | null
    | undefined,
  availableSpecialties: string[],
): string {
  if (!episode || !Array.isArray(availableSpecialties) || availableSpecialties.length === 0) {
    return "";
  }
  // Normalise both sides the same way (lowercase, collapse spaces/
  // hyphens to underscores) so e.g. an explicit "Neurological Rehab"
  // matches a configured key "neurological_rehab" or "Neurological-Rehab".
  const normalise = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const matchKey = (candidate: string): string => {
    const norm = normalise(candidate);
    if (!norm) return "";
    const exact = availableSpecialties.find((k) => normalise(k) === norm);
    if (exact) return exact;
    const partial = availableSpecialties.find((k) => {
      const nk = normalise(k);
      return nk.includes(norm) || norm.includes(nk);
    });
    return partial ?? "";
  };

  if (episode.specialty) {
    const m = matchKey(episode.specialty);
    if (m) return m;
  }
  const category = categoriseCondition(episode);
  if (category) {
    const m = matchKey(category);
    if (m) return m;
  }
  return "";
}

export const PHYSIO_NOTIFICATION_TEMPLATE_KEYS = [
  "appointment_reminder",
  "appointment_no_show",
  "hep_assigned",
  "hep_reminder",
  "progress_review_due",
  "discharge_summary",
] as const;
export type PhysioNotificationTemplateKey =
  (typeof PHYSIO_NOTIFICATION_TEMPLATE_KEYS)[number];
export type PhysioNotificationChannel = "sms" | "email" | "whatsapp";
export interface PhysioNotificationTemplate {
  subject?: string;
  body: string;
  channels: PhysioNotificationChannel[];
}
export type PhysioNotificationTemplateMap = Record<
  PhysioNotificationTemplateKey,
  PhysioNotificationTemplate
>;

export const PHYSIO_AI_FLAG_KEYS = [
  "physioAiMasterEnabled",
  "physioAiAssessmentToolsEnabled",
  "physioAiTreatmentPlanEnabled",
  "physioAiSoapEnabled",
  "physioAiTrajectoryEnabled",
  "physioAiIpdProtocolEnabled",
  "physioAiPhaseAdvanceEnabled",
  "physioAiNoShowEnabled",
  "physioAiHepComplianceEnabled",
  "physioAiOutcomeInterpretEnabled",
  "physioAiDischargeEnabled",
  "physioAiRecoveryTimelineEnabled",
  "physioAiHepSuggestEnabled",
  "physioAiMovementVideoEnabled",
  "physioAiTranslateEnabled",
  "physioAiSurgeonAlertEnabled",
  "physioAiAnalyticsEnabled",
] as const;
export type PhysioAiFlagKey = (typeof PHYSIO_AI_FLAG_KEYS)[number];

export interface PhysioModuleSettings {
  physioModuleEnabled: boolean;
  physioEnabledBranches: number[];
  physioEnabledAt: string | null;
  physioDisabledAt: string | null;
  physioEnabledBy: number | null;
  physioIpdIntegration: boolean;
  physioHepPortalEnabled: boolean;
  physioTelePhysioEnabled: boolean;
  physioBillingRates: PhysioBillingRates;
  physioBillingGstRate: number;
  physioDefaultSessionMinutes: number;
  physioGracePeriodMinutes: number;
  /**
   * Task #1126 — when ON (default), the auto-promote `present → late`
   * also fires a `physio_late_arrival` notification to the assigned
   * therapist. Admins can flip it off from Physio Settings if they
   * don't want the alerts.
   */
  physioLateArrivalNotifyEnabled: boolean;
  physioProgressReviewWeeks: number;
  physioSessionRecordingEnabled: boolean;
  physioOutcomeScoreConfig: PhysioOutcomeScoreConfig;
  physioNotificationTemplates: PhysioNotificationTemplateMap;
  physioAiMasterEnabled: boolean;
  physioAiAssessmentToolsEnabled: boolean;
  physioAiTreatmentPlanEnabled: boolean;
  physioAiSoapEnabled: boolean;
  physioAiTrajectoryEnabled: boolean;
  physioAiIpdProtocolEnabled: boolean;
  physioAiPhaseAdvanceEnabled: boolean;
  physioAiNoShowEnabled: boolean;
  physioAiHepComplianceEnabled: boolean;
  physioAiOutcomeInterpretEnabled: boolean;
  physioAiDischargeEnabled: boolean;
  physioAiRecoveryTimelineEnabled: boolean;
  physioAiHepSuggestEnabled: boolean;
  physioAiMovementVideoEnabled: boolean;
  physioAiTranslateEnabled: boolean;
  physioAiSurgeonAlertEnabled: boolean;
  physioAiAnalyticsEnabled: boolean;
}

export type PhysioSettingsUpdate = Partial<
  Omit<
    PhysioModuleSettings,
    | "physioEnabledAt"
    | "physioDisabledAt"
    | "physioEnabledBy"
    | "physioBillingRates"
    | "physioNotificationTemplates"
  >
> & {
  /** Partial billing rate map merged on top of the persisted map. */
  physioBillingRates?: Partial<PhysioBillingRates>;
  /** Partial template patch — keys not provided are kept as-is. */
  physioNotificationTemplates?: Partial<
    Record<PhysioNotificationTemplateKey, Partial<PhysioNotificationTemplate>>
  >;
};

// ── Phase 11 — IPD Rehab Orders ─────────────────────────────────
export type PhysioIpdOrderStatus = "active" | "completed" | "cancelled";
export type PhysioPhaseAuthMode = "physio" | "surgeon_approval" | "joint";
export type PhysioAlertUrgency = "low" | "medium" | "high" | "critical";

export interface PhysioIpdRehabOrder {
  id: number;
  orgId: number;
  branchId: number | null;
  ipdAdmissionId: number;
  patientId: number;
  orderingDoctorId: number | null;
  physioReferralId: number | null;
  surgeryType: string | null;
  surgeryDate: string | null;
  postOpDay: number | null;
  protocolId: number | null;
  weightBearingStatus: string | null;
  romRestrictions: unknown;
  dressingPrecautions: string | null;
  dvtProphylaxisStatus: string | null;
  painManagementNotes: string | null;
  surgeonPrecautions: string | null;
  phaseAdvancementAuth: PhysioPhaseAuthMode | null;
  orderStatus: PhysioIpdOrderStatus;
  currentPhaseNumber: number;
  pendingPhaseNumber: number | null;
  pendingPhaseRequestedAt: string | null;
  pendingPhaseRequestedBy: number | null;
  lastPhaseAdvancedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ── Phase 13 — Appointments ────────────────────────────────────────
export type AppointmentType =
  | "initial_assessment"
  | "session"
  | "progress_review"
  | "discharge";
export type AppointmentStatus =
  | "scheduled"
  | "completed"
  | "cancelled"
  | "no_show";
export interface PhysioAppointment {
  id: number;
  orgId: number;
  branchId: number | null;
  episodeId: number | null;
  patientId: number;
  physioId: number | null;
  appointmentType: AppointmentType;
  appointmentDate: string;
  startTime: string;
  endTime: string | null;
  durationMinutes: number | null;
  appointmentStatus: AppointmentStatus;
  sessionNoteId: number | null;
  billingInvoiceId: number | null;
  cancellationReason: string | null;
  noShowRiskScore: number | null;
  /**
   * Task #1092 — derived late-check-in flag. When the linked
   * session note's recorded time exceeds the org's configured
   * `physioGracePeriodMinutes` past `startTime`, the API stamps
   * the lateness here (whole minutes). NULL means on-time or no
   * check-in yet.
   */
  lateByMinutes: number | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Task #1104 — set when a patient asks for a different slot via the
   * public portal; cleared when a coordinator marks the request handled.
   * Present on the reschedule-queue endpoint; absent (undefined) on
   * endpoints that don't select these columns.
   */
  rescheduleRequestedAt?: string | null;
  rescheduleRequestReason?: string | null;
  /**
   * Task #1140 — denormalised display names so list consumers
   * (e.g. the physio dashboard "late check-ins" drill-down) can show
   * who the row is about without an N+1 client-side fetch. The list
   * endpoint joins `patients` + `auth_users`; both fields are NULL
   * when the join misses (e.g. unassigned therapist) or when a
   * single-row endpoint that doesn't join is the source.
   */
  patientName?: string | null;
  physioName?: string | null;
}

export interface PhysioProtocolPhase {
  id: number;
  protocolId: number;
  phaseNumber: number;
  phaseName: string | null;
  phaseStartDay: number | null;
  phaseEndDay: number | null;
  goals: unknown;
  progressionCriteria: unknown;
  precautions: string | null;
  defaultExercises: unknown;
  allowedInterventions: unknown;
  displayOrder: number;
}

export interface PhysioIpdSurgeonAlert {
  id: number;
  orgId: number;
  branchId: number | null;
  ipdOrderId: number;
  ipdAdmissionId: number;
  patientId: number;
  surgeonId: number | null;
  raisedBy: number | null;
  urgency: PhysioAlertUrgency;
  concern: string | null;
  message: string | null;
  aiGenerated: boolean;
  aiModelUsed: string | null;
  acknowledgedAt: string | null;
  acknowledgedBy: number | null;
  createdAt: string;
}

export interface PhysioIpdOrderDetail {
  order: PhysioIpdRehabOrder | null;
  phases: PhysioProtocolPhase[];
  alerts: PhysioIpdSurgeonAlert[];
}

export interface PhysioAdvancePhaseInput {
  targetPhase: number;
  reason?: string;
  aiCheckPassed?: boolean;
  aiRecommendation?: string;
  forceImmediate?: boolean;
}

export interface PhysioCreateAlertInput {
  surgeonId?: number;
  urgency?: PhysioAlertUrgency;
  concern?: string;
  message: string;
  aiGenerated?: boolean;
  aiModelUsed?: string;
}
function buildQs(p: { from?: string; to?: string }): string {
  const qs = new URLSearchParams();
  if (p.from) qs.set("from", p.from);
  if (p.to) qs.set("to", p.to);
  const s = qs.toString();
  return s ? `?${s}` : "";
}

// ── Phase 12 — Report shapes ────────────────────────────────────────
export interface PhysioReportSummary {
  period: { from: string; to: string };
  referrals: { pending: number; accepted: number; inProgress: number; newInPeriod: number };
  episodes: { active: number; discharged: number; onHold: number; startedInPeriod: number };
  sessions: {
    total: number; attended: number; noShows: number; cancelled: number;
    attendanceRate: number; noShowRate: number; avgPainScore: number;
  };
  discharges: { total: number; avgEpisodeDays: number };
  safety: { openAlerts: number };
}
export interface PhysioReportOutcomes {
  period: { from: string; to: string };
  /**
   * Time-bucket grain the server picked for `byBucket` based on the
   * requested span: `day` for ≤14d, `week` for ≤120d, otherwise
   * `month`. The frontend uses this to label the trend axis.
   */
  bucket: "day" | "week" | "month";
  byScore: { scoreName: string; samples: number; avgScore: number; avgChange: number; mcidAchievementRate: number }[];
  /**
   * One row per (bucket, scoreName) so the UI can render avg score
   * and MCID achievement rate as a multi-series line over time.
   * `bucket` is an ISO date string (YYYY-MM-DD) at the start of the
   * day/week/month window.
   */
  byBucket: { bucket: string; scoreName: string; samples: number; avgScore: number; mcidAchievementRate: number }[];
}
export interface PhysioReportAttendance {
  period: { from: string; to: string };
  byDay: { date: string; attended: number; noShows: number; cancelled: number; lateCancels: number }[];
}
export interface PhysioReportIpdRehab {
  period: { from: string; to: string };
  byType: { episodeType: string; episodes: number; avgSessions: number }[];
}
export interface PhysioReportHep {
  period: { from: string; to: string };
  distribution: { compliance: string; sessions: number }[];
  complianceRate: number;
}
export interface PhysioReportPerformance {
  period: { from: string; to: string };
  byPhysio: { physioId: number; physioName?: string | null; sessionsTotal: number; sessionsAttended: number; episodes: number; attendanceRate: number; avgPain: number }[];
}
/**
 * Section 11 — a physio billing package row as returned by the
 * package endpoints. Mirrors `physio_billing_packages`. Numeric money
 * columns arrive as strings (Postgres `numeric`); `validUntil` is a
 * `YYYY-MM-DD` date string or null (no expiry).
 */
export interface PhysioBillingPackage {
  id: number;
  orgId: number;
  branchId: number | null;
  patientId: number;
  episodeId: number | null;
  packageName: string;
  sessionType: string;
  totalSessions: number;
  sessionsUsed: number;
  priceAmount: string;
  gstRate: string;
  currency: string;
  status: string;
  validUntil: string | null;
  packageBillId: number | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}
/**
 * Manager rollup returned by `GET /api/physio/packages/stats` — the
 * KPI numbers plus the active packages (soonest-expiring first) for the
 * drill-down list.
 */
export interface PhysioPackageStats {
  activePackages: number;
  expiringSoon: number;
  sessionsOwed: number;
  revenueThisMonth: number;
  packages: PhysioBillingPackage[];
}
export interface PhysioReportAiWeekly {
  period: { from: string; to: string };
  metrics: { totalSessions: number; attendanceRate: number; hepComplianceRate: number; topDiagnosis: string };
  insights: string[];
  modelUsed: string;
  source: string;
}

/**
 * Task #1139 — late check-in rollups returned by
 * `GET /api/physio/reports/late-checkins`.
 *
 * `byTherapist` is the per-physio aggregate for the requested
 * `range` (a day, or trailing N days), used for the dashboard's
 * "By therapist" view. `trend.byDay` is the per-day series across
 * the trailing N-day window (default 14) used to render the
 * sparkline above the panel.
 */
export interface PhysioLateCheckinTherapistRow {
  physioId: number | null;
  physioName?: string | null;
  lateCount: number;
  totalMinutes: number;
}
export interface PhysioLateCheckinDayRow {
  date: string;
  lateCount: number;
  totalMinutes: number;
}
/**
 * Task #1272 — per-therapist day bucket. Same shape as
 * `PhysioLateCheckinDayRow` but carries the `physioId` (null =
 * unassigned) so the dashboard sparkline can switch to a single
 * therapist's series when a rollup row is selected, without
 * re-aggregating client-side.
 */
export interface PhysioLateCheckinTherapistDayRow {
  physioId: number | null;
  date: string;
  lateCount: number;
  totalMinutes: number;
}
export interface PhysioLateCheckinSummary {
  range: { from: string; to: string };
  trend: {
    from: string;
    to: string;
    byDay: PhysioLateCheckinDayRow[];
    byTherapistDay: PhysioLateCheckinTherapistDayRow[];
  };
  byTherapist: PhysioLateCheckinTherapistRow[];
}

// ── Phase 5 — Progress Reviews ──────────────────────────────────
export type ReviewTrajectory = "improving" | "static" | "deteriorating" | "mixed";
export type ReviewDecision = "continue" | "modify_plan" | "discharge" | "refer_back";
export type ReviewStatus = "pending" | "completed";

/**
 * Task #1158 — one row per overdue physio review surfaced by
 * `GET /api/physio/reviews/overdue`. The row is intentionally narrow
 * (no clinical scoring fields) because the dashboard widget only
 * needs enough info to identify the patient/episode and link to the
 * episode's Progress tab — fetching the full `PhysioProgressReview`
 * shape happens once the clinician opens the review.
 */
export interface PhysioOverdueReview {
  id: number;
  orgId: number;
  episodeId: number;
  patientId: number;
  scheduledDate: string;
  daysOverdue: number;
  primaryPhysioId: number | null;
  primaryPhysioName: string | null;
  episodeNumber: string | null;
  branchId: number | null;
  patientFirstName: string | null;
  patientLastName: string | null;
}
export interface PhysioOverdueReviewList {
  reviews: PhysioOverdueReview[];
  count: number;
  physioId: number | null;
}

/**
 * Task #1249 — one currently-active review snooze, enriched for the
 * admin "active snoozes across the team" page. Each row identifies
 * the physio who silenced the reminder, the episode/patient it was
 * silenced for, when it lapses, why, and who set it.
 */
export interface PhysioActiveSnooze {
  physioId: number;
  episodeId: number;
  patientId: number | null;
  branchId: number | null;
  snoozedUntil: string;
  reason: string | null;
  createdAt: string;
  createdBy: number | null;
  physioName: string | null;
  episodeNumber: string | null;
  diagnosis: string | null;
  patientFirstName: string | null;
  patientLastName: string | null;
  patientMrn: string | null;
  setByName: string | null;
}
export interface PhysioActiveSnoozeList {
  snoozes: PhysioActiveSnooze[];
  count: number;
}
export interface PhysioProgressReview {
  id: number;
  orgId: number;
  episodeId: number;
  patientId: number;
  physioId: number | null;
  reviewDate: string;
  sessionsSinceLast: number | null;
  painScore: number | null;
  romMeasurements: unknown;
  strengthTesting: unknown;
  functionalScores: unknown;
  goalsReview: unknown;
  aiTrajectory: ReviewTrajectory | null;
  aiTrajectoryDetail: string | null;
  clinicalDecision: ReviewDecision | null;
  planModificationNotes: string | null;
  referringDoctorNotified: boolean;
  /** YYYY-MM-DD; only set on `pending` placeholder rows. */
  scheduledDate: string | null;
  reviewStatus: ReviewStatus;
  createdAt: string;
}

/**
 * Task #1120 — row shape returned by `GET /api/physio/reviews/upcoming`.
 *
 * Each row is a pending progress review (one per episode), enriched
 * with the bits the dashboard widget needs to render an actionable
 * row without a follow-up patient/episode fetch:
 *   • patient name + MRN for identification
 *   • episode number + diagnosis for clinical context
 *   • `scheduledDate` so the client can label the row as overdue,
 *     today, or upcoming.
 */
export interface PhysioUpcomingReview {
  id: number;
  episodeId: number;
  patientId: number;
  physioId: number | null;
  /** YYYY-MM-DD or null if the placeholder hasn't been scheduled yet. */
  scheduledDate: string | null;
  episodeNumber: string | null;
  diagnosis: string | null;
  bodyRegion: string | null;
  branchId: number | null;
  patientFirstName: string | null;
  patientLastName: string | null;
  patientMrn: string | null;
}

// ── Phase 6 — HEP ───────────────────────────────────────────────
export type HepStatus = "active" | "superseded" | "completed" | "cancelled";
export interface HepDeliveryAttempt {
  channel: "whatsapp" | "sms";
  ok: boolean;
  providerMessageId?: string | null;
  error?: string;
  skipped?: "no_consent" | "no_phone" | "invalid_phone" | "no_base_url";
}
export interface HepDeliveryResult {
  attempts: HepDeliveryAttempt[];
  sentChannel: "whatsapp" | "sms" | null;
}
/**
 * Task #1108 — one persisted dispatch attempt from
 * `physio_notifications_log`, surfaced as the HEP builder's "Delivery
 * history". One row per channel per send/resend. `delivered` is the
 * source of truth for success; `errorMessage`/`message` carry the
 * failure reason for rows that didn't deliver.
 */
export interface HepDeliveryLogEntry {
  id: number;
  channel: string | null;
  status: string | null;
  delivered: boolean;
  message: string | null;
  errorMessage: string | null;
  sentAt: string | null;
  createdAt: string;
}
export interface PhysioHep {
  id: number;
  orgId: number;
  episodeId: number;
  patientId: number;
  physioId: number | null;
  hepName: string | null;
  hepVersion: number;
  hepStatus: HepStatus;
  issuedDate: string | null;
  validUntil: string | null;
  overallFrequency: string | null;
  specialInstructions: string | null;
  pdfUrl: string | null;
  sentToPatient: boolean;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface PhysioHepExercise {
  id: number;
  hepId: number;
  exerciseLibraryId: number | null;
  exerciseName: string;
  description: string | null;
  sets: number | null;
  reps: number | null;
  holdSeconds: number | null;
  frequencyPerDay: number | null;
  restBetweenSets: number | null;
  bodyPosition: string | null;
  equipmentNeeded: string | null;
  imageUrl: string | null;
  videoUrl: string | null;
  therapistNotes: string | null;
  painLimit: number | null;
  displayOrder: number;
  createdAt: string;
}
export type HepLogCompliance = "done" | "partial" | "not_done";
export type HepLoggedVia = "patient_app" | "physio_phoned" | "sms_reply" | "in_session";
export interface PhysioHepComplianceLog {
  id: number;
  hepId: number;
  patientId: number;
  logDate: string;
  exercisesCompleted: unknown;
  overallCompliance: HepLogCompliance | null;
  patientNotes: string | null;
  loggedVia: HepLoggedVia | null;
  createdAt: string;
}

// ── Phase 7 — Discharge ─────────────────────────────────────────
export type DischargeReason =
  | "goals_met" | "plateau" | "patient_request" | "non_compliance"
  | "referred_back" | "transferred" | "other";
export interface PhysioDischargeAssessment {
  id: number;
  orgId: number;
  episodeId: number;
  patientId: number;
  physioId: number | null;
  dischargeDate: string;
  dischargeReason: DischargeReason | null;
  totalSessionsAttended: number | null;
  finalPainScore: number | null;
  finalRomMeasurements: unknown;
  finalFunctionalScores: unknown;
  outcomeSummary: string | null;
  percentageImprovement: unknown;
  goalsAchieved: unknown;
  goalsPartial: unknown;
  goalsNotAchieved: unknown;
  residualLimitations: string | null;
  dischargeHepPrescribed: boolean;
  recommendations: string | null;
  returnIfNeeded: boolean;
  referralOnDischarge: string | null;
  aiDischargeSummary: string | null;
  dischargeLetterSent: boolean;
  dischargeLetterSentAt: string | null;
  createdAt: string;
}

export type DischargeLetterRecipientRole = "patient" | "referring_doctor" | "additional";
export interface DischargeLetterRecipient {
  role: DischargeLetterRecipientRole;
  name: string | null;
  email: string;
}
export interface PhysioDischargeLetterSend {
  id: number;
  orgId: number;
  branchId: number | null;
  dischargeId: number;
  episodeId: number;
  sentBy: number | null;
  sentByName: string | null;
  recipients: DischargeLetterRecipient[];
  recipientEmails: string[] | null;
  success: boolean;
  errorMessage: string | null;
  attachmentFilename: string | null;
  sentAt: string;
  createdAt: string;
}

// ── Phase 8 — Outcome Scores ────────────────────────────────────
export type OutcomeScoreName =
  | "NPRS" | "KOOS" | "OKS" | "DASH" | "NDI" | "ODI" | "LEFS" | "TUG" | "BBS"
  | "HOOS" | "WOMAC" | "Barthel" | "MAS" | "PSFS" | "other";
export type OutcomeMeasurementPoint =
  | "baseline" | "week_2" | "week_4" | "mid_treatment"
  | "discharge" | "follow_up_3m" | "follow_up_6m";
export interface PhysioOutcomeScore {
  id: number;
  orgId: number;
  episodeId: number;
  patientId: number;
  physioId: number | null;
  scoreDate: string;
  measurementPoint: OutcomeMeasurementPoint | null;
  scoreName: OutcomeScoreName;
  rawScore: string | null;
  maxScore: string | null;
  percentageScore: string | null;
  interpretation: string | null;
  changeFromBaseline: string | null;
  mcidAchieved: boolean | null;
  createdAt: string;
}

// ── Phase 9 — Exercise Library + Protocols ──────────────────────
export type ExerciseType =
  | "strengthening" | "mobility" | "stretch" | "balance"
  | "aerobic" | "proprioception" | "functional" | "other";
export type ExerciseDifficulty = "beginner" | "intermediate" | "advanced";
export interface PhysioExerciseLibrary {
  id: number;
  orgId: number | null;
  exerciseName: string;
  alternateNames: unknown;
  bodyRegion: string | null;
  exerciseType: ExerciseType | null;
  difficultyLevel: ExerciseDifficulty | null;
  equipment: string | null;
  startingPosition: string | null;
  instructions: string | null;
  commonErrors: string | null;
  precautions: string | null;
  imageUrl: string | null;
  videoUrl: string | null;
  tags: unknown;
  isActive: boolean;
  createdBy: number | null;
  createdAt: string;
}
export interface PhysioRehabProtocol {
  id: number;
  orgId: number | null;
  protocolName: string;
  surgeryType: string | null;
  bodyRegion: string | null;
  protocolVersion: number;
  isDefault: boolean;
  isActive: boolean;
  createdBy: number | null;
  createdAt: string;
}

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
  previousEpisodes: boolean | null;
  previousPhysio: boolean | null;
  previousPhysioOutcome: string | null;
  redFlags: unknown;
  yellowFlags: unknown;
  posturalFindings: string | null;
  gaitFindings: string | null;
  romMeasurements: unknown;
  strengthTesting: unknown;
  specialTests: unknown;
  neurologicalFindings: unknown;
  functionalScores: unknown;
  clinicalImpression: string | null;
  physioDiagnosis: string | null;
  icd10Suggestion: string | null;
  icd10AiSuggested: unknown;
  precautions: string | null;
  contraindications: string | null;
  aiAssessmentSummary: string | null;
  aiSpecialTestsSuggested: unknown;
  aiDiagnosisSuggestions: unknown;
  signedAt: string | null;
  createdAt: string;
  updatedAt: string;
  // Header enrichment returned by GET /physio/assessments/:id for the
  // printable report (Task #1055). Best-effort — null when the lookup
  // row is missing; the UI falls back to the numeric IDs.
  patientName?: string | null;
  patientMrn?: string | null;
  physioName?: string | null;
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
/**
 * `late` (Task #1092) is the auto-derived "patient checked in past
 * the org's configured grace window" status. The server promotes
 * `present` → `late` automatically, but receptionists may also pick
 * it explicitly from the session-note Attendance dropdown.
 */
export type AttendanceStatus = "present" | "late" | "cancelled" | "no_show" | "late_cancel";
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
  aiSoapDraft: unknown;
  aiSoapGenerated: boolean;
  aiSoapConfirmed: boolean;
  audioFilePath: string | null;
  medasrTranscript: string | null;
  medasrTranscriptStatus: string | null;
  objectiveMeasurements: unknown;
  treatmentsAdministered: unknown;
  signedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ── Task #1080 — Notifications log viewer ───────────────────────
export type PhysioNotificationStatus =
  | "queued"
  | "sending"
  | "sent"
  | "failed"
  | "skipped";

export interface PhysioNotificationLogRow {
  id: number;
  orgId: number | null;
  episodeId: number | null;
  appointmentId: number | null;
  recipientType: string | null;
  recipientId: number | null;
  recipient: string | null;
  notificationType: string;
  channel: string;
  message: string | null;
  // Task #1236 — the raw event payload. For
  // `physio_queued_log_dropped` rows it carries `logDates: string[]`,
  // the list of stale-HEP days the batcher (Task #1229) merged into
  // this single queued email, so the viewer can show how many would-be
  // emails this one row replaced.
  payload: Record<string, unknown> | null;
  status: PhysioNotificationStatus;
  providerMessageId: string | null;
  errorMessage: string | null;
  sentAt: string | null;
  failedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

// Task #1147 — therapist in-app inbox row shape.
/**
 * Task #1210 — one entry in the catalogue returned by
 * `physioNotificationsApi.getPreferences()`'s `availableTypes` field.
 * Mirrors the shape projected from the backend
 * `PHYSIO_NOTIFICATION_REGISTRY` (filtered to recipient='physio'):
 *  - `type`  is the notification-type key (e.g. `physio_review_due`).
 *  - `label` is the registry's human label (e.g. "Progress review due").
 *  - `gated` is true when the dispatch site has been wired to honour
 *    the per-physio mute; false means the toggle still saves but the
 *    UI shows a "coming soon" tooltip explaining the gap.
 */
export interface PhysioNotificationPreferenceType {
  type: string;
  label: string;
  gated: boolean;
}

export interface PhysioInboxRow {
  id: number;
  episodeId: number | null;
  appointmentId: number | null;
  notificationType: string;
  message: string | null;
  payload: Record<string, unknown> | null;
  sentAt: string | null;
  createdAt: string | null;
  readAt: string | null;
}

export interface PhysioNotificationListResponse {
  rows: PhysioNotificationLogRow[];
  total: number;
  limit: number;
  offset: number;
}

export interface PhysioNotificationChannelCounts {
  queued: number;
  sending: number;
  sent: number;
  failed: number;
  skipped: number;
}

export interface PhysioNotificationSilencedCounts {
  total: number;
  snoozed: number;
  muted: number;
  // J6 stale-episode sweep stores a single boolean-silenced counter
  // because the silence reason isn't differentiated at the row level.
  // The viewer surfaces this in the tooltip so admins know the
  // bucket exists but isn't broken down by snooze vs mute.
  silencedUnspecified: number;
}

export interface PhysioNotificationSummary {
  lookbackHours: number;
  channels: Record<string, PhysioNotificationChannelCounts>;
  // Task #1175 — counts of reminder ticks suppressed by per-episode
  // snooze or per-physio mute. Optional for back-compat with older
  // server builds that don't yet emit the field.
  silenced?: PhysioNotificationSilencedCounts;
}

// Task #1251 — admin drill-down behind the "silenced" chip. Each
// snooze parks the J4 review nag for one (physio, episode) until
// `snoozedUntil`; each mute is a blanket per-physio "stop sending me
// this type" toggle that never expires.
export interface PhysioActiveSnooze {
  physioId: number;
  physioName: string | null;
  episodeId: number;
  episodeNumber: string | null;
  bodyRegion: string | null;
  patientId: number | null;
  patientName: string | null;
  reason: string | null;
  snoozedUntil: string;
  createdAt: string;
}

export interface PhysioActiveMute {
  physioId: number;
  physioName: string | null;
  notificationType: string;
  createdAt: string;
}

export interface PhysioSilencedDetail {
  snoozes: PhysioActiveSnooze[];
  mutes: PhysioActiveMute[];
}

export const physioNotificationsApi = {
  async list(opts: {
    status?: string;
    channel?: string;
    type?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<PhysioNotificationListResponse> {
    const q = new URLSearchParams();
    if (opts.status) q.set("status", opts.status);
    if (opts.channel) q.set("channel", opts.channel);
    if (opts.type) q.set("type", opts.type);
    if (opts.limit != null) q.set("limit", String(opts.limit));
    if (opts.offset != null) q.set("offset", String(opts.offset));
    const qs = q.toString();
    const res = await authFetch(`/api/physio/notifications${qs ? `?${qs}` : ""}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<PhysioNotificationListResponse>;
  },
  async summary(lookbackHours = 24): Promise<PhysioNotificationSummary> {
    const res = await authFetch(
      `/api/physio/notifications/summary?lookbackHours=${lookbackHours}`,
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<PhysioNotificationSummary>;
  },
  async runDispatch(limit = 100): Promise<{ scanned: number; sent: number; failed: number }> {
    const res = await authFetch(`/api/physio/notifications/run-dispatch`, {
      method: "POST",
      body: JSON.stringify({ limit }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<{ scanned: number; sent: number; failed: number }>;
  },
  // Task #1106 — re-queue a single FAILED row and dispatch it again.
  // Pass `recipient` to overwrite the destination first (used when the
  // row failed because no recipient was on file). The response echoes
  // the dispatch outcome so the caller can show sent / failed-again.
  async retry(
    id: number,
    recipient?: string,
  ): Promise<
    | { id: number; sent: true }
    | { id: number; sent: false; reason: "not_queued"; status?: string }
    | { id: number; sent: false; reason: "send_failed"; error: string }
  > {
    const res = await authFetch(`/api/physio/notifications/${id}/retry`, {
      method: "POST",
      body: JSON.stringify(
        recipient && recipient.trim().length > 0
          ? { recipient: recipient.trim() }
          : {},
      ),
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = (await res.json()) as { error?: string };
        if (j?.error) msg = j.error;
      } catch {
        /* fall through with the status code */
      }
      throw new Error(msg);
    }
    return res.json() as Promise<
      | { id: number; sent: true }
      | { id: number; sent: false; reason: "not_queued"; status?: string }
      | { id: number; sent: false; reason: "send_failed"; error: string }
    >;
  },
  // Task #1157 — per-physio mute prefs. `mutedTypes` is the full,
  // exhaustive list of currently-muted notification types — PUT
  // replaces (not patches) the set so the UI just sends back what
  // it has on screen.
  //
  // Task #1210 — the GET also returns `availableTypes`: the
  // catalogue of physio-recipient notification types projected from
  // the backend registry, so the prefs UI can render one toggle per
  // type (using the registry's `label`) instead of hard-coding rows.
  // `gated=false` means the dispatch site has not yet been wired to
  // honour the mute, so the UI surfaces a "coming soon" tooltip
  // while still saving the toggle state.
  async getPreferences(): Promise<{
    mutedTypes: string[];
    availableTypes?: PhysioNotificationPreferenceType[];
  }> {
    const res = await authFetch(`/api/physio/notifications/preferences`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<{
      mutedTypes: string[];
      availableTypes?: PhysioNotificationPreferenceType[];
    }>;
  },
  // Task #1147 — therapist's in-app inbox feed. Returns the rows
  // addressed to the calling user with `channel='in_app'` (defaults
  // to unread only). The bell badge on the physio dashboard reads
  // `unreadCount`, the dropdown reads `rows`.
  async listInbox(opts: {
    unread?: boolean;
    limit?: number;
    type?: string;
    // Task #1220 — receptionists pass `coordinator`, admins pass
    // `department` so they see the org-wide inbox addressed to their
    // role instead of (the empty) personal physio inbox.
    recipientType?: "physio" | "coordinator" | "department";
  } = {}): Promise<{
    rows: PhysioInboxRow[];
    unreadCount: number;
    limit: number;
  }> {
    const q = new URLSearchParams();
    if (opts.unread === false) q.set("unread", "false");
    if (opts.limit != null) q.set("limit", String(opts.limit));
    if (opts.type) q.set("type", opts.type);
    if (opts.recipientType) q.set("recipientType", opts.recipientType);
    const qs = q.toString();
    const res = await authFetch(`/api/physio/notifications/inbox${qs ? `?${qs}` : ""}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<{
      rows: PhysioInboxRow[];
      unreadCount: number;
      limit: number;
    }>;
  },
  async markInboxRead(
    id: number,
    opts: { recipientType?: "physio" | "coordinator" | "department" } = {},
  ): Promise<{ id: number; readAt: string | null }> {
    const qs = opts.recipientType ? `?recipientType=${opts.recipientType}` : "";
    const res = await authFetch(`/api/physio/notifications/inbox/${id}/read${qs}`, {
      method: "POST",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<{ id: number; readAt: string | null }>;
  },
  async markAllInboxRead(
    opts: { recipientType?: "physio" | "coordinator" | "department" } = {},
  ): Promise<{ updated: number }> {
    const qs = opts.recipientType ? `?recipientType=${opts.recipientType}` : "";
    const res = await authFetch(`/api/physio/notifications/inbox/read-all${qs}`, {
      method: "POST",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<{ updated: number }>;
  },
  async setPreferences(mutedTypes: string[]): Promise<{ mutedTypes: string[] }> {
    const res = await authFetch(`/api/physio/notifications/preferences`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mutedTypes }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<{ mutedTypes: string[] }>;
  },
  // Task #1251 — admin drill-down behind the "silenced" chip. Lists
  // every currently-active per-episode snooze and per-physio mute in
  // the org so an admin can spot a stuck snooze or over-aggressive
  // mute, then clear it if it looks accidental.
  async listSilenced(): Promise<PhysioSilencedDetail> {
    const res = await authFetch(`/api/physio/notifications/silenced`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<PhysioSilencedDetail>;
  },
  async clearSnooze(physioId: number, episodeId: number): Promise<{ ok: true }> {
    const res = await authFetch(`/api/physio/notifications/silenced/snooze`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ physioId, episodeId }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<{ ok: true }>;
  },
  async clearMute(
    physioId: number,
    notificationType: string,
  ): Promise<{ ok: true }> {
    const res = await authFetch(`/api/physio/notifications/silenced/mute`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ physioId, notificationType }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<{ ok: true }>;
  },
};

/* ───────────────────────── Episode documents ───────────────────────── */

export type PhysioDocumentCategory =
  | "consent"
  | "imaging"
  | "referral"
  | "report"
  | "other";

export const PHYSIO_DOCUMENT_CATEGORIES: {
  value: PhysioDocumentCategory;
  label: string;
}[] = [
  { value: "consent", label: "Consent form" },
  { value: "imaging", label: "Imaging report" },
  { value: "referral", label: "Referral letter" },
  { value: "report", label: "Clinical report" },
  { value: "other", label: "Other" },
];

export interface PhysioDocument {
  id: number;
  episodeId: number;
  patientId: number | null;
  category: PhysioDocumentCategory;
  fileName: string;
  contentType: string | null;
  fileSize: number | null;
  description: string | null;
  uploadedBy: number | null;
  createdAt: string;
  /** Short-lived signed GET URL; null when storage is unconfigured. */
  url: string | null;
}

export interface UploadPhysioDocumentArgs {
  /** Base64 (may include a `data:<mime>;base64,` prefix; the server strips it). */
  fileBase64: string;
  fileName: string;
  contentType: string;
  category?: PhysioDocumentCategory;
  description?: string;
}

export const physioDocumentsApi = {
  async list(episodeId: number): Promise<{
    documents: PhysioDocument[];
    storageConfigured: boolean;
  }> {
    const res = await authFetch(`/api/physio/episodes/${episodeId}/documents`);
    return jsonOrThrow(res);
  },
  async upload(
    episodeId: number,
    args: UploadPhysioDocumentArgs,
  ): Promise<PhysioDocument> {
    const res = await authFetch(`/api/physio/episodes/${episodeId}/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(args),
    });
    return jsonOrThrow(res);
  },
  async remove(documentId: number): Promise<{ ok: boolean; id: number }> {
    const res = await authFetch(`/api/physio/documents/${documentId}`, {
      method: "DELETE",
    });
    return jsonOrThrow(res);
  },
};
