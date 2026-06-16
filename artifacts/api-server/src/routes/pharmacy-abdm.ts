// SCOPE: parent — ABDM ABHA links / e-prescriptions / consents are keyed by
// patient_id. Writes are scoped via patientInScope; reads are RBAC-gated.
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { patientInScope } from "../lib/branch-scope";

const router = Router();
router.use("/pharmacy/abdm", requireAuth, requirePharmacyAccess("abdm"));

router.get("/pharmacy/abdm/dashboard", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const [links, epres, consents] = await Promise.all([
      db.execute(sql`SELECT count(*) as total, count(*) FILTER (WHERE link_status='active') as active FROM abdm_patient_links`),
      db.execute(sql`SELECT count(*) as total, count(*) FILTER (WHERE status='received') as received, count(*) FILTER (WHERE status='verified') as verified, count(*) FILTER (WHERE status='linked_to_prescription') as linked, count(*) FILTER (WHERE status='rejected') as rejected FROM eprescriptions_received`),
      db.execute(sql`SELECT count(*) as total, count(*) FILTER (WHERE status='granted') as granted, count(*) FILTER (WHERE status='requested') as pending, count(*) FILTER (WHERE status='revoked' OR status='expired' OR status='denied') as inactive FROM consent_artefacts`),
    ]);
    const totalPatients = await db.execute(sql`SELECT count(*) as total FROM patients`);
    res.json({
      links: links.rows[0],
      eprescriptions: epres.rows[0],
      consents: consents.rows[0],
      total_patients: totalPatients.rows[0]?.total || 0,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/abdm/patient-links", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, search } = req.query;
    const parts = [sql`SELECT l.*, (p.first_name || ' ' || p.last_name) as patient_name, p.mrn FROM abdm_patient_links l LEFT JOIN patients p ON l.patient_id = p.id`];
    const conditions: any[] = [];
    if (status && status !== "all") conditions.push(sql`l.link_status = ${status}`);
    if (search) conditions.push(sql`(l.abha_id ILIKE ${'%' + search + '%'} OR l.abha_address ILIKE ${'%' + search + '%'} OR (p.first_name || ' ' || p.last_name) ILIKE ${'%' + search + '%'})`);
    if (conditions.length > 0) { parts.push(sql`WHERE`); parts.push(sql.join(conditions, sql` AND `)); }
    parts.push(sql`ORDER BY l.created_at DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/abdm/patient-links", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { patient_id, abha_id, abha_address, consent_given, consent_expiry } = req.body;
    if (!patient_id || !abha_id) return res.status(400).json({ error: "patient_id and abha_id required" });
    if (!(await patientInScope(req, res, patient_id))) return;
    const result = await db.execute(sql`
      INSERT INTO abdm_patient_links (patient_id, abha_id, abha_address, consent_given, consent_expiry, link_status)
      VALUES (${patient_id}, ${abha_id}, ${abha_address || null}, ${consent_given || false}, ${consent_expiry || null}, 'active')
      RETURNING *
    `);
    return res.json({ message: "ABHA linked", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/pharmacy/abdm/patient-links/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const fields = req.body;
    const setParts: any[] = [];
    if (fields.abha_id !== undefined) setParts.push(sql`abha_id = ${fields.abha_id}`);
    if (fields.abha_address !== undefined) setParts.push(sql`abha_address = ${fields.abha_address}`);
    if (fields.consent_given !== undefined) setParts.push(sql`consent_given = ${fields.consent_given}`);
    if (fields.consent_expiry !== undefined) setParts.push(sql`consent_expiry = ${fields.consent_expiry}`);
    if (fields.link_status !== undefined) setParts.push(sql`link_status = ${fields.link_status}`);
    setParts.push(sql`updated_at = NOW()`);
    if (setParts.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE abdm_patient_links SET ${sql.join(setParts, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/abdm/eprescriptions", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, source, search } = req.query;
    const parts = [sql`SELECT e.*, (p.first_name || ' ' || p.last_name) as patient_name, p.mrn FROM eprescriptions_received e LEFT JOIN patients p ON e.patient_id = p.id`];
    const conditions: any[] = [];
    if (status && status !== "all") conditions.push(sql`e.status = ${status}`);
    if (source && source !== "all") conditions.push(sql`e.source = ${source}`);
    if (search) conditions.push(sql`(e.doctor_name ILIKE ${'%' + search + '%'} OR e.eprescription_id ILIKE ${'%' + search + '%'} OR (p.first_name || ' ' || p.last_name) ILIKE ${'%' + search + '%'})`);
    if (conditions.length > 0) { parts.push(sql`WHERE`); parts.push(sql.join(conditions, sql` AND `)); }
    parts.push(sql`ORDER BY e.received_at DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/abdm/eprescriptions", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { source, eprescription_id, fhir_resource_id, prescription_content, patient_id, doctor_name, doctor_hpr_id, notes } = req.body;
    if (!source) return res.status(400).json({ error: "source required" });
    if (patient_id && !(await patientInScope(req, res, patient_id))) return;
    const result = await db.execute(sql`
      INSERT INTO eprescriptions_received (source, eprescription_id, fhir_resource_id, prescription_content, patient_id, doctor_name, doctor_hpr_id, notes)
      VALUES (${source}, ${eprescription_id || null}, ${fhir_resource_id || null}, ${JSON.stringify(prescription_content || {})}, ${patient_id || null}, ${doctor_name || null}, ${doctor_hpr_id || null}, ${notes || null})
      RETURNING *
    `);
    return res.json({ message: "e-Prescription received", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/pharmacy/abdm/eprescriptions/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const fields = req.body;
    const setParts: any[] = [];
    if (fields.status !== undefined) setParts.push(sql`status = ${fields.status}`);
    if (fields.verified_by !== undefined) { setParts.push(sql`verified_by = ${fields.verified_by}`); setParts.push(sql`verified_at = NOW()`); }
    if (fields.patient_id !== undefined) setParts.push(sql`patient_id = ${fields.patient_id}`);
    if (fields.rejection_reason !== undefined) setParts.push(sql`rejection_reason = ${fields.rejection_reason}`);
    if (fields.notes !== undefined) setParts.push(sql`notes = ${fields.notes}`);
    setParts.push(sql`updated_at = NOW()`);
    if (setParts.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE eprescriptions_received SET ${sql.join(setParts, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/abdm/consents", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, patient_id } = req.query;
    const parts = [sql`SELECT c.*, (p.first_name || ' ' || p.last_name) as patient_name, p.mrn FROM consent_artefacts c LEFT JOIN patients p ON c.patient_id = p.id`];
    const conditions: any[] = [];
    if (status && status !== "all") conditions.push(sql`c.status = ${status}`);
    if (patient_id) conditions.push(sql`c.patient_id = ${Number(patient_id)}`);
    if (conditions.length > 0) { parts.push(sql`WHERE`); parts.push(sql.join(conditions, sql` AND `)); }
    parts.push(sql`ORDER BY c.created_at DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/abdm/consents", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { patient_id, purpose, hi_types, consent_id, valid_from, valid_to, notes } = req.body;
    if (!patient_id || !purpose) return res.status(400).json({ error: "patient_id and purpose required" });
    if (!(await patientInScope(req, res, patient_id))) return;
    const result = await db.execute(sql`
      INSERT INTO consent_artefacts (patient_id, purpose, hi_types, consent_id, valid_from, valid_to, notes, status)
      VALUES (${patient_id}, ${purpose}, ${JSON.stringify(hi_types || [])}, ${consent_id || null}, ${valid_from || null}, ${valid_to || null}, ${notes || null}, 'requested')
      RETURNING *
    `);
    return res.json({ message: "Consent requested", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/pharmacy/abdm/consents/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const fields = req.body;
    const setParts: any[] = [];
    if (fields.status !== undefined) {
      setParts.push(sql`status = ${fields.status}`);
      if (fields.status === "granted") setParts.push(sql`granted_at = NOW()`);
    }
    if (fields.valid_from !== undefined) setParts.push(sql`valid_from = ${fields.valid_from}`);
    if (fields.valid_to !== undefined) setParts.push(sql`valid_to = ${fields.valid_to}`);
    if (fields.notes !== undefined) setParts.push(sql`notes = ${fields.notes}`);
    setParts.push(sql`updated_at = NOW()`);
    if (setParts.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE consent_artefacts SET ${sql.join(setParts, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/abdm/reports/adoption", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT 
        (SELECT count(*) FROM patients) as total_patients,
        (SELECT count(DISTINCT patient_id) FROM abdm_patient_links WHERE link_status='active') as linked_patients,
        (SELECT count(*) FROM eprescriptions_received) as total_eprescriptions,
        (SELECT count(*) FROM eprescriptions_received WHERE source != 'manual_upload') as digital_prescriptions,
        (SELECT count(*) FROM eprescriptions_received WHERE source = 'telemedicine') as telemedicine_prescriptions,
        (SELECT count(*) FROM consent_artefacts WHERE status = 'granted') as active_consents
    `);
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/abdm/reports/eprescription-sources", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT source, count(*) as count, 
        count(*) FILTER (WHERE status='verified' OR status='linked_to_prescription') as verified_count
      FROM eprescriptions_received
      GROUP BY source ORDER BY count DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/abdm/reports/telemedicine-compliance", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT e.id, e.doctor_name, e.doctor_hpr_id, e.status, e.received_at, e.verified_at,
        (p.first_name || ' ' || p.last_name) as patient_name, p.mrn,
        e.prescription_content
      FROM eprescriptions_received e
      LEFT JOIN patients p ON e.patient_id = p.id
      WHERE e.source = 'telemedicine'
      ORDER BY e.received_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/abdm/verify-abha", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { abha_id } = req.body;
    if (!abha_id) return res.status(400).json({ error: "abha_id required" });
    const valid = /^\d{2}-\d{4}-\d{4}-\d{4}$/.test(abha_id);
    return res.json({ abha_id, valid, message: valid ? "ABHA ID format valid" : "Invalid ABHA ID format (expected XX-XXXX-XXXX-XXXX)" });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/abdm/parse-fhir", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { fhir_content } = req.body;
    if (!fhir_content) return res.status(400).json({ error: "fhir_content required" });
    const content = typeof fhir_content === "string" ? JSON.parse(fhir_content) : fhir_content;
    const medications: any[] = [];
    const entries = content.entry || [content];
    for (const entry of entries) {
      const resource = entry.resource || entry;
      if (resource.resourceType === "MedicationRequest") {
        medications.push({
          drug_name: resource.medicationCodeableConcept?.text || resource.medicationCodeableConcept?.coding?.[0]?.display || "Unknown",
          dosage: resource.dosageInstruction?.[0]?.text || "",
          frequency: resource.dosageInstruction?.[0]?.timing?.code?.text || "",
          route: resource.dosageInstruction?.[0]?.route?.text || "",
          quantity: resource.dispenseRequest?.quantity?.value || null,
          duration: resource.dosageInstruction?.[0]?.timing?.repeat?.boundsDuration?.value || null,
          duration_unit: resource.dosageInstruction?.[0]?.timing?.repeat?.boundsDuration?.unit || "days",
          notes: resource.note?.[0]?.text || "",
        });
      }
    }
    return res.json({ parsed: true, medication_count: medications.length, medications });
  } catch (e: any) { return res.status(400).json({ error: "Failed to parse FHIR: " + e.message }); }
});

export default router;
