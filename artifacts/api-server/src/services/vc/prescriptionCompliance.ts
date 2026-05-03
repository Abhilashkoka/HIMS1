/**
 * VC prescription-compliance gate (Task #960).
 *
 * Two layers, fail-closed in this order:
 *
 *   1. **Local rules** (deterministic, run synchronously). These are
 *      legal/policy hard-blocks that must NEVER depend on AI:
 *        - Schedule X drugs are always blocked over telemedicine.
 *        - Schedule H / H1 are blocked on the patient's first
 *          consultation with the prescribing doctor (no prior
 *          completed VC appointment for that patient/doctor pair).
 *        - Schedule H / H1 are blocked on chat-only sessions
 *          (active_modality = 'chat') irrespective of consult count.
 *        - Teratogenic drugs require an explicit `teratogenicConfirmed`
 *          flag from the prescribing doctor.
 *
 *   2. **AI advisory** via `vcAiService.checkPrescriptionCompliance`.
 *      Returns warnings the doctor can override with a reason; never
 *      hard-blocks on its own — overrides are logged so the audit
 *      trail shows the override-with-reason explicitly.
 *
 * Every block (whether local or AI-driven) lands a row in
 * `vc_compliance_log` so the regulator-facing audit answer is
 * "every prescription that left this system survived this gate".
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { vcAiService } from "./ai-service";
import { logVcCompliance } from "./complianceLog";

export interface PrescriptionItemInput {
  drugName: string;
  dose?: string;
  frequency?: string;
  duration?: string;
  route?: string;
  scheduleClass?: string | null;
  isTeratogenic?: boolean;
}

export interface ComplianceContext {
  orgId: number;
  branchId: number | null;
  appointmentId: number;
  sessionId: number | null;
  patientId: number;
  doctorId: number;
  actorUserId: number | null;
  /** active_modality at time of prescription. */
  modality: "video" | "audio" | "chat";
  /** Doctor explicitly accepted teratogenic confirmation. */
  teratogenicConfirmed?: boolean;
  patientAge?: number | null;
  patientSex?: string | null;
}

export interface ComplianceBlock {
  code:
    | "SCHEDULE_X_BLOCKED"
    | "SCHEDULE_H_FIRST_CONSULT"
    | "SCHEDULE_H_CHAT_ONLY"
    | "TERATOGENIC_UNCONFIRMED";
  drugName: string;
  message: string;
}

export interface ComplianceResult {
  ok: boolean;
  blocks: ComplianceBlock[];
  /** Warnings from the AI checker; advisory only. */
  warnings: Array<{ drug: string; severity: string; message: string }>;
  aiAvailable: boolean;
}

function isScheduleX(item: PrescriptionItemInput): boolean {
  return (item.scheduleClass ?? "").trim().toUpperCase() === "X";
}
function isScheduleH(item: PrescriptionItemInput): boolean {
  const c = (item.scheduleClass ?? "").trim().toUpperCase();
  return c === "H" || c === "H1";
}

async function priorCompletedVcConsultsCount(
  patientId: number,
  doctorId: number,
  excludeAppointmentId: number,
): Promise<number> {
  const r = await db.execute<{ n: number }>(sql`
    SELECT COUNT(*)::int AS n
      FROM vc_appointments
     WHERE patient_id = ${patientId}
       AND doctor_id = ${doctorId}
       AND status = 'completed'
       AND id <> ${excludeAppointmentId};
  `);
  return Number(r.rows[0]?.n ?? 0);
}

/**
 * Run local rules + AI advisory. Returns ok=false when ANY local
 * rule blocks; AI warnings never set ok=false on their own.
 */
export async function evaluatePrescriptionCompliance(
  items: PrescriptionItemInput[],
  ctx: ComplianceContext,
): Promise<ComplianceResult> {
  const blocks: ComplianceBlock[] = [];

  const priorVisits = await priorCompletedVcConsultsCount(
    ctx.patientId,
    ctx.doctorId,
    ctx.appointmentId,
  );

  for (const item of items) {
    if (isScheduleX(item)) {
      blocks.push({
        code: "SCHEDULE_X_BLOCKED",
        drugName: item.drugName,
        message:
          "Schedule X drugs cannot be prescribed via telemedicine under MoHFW guidelines.",
      });
      continue;
    }
    if (isScheduleH(item)) {
      if (priorVisits === 0) {
        blocks.push({
          code: "SCHEDULE_H_FIRST_CONSULT",
          drugName: item.drugName,
          message:
            "Schedule H/H1 drugs cannot be prescribed on a first virtual consultation. Refer the patient for an in-person follow-up.",
        });
        continue;
      }
      if (ctx.modality === "chat") {
        blocks.push({
          code: "SCHEDULE_H_CHAT_ONLY",
          drugName: item.drugName,
          message:
            "Schedule H/H1 drugs require a video or audio consultation; chat-only sessions are not eligible.",
        });
        continue;
      }
    }
    if (item.isTeratogenic && !ctx.teratogenicConfirmed) {
      blocks.push({
        code: "TERATOGENIC_UNCONFIRMED",
        drugName: item.drugName,
        message:
          "This drug is teratogenic. Confirm pregnancy status / counselling before prescribing.",
      });
    }
  }

  // AI advisory — non-blocking. Failures here degrade gracefully:
  // we surface aiAvailable=false rather than failing the whole check.
  let warnings: ComplianceResult["warnings"] = [];
  let aiAvailable = false;
  try {
    const out = await vcAiService.checkPrescriptionCompliance(
      {
        prescriptions: items.map((i) => ({
          name: i.drugName,
          dose: i.dose,
          frequency: i.frequency,
          duration: i.duration,
          route: i.route,
        })),
        patientAge: ctx.patientAge ?? undefined,
        patientSex: ctx.patientSex ?? undefined,
      },
      {
        orgId: ctx.orgId,
        branchId: ctx.branchId,
        appointmentId: ctx.appointmentId,
        sessionId: ctx.sessionId,
        patientId: ctx.patientId,
        doctorId: ctx.doctorId,
        invokedBy: ctx.actorUserId ?? undefined,
      },
    );
    aiAvailable = out.success === true;
    if (out.success === true && out.data) {
      warnings = (out.data.issues ?? []).map((iss: any) => ({
        drug: iss.drug ?? "",
        severity: iss.severity ?? "info",
        message: iss.message ?? "",
      }));
    }
  } catch (e) {
    console.error("[vc/prescriptionCompliance] AI advisory failed:", e);
  }

  // Audit every block individually so the regulator can see exactly
  // which line item tripped which rule.
  for (const b of blocks) {
    await logVcCompliance({
      orgId: ctx.orgId,
      branchId: ctx.branchId,
      eventType: "vc_prescription_blocked",
      severity: "critical",
      appointmentId: ctx.appointmentId,
      sessionId: ctx.sessionId,
      patientId: ctx.patientId,
      doctorId: ctx.doctorId,
      actorUserId: ctx.actorUserId,
      actorRole: "doctor",
      subject: b.drugName,
      description: b.message,
      meta: { code: b.code, modality: ctx.modality },
    });
  }

  return { ok: blocks.length === 0, blocks, warnings, aiAvailable };
}
