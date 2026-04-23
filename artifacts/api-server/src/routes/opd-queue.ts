import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, and, sql, desc } from "drizzle-orm";
import { db, opdQueueTable, patientsTable, doctorsTable, activityLogTable, ipdAdmissionsTable, prescriptionsTable, labReportsTable, vitalsTable, casesTable } from "@workspace/db";
import {
  ListOpdQueueQueryParams,
  ListOpdQueueResponse,
  AddToOpdQueueBody,
  UpdateQueueEntryParams,
  UpdateQueueEntryBody,
  UpdateQueueEntryResponse,
  RemoveFromOpdQueueParams,
  GetQueueStatsResponse,
} from "@workspace/api-zod";
import { paramId } from "../lib/query";
import { branchScopeWhere, resolveRequestBranchScope } from "../lib/branch-scope";
import { pool } from "@workspace/db";

const router: IRouter = Router();

async function findVisitIdForQueue(queueId: number): Promise<number | null> {
  const r = await pool.query(
    `SELECT v.id
       FROM opd_queue q
       JOIN opd_visits v
         ON v.patient_id = q.patient_id
        AND v.doctor_id  = q.doctor_id
        AND v.branch_id  = q.branch_id
        AND v.created_at::date = q.created_at::date
        AND v.visit_status <> 'cancelled'
      WHERE q.id = $1
      ORDER BY v.id DESC
      LIMIT 1`,
    [queueId],
  );
  return r.rows[0]?.id ?? null;
}

function emptyAssessment() {
  return {
    id: null, visit_id: null, bp_systolic: null, bp_diastolic: null, pulse: null,
    temperature: null, spo2: null, respiratory_rate: null, height_cm: null,
    weight_kg: null, bmi: null, blood_sugar_mg: null, pain_score: null,
    chief_complaint: null, history_of_present_illness: null, allergies_noted: null,
    current_medications: null, triage_category: null, nurse_notes: null,
  };
}

function getUserBranchId(req: any, fallback?: number | null): number | null {
  const u = req.user;
  if (!u) return null;
  if (u.role === "org_admin" || u.role === "super_admin") {
    return fallback ?? u.branchId ?? null;
  }
  return u.branchId ?? fallback ?? null;
}

router.get("/opd/queue", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListOpdQueueQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  let conditions = [];
  if (params.data.status) conditions.push(eq(opdQueueTable.status, params.data.status));
  if (params.data.doctorId) conditions.push(eq(opdQueueTable.doctorId, params.data.doctorId));
  if (params.data.date) {
    const dateStart = new Date(params.data.date);
    dateStart.setHours(0, 0, 0, 0);
    const dateEnd = new Date(params.data.date);
    dateEnd.setHours(23, 59, 59, 999);
    conditions.push(sql`${opdQueueTable.checkInTime} >= ${dateStart}`);
    conditions.push(sql`${opdQueueTable.checkInTime} <= ${dateEnd}`);
  }

  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(opdQueueTable.branchId, scope);
  if (branchClause) conditions.push(branchClause);

  const query = db
    .select({
      id: opdQueueTable.id,
      patientId: opdQueueTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      patientMrn: patientsTable.mrn,
      patientGender: patientsTable.gender,
      patientPhone: patientsTable.phone,
      patientDateOfBirth: patientsTable.dateOfBirth,
      patientBloodGroup: patientsTable.bloodGroup,
      caseId: opdQueueTable.caseId,
      caseNumber: casesTable.caseNumber,
      doctorId: opdQueueTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      tokenNumber: opdQueueTable.tokenNumber,
      status: opdQueueTable.status,
      priority: opdQueueTable.priority,
      chiefComplaint: opdQueueTable.chiefComplaint,
      symptomsType: opdQueueTable.symptomsType,
      symptomsTitle: opdQueueTable.symptomsTitle,
      symptomsDescription: opdQueueTable.symptomsDescription,
      consultationNotes: opdQueueTable.consultationNotes,
      knownAllergies: opdQueueTable.knownAllergies,
      checkInTime: opdQueueTable.checkInTime,
      consultationStartTime: opdQueueTable.consultationStartTime,
      consultationEndTime: opdQueueTable.consultationEndTime,
      createdAt: opdQueueTable.createdAt,
    })
    .from(opdQueueTable)
    .leftJoin(patientsTable, eq(opdQueueTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(opdQueueTable.doctorId, doctorsTable.id))
    .leftJoin(casesTable, eq(opdQueueTable.caseId, casesTable.id))
    .orderBy(opdQueueTable.tokenNumber);

  const entries = conditions.length > 0
    ? await query.where(and(...conditions))
    : await query;

  res.json(ListOpdQueueResponse.parse(entries));
});

