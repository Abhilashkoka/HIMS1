import { Router, type Request, type Response } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { pool } from "@workspace/db";

const router = Router();

import { branchFilterRaw } from "../lib/branch-scope";
import { isBeforeRegisteredAtFloor, registeredAtFloorError } from "../lib/registered-at-floor";
import { emitPatientCreated } from "../services/public-api/domain-events";
function branchFilter(req: Request, alias = "", paramOffset = 1) {
  return branchFilterRaw(req, alias, paramOffset, "registration_branch_id");
}

function validatePhone(phone: string): boolean {
  return /^\d{10,15}$/.test(phone.replace(/[\s\-+()]/g, ""));
}

function validateGender(gender: string): boolean {
  return ["M", "F", "O"].includes(gender);
}

function validateAadhaar(aadhaar: string): boolean {
  return /^\d{12}$/.test(aadhaar);
}

function sanitizeError(err: any): string {
  if (err.code === "23505") return "A record with this identifier already exists";
  if (err.code === "23503") return "Referenced record not found";
  return "Internal server error";
}

async function generateUHID(branchId: number): Promise<string> {
  const year = new Date().getFullYear();
  const branchRes = await pool.query("SELECT code FROM auth_branches WHERE id = $1", [branchId]);
  const branchCode = branchRes.rows[0]?.code || "GEN";
  const seqRes = await pool.query("SELECT nextval('uhid_seq') as seq");
  const seq = seqRes.rows[0].seq.toString().padStart(7, "0");
  return `HH/${year}/${branchCode}/${seq}`;
}

