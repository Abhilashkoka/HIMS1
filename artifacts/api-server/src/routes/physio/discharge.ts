/**
 * Physiotherapy & Rehab addon — Discharge Assessments (Phase 7).
 *
 * Endpoints:
 *   GET    /api/physio/discharge/episode/:episodeId
 *   POST   /api/physio/discharge
 *   GET    /api/physio/discharge/:id
 *   PUT    /api/physio/discharge/:id
 *   POST   /api/physio/discharge/:id/send-letter
 *
 * One discharge per (org, episode) is enforced by a unique index in
 * bootstrap. Creating a discharge auto-flips the parent episode to
 * `discharged` (and stamps `discharge_date`) inside the same
 * transaction so the listing screens stay consistent.
 */
import { Router } from "express";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioDischargeAssessmentsTable,
  physioDischargeLetterSendsTable,
  physioCareEpisodesTable,
  physioReferralsTable,
  patientsTable,
  doctorsTable,
  brandingSettingsTable,
} from "@workspace/db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";
import { isEmailConfigured, sendMail } from "../../services/email";

const router = Router();

const DISCHARGE_REASONS = [
  "goals_met", "plateau", "patient_request", "non_compliance",
  "referred_back", "transferred", "other",
] as const;

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("missing orgId"), { status: 401 });
  return id;
}

async function loadVisibleEpisode(req: any, episodeId: number) {
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const conds: any[] = [
    eq(physioCareEpisodesTable.id, episodeId),
    eq(physioCareEpisodesTable.orgId, orgId),
  ];
  const branchClause = branchScopeWhere(physioCareEpisodesTable.branchId, scope);
  if (branchClause) conds.push(branchClause);
  const [row] = await db
    .select({
      id: physioCareEpisodesTable.id,
      orgId: physioCareEpisodesTable.orgId,
      branchId: physioCareEpisodesTable.branchId,
      patientId: physioCareEpisodesTable.patientId,
      sessionsCompleted: physioCareEpisodesTable.sessionsCompleted,
    })
    .from(physioCareEpisodesTable)
    .where(and(...conds))
    .limit(1);
  return row ?? null;
}

router.get(
  "/physio/discharge/episode/:episodeId",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const episodeId = Number(req.params.episodeId);
      if (!Number.isFinite(episodeId) || episodeId <= 0) {
        res.status(400).json({ code: "INVALID_EPISODE_ID" }); return;
      }
      const ep = await loadVisibleEpisode(req, episodeId);
      if (!ep) { res.status(404).json({ code: "EPISODE_NOT_FOUND" }); return; }
      const [row] = await db
        .select()
        .from(physioDischargeAssessmentsTable)
        .where(
          and(
            eq(physioDischargeAssessmentsTable.episodeId, episodeId),
            eq(physioDischargeAssessmentsTable.orgId, ep.orgId),
          ),
        )
        .limit(1);
      res.json({ discharge: row ?? null });
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge get failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_GET_FAILED" });
    }
  },
);

const createBody = z
  .object({
    episodeId: z.number().int().positive(),
    dischargeReason: z.enum(DISCHARGE_REASONS),
    finalPainScore: z.number().int().min(0).max(10).optional(),
    finalRomMeasurements: z.unknown().optional(),
    finalFunctionalScores: z.unknown().optional(),
    outcomeSummary: z.string().optional(),
    percentageImprovement: z.unknown().optional(),
    goalsAchieved: z.unknown().optional(),
    goalsPartial: z.unknown().optional(),
    goalsNotAchieved: z.unknown().optional(),
    residualLimitations: z.string().optional(),
    dischargeHepPrescribed: z.boolean().optional(),
    recommendations: z.string().optional(),
    returnIfNeeded: z.boolean().optional(),
    referralOnDischarge: z.string().optional(),
    physioId: z.number().int().positive().optional(),
  })
  .strict();

router.post(
  "/physio/discharge",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "create"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const ep = await loadVisibleEpisode(req, parsed.data.episodeId);
      if (!ep) { res.status(404).json({ code: "EPISODE_NOT_FOUND" }); return; }
      const today = new Date().toISOString().slice(0, 10);
      const result = await db.transaction(async (tx) => {
        // Insert with ON CONFLICT to surface 409 cleanly.
        try {
          const [row] = await tx
            .insert(physioDischargeAssessmentsTable)
            .values({
              orgId: ep.orgId,
              episodeId: ep.id,
              patientId: ep.patientId,
              physioId: parsed.data.physioId ?? req.user?.userId ?? null,
              dischargeReason: parsed.data.dischargeReason,
              totalSessionsAttended: ep.sessionsCompleted ?? 0,
              finalPainScore: parsed.data.finalPainScore,
              finalRomMeasurements: parsed.data.finalRomMeasurements as any,
              finalFunctionalScores: parsed.data.finalFunctionalScores as any,
              outcomeSummary: parsed.data.outcomeSummary,
              percentageImprovement: parsed.data.percentageImprovement as any,
              goalsAchieved: parsed.data.goalsAchieved as any,
              goalsPartial: parsed.data.goalsPartial as any,
              goalsNotAchieved: parsed.data.goalsNotAchieved as any,
              residualLimitations: parsed.data.residualLimitations,
              dischargeHepPrescribed: parsed.data.dischargeHepPrescribed ?? false,
              recommendations: parsed.data.recommendations,
              returnIfNeeded: parsed.data.returnIfNeeded ?? false,
              referralOnDischarge: parsed.data.referralOnDischarge,
            } as any)
            .returning();
          // Flip parent episode to discharged.
          await tx.execute(sql`
            UPDATE physio_care_episodes
               SET episode_status = 'discharged',
                   discharge_date = COALESCE(discharge_date, ${today}::date),
                   updated_at = NOW()
             WHERE id = ${ep.id} AND org_id = ${ep.orgId}
          `);
          // Task #1176 — discharge implies no future review reminders
          // for this episode, so any per-(physio, episode) snoozes
          // are pure clutter from this point on. Drop them inside
          // the same tx so failure rolls back atomically.
          await tx.execute(sql`
            DELETE FROM physio_review_snoozes
             WHERE org_id = ${ep.orgId}
               AND episode_id = ${ep.id}
          `);
          return row;
        } catch (e: any) {
          if (String(e?.code) === "23505") {
            throw Object.assign(new Error("already discharged"), {
              status: 409, code: "DISCHARGE_EXISTS",
            });
          }
          throw e;
        }
      });
      res.status(201).json(result);
    } catch (err: any) {
      const status = err?.status ?? 500;
      const code = err?.code ?? "PHYSIO_DISCHARGE_CREATE_FAILED";
      if (status >= 500) req.log?.error?.({ err }, "physio discharge create failed");
      res.status(status).json({ code });
    }
  },
);