router.post("/opd/queue", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = AddToOpdQueueBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const bodyBranchId = (req.body && (req.body.branch_id ?? req.body.branchId)) ?? null;
  const branchId = getUserBranchId(req, bodyBranchId);
  if (branchId == null) {
    res.status(400).json({ error: "branch_id is required" });
    return;
  }
  if (!assertBranchAllowed(req, res, branchId)) return;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  const [maxToken] = await db
    .select({ max: sql<number>`COALESCE(MAX(${opdQueueTable.tokenNumber}), 0)` })
    .from(opdQueueTable)
    .where(and(
      sql`${opdQueueTable.checkInTime} >= ${today}`,
      sql`${opdQueueTable.checkInTime} <= ${todayEnd}`,
      eq(opdQueueTable.branchId, branchId),
    ));

  const tokenNumber = (maxToken?.max ?? 0) + 1;

  const seqResult = await db.execute(sql`SELECT nextval('case_number_seq') as seq`);
  const nextCaseNum = `CASE-${String(Number(seqResult.rows[0].seq)).padStart(5, "0")}`;
  const [newCase] = await db.insert(casesTable).values({
    caseNumber: nextCaseNum,
    patientId: parsed.data.patientId,
    type: "opd",
  }).returning();

  const [entry] = await db.insert(opdQueueTable).values({
    branchId,
    patientId: parsed.data.patientId,
    doctorId: parsed.data.doctorId,
    caseId: newCase.id,
    tokenNumber,
    priority: parsed.data.priority || "normal",
    chiefComplaint: parsed.data.chiefComplaint,
  }).returning();

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, parsed.data.patientId));
  await db.insert(activityLogTable).values({
    type: "queue_add",
    description: `Patient ${patient?.firstName} ${patient?.lastName} added to OPD queue (Token #${tokenNumber})`,
    patientName: patient ? `${patient.firstName} ${patient.lastName}` : null,
  });

  res.status(201).json(entry);
});

async function loadQueueEntryForBranchCheck(id: number) {
  const [row] = await db
    .select({ id: opdQueueTable.id, branchId: opdQueueTable.branchId })
    .from(opdQueueTable)
    .where(eq(opdQueueTable.id, id));
  return row;
}

router.patch("/opd/queue/:id", requireAuth, requireRbac("opd",null,null,"edit"), async (req, res): Promise<void> => {
  const params = UpdateQueueEntryParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateQueueEntryBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const existing = await loadQueueEntryForBranchCheck(params.data.id);
  if (!existing) { res.status(404).json({ error: "Queue entry not found" }); return; }
  if (!assertBranchAllowed(req, res, existing.branchId)) return;

  const updates: Record<string, unknown> = {};
  if (parsed.data.status) {
    updates.status = parsed.data.status;
    if (parsed.data.status === "in_consultation") {
      updates.consultationStartTime = new Date();
    } else if (parsed.data.status === "completed") {
      updates.consultationEndTime = new Date();
    }
  }
  if (parsed.data.symptomsType !== undefined) updates.symptomsType = parsed.data.symptomsType;
  if (parsed.data.symptomsTitle !== undefined) updates.symptomsTitle = parsed.data.symptomsTitle;
  if (parsed.data.symptomsDescription !== undefined) updates.symptomsDescription = parsed.data.symptomsDescription;
  if (parsed.data.consultationNotes !== undefined) updates.consultationNotes = parsed.data.consultationNotes;
  if (parsed.data.knownAllergies !== undefined) updates.knownAllergies = parsed.data.knownAllergies;

  const [entry] = await db.update(opdQueueTable).set(updates).where(eq(opdQueueTable.id, params.data.id)).returning();
  if (!entry) {
    res.status(404).json({ error: "Queue entry not found" });
    return;
  }

  res.json(UpdateQueueEntryResponse.parse(entry));
});

