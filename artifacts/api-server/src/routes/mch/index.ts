import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import settingsRouter from "./settings";
import { ensureMchTables } from "../../services/mch/bootstrap";

/**
 * Mother & Child Care (MCH) — top-level Express router.
 *
 * Mounted from `routes/index.ts` AFTER `mchFeatureGuard`. The settings
 * sub-router is mounted OUTSIDE the guard so Org Admins can reach it
 * to toggle the module back on while disabled.
 *
 * Authorization:
 *  - Every endpoint enforces `requireRbac("mch", <screen>, null, <action>)`.
 *    The seeded role split (services/rbac/seed-data.ts) gives pediatricians
 *    / neonatologists access only to newborn / nicu / pediatrics / vaccination
 *    screens, while fertility & gynec/obstetrician roles get the full journey.
 *  - Every ID-based read/write is constrained by the caller's `org_id`
 *    (with cross-table joins where the row's org_id is not direct), to
 *    prevent IDOR / cross-tenant data access.
 */

const router = Router();

router.get("/mch/healthz", requireAuth, async (_req, res) => {
  await ensureMchTables();
  res.json({ mch: "ok" });
});

interface RowsResult<T> {
  rows: T[];
}
function asRows<T>(r: unknown): T[] {
  return (r as RowsResult<T>).rows ?? [];
}
function getOrgId(req: any): number {
  return req.user?.orgId ?? 1;
}

/**
 * Returns true if the given pregnancy belongs to the caller's org. Sends 404
 * and returns false otherwise (404 not 403, to avoid leaking existence).
 */