router.get("/opd/patients/search", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { q, phone, uhid, aadhaar, abha } = req.query as Record<string, string>;
    const bf = branchFilter(req, "p", 1);
    let conditions: string[] = [bf.clause];
    let params: any[] = [...bf.params];
    let pIdx = bf.nextParam;

    if (uhid) {
      conditions.push(`p.uhid = $${pIdx}`);
      params.push(uhid);
      pIdx++;
    } else if (aadhaar) {
      conditions.push(`p.aadhaar_number = $${pIdx}`);
      params.push(aadhaar);
      pIdx++;
    } else if (abha) {
      conditions.push(`(p.abha_id = $${pIdx} OR p.abha_address = $${pIdx})`);
      params.push(abha);
      pIdx++;
    } else if (phone) {
      conditions.push(`p.phone = $${pIdx}`);
      params.push(phone);
      pIdx++;
    } else if (q) {
      conditions.push(`(p.first_name ILIKE $${pIdx} OR p.last_name ILIKE $${pIdx} OR p.uhid ILIKE $${pIdx} OR p.mrn ILIKE $${pIdx} OR p.phone ILIKE $${pIdx})`);
      params.push(`%${q}%`);
      pIdx++;
    }

    const r = await pool.query(
      `SELECT p.id, p.uhid, p.mrn, p.first_name, p.last_name, p.date_of_birth, p.gender, p.phone, p.email,
              p.blood_group, p.aadhaar_number, p.abha_id, p.address_line1, p.city, p.state, p.pincode,
              p.known_allergies, p.chronic_conditions, p.current_medications,
              p.has_insurance, p.policy_number, p.total_visits, p.last_visit_date,
              p.is_active, p.created_at, p.registration_source, p.emergency_contact, p.emergency_phone,
              p.emergency_contact_relation, p.marital_status, p.occupation, p.alternate_phone,
              p.registration_branch_id
       FROM patients p
       WHERE ${conditions.join(" AND ")} AND p.is_active = true
       ORDER BY p.created_at DESC
       LIMIT 50`,
      params
    );
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/patients/check-duplicate", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { phone, first_name, last_name, date_of_birth, aadhaar_number } = req.body;
    const duplicates: any[] = [];

    if (phone) {
      const r = await pool.query(
        "SELECT id, uhid, first_name, last_name, date_of_birth, phone, gender FROM patients WHERE phone = $1 AND is_active = true",
        [phone]
      );
      for (const row of r.rows) {
        duplicates.push({ ...row, match_type: "phone_exact", match_score: 100, block: true });
      }
    }

    if (aadhaar_number) {
      const r = await pool.query(
        "SELECT id, uhid, first_name, last_name, date_of_birth, phone, gender FROM patients WHERE aadhaar_number = $1 AND is_active = true",
        [aadhaar_number]
      );
      for (const row of r.rows) {
        if (!duplicates.find(d => d.id === row.id)) {
          duplicates.push({ ...row, match_type: "aadhaar_exact", match_score: 100, block: true });
        }
      }
    }

    if (first_name && last_name && date_of_birth) {
      const r = await pool.query(
        `SELECT id, uhid, first_name, last_name, date_of_birth, phone, gender FROM patients 
         WHERE LOWER(first_name) = LOWER($1) AND LOWER(last_name) = LOWER($2) AND date_of_birth::date = $3::date AND is_active = true`,
        [first_name, last_name, date_of_birth]
      );
      for (const row of r.rows) {
        if (!duplicates.find(d => d.id === row.id)) {
          duplicates.push({ ...row, match_type: "name_dob_exact", match_score: 95, block: false });
        }
      }
    }

    res.json({ duplicates, has_blocking: duplicates.some(d => d.block) });
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/patients/register", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const {
      first_name, last_name, date_of_birth, gender, phone, email, alternate_phone,
      address_line1, address_line2, city, district, state, pincode,
      blood_group, aadhaar_number, abha_id,
      marital_status, occupation, religion, nationality,
      emergency_contact, emergency_phone, emergency_contact_relation,
      has_insurance, tpa_id, policy_number, policy_valid_from, policy_valid_to,
      corporate_id, employee_id,
      known_allergies, chronic_conditions, current_medications,
      preferred_language, sms_consent, whatsapp_consent, email_consent,
      registration_source, force_register, registered_at
    } = req.body;

    if (!first_name || !last_name || !date_of_birth || !gender || !phone) {
      res.status(400).json({ error: "Missing required fields: first_name, last_name, date_of_birth, gender, phone" });
      return;
    }

    if (!validatePhone(phone)) {
      res.status(400).json({ error: "Invalid phone number format" });
      return;
    }

    if (!validateGender(gender)) {
      res.status(400).json({ error: "Gender must be M, F, or O" });
      return;
    }

    if (aadhaar_number && !validateAadhaar(aadhaar_number)) {
      res.status(400).json({ error: "Aadhaar must be exactly 12 digits" });
      return;
    }

    const dobParsed = new Date(date_of_birth);
    if (isNaN(dobParsed.getTime()) || dobParsed > new Date()) {
      res.status(400).json({ error: "Invalid date of birth" });
      return;
    }

    // Task #913: optional `registered_at` override for staff entering a
    // patient migrated from another system. When omitted, the
    // `registered_at` column falls through to its DB default (NOW())
    // and walk-in registrations behave exactly as before. When
    // supplied, we validate it parses as a real timestamp and is not
    // in the future, so a typo can't accidentally stamp a patient as
    // registered next year.
    let registeredAtIso: string | null = null;
    if (registered_at) {
      const ra = new Date(registered_at);
      if (isNaN(ra.getTime())) {
        res.status(400).json({ error: "Invalid registered_at timestamp" });
        return;
      }
      if (ra.getTime() > Date.now() + 60_000) {
        res.status(400).json({ error: "registered_at cannot be in the future" });
        return;
      }
      // Task #1065: reject obviously-bad backdated typos (e.g. 1925 /
      // 0202) older than the configurable floor so a fat-fingered
      // century can't pollute partner exports.
      if (isBeforeRegisteredAtFloor(ra)) {
        res.status(400).json({ error: registeredAtFloorError() });
        return;
      }
      registeredAtIso = ra.toISOString();
    }

    if (!force_register) {
      const dupCheck = await pool.query(
        "SELECT id, uhid, first_name, last_name FROM patients WHERE phone = $1 AND is_active = true",
        [phone]
      );
      if (dupCheck.rows.length > 0) {
        res.status(409).json({
          error: "DUPLICATE_PHONE",
          message: `Phone registered to ${dupCheck.rows[0].first_name} ${dupCheck.rows[0].last_name}. Is this the same patient?`,
          existing_patient: dupCheck.rows[0]
        });
        return;
      }
    }

    const u = (req as any).user;
    if (typeof u?.branchId !== "number") {
      res.status(400).json({ error: "branchId is required to register a patient" });
      return;
    }
    const branchId = u.branchId;
    const uhid = await generateUHID(branchId);
    const mrn = `MRN-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

    const now = new Date();
    const ageYears = now.getFullYear() - dobParsed.getFullYear() - (now < new Date(now.getFullYear(), dobParsed.getMonth(), dobParsed.getDate()) ? 1 : 0);
    const ageMonths = ageYears < 2 ? Math.floor((now.getTime() - dobParsed.getTime()) / (30.44 * 24 * 60 * 60 * 1000)) : null;

    // Task #913: COALESCE($45::timestamptz, NOW()) lets the column's
    // default (NOW()) win when staff omit the override, so legacy
    // walk-in flows are unchanged. When supplied, the validated ISO
    // string above is persisted as the patient's original registration
    // moment.
    const r = await pool.query(
      `INSERT INTO patients (
        uhid, mrn, org_id, first_name, last_name, date_of_birth, age_years, age_months, gender, phone, email,
        alternate_phone, address_line1, address_line2, city, district, state, pincode,
        blood_group, aadhaar_number, abha_id,
        marital_status, occupation, religion, nationality,
        emergency_contact, emergency_phone, emergency_contact_relation,
        has_insurance, tpa_id, policy_number, policy_valid_from, policy_valid_to,
        corporate_id, employee_id,
        known_allergies, chronic_conditions, current_medications,
        registration_branch_id, registered_by, registration_source,
        preferred_language, sms_consent, whatsapp_consent, email_consent,
        registered_at,
        is_active, status
      ) VALUES (
        $1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,
        $11,$12,$13,$14,$15,$16,$17,
        $18,$19,$20,
        $21,$22,$23,$24,
        $25,$26,$27,
        $28,$29,$30,$31,$32,
        $33,$34,
        $35,$36,$37,
        $38,$39,$40,
        $41,$42,$43,$44,
        COALESCE($45::timestamptz, NOW()),
        true,'active'
      ) RETURNING *`,
      [
        uhid, mrn, first_name, last_name, date_of_birth, ageYears, ageMonths, gender, phone, email || null,
        alternate_phone || null, address_line1 || null, address_line2 || null, city || null, district || null, state || "Andhra Pradesh", pincode || null,
        blood_group || null, aadhaar_number || null, abha_id || null,
        marital_status || null, occupation || null, religion || null, nationality || "Indian",
        emergency_contact || null, emergency_phone || null, emergency_contact_relation || null,
        has_insurance || false, tpa_id || null, policy_number || null, policy_valid_from || null, policy_valid_to || null,
        corporate_id || null, employee_id || null,
        JSON.stringify(known_allergies || []), JSON.stringify(chronic_conditions || []), JSON.stringify(current_medications || []),
        branchId, u?.userId || null, registration_source || "walk_in",
        preferred_language || "en", sms_consent !== false, whatsapp_consent !== false, email_consent || false,
        registeredAtIso
      ]
    );

    const created = r.rows[0];
    emitPatientCreated({
      orgId: Number((u as any)?.orgId ?? created?.org_id ?? 0),
      patient: created,
    });
    res.status(201).json(created);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/patients/duplicates/pending", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "p1", 1);
    const r = await pool.query(
      `SELECT df.*, 
              p1.first_name as p1_first_name, p1.last_name as p1_last_name, p1.uhid as p1_uhid, p1.phone as p1_phone,
              p2.first_name as p2_first_name, p2.last_name as p2_last_name, p2.uhid as p2_uhid, p2.phone as p2_phone
       FROM duplicate_patient_flags df
       JOIN patients p1 ON df.patient_id_1 = p1.id
       JOIN patients p2 ON df.patient_id_2 = p2.id
       WHERE df.status = 'pending' AND ${bf.clause}
       ORDER BY df.match_score DESC`,
      bf.params
    );
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/patients/stats/overview", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "p", 1);
    const total = await pool.query(
      `SELECT COUNT(*) as total, 
              COUNT(*) FILTER (WHERE created_at::date = CURRENT_DATE) as today,
              COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days') as this_week
       FROM patients p WHERE is_active = true AND ${bf.clause}`,
      bf.params
    );
    res.json(total.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/patients/:id", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const bf = branchFilter(req, "p", 2);
    const r = await pool.query(
      `SELECT p.*, 
              (SELECT json_agg(json_build_object(
                'id', pvh.id, 'visit_date', pvh.visit_date, 'visit_type', pvh.visit_type,
                'department', pvh.department, 'doctor_name', pvh.doctor_name, 'diagnosis_summary', pvh.diagnosis_summary
              ) ORDER BY pvh.visit_date DESC) FROM patient_visit_history pvh WHERE pvh.patient_id = p.id) as visit_history
       FROM patients p WHERE p.id = $1 AND ${bf.clause}`,
      [id, ...bf.params]
    );
    if (!r.rows[0]) { res.status(404).json({ error: "Patient not found" }); return; }
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.patch("/opd/patients/:id", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const u = (req as any).user;

    if (u && u.role !== "org_admin" && u.role !== "super_admin" && u.branchId) {
      const check = await pool.query("SELECT registration_branch_id FROM patients WHERE id = $1", [id]);
      if (!check.rows[0]) { res.status(404).json({ error: "Patient not found" }); return; }
      if (check.rows[0].registration_branch_id !== u.branchId) {
        res.status(403).json({ error: "Access denied: patient belongs to a different branch" });
        return;
      }
    }

    const allowed = [
      "first_name", "last_name", "date_of_birth", "gender", "phone", "email", "alternate_phone",
      "address_line1", "address_line2", "city", "district", "state", "pincode",
      "blood_group", "aadhaar_number", "abha_id", "abha_address",
      "marital_status", "occupation", "religion", "nationality",
      "emergency_contact", "emergency_phone", "emergency_contact_relation",
      "has_insurance", "tpa_id", "policy_number", "policy_valid_from", "policy_valid_to",
      "corporate_id", "employee_id",
      "known_allergies", "chronic_conditions", "current_medications",
      "preferred_language", "sms_consent", "whatsapp_consent", "email_consent",
      "is_active"
    ];

    const sets: string[] = [];
    const params: any[] = [];
    let idx = 1;

    for (const key of allowed) {
      if (req.body[key] !== undefined) {
        const val = (key === "known_allergies" || key === "chronic_conditions" || key === "current_medications")
          ? JSON.stringify(req.body[key]) : req.body[key];
        sets.push(`${key} = $${idx}`);
        params.push(val);
        idx++;
      }
    }

    if (sets.length === 0) { res.status(400).json({ error: "No valid fields to update" }); return; }
    sets.push(`updated_at = NOW()`);
    params.push(id);

    const r = await pool.query(
      `UPDATE patients SET ${sets.join(", ")} WHERE id = $${idx} RETURNING *`,
      params
    );
    if (!r.rows[0]) { res.status(404).json({ error: "Patient not found" }); return; }

    if (req.body.date_of_birth) {
      const dob = new Date(req.body.date_of_birth);
      const now = new Date();
      const ageYears = now.getFullYear() - dob.getFullYear() - (now < new Date(now.getFullYear(), dob.getMonth(), dob.getDate()) ? 1 : 0);
      await pool.query("UPDATE patients SET age_years = $1 WHERE id = $2", [ageYears, id]);
    }

    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.put("/opd/patients/duplicates/:id/resolve", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const u = (req as any).user;
    if (!["reviewed", "merged", "dismissed"].includes(status)) {
      res.status(400).json({ error: "Invalid status" });
      return;
    }
    const r = await pool.query(
      "UPDATE duplicate_patient_flags SET status = $1, reviewed_by = $2, reviewed_at = NOW() WHERE id = $3 RETURNING *",
      [status, u?.userId, id]
    );
    if (!r.rows[0]) { res.status(404).json({ error: "Flag not found" }); return; }
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

export default router;