router.delete("/opd/queue/:id", requireAuth, requireRbac("opd",null,null,"void"), async (req, res): Promise<void> => {
  const params = RemoveFromOpdQueueParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const existing = await loadQueueEntryForBranchCheck(params.data.id);
  if (!existing) { res.status(404).json({ error: "Queue entry not found" }); return; }
  if (!assertBranchAllowed(req, res, existing.branchId)) return;

  const [entry] = await db.delete(opdQueueTable).where(eq(opdQueueTable.id, params.data.id)).returning();
  if (!entry) {
    res.status(404).json({ error: "Queue entry not found" });
    return;
  }

  res.sendStatus(204);
});

router.get("/opd/queue/stats", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(opdQueueTable.branchId, scope);

  const todayCondition = and(
    sql`${opdQueueTable.checkInTime} >= ${today}`,
    sql`${opdQueueTable.checkInTime} <= ${todayEnd}`,
    ...(branchClause ? [branchClause] : []),
  );

  const [stats] = await db
    .select({
      totalWaiting: sql<number>`COUNT(*) FILTER (WHERE ${opdQueueTable.status} = 'waiting')`,
      totalInConsultation: sql<number>`COUNT(*) FILTER (WHERE ${opdQueueTable.status} = 'in_consultation')`,
      totalCompleted: sql<number>`COUNT(*) FILTER (WHERE ${opdQueueTable.status} = 'completed')`,
      totalToday: sql<number>`COUNT(*)`,
      averageWaitTime: sql<number>`COALESCE(AVG(EXTRACT(EPOCH FROM (COALESCE(${opdQueueTable.consultationStartTime}, NOW()) - ${opdQueueTable.checkInTime})) / 60) FILTER (WHERE ${opdQueueTable.status} != 'cancelled'), 0)`,
    })
    .from(opdQueueTable)
    .where(todayCondition!);

  res.json(GetQueueStatsResponse.parse({
    totalWaiting: Number(stats?.totalWaiting ?? 0),
    totalInConsultation: Number(stats?.totalInConsultation ?? 0),
    totalCompleted: Number(stats?.totalCompleted ?? 0),
    totalToday: Number(stats?.totalToday ?? 0),
    averageWaitTime: Math.round(Number(stats?.averageWaitTime ?? 0)),
  }));
});

router.post("/opd/queue/:id/transfer-to-ipd", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const queueId = (paramId(req.params.id) ?? NaN);
  if (isNaN(queueId)) {
    res.status(400).json({ error: "Invalid queue ID" });
    return;
  }

  const [queueEntry] = await db
    .select({
      id: opdQueueTable.id,
      branchId: opdQueueTable.branchId,
      patientId: opdQueueTable.patientId,
      doctorId: opdQueueTable.doctorId,
      chiefComplaint: opdQueueTable.chiefComplaint,
      consultationNotes: opdQueueTable.consultationNotes,
      status: opdQueueTable.status,
    })
    .from(opdQueueTable)
    .where(eq(opdQueueTable.id, queueId));

  if (!queueEntry) {
    res.status(404).json({ error: "Queue entry not found" });
    return;
  }

  if (!assertBranchAllowed(req, res, queueEntry.branchId)) return;

  const { diagnosis, notes } = req.body || {};

  const [admission] = await db.insert(ipdAdmissionsTable).values({
    patientId: queueEntry.patientId,
    doctorId: queueEntry.doctorId,
    diagnosis: diagnosis || queueEntry.chiefComplaint || null,
    notes: notes || queueEntry.consultationNotes || null,
  }).returning();

  await db.update(opdQueueTable).set({
    status: "completed",
    consultationEndTime: new Date(),
  }).where(eq(opdQueueTable.id, queueId));

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, queueEntry.patientId));
  const patientName = patient ? `${patient.firstName} ${patient.lastName}` : "Unknown";

  await db.insert(activityLogTable).values({
    type: "transfer",
    description: `Patient ${patientName} transferred from OPD to IPD (Admission #${admission.id})`,
    patientName,
  });

  res.status(201).json({
    message: "Patient transferred to IPD successfully",
    admissionId: admission.id,
    patientName,
  });
});