router.get(
  "/physio/discharge/:id",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const [row] = await db
        .select()
        .from(physioDischargeAssessmentsTable)
        .where(
          and(
            eq(physioDischargeAssessmentsTable.id, id),
            eq(physioDischargeAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, row.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge get-one failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_GET_FAILED" });
    }
  },
);

const updateBody = createBody.partial().omit({ episodeId: true });

router.put(
  "/physio/discharge/:id",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = updateBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const [existing] = await db
        .select({
          id: physioDischargeAssessmentsTable.id,
          episodeId: physioDischargeAssessmentsTable.episodeId,
          dischargeLetterSent: physioDischargeAssessmentsTable.dischargeLetterSent,
        })
        .from(physioDischargeAssessmentsTable)
        .where(
          and(
            eq(physioDischargeAssessmentsTable.id, id),
            eq(physioDischargeAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.dischargeLetterSent) {
        res.status(409).json({ code: "DISCHARGE_LOCKED", message: "letter sent — discharge is immutable" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed.data)) {
        if (v !== undefined) patch[k] = v;
      }
      const [row] = await db
        .update(physioDischargeAssessmentsTable)
        .set(patch as any)
        .where(eq(physioDischargeAssessmentsTable.id, id))
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge update failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_UPDATE_FAILED" });
    }
  },
);

router.post(
  "/physio/discharge/:id/send-letter",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [existing] = await db
        .select({
          id: physioDischargeAssessmentsTable.id,
          episodeId: physioDischargeAssessmentsTable.episodeId,
          dischargeLetterSent: physioDischargeAssessmentsTable.dischargeLetterSent,
        })
        .from(physioDischargeAssessmentsTable)
        .where(
          and(
            eq(physioDischargeAssessmentsTable.id, id),
            eq(physioDischargeAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.dischargeLetterSent) { res.status(409).json({ code: "ALREADY_SENT" }); return; }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const [row] = await db
        .update(physioDischargeAssessmentsTable)
        .set({ dischargeLetterSent: true, dischargeLetterSentAt: new Date() } as any)
        .where(eq(physioDischargeAssessmentsTable.id, id))
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge send-letter failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_SEND_FAILED" });
    }
  },
);

// ── Task #1070 — printable / emailable discharge letter ─────────
//
// `GET  /physio/discharge/:id/letter`        builds a clean, branded
// discharge letter from the saved discharge + episode + patient +
// referral so the client can print it (window.print()) or preview
// before emailing. The HTML is rendered server-side so we don't
// have to teach every print/email channel the same template, and
// so the same letter shows up regardless of whether the user prints
// it from their browser or it lands in a recipient's inbox.
//
// `POST /physio/discharge/:id/email-letter` emails that same letter
// to the patient and/or referring doctor (and any extra addresses
// the physio types in). We refuse to send to an empty recipient set
// and refuse if SMTP isn't configured — that gives the UI a clear
// 503/EMAIL_NOT_CONFIGURED to show instead of pretending it sent.
//
// The letter is only generated once a discharge row exists (so the
// "saved + complete" gate is enforced both client and server side);
// the row stays editable until the formal "send letter" lock flips,
// so the printable letter can be re-pulled even after locking.

const ESC_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function esc(value: unknown): string {
  if (value == null) return "";
  return String(value).replace(/[&<>"']/g, (c) => ESC_MAP[c] ?? c);
}

function escMultiline(value: unknown): string {
  return esc(value).replace(/\r?\n/g, "<br />");
}

function readableDate(value: string | Date | null | undefined): string {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
}

function reasonLabel(reason: string | null | undefined): string {
  switch (reason) {
    case "goals_met": return "Goals met";
    case "plateau": return "Plateau";
    case "patient_request": return "Patient request";
    case "non_compliance": return "Non-compliance";
    case "referred_back": return "Referred back";
    case "transferred": return "Transferred";
    case "other": return "Other";
    default: return "Not specified";
  }
}

function bulletList(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const items = value
    .map((v) => String(v ?? "").trim())
    .filter((v) => v.length > 0);
  if (items.length === 0) return "";
  return `<ul style="margin:6px 0 12px 18px;padding:0;">${items
    .map((i) => `<li style="margin:2px 0;">${esc(i)}</li>`)
    .join("")}</ul>`;
}

interface BrandHeader {
  brandName: string;
  brandTagline: string;
  primary: string;
  logoBuffer: Buffer | null;
}

async function loadOrgBrandHeader(_orgId: number): Promise<BrandHeader> {
  // Org-scope branding row only — branch / user overrides aren't
  // meaningful in a printed letter that gets shared externally.
  // The branding table is single-row per scope (no org_id column);
  // multi-tenant branding is out of scope for this addon.
  try {
    const rows = await db
      .select({
        spec: brandingSettingsTable.spec,
      })
      .from(brandingSettingsTable)
      .where(
        and(
          eq(brandingSettingsTable.scope, "organization"),
          isNull(brandingSettingsTable.scopeId),
        ),
      )
      .limit(1);
    const spec = (rows[0]?.spec ?? {}) as Record<string, unknown>;
    // Only PNG/JPEG data URLs can be embedded by pdfkit reliably.
    let logoBuffer: Buffer | null = null;
    const logoUrl = typeof spec["logoDataUrl"] === "string" ? (spec["logoDataUrl"] as string) : null;
    if (logoUrl) {
      const m = logoUrl.match(/^data:image\/(png|jpe?g);base64,(.+)$/i);
      if (m) {
        try {
          logoBuffer = Buffer.from(m[2], "base64");
        } catch {
          logoBuffer = null;
        }
      }
    }
    return {
      brandName: typeof spec["brandName"] === "string" && spec["brandName"]
        ? (spec["brandName"] as string)
        : "Clinic",
      brandTagline: typeof spec["brandTagline"] === "string"
        ? (spec["brandTagline"] as string)
        : "",
      primary: typeof spec["primary"] === "string" && /^#[0-9a-fA-F]{3,8}$/.test(spec["primary"] as string)
        ? (spec["primary"] as string)
        : "#1A8FCF",
      logoBuffer,
    };
  } catch {
    return { brandName: "Clinic", brandTagline: "", primary: "#1A8FCF", logoBuffer: null };
  }
}

interface LetterContext {
  discharge: typeof physioDischargeAssessmentsTable.$inferSelect;
  episode: typeof physioCareEpisodesTable.$inferSelect;
  patient: { firstName: string; lastName: string; mrn: string; email: string | null } | null;
  referringDoctor: { firstName: string; lastName: string; email: string | null } | null;
  physio: { firstName: string; lastName: string } | null;
  brand: BrandHeader;
}

// "Assessment complete" gate for the printable letter. We don't have
// a persisted `signed` flag on the discharge row, so we treat the
// presence of a saved discharge reason + a non-empty outcome summary
// as the strongest "the physio has actually completed this" signal
// available today. A locked row (letter already sent) is implicitly
// complete and bypasses the check so re-print/re-email still work.
function isAssessmentComplete(d: {
  dischargeReason: string | null;
  outcomeSummary: string | null;
  dischargeLetterSent: boolean;
}): boolean {
  if (d.dischargeLetterSent) return true;
  if (!d.dischargeReason) return false;
  if (!d.outcomeSummary || d.outcomeSummary.trim().length === 0) return false;
  return true;
}

async function loadLetterContext(orgId: number, dischargeId: number): Promise<
  | { ok: true; ctx: LetterContext }
  | { ok: false; status: number; code: string }
> {
  const [discharge] = await db
    .select()
    .from(physioDischargeAssessmentsTable)
    .where(
      and(
        eq(physioDischargeAssessmentsTable.id, dischargeId),
        eq(physioDischargeAssessmentsTable.orgId, orgId),
      ),
    )
    .limit(1);
  if (!discharge) return { ok: false, status: 404, code: "NOT_FOUND" };

  const [episode] = await db
    .select()
    .from(physioCareEpisodesTable)
    .where(
      and(
        eq(physioCareEpisodesTable.id, discharge.episodeId),
        eq(physioCareEpisodesTable.orgId, orgId),
      ),
    )
    .limit(1);
  if (!episode) return { ok: false, status: 404, code: "NOT_FOUND" };

  const [patient] = await db
    .select({
      firstName: patientsTable.firstName,
      lastName: patientsTable.lastName,
      mrn: patientsTable.mrn,
      email: patientsTable.email,
    })
    .from(patientsTable)
    .where(eq(patientsTable.id, discharge.patientId))
    .limit(1);

  let referringDoctor: LetterContext["referringDoctor"] = null;
  if (episode.referralId) {
    const [ref] = await db
      .select({
        referringDoctorId: physioReferralsTable.referringDoctorId,
      })
      .from(physioReferralsTable)
      .where(
        and(
          eq(physioReferralsTable.id, episode.referralId),
          eq(physioReferralsTable.orgId, orgId),
        ),
      )
      .limit(1);
    if (ref?.referringDoctorId) {
      const [doc] = await db
        .select({
          firstName: doctorsTable.firstName,
          lastName: doctorsTable.lastName,
          email: doctorsTable.email,
        })
        .from(doctorsTable)
        .where(eq(doctorsTable.id, ref.referringDoctorId))
        .limit(1);
      if (doc) referringDoctor = doc;
    }
  }

  let physio: LetterContext["physio"] = null;
  if (discharge.physioId) {
    const [doc] = await db
      .select({
        firstName: doctorsTable.firstName,
        lastName: doctorsTable.lastName,
      })
      .from(doctorsTable)
      .where(eq(doctorsTable.id, discharge.physioId))
      .limit(1);
    if (doc) physio = doc;
  }

  const brand = await loadOrgBrandHeader(orgId);
  return {
    ok: true,
    ctx: { discharge, episode, patient: patient ?? null, referringDoctor, physio, brand },
  };
}

function renderLetterHtml(ctx: LetterContext): string {
  const patientName = ctx.patient
    ? `${ctx.patient.firstName} ${ctx.patient.lastName}`.trim()
    : `Patient #${ctx.discharge.patientId}`;
  const physioName = ctx.physio
    ? `Dr. ${ctx.physio.firstName} ${ctx.physio.lastName}`.trim()
    : "Attending Physiotherapist";
  const referringName = ctx.referringDoctor
    ? `Dr. ${ctx.referringDoctor.firstName} ${ctx.referringDoctor.lastName}`.trim()
    : "";

  const header = `
    <header style="border-bottom:3px solid ${esc(ctx.brand.primary)};padding-bottom:10px;margin-bottom:18px;">
      <div style="font-size:22px;font-weight:700;color:#111;">${esc(ctx.brand.brandName)}</div>
      ${ctx.brand.brandTagline ? `<div style="font-size:12px;color:#555;margin-top:2px;">${esc(ctx.brand.brandTagline)}</div>` : ""}
      <div style="font-size:11px;color:#777;margin-top:6px;">Physiotherapy Discharge Letter</div>
    </header>`;

  const meta = `
    <table style="width:100%;font-size:13px;margin-bottom:14px;border-collapse:collapse;">
      <tr>
        <td style="padding:3px 0;width:25%;color:#666;">Patient</td>
        <td style="padding:3px 0;font-weight:600;">${esc(patientName)}${ctx.patient ? ` <span style="color:#777;font-weight:400;">(MRN ${esc(ctx.patient.mrn)})</span>` : ""}</td>
      </tr>
      <tr>
        <td style="padding:3px 0;color:#666;">Episode</td>
        <td style="padding:3px 0;">#${esc(ctx.episode.id)}${ctx.episode.episodeNumber ? ` · ${esc(ctx.episode.episodeNumber)}` : ""}</td>
      </tr>
      ${ctx.episode.diagnosis ? `<tr><td style="padding:3px 0;color:#666;">Diagnosis</td><td style="padding:3px 0;">${esc(ctx.episode.diagnosis)}</td></tr>` : ""}
      <tr>
        <td style="padding:3px 0;color:#666;">Care period</td>
        <td style="padding:3px 0;">${esc(readableDate(ctx.episode.startDate))} – ${esc(readableDate(ctx.discharge.dischargeDate))}</td>
      </tr>
      <tr>
        <td style="padding:3px 0;color:#666;">Sessions attended</td>
        <td style="padding:3px 0;">${esc(ctx.discharge.totalSessionsAttended ?? ctx.episode.sessionsCompleted ?? 0)}${ctx.episode.totalSessionsPlanned ? ` of ${esc(ctx.episode.totalSessionsPlanned)} planned` : ""}</td>
      </tr>
      <tr>
        <td style="padding:3px 0;color:#666;">Discharge reason</td>
        <td style="padding:3px 0;">${esc(reasonLabel(ctx.discharge.dischargeReason))}</td>
      </tr>
    </table>`;

  const summary = ctx.discharge.outcomeSummary
    ? `<section style="margin-bottom:14px;">
        <h2 style="font-size:13px;text-transform:uppercase;letter-spacing:0.5px;color:#444;margin:0 0 6px;">Outcome summary</h2>
        <p style="margin:0;font-size:13px;line-height:1.55;">${escMultiline(ctx.discharge.outcomeSummary)}</p>
      </section>`
    : "";

  const painRow = ctx.discharge.finalPainScore != null
    ? `<section style="margin-bottom:14px;">
        <h2 style="font-size:13px;text-transform:uppercase;letter-spacing:0.5px;color:#444;margin:0 0 6px;">Final pain score</h2>
        <p style="margin:0;font-size:13px;">${esc(ctx.discharge.finalPainScore)} / 10</p>
      </section>`
    : "";

  const goalsAchieved = bulletList(ctx.discharge.goalsAchieved);
  const goalsPartial = bulletList(ctx.discharge.goalsPartial);
  const goalsNot = bulletList(ctx.discharge.goalsNotAchieved);
  const goalsBlock = (goalsAchieved || goalsPartial || goalsNot)
    ? `<section style="margin-bottom:14px;">
        <h2 style="font-size:13px;text-transform:uppercase;letter-spacing:0.5px;color:#444;margin:0 0 6px;">Goals review</h2>
        ${goalsAchieved ? `<div style="font-size:12px;color:#555;margin-top:6px;">Achieved</div>${goalsAchieved}` : ""}
        ${goalsPartial ? `<div style="font-size:12px;color:#555;margin-top:6px;">Partially achieved</div>${goalsPartial}` : ""}
        ${goalsNot ? `<div style="font-size:12px;color:#555;margin-top:6px;">Not achieved</div>${goalsNot}` : ""}
      </section>`
    : "";

  const residual = ctx.discharge.residualLimitations
    ? `<section style="margin-bottom:14px;">
        <h2 style="font-size:13px;text-transform:uppercase;letter-spacing:0.5px;color:#444;margin:0 0 6px;">Residual limitations</h2>
        <p style="margin:0;font-size:13px;line-height:1.55;">${escMultiline(ctx.discharge.residualLimitations)}</p>
      </section>`
    : "";

  const recs = ctx.discharge.recommendations
    ? `<section style="margin-bottom:14px;">
        <h2 style="font-size:13px;text-transform:uppercase;letter-spacing:0.5px;color:#444;margin:0 0 6px;">Recommendations &amp; follow-up</h2>
        <p style="margin:0;font-size:13px;line-height:1.55;">${escMultiline(ctx.discharge.recommendations)}</p>
      </section>`
    : "";

  const referralOut = ctx.discharge.referralOnDischarge
    ? `<section style="margin-bottom:14px;">
        <h2 style="font-size:13px;text-transform:uppercase;letter-spacing:0.5px;color:#444;margin:0 0 6px;">Onward referral</h2>
        <p style="margin:0;font-size:13px;line-height:1.55;">${escMultiline(ctx.discharge.referralOnDischarge)}</p>
      </section>`
    : "";

  const followUp = `
    <section style="margin-bottom:14px;font-size:12px;color:#555;">
      ${ctx.discharge.dischargeHepPrescribed ? "A home-exercise programme has been prescribed at discharge. " : ""}
      ${ctx.discharge.returnIfNeeded ? "The patient may return for re-assessment if symptoms recur." : ""}
    </section>`;

  const referredTo = referringName
    ? `<section style="margin-bottom:14px;font-size:12px;color:#555;">
        Copy to: ${esc(referringName)} (referring clinician)
      </section>`
    : "";

  const signoff = `
    <footer style="margin-top:28px;border-top:1px solid #ddd;padding-top:14px;font-size:13px;">
      <div style="margin-bottom:32px;">Yours sincerely,</div>
      <div style="font-weight:600;">${esc(physioName)}</div>
      <div style="color:#666;font-size:12px;">Physiotherapist · ${esc(ctx.brand.brandName)}</div>
      <div style="color:#999;font-size:11px;margin-top:8px;">Issued ${esc(readableDate(new Date()))}</div>
    </footer>`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Discharge Letter — ${esc(patientName)}</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, system-ui, sans-serif; color:#111; padding:32px; max-width:780px; margin:0 auto; }
      h2 { font-weight:600; }
      @media print { body { padding:16px; } @page { margin: 1.5cm; } }
    </style>
  </head>
  <body>
    ${header}
    ${meta}
    ${summary}
    ${painRow}
    ${goalsBlock}
    ${residual}
    ${recs}
    ${referralOut}
    ${followUp}
    ${referredTo}
    ${signoff}
  </body>
</html>`;
}

// Build a filesystem- and email-safe filename for the PDF, e.g.
// `discharge-letter-jane-smith-2026-05-05.pdf`. Falls back to the
// patient id when no name is on file so the file is still uniquely
// identifiable. We slug aggressively (ASCII lower-case, dashes only)
// because some Windows mail clients still mangle Unicode filenames.
function letterFilename(ctx: LetterContext): string {
  const slug = (s: string) =>
    s.toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const namePart = ctx.patient
    ? slug(`${ctx.patient.lastName ?? ""}-${ctx.patient.firstName ?? ""}`) ||
      `patient-${ctx.discharge.patientId}`
    : `patient-${ctx.discharge.patientId}`;
  const dateSrc = ctx.discharge.dischargeDate ?? new Date();
  const d = dateSrc instanceof Date ? dateSrc : new Date(dateSrc);
  const datePart = Number.isNaN(d.getTime())
    ? new Date().toISOString().slice(0, 10)
    : d.toISOString().slice(0, 10);
  return `discharge-letter-${namePart}-${datePart}.pdf`;
}

// Short, plain-text email body to accompany the PDF attachment.
// Mail clients (and some GP inboxes) strip styling from rich HTML
// bodies, so we keep the inline message minimal — enough that the
// recipient knows what the attachment is and who it's about — and
// rely on the PDF for the formal letter content.
function letterEmailBody(ctx: LetterContext): string {
  const patientName = ctx.patient
    ? `${ctx.patient.firstName} ${ctx.patient.lastName}`.trim()
    : `Patient #${ctx.discharge.patientId}`;
  const physioName = ctx.physio
    ? `Dr. ${ctx.physio.firstName} ${ctx.physio.lastName}`.trim()
    : "the attending physiotherapist";
  const dateStr = readableDate(ctx.discharge.dischargeDate) || readableDate(new Date());
  const lines: string[] = [];
  lines.push("Hello,");
  lines.push("");
  lines.push(
    `Please find attached the physiotherapy discharge letter for ${patientName}` +
      (ctx.patient ? ` (MRN ${ctx.patient.mrn})` : "") +
      `, discharged on ${dateStr}.`,
  );
  lines.push("");
  lines.push(
    `The attached PDF contains the full clinical summary, outcomes and recommendations from ${physioName}.`,
  );
  lines.push("");
  lines.push("Kind regards,");
  lines.push(ctx.brand.brandName);
  return lines.join("\n");
}

// PDFKit renderer for the discharge letter. Mirrors the structure of
// `renderLetterHtml` so the two stay visually consistent — header
// with brand colour rule, patient/episode meta block, then optional
// sections for outcome summary, pain score, goals review, residual
// limitations, recommendations and onward referral, and finally the
// physio's sign-off. Returns the rendered PDF as a Buffer so callers
// can stream it on a download response or attach it to an email
// without touching disk.
function renderLetterPdf(ctx: LetterContext): Promise<Buffer> {
  const patientName = ctx.patient
    ? `${ctx.patient.firstName} ${ctx.patient.lastName}`.trim()
    : `Patient #${ctx.discharge.patientId}`;
  const physioName = ctx.physio
    ? `Dr. ${ctx.physio.firstName} ${ctx.physio.lastName}`.trim()
    : "Attending Physiotherapist";
  const referringName = ctx.referringDoctor
    ? `Dr. ${ctx.referringDoctor.firstName} ${ctx.referringDoctor.lastName}`.trim()
    : "";
  // Sanitise the configured primary colour to a 6-digit hex so PDFKit
  // accepts it (it rejects 3- and 8-digit forms that the HTML letter
  // happily renders).
  const rawPrimary = ctx.brand.primary;
  const primaryColor = /^#[0-9a-fA-F]{6}$/.test(rawPrimary) ? rawPrimary : "#1A8FCF";

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: "A4",
        margins: { top: 50, bottom: 60, left: 50, right: 50 },
        info: {
          Title: `Discharge Letter — ${patientName}`,
          Author: ctx.brand.brandName,
          Subject: "Physiotherapy Discharge Letter",
        },
      });

      const chunks: Buffer[] = [];
      doc.on("data", (chunk: Buffer) => chunks.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      const pageWidth =
        doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const left = doc.page.margins.left;

      // ── Header ────────────────────────────────────────────────
      const headerTop = doc.y;
      const logoSize = 48;
      let headerLeft = left;
      let headerWidth = pageWidth;
      if (ctx.brand.logoBuffer) {
        try {
          doc.image(ctx.brand.logoBuffer, left, headerTop, {
            fit: [logoSize, logoSize],
          });
          // Indent the text block so it sits beside the logo.
          headerLeft = left + logoSize + 12;
          headerWidth = pageWidth - logoSize - 12;
        } catch {
          // Ignore decode errors and fall back to text-only header.
        }
      }
      doc
        .fontSize(20)
        .font("Helvetica-Bold")
        .fillColor("#111111")
        .text(ctx.brand.brandName, headerLeft, headerTop, { width: headerWidth });
      if (ctx.brand.brandTagline) {
        doc
          .moveDown(0.1)
          .fontSize(10)
          .font("Helvetica")
          .fillColor("#555555")
          .text(ctx.brand.brandTagline, headerLeft, doc.y, { width: headerWidth });
      }
      doc
        .moveDown(0.2)
        .fontSize(9)
        .fillColor("#777777")
        .text("Physiotherapy Discharge Letter", headerLeft, doc.y, {
          width: headerWidth,
        });
      // Ensure the divider clears the logo even if the text block is shorter.
      if (ctx.brand.logoBuffer && doc.y < headerTop + logoSize) {
        doc.y = headerTop + logoSize;
      }
      doc.moveDown(0.4);
      const ruleY = doc.y;
      doc
        .moveTo(left, ruleY)
        .lineTo(left + pageWidth, ruleY)
        .lineWidth(2)
        .strokeColor(primaryColor)
        .stroke();
      doc.moveDown(0.8);

      // ── Meta block ────────────────────────────────────────────
      const metaRows: Array<[string, string]> = [];
      metaRows.push([
        "Patient",
        ctx.patient
          ? `${patientName} (MRN ${ctx.patient.mrn})`
          : patientName,
      ]);
      metaRows.push([
        "Episode",
        `#${ctx.episode.id}${ctx.episode.episodeNumber ? ` · ${ctx.episode.episodeNumber}` : ""}`,
      ]);
      if (ctx.episode.diagnosis) metaRows.push(["Diagnosis", ctx.episode.diagnosis]);
      metaRows.push([
        "Care period",
        `${readableDate(ctx.episode.startDate)} – ${readableDate(ctx.discharge.dischargeDate)}`,
      ]);
      const sessionsAttended = ctx.discharge.totalSessionsAttended ?? ctx.episode.sessionsCompleted ?? 0;
      metaRows.push([
        "Sessions attended",
        `${sessionsAttended}${ctx.episode.totalSessionsPlanned ? ` of ${ctx.episode.totalSessionsPlanned} planned` : ""}`,
      ]);
      metaRows.push(["Discharge reason", reasonLabel(ctx.discharge.dischargeReason)]);

      const labelWidth = 110;
      const valueWidth = pageWidth - labelWidth - 8;
      doc.font("Helvetica").fontSize(11);
      for (const [label, value] of metaRows) {
        const rowTop = doc.y;
        doc
          .fillColor("#666666")
          .text(label, left, rowTop, { width: labelWidth });
        const labelHeight = doc.y - rowTop;
        doc
          .fillColor("#111111")
          .text(value, left + labelWidth + 8, rowTop, { width: valueWidth });
        const valueHeight = doc.y - rowTop;
        // Re-anchor below whichever cell wrapped longer so the next
        // row starts on a clean baseline.
        doc.y = rowTop + Math.max(labelHeight, valueHeight) + 2;
      }
      doc.moveDown(0.6);

      const section = (heading: string, body: () => void) => {
        doc
          .font("Helvetica-Bold")
          .fontSize(10)
          .fillColor("#444444")
          .text(heading.toUpperCase(), { characterSpacing: 0.6 });
        doc.moveDown(0.2);
        doc.font("Helvetica").fontSize(11).fillColor("#111111");
        body();
        doc.moveDown(0.6);
      };

      const writeMultiline = (value: string) => {
        doc.text(value, { width: pageWidth, lineGap: 2 });
      };

      const writeBullets = (items: string[]) => {
        for (const item of items) {
          doc.text(`• ${item}`, { width: pageWidth, lineGap: 2 });
        }
      };

      const collectBullets = (raw: unknown): string[] => {
        if (!Array.isArray(raw)) return [];
        return raw
          .map((v) => String(v ?? "").trim())
          .filter((v) => v.length > 0);
      };

      if (ctx.discharge.outcomeSummary) {
        section("Outcome summary", () => writeMultiline(ctx.discharge.outcomeSummary as string));
      }

      if (ctx.discharge.finalPainScore != null) {
        section("Final pain score", () => doc.text(`${ctx.discharge.finalPainScore} / 10`, { width: pageWidth }));
      }

      const goalsAchieved = collectBullets(ctx.discharge.goalsAchieved);
      const goalsPartial = collectBullets(ctx.discharge.goalsPartial);
      const goalsNot = collectBullets(ctx.discharge.goalsNotAchieved);
      if (goalsAchieved.length || goalsPartial.length || goalsNot.length) {
        section("Goals review", () => {
          if (goalsAchieved.length) {
            doc.fillColor("#555555").fontSize(10).text("Achieved");
            doc.fillColor("#111111").fontSize(11);
            writeBullets(goalsAchieved);
            doc.moveDown(0.2);
          }
          if (goalsPartial.length) {
            doc.fillColor("#555555").fontSize(10).text("Partially achieved");
            doc.fillColor("#111111").fontSize(11);
            writeBullets(goalsPartial);
            doc.moveDown(0.2);
          }
          if (goalsNot.length) {
            doc.fillColor("#555555").fontSize(10).text("Not achieved");
            doc.fillColor("#111111").fontSize(11);
            writeBullets(goalsNot);
          }
        });
      }

      if (ctx.discharge.residualLimitations) {
        section("Residual limitations", () =>
          writeMultiline(ctx.discharge.residualLimitations as string),
        );
      }

      if (ctx.discharge.recommendations) {
        section("Recommendations & follow-up", () =>
          writeMultiline(ctx.discharge.recommendations as string),
        );
      }

      if (ctx.discharge.referralOnDischarge) {
        section("Onward referral", () =>
          writeMultiline(ctx.discharge.referralOnDischarge as string),
        );
      }

      const followUpBits: string[] = [];
      if (ctx.discharge.dischargeHepPrescribed) {
        followUpBits.push("A home-exercise programme has been prescribed at discharge.");
      }
      if (ctx.discharge.returnIfNeeded) {
        followUpBits.push("The patient may return for re-assessment if symptoms recur.");
      }
      if (followUpBits.length) {
        doc
          .font("Helvetica")
          .fontSize(10)
          .fillColor("#555555")
          .text(followUpBits.join(" "), { width: pageWidth });
        doc.moveDown(0.4);
      }

      if (referringName) {
        doc
          .font("Helvetica-Oblique")
          .fontSize(10)
          .fillColor("#555555")
          .text(`Copy to: ${referringName} (referring clinician)`, { width: pageWidth });
        doc.moveDown(0.4);
      }

      // ── Sign-off ─────────────────────────────────────────────
      doc.moveDown(0.6);
      const sigY = doc.y;
      doc
        .moveTo(left, sigY)
        .lineTo(left + pageWidth, sigY)
        .lineWidth(0.5)
        .strokeColor("#dddddd")
        .stroke();
      doc.moveDown(0.6);
      doc
        .font("Helvetica")
        .fontSize(11)
        .fillColor("#111111")
        .text("Yours sincerely,", { width: pageWidth });
      doc.moveDown(2);
      doc.font("Helvetica-Bold").text(physioName, { width: pageWidth });
      doc
        .font("Helvetica")
        .fontSize(10)
        .fillColor("#666666")
        .text(`Physiotherapist · ${ctx.brand.brandName}`, { width: pageWidth });
      doc
        .moveDown(0.3)
        .fontSize(9)
        .fillColor("#999999")
        .text(`Issued ${readableDate(new Date())}`, { width: pageWidth });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function letterPlainText(ctx: LetterContext): string {
  const patientName = ctx.patient
    ? `${ctx.patient.firstName} ${ctx.patient.lastName}`.trim()
    : `Patient #${ctx.discharge.patientId}`;
  const physioName = ctx.physio
    ? `Dr. ${ctx.physio.firstName} ${ctx.physio.lastName}`.trim()
    : "Attending Physiotherapist";
  const lines: string[] = [];
  lines.push(`${ctx.brand.brandName} — Physiotherapy Discharge Letter`);
  lines.push("");
  lines.push(`Patient: ${patientName}${ctx.patient ? ` (MRN ${ctx.patient.mrn})` : ""}`);
  lines.push(`Episode: #${ctx.episode.id}${ctx.episode.episodeNumber ? ` · ${ctx.episode.episodeNumber}` : ""}`);
  if (ctx.episode.diagnosis) lines.push(`Diagnosis: ${ctx.episode.diagnosis}`);
  lines.push(`Care period: ${readableDate(ctx.episode.startDate)} – ${readableDate(ctx.discharge.dischargeDate)}`);
  lines.push(`Discharge reason: ${reasonLabel(ctx.discharge.dischargeReason)}`);
  if (ctx.discharge.outcomeSummary) {
    lines.push("");
    lines.push("Outcome summary:");
    lines.push(ctx.discharge.outcomeSummary);
  }
  if (ctx.discharge.recommendations) {
    lines.push("");
    lines.push("Recommendations:");
    lines.push(ctx.discharge.recommendations);
  }
  if (ctx.discharge.referralOnDischarge) {
    lines.push("");
    lines.push(`Onward referral: ${ctx.discharge.referralOnDischarge}`);
  }
  lines.push("");
  lines.push("Yours sincerely,");
  lines.push(physioName);
  lines.push(`${ctx.brand.brandName}`);
  return lines.join("\n");
}

router.get(
  "/physio/discharge/:id/letter",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const loaded = await loadLetterContext(orgId, id);
      if (!loaded.ok) { res.status(loaded.status).json({ code: loaded.code }); return; }
      const ep = await loadVisibleEpisode(req, loaded.ctx.discharge.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (!isAssessmentComplete(loaded.ctx.discharge)) {
        res.status(422).json({
          code: "ASSESSMENT_INCOMPLETE",
          message: "Set a discharge reason and outcome summary before generating the letter.",
        });
        return;
      }

      const html = renderLetterHtml(loaded.ctx);
      const text = letterPlainText(loaded.ctx);
      const patientName = loaded.ctx.patient
        ? `${loaded.ctx.patient.firstName} ${loaded.ctx.patient.lastName}`.trim()
        : `Patient #${loaded.ctx.discharge.patientId}`;
      res.json({
        html,
        text,
        subject: `${loaded.ctx.brand.brandName}: Physiotherapy discharge letter — ${patientName}`,
        recipients: {
          patient: loaded.ctx.patient
            ? {
                name: patientName,
                email: loaded.ctx.patient.email,
              }
            : null,
          referringDoctor: loaded.ctx.referringDoctor
            ? {
                name: `Dr. ${loaded.ctx.referringDoctor.firstName} ${loaded.ctx.referringDoctor.lastName}`.trim(),
                email: loaded.ctx.referringDoctor.email,
              }
            : null,
        },
      });
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge letter render failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_LETTER_FAILED" });
    }
  },
);

// Streamed PDF download. Same gating as the JSON letter endpoint
// (saved discharge + assessment complete OR an already-locked row),
// but returns the rendered PDF straight to the client so physios can
// share or archive a properly formatted file. The Print action and
// the dedicated "Download PDF" button on the discharge screen both
// hit this route.
router.get(
  "/physio/discharge/:id/letter.pdf",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ code: "INVALID_ID" });
        return;
      }
      const loaded = await loadLetterContext(orgId, id);
      if (!loaded.ok) { res.status(loaded.status).json({ code: loaded.code }); return; }
      const ep = await loadVisibleEpisode(req, loaded.ctx.discharge.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (!isAssessmentComplete(loaded.ctx.discharge)) {
        res.status(422).json({
          code: "ASSESSMENT_INCOMPLETE",
          message: "Set a discharge reason and outcome summary before downloading the letter.",
        });
        return;
      }
      const pdf = await renderLetterPdf(loaded.ctx);
      const filename = letterFilename(loaded.ctx);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Length", String(pdf.length));
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename}"`,
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.end(pdf);
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge letter pdf render failed");
      if (!res.headersSent) {
        res.status(500).json({ code: "PHYSIO_DISCHARGE_LETTER_PDF_FAILED" });
      } else {
        res.end();
      }
    }
  },
);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const emailLetterBody = z
  .object({
    toPatient: z.boolean().optional(),
    toReferringDoctor: z.boolean().optional(),
    additionalEmails: z.array(z.string()).max(5).optional(),
  })
  .strict();