async function pregnancyInOrg(orgId: number, pregId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT 1 FROM mch_pregnancies WHERE id=${pregId} AND org_id=${orgId} LIMIT 1`);
  return asRows(r).length > 0;
}
async function newbornInOrg(orgId: number, newbornId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT 1 FROM mch_newborns WHERE id=${newbornId} AND org_id=${orgId} LIMIT 1`);
  return asRows(r).length > 0;
}
async function nicuAdmissionInOrg(orgId: number, admId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT 1 FROM mch_nicu_admissions WHERE id=${admId} AND org_id=${orgId} LIMIT 1`);
  return asRows(r).length > 0;
}

/* ---------------- Couples (fertility intake) ---------------- */
router.get("/mch/couples", requireRbac("mch", "couples", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const r = await db.execute(sql`
    SELECT * FROM mch_couples WHERE org_id = ${orgId}
    ORDER BY created_at DESC LIMIT 200
  `);
  res.json(asRows(r));
});

const CoupleCreate = z.object({
  femaleName: z.string().min(1),
  femaleAge: z.number().int().nullable().optional(),
  femaleAmh: z.number().nullable().optional(),
  maleName: z.string().nullable().optional(),
  maleAge: z.number().int().nullable().optional(),
  marriedYears: z.number().int().nullable().optional(),
  infertilityYears: z.number().int().nullable().optional(),
  infertilityType: z.enum(["primary", "secondary"]).nullable().optional(),
  primaryDiagnosis: z.string().nullable().optional(),
  treatmentPlan: z.string().nullable().optional(),
  assignedDoctorId: z.number().int().nullable().optional(),
});
router.post("/mch/couples", requireRbac("mch", "couples", null, "create"), async (req, res) => {
  await ensureMchTables();
  const parsed = CoupleCreate.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() });
    return;
  }
  const d = parsed.data;
  const orgId = getOrgId(req);
  const branchId = req.user?.branchId ?? null;
  const number = `CPL-${Date.now().toString(36).toUpperCase()}`;
  const r = await db.execute(sql`
    INSERT INTO mch_couples (
      org_id, branch_id, couple_number, female_name, female_age, female_amh,
      male_name, male_age, married_years, infertility_years, infertility_type,
      primary_diagnosis, treatment_plan, assigned_doctor_id, created_by
    ) VALUES (
      ${orgId}, ${branchId}, ${number}, ${d.femaleName}, ${d.femaleAge ?? null}, ${d.femaleAmh ?? null},
      ${d.maleName ?? null}, ${d.maleAge ?? null}, ${d.marriedYears ?? null},
      ${d.infertilityYears ?? null}, ${d.infertilityType ?? null},
      ${d.primaryDiagnosis ?? null}, ${d.treatmentPlan ?? null},
      ${d.assignedDoctorId ?? null}, ${req.user?.userId ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- Fertility cycles ---------------- */
router.get("/mch/fertility-cycles", requireRbac("mch", "cycles", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const coupleId = req.query.coupleId ? Number(req.query.coupleId) : null;
  const r = coupleId
    ? await db.execute(sql`SELECT * FROM mch_fertility_cycles WHERE org_id=${orgId} AND couple_id=${coupleId} ORDER BY id DESC`)
    : await db.execute(sql`SELECT * FROM mch_fertility_cycles WHERE org_id=${orgId} ORDER BY id DESC LIMIT 200`);
  res.json(asRows(r));
});

const CycleCreate = z.object({
  coupleId: z.number().int(),
  cycleType: z.enum(["IUI", "IVF", "ICSI", "FET"]),
  protocol: z.string().nullable().optional(),
  cycleAttempt: z.number().int().min(1).default(1),
  startDate: z.string().nullable().optional(),
  doctorId: z.number().int().nullable().optional(),
  notes: z.string().nullable().optional(),
});
router.post("/mch/fertility-cycles", requireRbac("mch", "cycles", null, "create"), async (req, res) => {
  await ensureMchTables();
  const parsed = CycleCreate.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() });
    return;
  }
  const d = parsed.data;
  const orgId = getOrgId(req);
  const branchId = req.user?.branchId ?? null;
  // IDOR guard: couple must be in caller's org.
  const owns = await db.execute(sql`SELECT 1 FROM mch_couples WHERE id=${d.coupleId} AND org_id=${orgId} LIMIT 1`);
  if (asRows(owns).length === 0) { res.status(404).json({ error: "Couple not found" }); return; }
  const cycleNumber = `CYC-${Date.now().toString(36).toUpperCase()}`;
  const r = await db.execute(sql`
    INSERT INTO mch_fertility_cycles (
      org_id, branch_id, couple_id, cycle_number, cycle_type, protocol,
      cycle_attempt, start_date, doctor_id, notes
    ) VALUES (
      ${orgId}, ${branchId}, ${d.coupleId}, ${cycleNumber}, ${d.cycleType},
      ${d.protocol ?? null}, ${d.cycleAttempt}, ${d.startDate ?? null},
      ${d.doctorId ?? null}, ${d.notes ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- Pregnancies ---------------- */
router.get("/mch/pregnancies", requireRbac("mch", "pregnancies", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const status = (req.query.status as string) || null;
  const r = status
    ? await db.execute(sql`SELECT * FROM mch_pregnancies WHERE org_id=${orgId} AND status=${status} ORDER BY id DESC LIMIT 200`)
    : await db.execute(sql`SELECT * FROM mch_pregnancies WHERE org_id=${orgId} ORDER BY id DESC LIMIT 200`);
  res.json(asRows(r));
});

const PregCreate = z.object({
  motherName: z.string().min(1),
  patientId: z.number().int().nullable().optional(),
  coupleId: z.number().int().nullable().optional(),
  cycleId: z.number().int().nullable().optional(),
  conceptionMethod: z.enum(["spontaneous", "iui", "ivf", "icsi", "fet"]).default("spontaneous"),
  lmp: z.string().nullable().optional(),
  edd: z.string().nullable().optional(),
  gravida: z.number().int().nullable().optional(),
  para: z.number().int().nullable().optional(),
  bloodGroup: z.string().nullable().optional(),
  rhFactor: z.string().nullable().optional(),
  multipleGestation: z.boolean().default(false),
  fetusCount: z.number().int().min(1).default(1),
  riskCategory: z.enum(["low", "medium", "high"]).default("low"),
  assignedObstetricianId: z.number().int().nullable().optional(),
});
router.post("/mch/pregnancies", requireRbac("mch", "pregnancies", null, "create"), async (req, res) => {
  await ensureMchTables();
  const parsed = PregCreate.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() });
    return;
  }
  const d = parsed.data;
  const orgId = getOrgId(req);
  const branchId = req.user?.branchId ?? null;
  const number = `PRG-${Date.now().toString(36).toUpperCase()}`;
  const r = await db.execute(sql`
    INSERT INTO mch_pregnancies (
      org_id, branch_id, pregnancy_number, mother_name, patient_id, couple_id, cycle_id,
      conception_method, lmp, edd, gravida, para, blood_group, rh_factor,
      multiple_gestation, fetus_count, risk_category, assigned_obstetrician_id, created_by
    ) VALUES (
      ${orgId}, ${branchId}, ${number}, ${d.motherName}, ${d.patientId ?? null},
      ${d.coupleId ?? null}, ${d.cycleId ?? null}, ${d.conceptionMethod},
      ${d.lmp ?? null}, ${d.edd ?? null}, ${d.gravida ?? null}, ${d.para ?? null},
      ${d.bloodGroup ?? null}, ${d.rhFactor ?? null}, ${d.multipleGestation},
      ${d.fetusCount}, ${d.riskCategory}, ${d.assignedObstetricianId ?? null},
      ${req.user?.userId ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

router.get("/mch/pregnancies/:id", requireRbac("mch", "pregnancies", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const id = Number(req.params.id);
  const r = await db.execute(sql`SELECT * FROM mch_pregnancies WHERE org_id=${orgId} AND id=${id} LIMIT 1`);
  const row = asRows<Record<string, unknown>>(r)[0];
  if (!row) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const visits = await db.execute(sql`SELECT * FROM mch_anc_visits WHERE pregnancy_id=${id} ORDER BY visit_number ASC`);
  res.json({ ...row, ancVisits: asRows(visits) });
});

/* ---------------- ANC visits ---------------- */
router.get("/mch/pregnancies/:id/anc-visits", requireRbac("mch", "anc", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const id = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, id))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_anc_visits WHERE pregnancy_id=${id} ORDER BY visit_number ASC`);
  res.json(asRows(r));
});

const AncCreate = z.object({
  visitNumber: z.number().int().min(1),
  visitDate: z.string(),
  gestationalAgeWeeks: z.number().int().nullable().optional(),
  weightKg: z.number().nullable().optional(),
  bpSystolic: z.number().int().nullable().optional(),
  bpDiastolic: z.number().int().nullable().optional(),
  fundalHeightCm: z.number().nullable().optional(),
  fetalHeartRate: z.number().int().nullable().optional(),
  presentation: z.string().nullable().optional(),
  complaints: z.string().nullable().optional(),
  examinationFindings: z.string().nullable().optional(),
  nextVisitDate: z.string().nullable().optional(),
  doctorId: z.number().int().nullable().optional(),
  notes: z.string().nullable().optional(),
});
router.post("/mch/pregnancies/:id/anc-visits", requireRbac("mch", "anc", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const parsed = AncCreate.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    INSERT INTO mch_anc_visits (
      pregnancy_id, visit_number, visit_date, gestational_age_weeks, weight_kg,
      bp_systolic, bp_diastolic, fundal_height_cm, fetal_heart_rate, presentation,
      complaints, examination_findings, next_visit_date, doctor_id, notes
    ) VALUES (
      ${pregId}, ${d.visitNumber}, ${d.visitDate}, ${d.gestationalAgeWeeks ?? null},
      ${d.weightKg ?? null}, ${d.bpSystolic ?? null}, ${d.bpDiastolic ?? null},
      ${d.fundalHeightCm ?? null}, ${d.fetalHeartRate ?? null}, ${d.presentation ?? null},
      ${d.complaints ?? null}, ${d.examinationFindings ?? null},
      ${d.nextVisitDate ?? null}, ${d.doctorId ?? null}, ${d.notes ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- Labor / partograph ---------------- */
router.get("/mch/labor-records", requireRbac("mch", "labor", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const r = await db.execute(sql`
    SELECT lr.*, p.mother_name, p.pregnancy_number
    FROM mch_labor_records lr
    INNER JOIN mch_pregnancies p ON p.id = lr.pregnancy_id
    WHERE p.org_id = ${orgId}
    ORDER BY lr.admission_date DESC LIMIT 100
  `);
  res.json(asRows(r));
});

const LaborCreate = z.object({
  pregnancyId: z.number().int(),
  admissionDate: z.string(),
  laborOnset: z.string().nullable().optional(),
  stage: z.enum(["first", "second", "third", "fourth"]).default("first"),
  cervixDilationCm: z.number().nullable().optional(),
  obstetricianId: z.number().int().nullable().optional(),
  notes: z.string().nullable().optional(),
});
router.post("/mch/labor-records", requireRbac("mch", "labor", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const parsed = LaborCreate.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  if (!(await pregnancyInOrg(orgId, d.pregnancyId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const r = await db.execute(sql`
    INSERT INTO mch_labor_records (
      pregnancy_id, admission_date, labor_onset, stage, cervix_dilation_cm,
      obstetrician_id, notes
    ) VALUES (
      ${d.pregnancyId}, ${d.admissionDate}, ${d.laborOnset ?? null}, ${d.stage},
      ${d.cervixDilationCm ?? null}, ${d.obstetricianId ?? null}, ${d.notes ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- Newborns ---------------- */
router.get("/mch/newborns", requireRbac("mch", "newborns", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const r = await db.execute(sql`
    SELECT * FROM mch_newborns WHERE org_id=${orgId}
    ORDER BY birth_datetime DESC LIMIT 200
  `);
  res.json(asRows(r));
});

const NewbornCreate = z.object({
  pregnancyId: z.number().int().nullable().optional(),
  laborId: z.number().int().nullable().optional(),
  motherName: z.string().nullable().optional(),
  patientId: z.number().int().nullable().optional(),
  birthDatetime: z.string(),
  sex: z.enum(["male", "female", "ambiguous"]).nullable().optional(),
  birthWeightG: z.number().int().nullable().optional(),
  lengthCm: z.number().nullable().optional(),
  headCircumferenceCm: z.number().nullable().optional(),
  apgar1min: z.number().int().min(0).max(10).nullable().optional(),
  apgar5min: z.number().int().min(0).max(10).nullable().optional(),
  gestationalAgeWeeks: z.number().int().nullable().optional(),
  deliveryMode: z.string().nullable().optional(),
  pediatricianId: z.number().int().nullable().optional(),
});
router.post("/mch/newborns", requireRbac("mch", "newborns", null, "create"), async (req, res) => {
  await ensureMchTables();
  const parsed = NewbornCreate.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const orgId = getOrgId(req);
  const branchId = req.user?.branchId ?? null;
  if (d.pregnancyId != null && !(await pregnancyInOrg(orgId, d.pregnancyId))) {
    res.status(404).json({ error: "Pregnancy not found" }); return;
  }
  const number = `NB-${Date.now().toString(36).toUpperCase()}`;
  const r = await db.execute(sql`
    INSERT INTO mch_newborns (
      org_id, branch_id, pregnancy_id, labor_id, newborn_number, mother_name, patient_id,
      birth_datetime, sex, birth_weight_g, length_cm, head_circumference_cm,
      apgar_1min, apgar_5min, gestational_age_weeks, delivery_mode, pediatrician_id
    ) VALUES (
      ${orgId}, ${branchId}, ${d.pregnancyId ?? null}, ${d.laborId ?? null}, ${number},
      ${d.motherName ?? null}, ${d.patientId ?? null}, ${d.birthDatetime},
      ${d.sex ?? null}, ${d.birthWeightG ?? null}, ${d.lengthCm ?? null},
      ${d.headCircumferenceCm ?? null}, ${d.apgar1min ?? null}, ${d.apgar5min ?? null},
      ${d.gestationalAgeWeeks ?? null}, ${d.deliveryMode ?? null}, ${d.pediatricianId ?? null}
    )
    RETURNING *
  `);
  const newborn = asRows<{ id: number }>(r)[0];

  // Auto-seed vaccination schedule from default templates
  if (newborn?.id) {
    try {
      const tmpls = await db.execute(sql`
        SELECT * FROM mch_vaccination_templates
        WHERE is_active = TRUE AND (org_id = ${orgId} OR org_id IS NULL)
        ORDER BY due_age_days ASC
      `);
      const rows = asRows<{
        vaccine_code: string; vaccine_name: string; dose_number: number;
        due_age_days: number; route: string | null; site: string | null;
      }>(tmpls);
      for (const t of rows) {
        await db.execute(sql`
          INSERT INTO mch_vaccinations (
            org_id, newborn_id, vaccine_code, vaccine_name, dose_number, due_date, route, site, status
          ) VALUES (
            ${orgId}, ${newborn.id}, ${t.vaccine_code}, ${t.vaccine_name}, ${t.dose_number},
            (${d.birthDatetime}::date + INTERVAL '1 day' * ${t.due_age_days}),
            ${t.route}, ${t.site}, 'scheduled'
          )
        `);
      }
    } catch (e) {
      req.log?.warn({ err: e }, "[mch] failed to auto-seed vaccinations");
    }
  }
  res.status(201).json(newborn);
});

/* ---------------- NICU admissions ---------------- */
router.get("/mch/nicu-admissions", requireRbac("mch", "nicu", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const status = (req.query.status as string) || null;
  const r = status
    ? await db.execute(sql`SELECT n.*, nb.mother_name, nb.newborn_number, nb.sex
                            FROM mch_nicu_admissions n
                            LEFT JOIN mch_newborns nb ON nb.id = n.newborn_id
                            WHERE n.org_id=${orgId} AND n.status=${status}
                            ORDER BY n.admission_date DESC LIMIT 200`)
    : await db.execute(sql`SELECT n.*, nb.mother_name, nb.newborn_number, nb.sex
                            FROM mch_nicu_admissions n
                            LEFT JOIN mch_newborns nb ON nb.id = n.newborn_id
                            WHERE n.org_id=${orgId}
                            ORDER BY n.admission_date DESC LIMIT 200`);
  res.json(asRows(r));
});

const NicuAdmit = z.object({
  newbornId: z.number().int(),
  admissionDate: z.string(),
  level: z.enum(["I", "II", "III"]).nullable().optional(),
  admissionDiagnosis: z.string().nullable().optional(),
  admissionWeightG: z.number().int().nullable().optional(),
  gestationalAgeWeeks: z.number().int().nullable().optional(),
  ventilatorRequired: z.boolean().default(false),
  bedNumber: z.string().nullable().optional(),
  neonatologistId: z.number().int().nullable().optional(),
});
router.post("/mch/nicu-admissions", requireRbac("mch", "nicu", null, "create"), async (req, res) => {
  await ensureMchTables();
  const parsed = NicuAdmit.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const orgId = getOrgId(req);
  const branchId = req.user?.branchId ?? null;
  if (!(await newbornInOrg(orgId, d.newbornId))) { res.status(404).json({ error: "Newborn not found" }); return; }
  const number = `NICU-${Date.now().toString(36).toUpperCase()}`;
  const r = await db.execute(sql`
    INSERT INTO mch_nicu_admissions (
      org_id, branch_id, newborn_id, admission_number, admission_date, level,
      admission_diagnosis, admission_weight_g, gestational_age_weeks,
      ventilator_required, bed_number, neonatologist_id
    ) VALUES (
      ${orgId}, ${branchId}, ${d.newbornId}, ${number}, ${d.admissionDate}, ${d.level ?? null},
      ${d.admissionDiagnosis ?? null}, ${d.admissionWeightG ?? null}, ${d.gestationalAgeWeeks ?? null},
      ${d.ventilatorRequired}, ${d.bedNumber ?? null}, ${d.neonatologistId ?? null}
    )
    RETURNING *
  `);
  // Mark newborn as NICU-admitted (org-scoped to be safe)
  await db.execute(sql`UPDATE mch_newborns SET nicu_admitted=TRUE, status='nicu' WHERE id=${d.newbornId} AND org_id=${orgId}`);
  res.status(201).json(asRows(r)[0]);
});

router.get("/mch/nicu-admissions/:id/vitals", requireRbac("mch", "nicu", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const id = Number(req.params.id);
  if (!(await nicuAdmissionInOrg(orgId, id))) { res.status(404).json({ error: "NICU admission not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_nicu_vitals WHERE nicu_admission_id=${id} ORDER BY recorded_at DESC LIMIT 200`);
  res.json(asRows(r));
});

const NicuVital = z.object({
  recordedAt: z.string().optional(),
  heartRate: z.number().int().nullable().optional(),
  respiratoryRate: z.number().int().nullable().optional(),
  temperature: z.number().nullable().optional(),
  spo2: z.number().int().nullable().optional(),
  bloodGlucose: z.number().nullable().optional(),
  bilirubin: z.number().nullable().optional(),
  feedType: z.string().nullable().optional(),
  feedVolumeMl: z.number().nullable().optional(),
  notes: z.string().nullable().optional(),
});
router.post("/mch/nicu-admissions/:id/vitals", requireRbac("mch", "nicu", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const id = Number(req.params.id);
  if (!(await nicuAdmissionInOrg(orgId, id))) { res.status(404).json({ error: "NICU admission not found" }); return; }
  const parsed = NicuVital.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    INSERT INTO mch_nicu_vitals (
      nicu_admission_id, recorded_at, heart_rate, respiratory_rate, temperature,
      spo2, blood_glucose, bilirubin, feed_type, feed_volume_ml, notes, recorded_by
    ) VALUES (
      ${id}, ${d.recordedAt ?? new Date().toISOString()}, ${d.heartRate ?? null},
      ${d.respiratoryRate ?? null}, ${d.temperature ?? null}, ${d.spo2 ?? null},
      ${d.bloodGlucose ?? null}, ${d.bilirubin ?? null}, ${d.feedType ?? null},
      ${d.feedVolumeMl ?? null}, ${d.notes ?? null}, ${req.user?.userId ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- Vaccinations ---------------- */
router.get("/mch/newborns/:id/vaccinations", requireRbac("mch", "vaccinations", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const id = Number(req.params.id);
  if (!(await newbornInOrg(orgId, id))) { res.status(404).json({ error: "Newborn not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_vaccinations WHERE newborn_id=${id} AND org_id=${orgId} ORDER BY due_date ASC`);
  res.json(asRows(r));
});

router.put("/mch/vaccinations/:id/give", requireRbac("mch", "vaccinations", null, "edit"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const id = Number(req.params.id);
  const Body = z.object({
    givenDate: z.string().optional(),
    batchNumber: z.string().nullable().optional(),
    manufacturer: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
  });
  const parsed = Body.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    UPDATE mch_vaccinations
    SET given_date = ${d.givenDate ?? new Date().toISOString().slice(0, 10)},
        batch_number = ${d.batchNumber ?? null},
        manufacturer = ${d.manufacturer ?? null},
        notes = ${d.notes ?? null},
        given_by = ${req.user?.userId ?? null},
        status = 'given',
        updated_at = NOW()
    WHERE id = ${id} AND org_id = ${orgId}
    RETURNING *
  `);
  const row = asRows(r)[0];
  if (!row) { res.status(404).json({ error: "Vaccination not found" }); return; }
  res.json(row);
});

router.get("/mch/vaccinations/upcoming", requireRbac("mch", "vaccinations", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const days = Number(req.query.days ?? 14);
  const r = await db.execute(sql`
    SELECT v.*, nb.mother_name, nb.newborn_number
    FROM mch_vaccinations v
    LEFT JOIN mch_newborns nb ON nb.id = v.newborn_id
    WHERE v.org_id = ${orgId} AND v.status='scheduled'
      AND v.due_date BETWEEN CURRENT_DATE AND CURRENT_DATE + (${days} || ' days')::interval
    ORDER BY v.due_date ASC
  `);
  res.json(asRows(r));
});

/* ---------------- Dashboard summary ---------------- */
router.get("/mch/dashboard", requireRbac("mch", "dashboard", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const counts = await db.execute(sql`
    SELECT
      (SELECT COUNT(*) FROM mch_couples WHERE org_id=${orgId} AND status NOT IN ('completed','closed'))::int AS active_couples,
      (SELECT COUNT(*) FROM mch_fertility_cycles WHERE org_id=${orgId} AND status='active')::int AS active_cycles,
      (SELECT COUNT(*) FROM mch_pregnancies WHERE org_id=${orgId} AND status='active')::int AS active_pregnancies,
      (SELECT COUNT(*) FROM mch_pregnancies WHERE org_id=${orgId} AND status='active' AND risk_category='high')::int AS high_risk_pregnancies,
      (SELECT COUNT(*) FROM mch_labor_records lr JOIN mch_pregnancies p ON p.id=lr.pregnancy_id
        WHERE p.org_id=${orgId} AND lr.delivery_time IS NULL)::int AS active_labor,
      (SELECT COUNT(*) FROM mch_newborns WHERE org_id=${orgId}
        AND birth_datetime >= NOW() - INTERVAL '30 days')::int AS newborns_30d,
      (SELECT COUNT(*) FROM mch_nicu_admissions WHERE org_id=${orgId} AND status='admitted')::int AS nicu_active,
      (SELECT COUNT(*) FROM mch_vaccinations WHERE org_id=${orgId} AND status='scheduled'
        AND due_date BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL '14 days')::int AS vaccines_due_14d
  `);
  res.json(asRows(counts)[0] ?? {});
});

/* ---------------- Stimulation monitoring ---------------- */
router.get("/mch/fertility-cycles/:id/stimulation", requireRbac("mch", "cycles", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const cycleId = Number(req.params.id);
  const owns = await db.execute(sql`SELECT 1 FROM mch_fertility_cycles WHERE id=${cycleId} AND org_id=${orgId} LIMIT 1`);
  if (asRows(owns).length === 0) { res.status(404).json({ error: "Cycle not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_stimulation_monitoring WHERE cycle_id=${cycleId} ORDER BY scan_date ASC`);
  res.json(asRows(r));
});

const StimCreate = z.object({
  dayOfCycle: z.number().int().nullable().optional(),
  scanDate: z.string(),
  leftFollicles: z.any().nullable().optional(),
  rightFollicles: z.any().nullable().optional(),
  endometrialThickness: z.number().nullable().optional(),
  e2PgMl: z.number().nullable().optional(),
  lhMiuMl: z.number().nullable().optional(),
  progesterone: z.number().nullable().optional(),
  medicationChanges: z.string().nullable().optional(),
  doctorId: z.number().int().nullable().optional(),
  notes: z.string().nullable().optional(),
});
router.post("/mch/fertility-cycles/:id/stimulation", requireRbac("mch", "cycles", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const cycleId = Number(req.params.id);
  const owns = await db.execute(sql`SELECT 1 FROM mch_fertility_cycles WHERE id=${cycleId} AND org_id=${orgId} LIMIT 1`);
  if (asRows(owns).length === 0) { res.status(404).json({ error: "Cycle not found" }); return; }
  const parsed = StimCreate.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    INSERT INTO mch_stimulation_monitoring (
      cycle_id, day_of_cycle, scan_date, left_follicles, right_follicles,
      endometrial_thickness, e2_pg_ml, lh_miu_ml, progesterone,
      medication_changes, doctor_id, notes
    ) VALUES (
      ${cycleId}, ${d.dayOfCycle ?? null}, ${d.scanDate},
      ${d.leftFollicles ? JSON.stringify(d.leftFollicles) : null}::jsonb,
      ${d.rightFollicles ? JSON.stringify(d.rightFollicles) : null}::jsonb,
      ${d.endometrialThickness ?? null}, ${d.e2PgMl ?? null},
      ${d.lhMiuMl ?? null}, ${d.progesterone ?? null},
      ${d.medicationChanges ?? null}, ${d.doctorId ?? null}, ${d.notes ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- Embryology ---------------- */
router.get("/mch/fertility-cycles/:id/embryology", requireRbac("mch", "embryology", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const cycleId = Number(req.params.id);
  const owns = await db.execute(sql`SELECT 1 FROM mch_fertility_cycles WHERE id=${cycleId} AND org_id=${orgId} LIMIT 1`);
  if (asRows(owns).length === 0) { res.status(404).json({ error: "Cycle not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_embryology WHERE cycle_id=${cycleId}`);
  res.json(asRows(r)[0] ?? null);
});

const EmbryoCreate = z.object({
  retrievalDate: z.string().nullable().optional(),
  totalOocytesRetrieved: z.number().int().nullable().optional(),
  miiOocytes: z.number().int().nullable().optional(),
  miOocytes: z.number().int().nullable().optional(),
  gvOocytes: z.number().int().nullable().optional(),
  fertilizationMethod: z.string().nullable().optional(),
  oocytesInseminated: z.number().int().nullable().optional(),
  day1_2pn: z.number().int().nullable().optional(),
  day3Embryos: z.number().int().nullable().optional(),
  day5Blastocysts: z.number().int().nullable().optional(),
  transferredEmbryos: z.number().int().nullable().optional(),
  transferredGrade: z.any().nullable().optional(),
  frozenEmbryos: z.number().int().nullable().optional(),
  embryologistId: z.number().int().nullable().optional(),
  labNotes: z.string().nullable().optional(),
});
router.post("/mch/fertility-cycles/:id/embryology", requireRbac("mch", "embryology", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const cycleId = Number(req.params.id);
  const owns = await db.execute(sql`SELECT 1 FROM mch_fertility_cycles WHERE id=${cycleId} AND org_id=${orgId} LIMIT 1`);
  if (asRows(owns).length === 0) { res.status(404).json({ error: "Cycle not found" }); return; }
  const parsed = EmbryoCreate.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    INSERT INTO mch_embryology (
      cycle_id, retrieval_date, total_oocytes_retrieved, mii_oocytes, mi_oocytes, gv_oocytes,
      fertilization_method, oocytes_inseminated, day1_2pn, day3_embryos, day5_blastocysts,
      transferred_embryos, transferred_grade, frozen_embryos, embryologist_id, lab_notes
    ) VALUES (
      ${cycleId}, ${d.retrievalDate ?? null}, ${d.totalOocytesRetrieved ?? null},
      ${d.miiOocytes ?? null}, ${d.miOocytes ?? null}, ${d.gvOocytes ?? null},
      ${d.fertilizationMethod ?? null}, ${d.oocytesInseminated ?? null},
      ${d.day1_2pn ?? null}, ${d.day3Embryos ?? null}, ${d.day5Blastocysts ?? null},
      ${d.transferredEmbryos ?? null},
      ${d.transferredGrade ? JSON.stringify(d.transferredGrade) : null}::jsonb,
      ${d.frozenEmbryos ?? null}, ${d.embryologistId ?? null}, ${d.labNotes ?? null}
    )
    ON CONFLICT (cycle_id) DO UPDATE SET
      retrieval_date = EXCLUDED.retrieval_date,
      total_oocytes_retrieved = EXCLUDED.total_oocytes_retrieved,
      mii_oocytes = EXCLUDED.mii_oocytes,
      mi_oocytes = EXCLUDED.mi_oocytes,
      gv_oocytes = EXCLUDED.gv_oocytes,
      fertilization_method = EXCLUDED.fertilization_method,
      oocytes_inseminated = EXCLUDED.oocytes_inseminated,
      day1_2pn = EXCLUDED.day1_2pn,
      day3_embryos = EXCLUDED.day3_embryos,
      day5_blastocysts = EXCLUDED.day5_blastocysts,
      transferred_embryos = EXCLUDED.transferred_embryos,
      transferred_grade = EXCLUDED.transferred_grade,
      frozen_embryos = EXCLUDED.frozen_embryos,
      embryologist_id = EXCLUDED.embryologist_id,
      lab_notes = EXCLUDED.lab_notes,
      updated_at = NOW()
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- Cryopreservation inventory ---------------- */
router.get("/mch/cryopreservation", requireRbac("mch", "embryology", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const status = (req.query.status as string) || null;
  const r = status
    ? await db.execute(sql`SELECT * FROM mch_cryopreservation WHERE org_id=${orgId} AND status=${status} ORDER BY storage_date DESC LIMIT 200`)
    : await db.execute(sql`SELECT * FROM mch_cryopreservation WHERE org_id=${orgId} ORDER BY storage_date DESC LIMIT 200`);
  res.json(asRows(r));
});

const CryoCreate = z.object({
  coupleId: z.number().int().nullable().optional(),
  cycleId: z.number().int().nullable().optional(),
  sampleType: z.enum(["embryo", "oocyte", "sperm"]),
  sampleCount: z.number().int().min(1).default(1),
  grade: z.string().nullable().optional(),
  tankId: z.string().nullable().optional(),
  canePosition: z.string().nullable().optional(),
  storageDate: z.string(),
  consentUntil: z.string().nullable().optional(),
  embryologistId: z.number().int().nullable().optional(),
  notes: z.string().nullable().optional(),
});
router.post("/mch/cryopreservation", requireRbac("mch", "embryology", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const parsed = CryoCreate.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  if (d.coupleId != null) {
    const owns = await db.execute(sql`SELECT 1 FROM mch_couples WHERE id=${d.coupleId} AND org_id=${orgId} LIMIT 1`);
    if (asRows(owns).length === 0) { res.status(404).json({ error: "Couple not found" }); return; }
  }
  if (d.cycleId != null) {
    const owns = await db.execute(sql`SELECT 1 FROM mch_fertility_cycles WHERE id=${d.cycleId} AND org_id=${orgId} LIMIT 1`);
    if (asRows(owns).length === 0) { res.status(404).json({ error: "Cycle not found" }); return; }
  }
  const r = await db.execute(sql`
    INSERT INTO mch_cryopreservation (
      org_id, couple_id, cycle_id, sample_type, sample_count, grade,
      tank_id, cane_position, storage_date, consent_until, embryologist_id, notes
    ) VALUES (
      ${orgId}, ${d.coupleId ?? null}, ${d.cycleId ?? null}, ${d.sampleType},
      ${d.sampleCount}, ${d.grade ?? null}, ${d.tankId ?? null}, ${d.canePosition ?? null},
      ${d.storageDate}, ${d.consentUntil ?? null}, ${d.embryologistId ?? null}, ${d.notes ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- Investigation templates ---------------- */
router.get("/mch/investigation-templates", requireRbac("mch", "anc", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const r = await db.execute(sql`
    SELECT * FROM mch_investigation_templates
    WHERE (org_id = ${orgId} OR org_id IS NULL) AND is_active = TRUE
    ORDER BY trimester ASC, template_name ASC
  `);
  res.json(asRows(r));
});

/* ---------------- Investigations (ANC labs) ---------------- */
router.get("/mch/pregnancies/:id/investigations", requireRbac("mch", "anc", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_investigations WHERE pregnancy_id=${pregId} ORDER BY ordered_date DESC`);
  res.json(asRows(r));
});

const InvestigationCreate = z.object({
  ancVisitId: z.number().int().nullable().optional(),
  testName: z.string().min(1),
  testCategory: z.string().nullable().optional(),
  orderedDate: z.string().nullable().optional(),
  resultDate: z.string().nullable().optional(),
  resultValue: z.string().nullable().optional(),
  resultUnit: z.string().nullable().optional(),
  referenceRange: z.string().nullable().optional(),
  abnormalFlag: z.string().nullable().optional(),
  status: z.enum(["ordered", "collected", "resulted", "reviewed"]).default("ordered"),
  doctorId: z.number().int().nullable().optional(),
  notes: z.string().nullable().optional(),
});
router.post("/mch/pregnancies/:id/investigations", requireRbac("mch", "anc", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const parsed = InvestigationCreate.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    INSERT INTO mch_investigations (
      pregnancy_id, anc_visit_id, test_name, test_category, ordered_date,
      result_date, result_value, result_unit, reference_range, abnormal_flag,
      status, doctor_id, notes
    ) VALUES (
      ${pregId}, ${d.ancVisitId ?? null}, ${d.testName}, ${d.testCategory ?? null},
      ${d.orderedDate ?? new Date().toISOString().slice(0, 10)},
      ${d.resultDate ?? null}, ${d.resultValue ?? null}, ${d.resultUnit ?? null},
      ${d.referenceRange ?? null}, ${d.abnormalFlag ?? null},
      ${d.status}, ${d.doctorId ?? null}, ${d.notes ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- Partograph entries ---------------- */
router.get("/mch/labor-records/:id/partograph", requireRbac("mch", "labor", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const laborId = Number(req.params.id);
  const owns = await db.execute(sql`
    SELECT 1 FROM mch_labor_records lr
    INNER JOIN mch_pregnancies p ON p.id = lr.pregnancy_id
    WHERE lr.id=${laborId} AND p.org_id=${orgId} LIMIT 1
  `);
  if (asRows(owns).length === 0) { res.status(404).json({ error: "Labor record not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_partograph_entries WHERE labor_id=${laborId} ORDER BY recorded_at ASC`);
  res.json(asRows(r));
});

const PartographCreate = z.object({
  recordedAt: z.string().optional(),
  cervixDilationCm: z.number().nullable().optional(),
  descentStation: z.string().nullable().optional(),
  contractionsPer10min: z.number().int().nullable().optional(),
  contractionDurationSeconds: z.number().int().nullable().optional(),
  fetalHeartRate: z.number().int().nullable().optional(),
  maternalPulse: z.number().int().nullable().optional(),
  maternalBpSystolic: z.number().int().nullable().optional(),
  maternalBpDiastolic: z.number().int().nullable().optional(),
  temperature: z.number().nullable().optional(),
  urineProtein: z.string().nullable().optional(),
  drugsGiven: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});
router.post("/mch/labor-records/:id/partograph", requireRbac("mch", "labor", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const laborId = Number(req.params.id);
  const owns = await db.execute(sql`
    SELECT 1 FROM mch_labor_records lr
    INNER JOIN mch_pregnancies p ON p.id = lr.pregnancy_id
    WHERE lr.id=${laborId} AND p.org_id=${orgId} LIMIT 1
  `);
  if (asRows(owns).length === 0) { res.status(404).json({ error: "Labor record not found" }); return; }
  const parsed = PartographCreate.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    INSERT INTO mch_partograph_entries (
      labor_id, recorded_at, cervix_dilation_cm, descent_station,
      contractions_per_10min, contraction_duration_seconds, fetal_heart_rate,
      maternal_pulse, maternal_bp_systolic, maternal_bp_diastolic,
      temperature, urine_protein, drugs_given, notes
    ) VALUES (
      ${laborId}, ${d.recordedAt ?? new Date().toISOString()},
      ${d.cervixDilationCm ?? null}, ${d.descentStation ?? null},
      ${d.contractionsPer10min ?? null}, ${d.contractionDurationSeconds ?? null},
      ${d.fetalHeartRate ?? null}, ${d.maternalPulse ?? null},
      ${d.maternalBpSystolic ?? null}, ${d.maternalBpDiastolic ?? null},
      ${d.temperature ?? null}, ${d.urineProtein ?? null},
      ${d.drugsGiven ?? null}, ${d.notes ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- Pediatric visits ---------------- */
router.get("/mch/pediatric-visits", requireRbac("mch", "pediatrics", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const newbornId = req.query.newbornId ? Number(req.query.newbornId) : null;
  const r = newbornId
    ? await db.execute(sql`
        SELECT pv.*, nb.newborn_number, nb.mother_name
        FROM mch_pediatric_visits pv
        LEFT JOIN mch_newborns nb ON nb.id = pv.newborn_id
        WHERE pv.org_id=${orgId} AND pv.newborn_id=${newbornId}
        ORDER BY pv.visit_date DESC
      `)
    : await db.execute(sql`
        SELECT pv.*, nb.newborn_number, nb.mother_name
        FROM mch_pediatric_visits pv
        LEFT JOIN mch_newborns nb ON nb.id = pv.newborn_id
        WHERE pv.org_id=${orgId}
        ORDER BY pv.visit_date DESC LIMIT 200
      `);
  res.json(asRows(r));
});

const PediatricVisitCreate = z.object({
  newbornId: z.number().int(),
  visitDate: z.string(),
  visitType: z.enum(["well_child", "sick", "follow_up", "emergency"]).default("well_child"),
  ageMonths: z.number().int().nullable().optional(),
  weightKg: z.number().nullable().optional(),
  lengthCm: z.number().nullable().optional(),
  headCircumferenceCm: z.number().nullable().optional(),
  bmi: z.number().nullable().optional(),
  weightPercentile: z.number().int().nullable().optional(),
  lengthPercentile: z.number().int().nullable().optional(),
  headCircumferencePercentile: z.number().int().nullable().optional(),
  milestonesAssessment: z.any().nullable().optional(),
  complaints: z.string().nullable().optional(),
  examinationFindings: z.string().nullable().optional(),
  diagnosis: z.string().nullable().optional(),
  treatment: z.string().nullable().optional(),
  nextVisitDate: z.string().nullable().optional(),
  pediatricianId: z.number().int().nullable().optional(),
});
router.post("/mch/pediatric-visits", requireRbac("mch", "pediatrics", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const parsed = PediatricVisitCreate.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  if (!(await newbornInOrg(orgId, d.newbornId))) { res.status(404).json({ error: "Newborn not found" }); return; }
  const r = await db.execute(sql`
    INSERT INTO mch_pediatric_visits (
      org_id, newborn_id, visit_date, visit_type, age_months,
      weight_kg, length_cm, head_circumference_cm, bmi,
      weight_percentile, length_percentile, head_circumference_percentile,
      milestones_assessment, complaints, examination_findings,
      diagnosis, treatment, next_visit_date, pediatrician_id
    ) VALUES (
      ${orgId}, ${d.newbornId}, ${d.visitDate}, ${d.visitType},
      ${d.ageMonths ?? null}, ${d.weightKg ?? null}, ${d.lengthCm ?? null},
      ${d.headCircumferenceCm ?? null}, ${d.bmi ?? null},
      ${d.weightPercentile ?? null}, ${d.lengthPercentile ?? null},
      ${d.headCircumferencePercentile ?? null},
      ${d.milestonesAssessment ? JSON.stringify(d.milestonesAssessment) : null}::jsonb,
      ${d.complaints ?? null}, ${d.examinationFindings ?? null},
      ${d.diagnosis ?? null}, ${d.treatment ?? null},
      ${d.nextVisitDate ?? null}, ${d.pediatricianId ?? null}
    )
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- PWA: Kick counts ---------------- */
router.get("/mch/pregnancies/:id/kick-counts", requireRbac("mch", "pregnancies", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_kick_counts WHERE pregnancy_id=${pregId} ORDER BY log_date DESC, log_time DESC LIMIT 100`);
  res.json(asRows(r));
});

router.post("/mch/pregnancies/:id/kick-counts", requireRbac("mch", "pregnancies", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const Body = z.object({
    logDate: z.string(),
    logTime: z.string().nullable().optional(),
    kicksCount: z.number().int().min(0),
    durationMinutes: z.number().int().nullable().optional(),
    notes: z.string().nullable().optional(),
  });
  const parsed = Body.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    INSERT INTO mch_kick_counts (pregnancy_id, log_date, log_time, kicks_count, duration_minutes, notes)
    VALUES (${pregId}, ${d.logDate}, ${d.logTime ?? null}, ${d.kicksCount}, ${d.durationMinutes ?? null}, ${d.notes ?? null})
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- PWA: Contractions ---------------- */
router.get("/mch/pregnancies/:id/contractions", requireRbac("mch", "pregnancies", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_contractions WHERE pregnancy_id=${pregId} ORDER BY logged_at DESC LIMIT 200`);
  res.json(asRows(r));
});

router.post("/mch/pregnancies/:id/contractions", requireRbac("mch", "pregnancies", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const Body = z.object({
    loggedAt: z.string(),
    durationSeconds: z.number().int().nullable().optional(),
    intensity: z.enum(["mild", "moderate", "strong"]).nullable().optional(),
    notes: z.string().nullable().optional(),
  });
  const parsed = Body.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    INSERT INTO mch_contractions (pregnancy_id, logged_at, duration_seconds, intensity, notes)
    VALUES (${pregId}, ${d.loggedAt}, ${d.durationSeconds ?? null}, ${d.intensity ?? null}, ${d.notes ?? null})
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- PWA: Birth plan ---------------- */
router.get("/mch/pregnancies/:id/birth-plan", requireRbac("mch", "pregnancies", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_birth_plans WHERE pregnancy_id=${pregId} LIMIT 1`);
  res.json(asRows(r)[0] ?? null);
});

router.post("/mch/pregnancies/:id/birth-plan", requireRbac("mch", "pregnancies", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const Body = z.object({
    deliveryModePreference: z.string().nullable().optional(),
    painManagementPreference: z.string().nullable().optional(),
    birthCompanion: z.string().nullable().optional(),
    musicLightingPrefs: z.string().nullable().optional(),
    cordClampingPreference: z.string().nullable().optional(),
    placentaDisposal: z.string().nullable().optional(),
    breastfeedingPreference: z.string().nullable().optional(),
    specialRequests: z.string().nullable().optional(),
    religiousCulturalNotes: z.string().nullable().optional(),
    consentSigned: z.boolean().optional(),
  });
  const parsed = Body.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    INSERT INTO mch_birth_plans (
      pregnancy_id, delivery_mode_preference, pain_management_preference,
      birth_companion, music_lighting_prefs, cord_clamping_preference,
      placenta_disposal, breastfeeding_preference, special_requests,
      religious_cultural_notes, consent_signed
    ) VALUES (
      ${pregId}, ${d.deliveryModePreference ?? null}, ${d.painManagementPreference ?? null},
      ${d.birthCompanion ?? null}, ${d.musicLightingPrefs ?? null},
      ${d.cordClampingPreference ?? null}, ${d.placentaDisposal ?? null},
      ${d.breastfeedingPreference ?? null}, ${d.specialRequests ?? null},
      ${d.religiousCulturalNotes ?? null}, ${d.consentSigned ?? false}
    )
    ON CONFLICT (pregnancy_id) DO UPDATE SET
      delivery_mode_preference = EXCLUDED.delivery_mode_preference,
      pain_management_preference = EXCLUDED.pain_management_preference,
      birth_companion = EXCLUDED.birth_companion,
      music_lighting_prefs = EXCLUDED.music_lighting_prefs,
      cord_clamping_preference = EXCLUDED.cord_clamping_preference,
      placenta_disposal = EXCLUDED.placenta_disposal,
      breastfeeding_preference = EXCLUDED.breastfeeding_preference,
      special_requests = EXCLUDED.special_requests,
      religious_cultural_notes = EXCLUDED.religious_cultural_notes,
      consent_signed = EXCLUDED.consent_signed,
      updated_at = NOW()
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

/* ---------------- PWA: Hospital bag checklist ---------------- */
router.get("/mch/pregnancies/:id/bag-checklist", requireRbac("mch", "pregnancies", null, "view"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const r = await db.execute(sql`SELECT * FROM mch_bag_checklist WHERE pregnancy_id=${pregId} ORDER BY display_order ASC, id ASC`);
  res.json(asRows(r));
});

router.post("/mch/pregnancies/:id/bag-checklist", requireRbac("mch", "pregnancies", null, "create"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const pregId = Number(req.params.id);
  if (!(await pregnancyInOrg(orgId, pregId))) { res.status(404).json({ error: "Pregnancy not found" }); return; }
  const Body = z.object({
    itemName: z.string().min(1),
    category: z.string().nullable().optional(),
    displayOrder: z.number().int().default(0),
  });
  const parsed = Body.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() }); return; }
  const d = parsed.data;
  const r = await db.execute(sql`
    INSERT INTO mch_bag_checklist (pregnancy_id, item_name, category, display_order)
    VALUES (${pregId}, ${d.itemName}, ${d.category ?? null}, ${d.displayOrder})
    RETURNING *
  `);
  res.status(201).json(asRows(r)[0]);
});

router.put("/mch/bag-checklist/:id/toggle", requireRbac("mch", "pregnancies", null, "edit"), async (req, res) => {
  await ensureMchTables();
  const orgId = getOrgId(req);
  const id = Number(req.params.id);
  const r = await db.execute(sql`
    UPDATE mch_bag_checklist bc
    SET packed = NOT bc.packed,
        packed_at = CASE WHEN NOT bc.packed THEN NOW() ELSE NULL END
    FROM mch_pregnancies p
    WHERE bc.id = ${id}
      AND bc.pregnancy_id = p.id
      AND p.org_id = ${orgId}
    RETURNING bc.*
  `);
  const row = asRows(r)[0];
  if (!row) { res.status(404).json({ error: "Checklist item not found" }); return; }
  res.json(row);
});

router.use(settingsRouter);

export default router;
export { settingsRouter as mchSettingsRouter };