function computeTriageSuggestion(input: any, complaintFromQueue: string | null): {
  suggested: "routine" | "urgent" | "emergent" | "critical";
  score: number;
  rationale: string;
  signals: string[];
} {
  const signals: string[] = [];
  let level: 0 | 1 | 2 | 3 = 0;
  const bump = (n: 1 | 2 | 3, signal: string) => {
    signals.push(signal);
    if (n > level) level = n;
  };

  const num = (v: any): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = typeof v === "number" ? v : parseFloat(String(v));
    return Number.isFinite(n) ? n : null;
  };
  const sbp = num(input.bp_systolic);
  const dbp = num(input.bp_diastolic);
  const hr = num(input.pulse);
  const rr = num(input.respiratory_rate);
  const spo2 = num(input.spo2);
  const temp = num(input.temperature);
  const glu = num(input.blood_sugar_mg);
  const pain = num(input.pain_score);
  const text = `${input.chief_complaint || complaintFromQueue || ""} ${input.nurse_notes || ""}`.toLowerCase();

  if (spo2 !== null && spo2 < 90) bump(3, `SpO2 critically low (${spo2}%)`);
  else if (spo2 !== null && spo2 < 94) bump(2, `SpO2 low (${spo2}%)`);
  if (sbp !== null && (sbp < 90 || sbp > 220)) bump(3, `SBP unstable (${sbp})`);
  else if (sbp !== null && (sbp < 100 || sbp >= 180)) bump(2, `SBP abnormal (${sbp})`);
  else if (sbp !== null && sbp >= 160) bump(1, `SBP elevated (${sbp})`);
  if (dbp !== null && dbp >= 120) bump(2, `DBP very high (${dbp})`);
  if (hr !== null && (hr > 140 || hr < 40)) bump(3, `HR critical (${hr} bpm)`);
  else if (hr !== null && (hr > 120 || hr < 50)) bump(2, `HR abnormal (${hr} bpm)`);
  else if (hr !== null && hr >= 100) bump(1, `Tachycardia (${hr} bpm)`);
  if (rr !== null && (rr > 30 || rr < 8)) bump(3, `Respiratory rate critical (${rr}/min)`);
  else if (rr !== null && (rr > 24 || rr < 10)) bump(2, `Respiratory rate abnormal (${rr}/min)`);
  if (temp !== null && temp >= 40) bump(3, `Hyperpyrexia (${temp}°C)`);
  else if (temp !== null && temp >= 38.5) bump(1, `Fever (${temp}°C)`);
  else if (temp !== null && temp < 35) bump(2, `Hypothermia (${temp}°C)`);
  if (glu !== null && (glu < 60 || glu > 400)) bump(3, `Blood sugar critical (${glu} mg/dL)`);
  else if (glu !== null && (glu < 70 || glu > 250)) bump(2, `Blood sugar abnormal (${glu} mg/dL)`);
  if (pain !== null && pain >= 9) bump(2, `Severe pain (${pain}/10)`);
  else if (pain !== null && pain >= 7) bump(1, `Significant pain (${pain}/10)`);

  const matchAny = (keywords: string[]) => keywords.some((k) => text.includes(k));
  if (text && matchAny(["unconscious", "unresponsive", "no pulse", "cardiac arrest", "anaphylaxis", "stroke", "seizure", "severe bleeding", "stab wound", "gunshot"]))
    bump(3, "Red-flag symptom in complaint");
  else if (text && matchAny(["chest pain", "shortness of breath", "difficulty breathing", "head injury", "severe abdominal pain", "vomiting blood", "confusion", "fainting", "syncope"]))
    bump(2, "High-risk symptom in complaint");
  else if (text && matchAny(["fever", "vomiting", "diarrhea", "abdominal pain", "headache", "back pain", "injury", "fracture"]))
    bump(1, "Concerning symptom in complaint");

  const map = ["routine", "urgent", "emergent", "critical"] as const;
  const suggested = map[level];
  const rationale = signals.length === 0
    ? "Vitals within normal limits and no high-risk symptoms reported."
    : `Suggested ${suggested.toUpperCase()} based on ${signals.length} signal${signals.length === 1 ? "" : "s"}: ${signals.slice(0, 4).join("; ")}${signals.length > 4 ? "; …" : ""}.`;
  return { suggested, score: level, rationale, signals };
}