router.post(
  "/physio/discharge/:id/email-letter",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = emailLetterBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      if (!isEmailConfigured()) {
        res.status(503).json({ code: "EMAIL_NOT_CONFIGURED" });
        return;
      }
      const loaded = await loadLetterContext(orgId, id);
      if (!loaded.ok) { res.status(loaded.status).json({ code: loaded.code }); return; }
      const ep = await loadVisibleEpisode(req, loaded.ctx.discharge.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (!isAssessmentComplete(loaded.ctx.discharge)) {
        res.status(422).json({
          code: "ASSESSMENT_INCOMPLETE",
          message: "Set a discharge reason and outcome summary before emailing the letter.",
        });
        return;
      }

      // Track recipients with their role so the audit trail can read
      // back "to patient, to Dr Patel, to extra@x.com". A single
      // address can serve more than one role (rare), but we dedupe the
      // actual send list below by lowercased email.
      const recipientRecords: {
        role: "patient" | "referring_doctor" | "additional";
        name: string | null;
        email: string;
      }[] = [];
      const missing: string[] = [];

      if (parsed.data.toPatient) {
        const email = loaded.ctx.patient?.email;
        if (email && EMAIL_RE.test(email)) {
          const name = loaded.ctx.patient
            ? `${loaded.ctx.patient.firstName} ${loaded.ctx.patient.lastName}`.trim()
            : null;
          recipientRecords.push({ role: "patient", name: name || null, email });
        } else missing.push("patient");
      }
      if (parsed.data.toReferringDoctor) {
        const email = loaded.ctx.referringDoctor?.email;
        if (email && EMAIL_RE.test(email)) {
          const name = loaded.ctx.referringDoctor
            ? `Dr. ${loaded.ctx.referringDoctor.firstName} ${loaded.ctx.referringDoctor.lastName}`.trim()
            : null;
          recipientRecords.push({ role: "referring_doctor", name: name || null, email });
        } else missing.push("referring_doctor");
      }
      for (const raw of parsed.data.additionalEmails ?? []) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        if (!EMAIL_RE.test(trimmed)) {
          res.status(400).json({ code: "INVALID_EMAIL", email: trimmed });
          return;
        }
        recipientRecords.push({ role: "additional", name: null, email: trimmed });
      }

      if (missing.length > 0 && recipientRecords.length === 0) {
        res.status(422).json({ code: "MISSING_RECIPIENT_EMAIL", missing });
        return;
      }
      if (recipientRecords.length === 0) {
        res.status(400).json({ code: "NO_RECIPIENTS" });
        return;
      }

      // Dedupe — physios sometimes tick "patient" and also paste the
      // patient's email into the extra field.
      const unique = Array.from(
        new Set(recipientRecords.map((r) => r.email.toLowerCase())),
      );

      // Send a short plain-text intro inline and ship the formal
      // letter as a PDF attachment. Inline HTML letters get stripped
      // by stricter mail clients and are awkward to archive — a PDF
      // is what GPs and patients actually want to file.
      const text = letterEmailBody(loaded.ctx);
      const pdfBuffer = await renderLetterPdf(loaded.ctx);
      const filename = letterFilename(loaded.ctx);
      const patientName = loaded.ctx.patient
        ? `${loaded.ctx.patient.firstName} ${loaded.ctx.patient.lastName}`.trim()
        : `Patient #${loaded.ctx.discharge.patientId}`;
      const subject = `${loaded.ctx.brand.brandName}: Physiotherapy discharge letter — ${patientName}`;

      // Record one audit row per send attempt (not per recipient), so
      // the discharge screen can show who was emailed and when. We log
      // failures too — a clinician needs to know an attempt was made.
      // The audit write must never mask the real send outcome, so it is
      // wrapped in its own try/catch.
      const recordSend = async (
        success: boolean,
        errorMessage: string | null,
      ) => {
        try {
          await db.insert(physioDischargeLetterSendsTable).values({
            orgId,
            branchId: ep.branchId ?? null,
            dischargeId: loaded.ctx.discharge.id,
            episodeId: loaded.ctx.discharge.episodeId,
            sentBy: req.user?.userId ?? null,
            sentByName: req.user?.username ?? null,
            recipients: recipientRecords as any,
            recipientEmails: unique,
            success,
            errorMessage,
            attachmentFilename: filename,
          } as any);
        } catch (logErr) {
          req.log?.error?.({ err: logErr }, "physio discharge send audit log failed");
        }
      };

      let sent: boolean;
      try {
        sent = await sendMail({
          to: unique,
          subject,
          text,
          attachments: [
            {
              filename,
              content: pdfBuffer,
              contentType: "application/pdf",
            },
          ],
        });
      } catch (sendErr: any) {
        await recordSend(false, String(sendErr?.message ?? sendErr ?? "send failed").slice(0, 1000));
        throw sendErr;
      }
      if (!sent) {
        res.status(503).json({ code: "EMAIL_NOT_CONFIGURED" });
        return;
      }
      await recordSend(true, null);
      res.json({ sent: true, recipients: unique, missing, attachment: filename });
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge email-letter failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_EMAIL_FAILED" });
    }
  },
);

// Audit trail of discharge-letter emails for a discharge. Anyone with
// view access to the discharge can read it (same RBAC + branch scope
// as the discharge GET) so clinicians can see who has already been
// emailed and avoid double-sending. Newest first.
router.get(
  "/physio/discharge/:id/letter-sends",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [existing] = await db
        .select({
          id: physioDischargeAssessmentsTable.id,
          episodeId: physioDischargeAssessmentsTable.episodeId,
        })
        .from(physioDischargeAssessmentsTable)
        .where(
          and(
            eq(physioDischargeAssessmentsTable.id, id),
            eq(physioDischargeAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      // Branch-scope guard via the parent episode.
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const sends = await db
        .select()
        .from(physioDischargeLetterSendsTable)
        .where(
          and(
            eq(physioDischargeLetterSendsTable.dischargeId, id),
            eq(physioDischargeLetterSendsTable.orgId, orgId),
          ),
        )
        .orderBy(desc(physioDischargeLetterSendsTable.sentAt));
      res.json({ sends });
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge letter-sends list failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_SENDS_FAILED" });
    }
  },
);

export default router;
