import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveRequestBranchScope, branchScopeRawClause, isBranchAllowed } from "../lib/branch-scope";
import { paramId } from "../lib/query";

const router = Router();
router.use("/pharmacy/lasa", requireAuth, requirePharmacyAccess("lasa"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

let lasaReady = false;
async function bootstrapLasaTables() {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS lasa_pairs (
        id SERIAL PRIMARY KEY,
        drug_a_id INTEGER REFERENCES drug_master(id),
        drug_b_id INTEGER REFERENCES drug_master(id),
        drug_a_name VARCHAR(255) NOT NULL,
        drug_b_name VARCHAR(255) NOT NULL,
        drug_a_tallman VARCHAR(255) NOT NULL,
        drug_b_tallman VARCHAR(255) NOT NULL,
        similarity_type VARCHAR(20) NOT NULL DEFAULT 'both' CHECK (similarity_type IN ('look-alike','sound-alike','both')),
        risk_level VARCHAR(10) NOT NULL DEFAULT 'medium' CHECK (risk_level IN ('high','medium')),
        source VARCHAR(50) DEFAULT 'WHO',
        notes TEXT,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_lasa_pairs_drug_a ON lasa_pairs(drug_a_name)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_lasa_pairs_drug_b ON lasa_pairs(drug_b_name)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_lasa_pairs_active ON lasa_pairs(is_active)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_lasa_pairs_risk ON lasa_pairs(risk_level)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_lasa_pairs_drug_a_id ON lasa_pairs(drug_a_id)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_lasa_pairs_drug_b_id ON lasa_pairs(drug_b_id)`);

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS lasa_incidents (
        id SERIAL PRIMARY KEY,
        lasa_pair_id INTEGER REFERENCES lasa_pairs(id),
        incident_type VARCHAR(20) NOT NULL DEFAULT 'near_miss' CHECK (incident_type IN ('near_miss','error')),
        intended_drug_name VARCHAR(255) NOT NULL,
        picked_drug_name VARCHAR(255) NOT NULL,
        intended_drug_id INTEGER REFERENCES drug_master(id),
        picked_drug_id INTEGER REFERENCES drug_master(id),
        stage_caught VARCHAR(50) NOT NULL DEFAULT 'dispensing' CHECK (stage_caught IN ('ordering','picking','dispensing','administration','patient_report')),
        branch_id INTEGER,
        reported_by VARCHAR(255) NOT NULL,
        patient_harmed BOOLEAN DEFAULT false,
        severity VARCHAR(20) DEFAULT 'none' CHECK (severity IN ('none','minor','moderate','major','catastrophic')),
        root_cause TEXT,
        corrective_action TEXT,
        status VARCHAR(20) DEFAULT 'reported' CHECK (status IN ('reported','investigating','resolved','closed')),
        incident_date DATE NOT NULL DEFAULT CURRENT_DATE,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_lasa_incidents_type ON lasa_incidents(incident_type)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_lasa_incidents_date ON lasa_incidents(incident_date)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_lasa_incidents_status ON lasa_incidents(status)`);

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS lasa_verifications (
        id SERIAL PRIMARY KEY,
        order_id INTEGER NOT NULL,
        lasa_pair_id INTEGER NOT NULL REFERENCES lasa_pairs(id),
        verified_by VARCHAR(255) NOT NULL,
        verifier_barcode VARCHAR(255) NOT NULL,
        first_pharmacist VARCHAR(255),
        verified_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await db.execute(sql`ALTER TABLE lasa_verifications ADD COLUMN IF NOT EXISTS first_pharmacist VARCHAR(255)`);

    await db.execute(sql`ALTER TABLE dispense_orders ADD COLUMN IF NOT EXISTS prepared_by_id INTEGER`);

    lasaReady = true;
    console.log("LASA tables bootstrapped successfully");

    const existing = await db.execute(sql`SELECT count(*) as cnt FROM lasa_pairs`);
    if (parseInt((existing.rows[0] as any).cnt) === 0) {
      console.log("No LASA pairs found, auto-seeding standard pairs...");
      let inserted = 0;
      for (const pair of SEED_LASA_PAIRS) {
        const drugA = await db.execute(sql`SELECT id FROM drug_master WHERE generic_name ILIKE ${pair.a} OR brand_name ILIKE ${pair.a} LIMIT 1`);
        const drugB = await db.execute(sql`SELECT id FROM drug_master WHERE generic_name ILIKE ${pair.b} OR brand_name ILIKE ${pair.b} LIMIT 1`);
        await db.execute(sql`
          INSERT INTO lasa_pairs (drug_a_id, drug_b_id, drug_a_name, drug_b_name, drug_a_tallman, drug_b_tallman,
            similarity_type, risk_level, source)
          VALUES (${drugA.rows[0] ? (drugA.rows[0] as any).id : null}, ${drugB.rows[0] ? (drugB.rows[0] as any).id : null},
            ${pair.a}, ${pair.b}, ${pair.at}, ${pair.bt}, ${pair.type}, ${pair.risk}, ${pair.source})
        `);
        inserted++;
      }
      console.log(`Auto-seeded ${inserted} LASA pairs`);
    }
  } catch (err) {
    console.error("Failed to bootstrap LASA tables:", err);
  }
}

bootstrapLasaTables();

router.use("/pharmacy/lasa", (req, res, next) => {
  if (!lasaReady) { res.status(503).json({ error: "LASA module is still initializing. Please try again shortly." }); return; }
  next();
});

router.get("/pharmacy/lasa/pairs", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const search = req.query.search as string | undefined;
  const riskLevel = req.query.riskLevel as string | undefined;
  const similarityType = req.query.similarityType as string | undefined;
  const activeOnly = req.query.activeOnly !== "false";
  try {
    const conds: any[] = [];
    if (activeOnly) conds.push(sql`lp.is_active = true`);
    if (search) conds.push(sql`(lp.drug_a_name ILIKE ${'%' + search + '%'} OR lp.drug_b_name ILIKE ${'%' + search + '%'})`);
    if (riskLevel) conds.push(sql`lp.risk_level = ${riskLevel}`);
    if (similarityType) conds.push(sql`lp.similarity_type = ${similarityType}`);
    const where = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`
      SELECT lp.*,
        da.brand_name as drug_a_brand, da.generic_name as drug_a_generic, da.strength as drug_a_strength,
        db2.brand_name as drug_b_brand, db2.generic_name as drug_b_generic, db2.strength as drug_b_strength
      FROM lasa_pairs lp
      LEFT JOIN drug_master da ON da.id = lp.drug_a_id
      LEFT JOIN drug_master db2 ON db2.id = lp.drug_b_id
      ${where}
      ORDER BY lp.risk_level DESC, lp.drug_a_name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/lasa/pairs/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const result = await db.execute(sql`
      SELECT lp.*,
        da.brand_name as drug_a_brand, da.generic_name as drug_a_generic,
        db2.brand_name as drug_b_brand, db2.generic_name as drug_b_generic
      FROM lasa_pairs lp
      LEFT JOIN drug_master da ON da.id = lp.drug_a_id
      LEFT JOIN drug_master db2 ON db2.id = lp.drug_b_id
      WHERE lp.id = ${id}
    `);
    if (!result.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/lasa/pairs", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    drugAId: z.number().nullable().optional(),
    drugBId: z.number().nullable().optional(),
    drugAName: z.string().min(1),
    drugBName: z.string().min(1),
    drugATallman: z.string().min(1),
    drugBTallman: z.string().min(1),
    similarityType: z.enum(["look-alike", "sound-alike", "both"]).default("both"),
    riskLevel: z.enum(["high", "medium"]).default("medium"),
    source: z.string().optional(),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO lasa_pairs (drug_a_id, drug_b_id, drug_a_name, drug_b_name, drug_a_tallman, drug_b_tallman,
        similarity_type, risk_level, source, notes)
      VALUES (${d.drugAId || null}, ${d.drugBId || null}, ${d.drugAName}, ${d.drugBName},
        ${d.drugATallman}, ${d.drugBTallman}, ${d.similarityType}, ${d.riskLevel},
        ${d.source || 'manual'}, ${d.notes || null})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/lasa/pairs/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    drugAId: z.number().nullable().optional(),
    drugBId: z.number().nullable().optional(),
    drugAName: z.string().optional(),
    drugBName: z.string().optional(),
    drugATallman: z.string().optional(),
    drugBTallman: z.string().optional(),
    similarityType: z.enum(["look-alike", "sound-alike", "both"]).optional(),
    riskLevel: z.enum(["high", "medium"]).optional(),
    source: z.string().optional(),
    notes: z.string().optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const fieldMap: Record<string, string> = {
      drugAId: "drug_a_id", drugBId: "drug_b_id", drugAName: "drug_a_name", drugBName: "drug_b_name",
      drugATallman: "drug_a_tallman", drugBTallman: "drug_b_tallman",
      similarityType: "similarity_type", riskLevel: "risk_level", source: "source",
      notes: "notes", isActive: "is_active",
    };
    const sets: any[] = [sql`updated_at = now()`];
    for (const [key, col] of Object.entries(fieldMap)) {
      if ((body.data as any)[key] !== undefined) {
        sets.push(sql`${sql.identifier(col)} = ${(body.data as any)[key]}`);
      }
    }
    const result = await db.execute(sql`UPDATE lasa_pairs SET ${sql.join(sets, sql`, `)} WHERE id = ${id} RETURNING *`);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/lasa/pairs/:id/toggle", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const result = await db.execute(sql`
      UPDATE lasa_pairs SET is_active = NOT is_active, updated_at = now() WHERE id = ${id} RETURNING *
    `);
    if (!result.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/lasa/check-alert", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const drugId = req.query.drugId ? parseInt(req.query.drugId as string) : null;
  const drugName = req.query.drugName as string | undefined;
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : null;
  if (!drugId && !drugName) { res.status(400).json({ error: "drugId or drugName required" }); return; }
  try {
    let conds: any[];
    if (drugId) {
      conds = [sql`(lp.drug_a_id = ${drugId} OR lp.drug_b_id = ${drugId})`];
    } else {
      conds = [sql`(lp.drug_a_name ILIKE ${'%' + drugName + '%'} OR lp.drug_b_name ILIKE ${'%' + drugName + '%'})`];
    }
    conds.push(sql`lp.is_active = true`);
    if (branchId) {
      conds.push(sql`(
        EXISTS (SELECT 1 FROM drug_rack_mapping drm WHERE drm.drug_master_id = lp.drug_a_id AND drm.branch_id = ${branchId})
        OR EXISTS (SELECT 1 FROM drug_rack_mapping drm WHERE drm.drug_master_id = lp.drug_b_id AND drm.branch_id = ${branchId})
        OR lp.drug_a_id IS NULL OR lp.drug_b_id IS NULL
      )`);
    }
    const where = sql`WHERE ${sql.join(conds, sql` AND `)}`;
    const rows = await db.execute(sql`
      SELECT lp.*,
        da.brand_name as drug_a_brand, db2.brand_name as drug_b_brand
      FROM lasa_pairs lp
      LEFT JOIN drug_master da ON da.id = lp.drug_a_id
      LEFT JOIN drug_master db2 ON db2.id = lp.drug_b_id
      ${where}
    `);
    const alerts = rows.rows.map((pair: any) => {
      const isA = drugId ? pair.drug_a_id === drugId : (pair.drug_a_name || '').toLowerCase().includes((drugName || '').toLowerCase());
      return {
        pairId: pair.id,
        riskLevel: pair.risk_level,
        similarityType: pair.similarity_type,
        currentDrug: isA ? pair.drug_a_name : pair.drug_b_name,
        currentDrugTallman: isA ? pair.drug_a_tallman : pair.drug_b_tallman,
        confusableDrug: isA ? pair.drug_b_name : pair.drug_a_name,
        confusableDrugTallman: isA ? pair.drug_b_tallman : pair.drug_a_tallman,
        confusableDrugId: isA ? pair.drug_b_id : pair.drug_a_id,
        requiresSecondVerification: pair.risk_level === 'high',
        notes: pair.notes,
      };
    });
    res.json({ hasAlerts: alerts.length > 0, alerts });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/lasa/check-rack-adjacency", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const drugId = req.query.drugId ? parseInt(req.query.drugId as string) : null;
  const rackCode = req.query.rackCode as string | undefined;
  const shelf = req.query.shelf as string | undefined;
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : null;
  if (!drugId) { res.status(400).json({ error: "drugId required" }); return; }
  try {
    const pairs = await db.execute(sql`
      SELECT lp.*, 
        CASE WHEN lp.drug_a_id = ${drugId} THEN lp.drug_b_id ELSE lp.drug_a_id END as paired_drug_id,
        CASE WHEN lp.drug_a_id = ${drugId} THEN lp.drug_b_name ELSE lp.drug_a_name END as paired_drug_name
      FROM lasa_pairs lp
      WHERE (lp.drug_a_id = ${drugId} OR lp.drug_b_id = ${drugId}) AND lp.is_active = true
    `);
    if (pairs.rows.length === 0) { res.json({ hasWarning: false, warnings: [] }); return; }

    const warnings: any[] = [];
    for (const pair of pairs.rows as any[]) {
      if (!pair.paired_drug_id) continue;
      const locs = await db.execute(sql`
        SELECT drm.*, rl.rack_code, rl.shelf, rl.bin
        FROM drug_rack_mapping drm
        JOIN rack_locations rl ON rl.id = drm.rack_location_id
        WHERE drm.drug_master_id = ${pair.paired_drug_id}
        ${branchId ? sql`AND drm.branch_id = ${branchId}` : sql``}
      `);
      for (const loc of locs.rows as any[]) {
        if (rackCode && loc.rack_code === rackCode) {
          const extractShelfNum = (s: string): number => { const m = (s || '').match(/(\d+)/); return m ? parseInt(m[1]) : -999; };
          const proposedShelfNum = extractShelfNum(shelf || '');
          const existingShelfNum = extractShelfNum(loc.shelf || '');
          const gap = Math.abs(proposedShelfNum - existingShelfNum);
          if (gap < 2) {
            warnings.push({
              pairedDrug: pair.paired_drug_name,
              pairedDrugId: pair.paired_drug_id,
              pairedLocation: `${loc.rack_code}-${loc.shelf}-${loc.bin}`,
              proposedLocation: `${rackCode}-${shelf}`,
              shelfGap: gap,
              riskLevel: pair.risk_level,
              message: `LASA pair "${pair.paired_drug_name}" is on shelf ${loc.shelf} of the same rack. Minimum 2-shelf gap recommended.`,
            });
          }
        }
      }
    }
    res.json({ hasWarning: warnings.length > 0, warnings });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/lasa/incidents", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const status = req.query.status as string | undefined;
  const incidentType = req.query.incidentType as string | undefined;
  const limit = Math.min(parseInt(req.query.limit as string) || 100, 500);
  try {
    const scope = resolveRequestBranchScope(req);
    const conds: any[] = [sql`(li.branch_id IS NULL OR ${sql.raw(branchScopeRawClause(scope, "li.branch_id"))})`];
    if (status) conds.push(sql`li.status = ${status}`);
    if (incidentType) conds.push(sql`li.incident_type = ${incidentType}`);
    const where = sql`WHERE ${sql.join(conds, sql` AND `)}`;
    const rows = await db.execute(sql`
      SELECT li.*, lp.drug_a_name as pair_drug_a, lp.drug_b_name as pair_drug_b,
        lp.risk_level as pair_risk_level
      FROM lasa_incidents li
      LEFT JOIN lasa_pairs lp ON lp.id = li.lasa_pair_id
      ${where}
      ORDER BY li.created_at DESC
      LIMIT ${limit}
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/lasa/incidents", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    lasaPairId: z.number().nullable().optional(),
    incidentType: z.enum(["near_miss", "error"]),
    intendedDrugName: z.string().min(1),
    pickedDrugName: z.string().min(1),
    intendedDrugId: z.number().nullable().optional(),
    pickedDrugId: z.number().nullable().optional(),
    stageCaught: z.enum(["ordering", "picking", "dispensing", "administration", "patient_report"]).default("dispensing"),
    branchId: z.number().nullable().optional(),
    reportedBy: z.string().min(1),
    patientHarmed: z.boolean().optional(),
    severity: z.enum(["none", "minor", "moderate", "major", "catastrophic"]).optional(),
    rootCause: z.string().optional(),
    correctiveAction: z.string().optional(),
    incidentDate: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const scope = resolveRequestBranchScope(req);
    if (d.branchId && !isBranchAllowed(scope, d.branchId)) { res.status(403).json({ error: "Branch not allowed" }); return; }
    const result = await db.execute(sql`
      INSERT INTO lasa_incidents (lasa_pair_id, incident_type, intended_drug_name, picked_drug_name,
        intended_drug_id, picked_drug_id, stage_caught, branch_id, reported_by,
        patient_harmed, severity, root_cause, corrective_action, incident_date)
      VALUES (${d.lasaPairId || null}, ${d.incidentType}, ${d.intendedDrugName}, ${d.pickedDrugName},
        ${d.intendedDrugId || null}, ${d.pickedDrugId || null}, ${d.stageCaught},
        ${d.branchId || null}, ${d.reportedBy}, ${d.patientHarmed || false},
        ${d.severity || 'none'}, ${d.rootCause || null}, ${d.correctiveAction || null},
        ${d.incidentDate || new Date().toISOString().split('T')[0]})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/lasa/incidents/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    status: z.enum(["reported", "investigating", "resolved", "closed"]).optional(),
    rootCause: z.string().optional(),
    correctiveAction: z.string().optional(),
    severity: z.enum(["none", "minor", "moderate", "major", "catastrophic"]).optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const sets: any[] = [sql`updated_at = now()`];
    if (body.data.status !== undefined) sets.push(sql`status = ${body.data.status}`);
    if (body.data.rootCause !== undefined) sets.push(sql`root_cause = ${body.data.rootCause}`);
    if (body.data.correctiveAction !== undefined) sets.push(sql`corrective_action = ${body.data.correctiveAction}`);
    if (body.data.severity !== undefined) sets.push(sql`severity = ${body.data.severity}`);
    const result = await db.execute(sql`UPDATE lasa_incidents SET ${sql.join(sets, sql`, `)} WHERE id = ${id} RETURNING *`);
    if (!result.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/lasa/incidents/monthly-trend", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const months = parseInt(req.query.months as string) || 12;
  try {
    const rows = await db.execute(sql`
      SELECT 
        EXTRACT(YEAR FROM incident_date)::int as year,
        EXTRACT(MONTH FROM incident_date)::int as month,
        COUNT(*) as total_incidents,
        COUNT(*) FILTER (WHERE incident_type = 'near_miss') as near_misses,
        COUNT(*) FILTER (WHERE incident_type = 'error') as errors,
        COUNT(*) FILTER (WHERE patient_harmed = true) as patient_harmed_count,
        COUNT(*) FILTER (WHERE stage_caught = 'ordering') as caught_ordering,
        COUNT(*) FILTER (WHERE stage_caught = 'picking') as caught_picking,
        COUNT(*) FILTER (WHERE stage_caught = 'dispensing') as caught_dispensing,
        COUNT(*) FILTER (WHERE stage_caught = 'administration') as caught_administration,
        COUNT(*) FILTER (WHERE stage_caught = 'patient_report') as caught_patient_report
      FROM lasa_incidents
      WHERE incident_date >= CURRENT_DATE - make_interval(months => ${months})
      GROUP BY EXTRACT(YEAR FROM incident_date), EXTRACT(MONTH FROM incident_date)
      ORDER BY year DESC, month DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/lasa/segregation-compliance", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT lp.id as pair_id, lp.drug_a_name, lp.drug_b_name, lp.risk_level,
        lp.drug_a_tallman, lp.drug_b_tallman,
        rla.rack_code as drug_a_rack, rla.shelf as drug_a_shelf, rla.bin as drug_a_bin,
        rlb.rack_code as drug_b_rack, rlb.shelf as drug_b_shelf, rlb.bin as drug_b_bin,
        CASE 
          WHEN rla.rack_code = rlb.rack_code AND COALESCE(NULLIF(regexp_replace(rla.shelf, '[^0-9]', '', 'g'), ''), '0') ~ '^\d+$'
            AND COALESCE(NULLIF(regexp_replace(rlb.shelf, '[^0-9]', '', 'g'), ''), '0') ~ '^\d+$'
            THEN ABS(CAST(COALESCE(NULLIF(regexp_replace(rla.shelf, '[^0-9]', '', 'g'), ''), '0') AS INTEGER)
              - CAST(COALESCE(NULLIF(regexp_replace(rlb.shelf, '[^0-9]', '', 'g'), ''), '0') AS INTEGER))
          ELSE NULL
        END as shelf_gap,
        CASE
          WHEN rla.rack_code = rlb.rack_code AND COALESCE(NULLIF(regexp_replace(rla.shelf, '[^0-9]', '', 'g'), ''), '0') ~ '^\d+$'
            AND COALESCE(NULLIF(regexp_replace(rlb.shelf, '[^0-9]', '', 'g'), ''), '0') ~ '^\d+$'
            AND ABS(CAST(COALESCE(NULLIF(regexp_replace(rla.shelf, '[^0-9]', '', 'g'), ''), '0') AS INTEGER)
              - CAST(COALESCE(NULLIF(regexp_replace(rlb.shelf, '[^0-9]', '', 'g'), ''), '0') AS INTEGER)) < 2
            THEN 'non_compliant'
          WHEN rla.rack_code = rlb.rack_code THEN 'same_rack_unknown_shelf'
          ELSE 'compliant'
        END as compliance_status
      FROM lasa_pairs lp
      JOIN drug_rack_mapping drma ON drma.drug_master_id = lp.drug_a_id
      JOIN rack_locations rla ON rla.id = drma.rack_location_id
      JOIN drug_rack_mapping drmb ON drmb.drug_master_id = lp.drug_b_id
      JOIN rack_locations rlb ON rlb.id = drmb.rack_location_id
      WHERE lp.is_active = true
        AND rla.rack_code = rlb.rack_code
      ORDER BY 
        compliance_status ASC,
        lp.risk_level DESC
    `);
    const nonCompliant = (rows.rows as any[]).filter(r => r.compliance_status === 'non_compliant');
    res.json({
      totalPairsChecked: rows.rows.length,
      nonCompliantCount: nonCompliant.length,
      compliantCount: rows.rows.length - nonCompliant.length,
      pairs: rows.rows,
    });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/lasa/printable-list", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT drug_a_name, drug_b_name, drug_a_tallman, drug_b_tallman,
        similarity_type, risk_level, source, notes
      FROM lasa_pairs
      WHERE is_active = true
      ORDER BY risk_level DESC, drug_a_name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

const SEED_LASA_PAIRS = [
  { a: "Hydroxyzine", b: "Hydralazine", at: "hydr**OXY**zine", bt: "hydr**ALA**zine", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Prednisolone", b: "Prednisone", at: "prednis**OL**one", bt: "prednis**ONE**", type: "both", risk: "high", source: "WHO" },
  { a: "Chlorpromazine", b: "Chlorpropamide", at: "chlorpro**MAZ**ine", bt: "chlorpro**PAM**ide", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Glipizide", b: "Glyburide", at: "gli**PIZ**ide", bt: "gly**BUR**ide", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Vinblastine", b: "Vincristine", at: "vin**BLAST**ine", bt: "vin**CRIST**ine", type: "both", risk: "high", source: "WHO" },
  { a: "Cerebra", b: "Celebrex", at: "**CEREB**ra", bt: "**CELEB**rex", type: "both", risk: "high", source: "WHO" },
  { a: "Losartan", b: "Lisinopril", at: "**LOS**artan", bt: "**LIS**inopril", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Metformin", b: "Metoprolol", at: "met**FORM**in", bt: "met**OPRO**lol", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Cephalexin", b: "Cefazolin", at: "ceph**ALEX**in", bt: "cef**AZOL**in", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Dopamine", b: "Dobutamine", at: "do**PAM**ine", bt: "do**BUT**amine", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Epinephrine", b: "Ephedrine", at: "epi**NEPH**rine", bt: "eph**EDR**ine", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Fentanyl", b: "Sufentanil", at: "**FENT**anyl", bt: "**SUFENT**anil", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Humalog", b: "Humulin", at: "huma**LOG**", bt: "humu**LIN**", type: "both", risk: "high", source: "WHO" },
  { a: "Lamivudine", b: "Lamotrigine", at: "lami**VUD**ine", bt: "lamo**TRIG**ine", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Clonazepam", b: "Clonidine", at: "clon**AZEP**am", bt: "clon**ID**ine", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Diazepam", b: "Diltiazem", at: "di**AZEP**am", bt: "dil**TIAZ**em", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Quinine", b: "Quinidine", at: "quin**INE**", bt: "quin**ID**ine", type: "both", risk: "high", source: "WHO" },
  { a: "Morphine", b: "Hydromorphone", at: "**MORPH**ine", bt: "hydro**MORPH**one", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Methotrexate", b: "Metolazone", at: "metho**TREX**ate", bt: "meto**LAZ**one", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Carbamazepine", b: "Oxcarbazepine", at: "**CARBA**mazepine", bt: "**OXCARBA**zepine", type: "both", risk: "medium", source: "WHO" },
  { a: "Amiodarone", b: "Amrinone", at: "ami**ODAR**one", bt: "ami**NR**one", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Azithromycin", b: "Erythromycin", at: "**AZI**thromycin", bt: "**ERY**thromycin", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Cyclophosphamide", b: "Cyclosporine", at: "cyclo**PHOSPH**amide", bt: "cyclo**SPOR**ine", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Dactinomycin", b: "Daptomycin", at: "dacti**NOM**ycin", bt: "dapto**MYC**in", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Clomipramine", b: "Clomiphene", at: "clomi**PRAM**ine", bt: "clomi**PHEN**e", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Acetazolamide", b: "Acetohexamide", at: "aceta**ZOLA**mide", bt: "aceto**HEXA**mide", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Cefotaxime", b: "Cefuroxime", at: "cefo**TAX**ime", bt: "cefu**ROX**ime", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Cisplatin", b: "Carboplatin", at: "**CIS**platin", bt: "**CARBO**platin", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Codeine", b: "Iodine", at: "**COD**eine", bt: "**IOD**ine", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Daunorubicin", b: "Doxorubicin", at: "**DAUNO**rubicin", bt: "**DOXO**rubicin", type: "both", risk: "high", source: "WHO" },
  { a: "Digoxin", b: "Doxepin", at: "di**GOX**in", bt: "do**XEP**in", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Enalapril", b: "Eldepryl", at: "en**ALAP**ril", bt: "el**DEPR**yl", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Fluoxetine", b: "Fluvoxamine", at: "flu**OXET**ine", bt: "fluv**OXAM**ine", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Glimepiride", b: "Glipizide", at: "gli**MEPIR**ide", bt: "gli**PIZ**ide", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Hydrocortisone", b: "Hydrocodone", at: "hydro**CORT**isone", bt: "hydro**COD**one", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Imipramine", b: "Desipramine", at: "**IMI**pramine", bt: "**DESI**pramine", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Lorazepam", b: "Alprazolam", at: "**LOR**azepam", bt: "**ALPR**azolam", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Methylprednisolone", b: "Medroxyprogesterone", at: "methyl**PRED**nisolone", bt: "medroxy**PROG**esterone", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Nifedipine", b: "Nimodipine", at: "ni**FED**ipine", bt: "ni**MOD**ipine", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Penicillamine", b: "Penicillin", at: "penicill**AMINE**", bt: "penicill**IN**", type: "both", risk: "high", source: "WHO" },
  { a: "Propranolol", b: "Propofol", at: "propra**NOL**ol", bt: "propo**FOL**", type: "sound-alike", risk: "high", source: "WHO" },
  { a: "Risperidone", b: "Ropinirole", at: "ris**PERID**one", bt: "ro**PINIR**ole", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Sulfadiazine", b: "Sulfasalazine", at: "sulfa**DIAZ**ine", bt: "sulfa**SALAZ**ine", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Terbinafine", b: "Terbutaline", at: "terbi**NAF**ine", bt: "terbu**TAL**ine", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Tramadol", b: "Trazodone", at: "tra**MAD**ol", bt: "tra**ZOD**one", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Valacyclovir", b: "Valganciclovir", at: "val**ACYCL**ovir", bt: "val**GANCICL**ovir", type: "both", risk: "high", source: "WHO" },
  { a: "Zolpidem", b: "Zaleplon", at: "**ZOLPI**dem", bt: "**ZALEP**lon", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Amitriptyline", b: "Nortriptyline", at: "**AMI**triptyline", bt: "**NOR**triptyline", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Bupropion", b: "Buspirone", at: "bu**PROP**ion", bt: "bu**SPIR**one", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Cefdinir", b: "Cefpodoxime", at: "cef**DIN**ir", bt: "cef**PODOX**ime", type: "sound-alike", risk: "medium", source: "WHO" },
  { a: "Ranitidine", b: "Rimantadine", at: "ran**ITID**ine", bt: "rim**ANTAD**ine", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Pantoprazole", b: "Rabeprazole", at: "**PANTO**prazole", bt: "**RABE**prazole", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Amlodipine", b: "Amiodarone", at: "am**LOD**ipine", bt: "ami**ODAR**one", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Atenolol", b: "Albuterol", at: "at**ENO**lol", bt: "al**BUTER**ol", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Clopidogrel", b: "Clorazepate", at: "clo**PIDOG**rel", bt: "clo**RAZEP**ate", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Duloxetine", b: "Fluoxetine", at: "**DUL**oxetine", bt: "**FLU**oxetine", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Escitalopram", b: "Citalopram", at: "**ES**citalopram", bt: "citalopram", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Gabapentin", b: "Gemfibrozil", at: "gaba**PENT**in", bt: "gem**FIBRO**zil", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Hydroxychloroquine", b: "Hydrocortisone", at: "hydroxy**CHLORO**quine", bt: "hydro**CORT**isone", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Ibuprofen", b: "Indomethacin", at: "ibu**PROF**en", bt: "indo**METH**acin", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Ketoconazole", b: "Ketorolac", at: "keto**CONAZ**ole", bt: "keto**ROL**ac", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Levetiracetam", b: "Levofloxacin", at: "leve**TIRACE**tam", bt: "levo**FLOXA**cin", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Montelukast", b: "Metoprolol", at: "monte**LUK**ast", bt: "meto**PROL**ol", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Naproxen", b: "Nebivolol", at: "na**PROX**en", bt: "ne**BIVOL**ol", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Omeprazole", b: "Esomeprazole", at: "omeprazole", bt: "**ES**omeprazole", type: "both", risk: "medium", source: "Indian" },
  { a: "Pioglitazone", b: "Rosiglitazone", at: "**PIO**glitazone", bt: "**ROSI**glitazone", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Quetiapine", b: "Olanzapine", at: "que**TIAP**ine", bt: "olan**ZAP**ine", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Ramipril", b: "Enalapril", at: "ram**IPR**il", bt: "enal**APR**il", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Sertraline", b: "Cetirizine", at: "ser**TRAL**ine", bt: "ceti**RIZ**ine", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Tamsulosin", b: "Terazosin", at: "tam**SULO**sin", bt: "tera**ZOS**in", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Venlafaxine", b: "Desvenlafaxine", at: "venlafaxine", bt: "**DES**venlafaxine", type: "both", risk: "medium", source: "Indian" },
  { a: "Warfarin", b: "Wortmannin", at: "**WAR**farin", bt: "**WORT**mannin", type: "sound-alike", risk: "high", source: "Indian" },
  { a: "Xylometazoline", b: "Oxymetazoline", at: "**XYLO**metazoline", bt: "**OXY**metazoline", type: "both", risk: "medium", source: "Indian" },
  { a: "Albendazole", b: "Mebendazole", at: "**AL**bendazole", bt: "**ME**bendazole", type: "both", risk: "medium", source: "Indian" },
  { a: "Ciprofloxacin", b: "Ofloxacin", at: "**CIPRO**floxacin", bt: "ofloxacin", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Domperidone", b: "Ondansetron", at: "dom**PERID**one", bt: "ondan**SETR**on", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Famotidine", b: "Ranitidine", at: "famo**TID**ine", bt: "rani**TID**ine", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Gentamicin", b: "Vancomycin", at: "genta**MIC**in", bt: "vanco**MYC**in", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Haloperidol", b: "Haldol", at: "halo**PERID**ol", bt: "hal**DOL**", type: "both", risk: "medium", source: "Indian" },
  { a: "Insulin Lispro", b: "Insulin Aspart", at: "insulin **LISPRO**", bt: "insulin **ASPART**", type: "both", risk: "high", source: "Indian" },
  { a: "Linezolid", b: "Lisinopril", at: "line**ZOL**id", bt: "lis**INOP**ril", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Metoclopramide", b: "Metoprolol", at: "meto**CLOPR**amide", bt: "meto**PROL**ol", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Nitrofurantoin", b: "Nitroglycerine", at: "nitro**FURANT**oin", bt: "nitro**GLYCER**ine", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Phenytoin", b: "Phenobarbital", at: "phen**YT**oin", bt: "pheno**BARB**ital", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Simvastatin", b: "Atorvastatin", at: "**SIM**vastatin", bt: "**ATOR**vastatin", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Tetracycline", b: "Doxycycline", at: "**TETRA**cycline", bt: "**DOXY**cycline", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Alprazolam", b: "Clonazepam", at: "**ALPR**azolam", bt: "**CLON**azepam", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Carvedilol", b: "Captopril", at: "carve**DIL**ol", bt: "capto**PR**il", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Diclofenac", b: "Diflunisal", at: "diclo**FEN**ac", bt: "diflu**NIS**al", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Esmolol", b: "Ethambutol", at: "es**MOL**ol", bt: "etham**BUT**ol", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Fluconazole", b: "Itraconazole", at: "**FLU**conazole", bt: "**ITRA**conazole", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Heparin", b: "Hespan", at: "hep**AR**in", bt: "hes**PAN**", type: "sound-alike", risk: "high", source: "Indian" },
  { a: "Isosorbide Mononitrate", b: "Isosorbide Dinitrate", at: "isosorbide **MONO**nitrate", bt: "isosorbide **DI**nitrate", type: "both", risk: "high", source: "Indian" },
  { a: "Midazolam", b: "Metazalone", at: "mi**DAZOL**am", bt: "meta**ZALON**e", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Prazosin", b: "Prednisolone", at: "pra**ZOS**in", bt: "pred**NISOL**one", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Tacrolimus", b: "Sirolimus", at: "**TACRO**limus", bt: "**SIRO**limus", type: "sound-alike", risk: "high", source: "Indian" },
  { a: "Acyclovir", b: "Ganciclovir", at: "**ACY**clovir", bt: "**GANCI**clovir", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Levocetirizine", b: "Cetirizine", at: "**LEVO**cetirizine", bt: "cetirizine", type: "both", risk: "medium", source: "Indian" },
  { a: "Telmisartan", b: "Valsartan", at: "**TELMI**sartan", bt: "**VAL**sartan", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Etoricoxib", b: "Celecoxib", at: "etori**COX**ib", bt: "cele**COX**ib", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Dexamethasone", b: "Desoximetasone", at: "dexa**METH**asone", bt: "desoxi**META**sone", type: "both", risk: "medium", source: "Indian" },
  { a: "Chloroquine", b: "Chlorpheniramine", at: "chloro**QU**ine", bt: "chlorphen**IRA**mine", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Ceftriaxone", b: "Cefixime", at: "cef**TRIAX**one", bt: "cef**IX**ime", type: "sound-alike", risk: "medium", source: "Indian" },
  { a: "Ampicillin", b: "Amoxicillin", at: "am**PIC**illin", bt: "am**OXIC**illin", type: "both", risk: "medium", source: "Indian" },
  { a: "Metronidazole", b: "Miconazole", at: "metro**NIDAZ**ole", bt: "mico**NAZ**ole", type: "sound-alike", risk: "medium", source: "Indian" },
];

router.post("/pharmacy/lasa/verify-high-risk", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    orderId: z.number(),
    pairId: z.number(),
    verifierBarcode: z.string().min(1),
    firstPharmacistId: z.number().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const pair = await db.execute(sql`SELECT * FROM lasa_pairs WHERE id = ${d.pairId} AND is_active = true`);
    if (!pair.rows[0]) { res.status(404).json({ error: "LASA pair not found" }); return; }
    if ((pair.rows[0] as any).risk_level !== 'high') { res.status(400).json({ error: "Not a high-risk pair" }); return; }

    const verifierLookup = await db.execute(sql`
      SELECT e.id, e.employee_code, e.first_name || ' ' || e.last_name AS full_name,
        e.specialization, d.name AS department_name, des.title AS designation
      FROM hr_employees e
      LEFT JOIN departments d ON e.department_id = d.id
      LEFT JOIN hr_designations des ON e.designation_id = des.id
      WHERE e.employee_code = ${d.verifierBarcode} AND e.date_of_leaving IS NULL
    `);
    if (verifierLookup.rows.length === 0) {
      res.status(400).json({ error: "Invalid barcode: no active staff member found with this employee code" });
      return;
    }
    const verifier = verifierLookup.rows[0] as any;

    const isPharmacist = [verifier.specialization, verifier.department_name, verifier.designation]
      .some(v => v && v.toLowerCase().includes('pharm'));
    if (!isPharmacist) {
      res.status(400).json({ error: "Only licensed pharmacist staff can verify LASA high-risk dispensing" });
      return;
    }

    if (d.firstPharmacistId && verifier.id === d.firstPharmacistId) {
      res.status(400).json({ error: "Second verifier must be a different pharmacist from the first" });
      return;
    }

    const orderRecord = await db.execute(sql`SELECT prepared_by, prepared_by_id FROM dispense_orders WHERE id = ${d.orderId}`);
    if (orderRecord.rows.length > 0) {
      const order = orderRecord.rows[0] as any;
      if (order.prepared_by_id && verifier.id === order.prepared_by_id) {
        res.status(400).json({ error: "Second verifier must be a different pharmacist from the one who prepared the order" });
        return;
      }
      if (!order.prepared_by_id && order.prepared_by && verifier.full_name.toLowerCase() === (order.prepared_by || '').toLowerCase()) {
        res.status(400).json({ error: "Second verifier must be a different pharmacist from the one who prepared the order" });
        return;
      }
    }

    const firstPharmacistValue = d.firstPharmacistId ? String(d.firstPharmacistId) : null;
    const result = await db.execute(sql`
      INSERT INTO lasa_verifications (order_id, lasa_pair_id, verified_by, verifier_barcode, first_pharmacist)
      VALUES (${d.orderId}, ${d.pairId}, ${verifier.full_name}, ${verifier.employee_code}, ${firstPharmacistValue})
      RETURNING *
    `);
    res.json({ verified: true, verification: result.rows[0], verifierName: verifier.full_name, verifierId: verifier.id });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/lasa/verification-status", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const orderId = req.query.orderId ? parseInt(req.query.orderId as string) : null;
  if (!orderId) { res.status(400).json({ error: "orderId required" }); return; }
  try {
    const rows = await db.execute(sql`
      SELECT lv.*, lp.drug_a_name, lp.drug_b_name, lp.risk_level
      FROM lasa_verifications lv
      JOIN lasa_pairs lp ON lp.id = lv.lasa_pair_id
      WHERE lv.order_id = ${orderId}
    `);
    const verifiedPairIds = (rows.rows as any[]).map(r => r.lasa_pair_id);
    res.json({ verifications: rows.rows, verifiedPairIds });
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/lasa/seed", requireAuth, requireRbac("pharmacy",null,null,"create"), async (_req, res) => {
  try {
    const existing = await db.execute(sql`SELECT count(*) as cnt FROM lasa_pairs`);
    if (parseInt((existing.rows[0] as any).cnt) > 0) {
      res.json({ message: "LASA pairs already seeded", count: parseInt((existing.rows[0] as any).cnt) });
      return;
    }

    let inserted = 0;
    for (const pair of SEED_LASA_PAIRS) {
      const drugA = await db.execute(sql`SELECT id FROM drug_master WHERE generic_name ILIKE ${pair.a} OR brand_name ILIKE ${pair.a} LIMIT 1`);
      const drugB = await db.execute(sql`SELECT id FROM drug_master WHERE generic_name ILIKE ${pair.b} OR brand_name ILIKE ${pair.b} LIMIT 1`);
      await db.execute(sql`
        INSERT INTO lasa_pairs (drug_a_id, drug_b_id, drug_a_name, drug_b_name, drug_a_tallman, drug_b_tallman,
          similarity_type, risk_level, source)
        VALUES (${drugA.rows[0] ? (drugA.rows[0] as any).id : null}, ${drugB.rows[0] ? (drugB.rows[0] as any).id : null},
          ${pair.a}, ${pair.b}, ${pair.at}, ${pair.bt}, ${pair.type}, ${pair.risk}, ${pair.source})
      `);
      inserted++;
    }
    res.json({ message: "LASA pairs seeded", count: inserted });
  } catch (err) { dbError(res, err); }
});

export default router;