const AI_SERVICE_URL_TRIAGE = process.env.AI_SERVICE_URL || "http://localhost:8090";

router.post("/opd/queue/:id/triage-ai-opinion", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const queueId = (paramId(req.params.id) ?? NaN);
    if (isNaN(queueId)) { res.status(400).json({ error: "Invalid queue ID" }); return; }
    const [entry] = await db.select({ branchId: opdQueueTable.branchId, chiefComplaint: opdQueueTable.chiefComplaint })
      .from(opdQueueTable).where(eq(opdQueueTable.id, queueId));
    if (!entry) { res.status(404).json({ error: "Queue entry not found" }); return; }
    if (!assertBranchAllowed(req, res, entry.branchId)) return;
    const body = { ...(req.body || {}), chief_complaint: req.body?.chief_complaint ?? entry.chiefComplaint };
    const aiResp = await fetch(`${AI_SERVICE_URL_TRIAGE}/ai/triage/second-opinion`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!aiResp.ok) {
      const txt = await aiResp.text().catch(() => "");
      res.status(502).json({ error: `AI service error (${aiResp.status})`, detail: txt.slice(0, 500) });
      return;
    }
    const data = await aiResp.json();
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Internal error" });
  }
});

router.post("/opd/queue/:id/triage-suggestion", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const queueId = (paramId(req.params.id) ?? NaN);
    if (isNaN(queueId)) { res.status(400).json({ error: "Invalid queue ID" }); return; }
    const [entry] = await db.select({ branchId: opdQueueTable.branchId, chiefComplaint: opdQueueTable.chiefComplaint })
      .from(opdQueueTable).where(eq(opdQueueTable.id, queueId));
    if (!entry) { res.status(404).json({ error: "Queue entry not found" }); return; }
    if (!assertBranchAllowed(req, res, entry.branchId)) return;
    const result = computeTriageSuggestion(req.body || {}, entry.chiefComplaint);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Internal error" });
  }
});

router.get("/opd/queue/:id/nurse-assessment", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const queueId = (paramId(req.params.id) ?? NaN);
    if (isNaN(queueId)) { res.status(400).json({ error: "Invalid queue ID" }); return; }
    const [entry] = await db.select({ branchId: opdQueueTable.branchId }).from(opdQueueTable).where(eq(opdQueueTable.id, queueId));
    if (!entry) { res.status(404).json({ error: "Queue entry not found" }); return; }
    if (!assertBranchAllowed(req, res, entry.branchId)) return;
    const visitId = await findVisitIdForQueue(queueId);
    if (!visitId) { res.json({ ...emptyAssessment() }); return; }
    const r = await pool.query("SELECT * FROM opd_nurse_assessments WHERE visit_id = $1", [visitId]);
    if (!r.rows[0]) { res.json({ ...emptyAssessment(), visit_id: visitId }); return; }
    res.json(r.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Internal error" });
  }
});

router.post("/opd/queue/:id/nurse-assessment", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const queueId = (paramId(req.params.id) ?? NaN);
    if (isNaN(queueId)) { res.status(400).json({ error: "Invalid queue ID" }); return; }
    const userId = (req as any).user?.id;
    const [entry] = await db.select({ branchId: opdQueueTable.branchId }).from(opdQueueTable).where(eq(opdQueueTable.id, queueId));
    if (!entry) { res.status(404).json({ error: "Queue entry not found" }); return; }
    if (!assertBranchAllowed(req, res, entry.branchId)) return;

    const visitId = await findVisitIdForQueue(queueId);
    if (!visitId) { res.status(404).json({ error: "No active visit found for this queue entry" }); return; }

    const visit = await pool.query(`SELECT id, visit_status FROM opd_visits WHERE id = $1`, [visitId]);
    if (!["registered_paid", "nurse_assessed"].includes(visit.rows[0].visit_status)) {
      res.status(400).json({ error: `Cannot record assessment for visit with status: ${visit.rows[0].visit_status}` });
      return;
    }

    const {
      bp_systolic, bp_diastolic, pulse, temperature, spo2, respiratory_rate,
      height_cm, weight_kg, blood_sugar_mg, pain_score,
      chief_complaint, history_of_present_illness, allergies_noted,
      current_medications, triage_category, nurse_notes,
    } = req.body || {};

    const heightVal = height_cm ? parseFloat(height_cm) : null;
    const weightVal = weight_kg ? parseFloat(weight_kg) : null;
    const bmi = (heightVal && weightVal && heightVal > 0)
      ? parseFloat((weightVal / ((heightVal / 100) ** 2)).toFixed(1)) : null;

    const existing = await pool.query("SELECT id FROM opd_nurse_assessments WHERE visit_id = $1", [visitId]);
    let result;
    const num = (v: any): number | null => {
      if (v === null || v === undefined || v === "") return null;
      const n = typeof v === "number" ? v : parseFloat(String(v));
      return Number.isFinite(n) ? n : null;
    };
    const intNum = (v: any): number | null => {
      const n = num(v);
      return n === null ? null : Math.trunc(n);
    };
    const str = (v: any): string | null => (v === null || v === undefined || v === "" ? null : String(v));
    const params = [
      visitId, intNum(bp_systolic), intNum(bp_diastolic), intNum(pulse), num(temperature), intNum(spo2), intNum(respiratory_rate),
      heightVal, weightVal, bmi, num(blood_sugar_mg), intNum(pain_score),
      str(chief_complaint), str(history_of_present_illness), str(allergies_noted),
      str(current_medications), triage_category || "routine", str(nurse_notes), userId,
    ];
    if (existing.rows[0]) {
      result = await pool.query(
        `UPDATE opd_nurse_assessments SET
          bp_systolic=$2, bp_diastolic=$3, pulse=$4, temperature=$5, spo2=$6, respiratory_rate=$7,
          height_cm=$8, weight_kg=$9, bmi=$10, blood_sugar_mg=$11, pain_score=$12,
          chief_complaint=$13, history_of_present_illness=$14, allergies_noted=$15,
          current_medications=$16, triage_category=$17, nurse_notes=$18, assessed_by=$19, updated_at=NOW()
         WHERE visit_id = $1 RETURNING *`,
        params,
      );
    } else {
      result = await pool.query(
        `INSERT INTO opd_nurse_assessments
         (visit_id, bp_systolic, bp_diastolic, pulse, temperature, spo2, respiratory_rate,
          height_cm, weight_kg, bmi, blood_sugar_mg, pain_score,
          chief_complaint, history_of_present_illness, allergies_noted,
          current_medications, triage_category, nurse_notes, assessed_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         RETURNING *`,
        params,
      );
    }

    if (visit.rows[0].visit_status === "registered_paid") {
      await pool.query(
        "UPDATE opd_visits SET visit_status = 'nurse_assessed', vitals_recorded_at = NOW(), updated_at = NOW() WHERE id = $1",
        [visitId],
      );
    }

    res.status(200).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Internal error" });
  }
});

export default router;
