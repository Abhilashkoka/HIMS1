import { paramId } from "../lib/query";
import { assertPaidOrOverridden } from "../lib/payment-gate";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { verifyToken } from "../middleware/auth";
import { resolveRequestBranchScope, branchScopeSql } from "../lib/branch-scope";
import { assertBranchAllowed } from "../middleware/require-permission";

const router = Router();

function userPrimaryBranch(req: any): number | null {
  const u = req.user;
  if (!u) return null;
  if (u.role === "org_admin" || u.role === "super_admin") return u.branchId ?? null;
  const scope = resolveRequestBranchScope(req);
  if (Array.isArray(scope) && scope.length > 0) return scope[0];
  return u.branchId ?? null;
}
router.use("/pharmacy", requireAuth, requirePharmacyAccess("dispensing"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

async function resolveEmployeeIdFromToken(req: any): Promise<number | null> {
  try {
    const authHeader = req.headers?.authorization;
    if (!authHeader?.startsWith("Bearer ")) return null;
    const payload = verifyToken(authHeader.slice(7));
    const userResult = await db.execute(sql`
      SELECT au.employee_id, e.id as hr_employee_id
      FROM auth_users au
      LEFT JOIN hr_employees e ON e.employee_code = au.employee_id
      WHERE au.id = ${payload.userId}
    `);
    if (userResult.rows.length > 0) {
      return (userResult.rows[0] as any).hr_employee_id || null;
    }
  } catch (err) { /* token invalid or user not linked - not critical */ }
  return null;
}

router.get("/pharmacy/categories", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT c.*, p.name as parent_name,
        (SELECT count(*) FROM drug_master dm WHERE dm.drug_category_id = c.id) as drug_count
      FROM drug_categories c
      LEFT JOIN drug_categories p ON p.id = c.parent_category_id
      ORDER BY c.name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/categories", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    name: z.string().min(1),
    parentCategoryId: z.number().nullable().optional(),
    description: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const result = await db.execute(sql`
      INSERT INTO drug_categories (name, parent_category_id, description)
      VALUES (${body.data.name}, ${body.data.parentCategoryId || null}, ${body.data.description || null})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/categories/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    name: z.string().min(1).optional(),
    parentCategoryId: z.number().nullable().optional(),
    description: z.string().optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const sets: any[] = [];
    if (body.data.name !== undefined) sets.push(sql`name = ${body.data.name}`);
    if (body.data.parentCategoryId !== undefined) sets.push(sql`parent_category_id = ${body.data.parentCategoryId}`);
    if (body.data.description !== undefined) sets.push(sql`description = ${body.data.description}`);
    if (body.data.isActive !== undefined) sets.push(sql`is_active = ${body.data.isActive}`);
    if (sets.length === 0) { res.status(400).json({ error: "No fields to update" }); return; }
    const result = await db.execute(sql`UPDATE drug_categories SET ${sql.join(sets, sql`, `)} WHERE id = ${id} RETURNING *`);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/drugs", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const search = req.query.search as string | undefined;
  const categoryId = req.query.categoryId ? parseInt(req.query.categoryId as string) : undefined;
  const scheduleType = req.query.scheduleType as string | undefined;
  const formularyOnly = req.query.formularyOnly === "true";
  const dosageForm = req.query.dosageForm as string | undefined;
  try {
    const conds: any[] = [];
    if (search) conds.push(sql`(d.brand_name ILIKE ${'%' + search + '%'} OR d.generic_name ILIKE ${'%' + search + '%'} OR d.manufacturer ILIKE ${'%' + search + '%'})`);
    if (categoryId) conds.push(sql`d.drug_category_id = ${categoryId}`);
    if (scheduleType) conds.push(sql`d.schedule_type = ${scheduleType}`);
    if (formularyOnly) conds.push(sql`d.is_formulary = true`);
    if (dosageForm) conds.push(sql`d.dosage_form = ${dosageForm}`);
    const where = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`
      SELECT d.*, c.name as category_name,
        (SELECT json_agg(json_build_object('id', drm.id, 'rack_code', rl.rack_code, 'shelf', rl.shelf, 'bin', rl.bin, 'zone_type', rl.zone_type, 'primary_location', drm.primary_location))
         FROM drug_rack_mapping drm JOIN rack_locations rl ON rl.id = drm.rack_location_id
         WHERE drm.drug_master_id = d.id) as rack_locations
      FROM drug_master d
      LEFT JOIN drug_categories c ON c.id = d.drug_category_id
      ${where}
      ORDER BY d.brand_name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/drugs/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const result = await db.execute(sql`
      SELECT d.*, c.name as category_name
      FROM drug_master d
      LEFT JOIN drug_categories c ON c.id = d.drug_category_id
      WHERE d.id = ${id}
    `);
    if (!result.rows[0]) { res.status(404).json({ error: "Drug not found" }); return; }
    const interactions = await db.execute(sql`
      SELECT * FROM drug_interactions
      WHERE drug_a_generic ILIKE ${'%' + (result.rows[0] as any).generic_name + '%'}
         OR drug_b_generic ILIKE ${'%' + (result.rows[0] as any).generic_name + '%'}
    `);
    const racks = await db.execute(sql`
      SELECT drm.*, rl.rack_code, rl.shelf, rl.bin, rl.zone_type, b.name as branch_name
      FROM drug_rack_mapping drm
      JOIN rack_locations rl ON rl.id = drm.rack_location_id
      LEFT JOIN auth_branches b ON b.id = drm.branch_id
      WHERE drm.drug_master_id = ${id}
    `);
    const generics = await db.execute(sql`
      SELECT * FROM generic_brand_mapping
      WHERE generic_name = ${(result.rows[0] as any).generic_name}
    `);
    res.json({
      drug: result.rows[0],
      interactions: interactions.rows,
      rackLocations: racks.rows,
      genericBrands: generics.rows,
    });
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/drugs", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    brandName: z.string().min(1),
    genericName: z.string().min(1),
    manufacturer: z.string().optional(),
    drugCategoryId: z.number().nullable().optional(),
    dosageForm: z.enum(["tablet", "capsule", "syrup", "injection", "cream", "drops", "inhaler", "patch", "powder", "solution"]),
    strength: z.string().optional(),
    unitOfMeasure: z.string().optional(),
    hsnCode: z.string().optional(),
    gstRate: z.number().optional(),
    mrp: z.number().optional(),
    scheduleType: z.enum(["OTC", "G", "H", "H1", "X", "narcotic", "psychotropic"]).optional(),
    isHabitForming: z.boolean().optional(),
    isColdChain: z.boolean().optional(),
    storageCondition: z.string().optional(),
    reorderLevel: z.number().optional(),
    minStock: z.number().optional(),
    maxStock: z.number().optional(),
    isFormulary: z.boolean().optional(),
    formularyNotes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO drug_master (brand_name, generic_name, manufacturer, drug_category_id, dosage_form,
        strength, unit_of_measure, hsn_code, gst_rate, mrp, schedule_type, is_habit_forming,
        is_cold_chain, storage_condition, reorder_level, min_stock, max_stock, is_formulary, formulary_notes)
      VALUES (${d.brandName}, ${d.genericName}, ${d.manufacturer || null}, ${d.drugCategoryId || null},
        ${d.dosageForm}, ${d.strength || null}, ${d.unitOfMeasure || 'unit'}, ${d.hsnCode || null},
        ${String(d.gstRate || 0)}, ${String(d.mrp || 0)}, ${d.scheduleType || 'OTC'},
        ${d.isHabitForming || false}, ${d.isColdChain || false}, ${d.storageCondition || null},
        ${d.reorderLevel || 10}, ${d.minStock || 5}, ${d.maxStock || 500},
        ${d.isFormulary !== undefined ? d.isFormulary : true}, ${d.formularyNotes || null})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/drugs/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    brandName: z.string().optional(),
    genericName: z.string().optional(),
    manufacturer: z.string().optional(),
    drugCategoryId: z.number().nullable().optional(),
    dosageForm: z.string().optional(),
    strength: z.string().optional(),
    unitOfMeasure: z.string().optional(),
    hsnCode: z.string().optional(),
    gstRate: z.number().optional(),
    mrp: z.number().optional(),
    scheduleType: z.string().optional(),
    isHabitForming: z.boolean().optional(),
    isColdChain: z.boolean().optional(),
    storageCondition: z.string().optional(),
    reorderLevel: z.number().optional(),
    minStock: z.number().optional(),
    maxStock: z.number().optional(),
    isFormulary: z.boolean().optional(),
    formularyNotes: z.string().optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const fieldMap: Record<string, string> = {
      brandName: "brand_name", genericName: "generic_name", manufacturer: "manufacturer",
      drugCategoryId: "drug_category_id", dosageForm: "dosage_form", strength: "strength",
      unitOfMeasure: "unit_of_measure", hsnCode: "hsn_code", gstRate: "gst_rate",
      mrp: "mrp", scheduleType: "schedule_type", isHabitForming: "is_habit_forming",
      isColdChain: "is_cold_chain", storageCondition: "storage_condition",
      reorderLevel: "reorder_level", minStock: "min_stock", maxStock: "max_stock",
      isFormulary: "is_formulary", formularyNotes: "formulary_notes", isActive: "is_active",
    };
    const sets: any[] = [sql`updated_at = now()`];
    for (const [key, col] of Object.entries(fieldMap)) {
      if ((body.data as any)[key] !== undefined) {
        sets.push(sql`${sql.identifier(col)} = ${(body.data as any)[key]}`);
      }
    }
    const result = await db.execute(sql`UPDATE drug_master SET ${sql.join(sets, sql`, `)} WHERE id = ${id} RETURNING *`);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.put("/pharmacy/drugs/:id/formulary", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    isFormulary: z.boolean(),
    formularyNotes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const result = await db.execute(sql`
      UPDATE drug_master SET is_formulary = ${body.data.isFormulary},
        formulary_notes = ${body.data.formularyNotes || null}, updated_at = now()
      WHERE id = ${id} RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/drugs/bulk-import", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    drugs: z.array(z.object({
      brandName: z.string().min(1),
      genericName: z.string().min(1),
      manufacturer: z.string().optional(),
      dosageForm: z.string().optional(),
      strength: z.string().optional(),
      mrp: z.number().optional(),
      scheduleType: z.string().optional(),
      hsnCode: z.string().optional(),
      gstRate: z.number().optional(),
      categoryName: z.string().optional(),
    })),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    let imported = 0;
    let skipped = 0;
    for (const d of body.data.drugs) {
      let categoryId: number | null = null;
      if (d.categoryName) {
        const cat = await db.execute(sql`SELECT id FROM drug_categories WHERE name ILIKE ${d.categoryName} LIMIT 1`);
        if (cat.rows[0]) categoryId = (cat.rows[0] as any).id;
      }
      const existing = await db.execute(sql`
        SELECT id FROM drug_master WHERE brand_name = ${d.brandName} AND strength = ${d.strength || null}
      `);
      if (existing.rows.length > 0) { skipped++; continue; }
      await db.execute(sql`
        INSERT INTO drug_master (brand_name, generic_name, manufacturer, drug_category_id, dosage_form,
          strength, mrp, schedule_type, hsn_code, gst_rate)
        VALUES (${d.brandName}, ${d.genericName}, ${d.manufacturer || null}, ${categoryId},
          ${d.dosageForm || 'tablet'}, ${d.strength || null}, ${String(d.mrp || 0)},
          ${d.scheduleType || 'OTC'}, ${d.hsnCode || null}, ${String(d.gstRate || 0)})
      `);
      imported++;
    }
    res.json({ imported, skipped, total: body.data.drugs.length });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/interactions", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const search = req.query.search as string | undefined;
  const severity = req.query.severity as string | undefined;
  try {
    const conds: any[] = [];
    if (search) conds.push(sql`(drug_a_generic ILIKE ${'%' + search + '%'} OR drug_b_generic ILIKE ${'%' + search + '%'})`);
    if (severity) conds.push(sql`severity = ${severity}`);
    const where = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`SELECT * FROM drug_interactions ${where} ORDER BY severity DESC, drug_a_generic`);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/interactions", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    drugAGeneric: z.string().min(1),
    drugBGeneric: z.string().min(1),
    severity: z.enum(["mild", "moderate", "severe", "contraindicated"]),
    interactionDescription: z.string().optional(),
    clinicalEffect: z.string().optional(),
    managementRecommendation: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO drug_interactions (drug_a_generic, drug_b_generic, severity, interaction_description, clinical_effect, management_recommendation)
      VALUES (${d.drugAGeneric}, ${d.drugBGeneric}, ${d.severity}, ${d.interactionDescription || null}, ${d.clinicalEffect || null}, ${d.managementRecommendation || null})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.delete("/pharmacy/interactions/:id", requireAuth, requireRbac("pharmacy",null,null,"void"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    await db.execute(sql`DELETE FROM drug_interactions WHERE id = ${id}`);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/check-interactions", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    drugNames: z.array(z.string().min(1)).min(2),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const drugs = body.data.drugNames;
    const pairs: { drugA: string; drugB: string }[] = [];
    for (let i = 0; i < drugs.length; i++) {
      for (let j = i + 1; j < drugs.length; j++) {
        pairs.push({ drugA: drugs[i], drugB: drugs[j] });
      }
    }
    const interactions: any[] = [];
    for (const pair of pairs) {
      const baseA = pair.drugA.split(/\s+/)[0];
      const baseB = pair.drugB.split(/\s+/)[0];
      const rows = await db.execute(sql`
        SELECT * FROM drug_interactions
        WHERE (drug_a_generic ILIKE ${'%' + pair.drugA + '%'} AND drug_b_generic ILIKE ${'%' + pair.drugB + '%'})
           OR (drug_a_generic ILIKE ${'%' + pair.drugB + '%'} AND drug_b_generic ILIKE ${'%' + pair.drugA + '%'})
           OR (drug_a_generic ILIKE ${'%' + baseA + '%'} AND drug_b_generic ILIKE ${'%' + baseB + '%'})
           OR (drug_a_generic ILIKE ${'%' + baseB + '%'} AND drug_b_generic ILIKE ${'%' + baseA + '%'})
      `);
      if (rows.rows.length > 0) {
        interactions.push(...rows.rows.map((r: any) => ({ ...r, checkedPair: [pair.drugA, pair.drugB] })));
      }
    }

    const allergyWarnings: any[] = [];
    for (const drug of drugs) {
      const allergies = await db.execute(sql`
        SELECT * FROM drug_allergies_db
        WHERE drug_generic ILIKE ${'%' + drug + '%'}
      `);
      if (allergies.rows.length > 0) {
        allergyWarnings.push(...allergies.rows.map((r: any) => ({ ...r, checkedDrug: drug })));
      }
    }

    res.json({
      drugCount: drugs.length,
      pairsChecked: pairs.length,
      interactionsFound: interactions.length,
      interactions,
      allergyWarnings,
    });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/allergies", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`SELECT * FROM drug_allergies_db ORDER BY drug_generic`);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/allergies", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    drugGeneric: z.string().min(1),
    allergenClass: z.string().min(1),
    crossReactivityDrugs: z.array(z.string()).optional(),
    reactionType: z.string().optional(),
    severity: z.enum(["mild", "moderate", "severe"]).optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO drug_allergies_db (drug_generic, allergen_class, cross_reactivity_drugs, reaction_type, severity)
      VALUES (${d.drugGeneric}, ${d.allergenClass}, ${JSON.stringify(d.crossReactivityDrugs || [])}, ${d.reactionType || null}, ${d.severity || 'moderate'})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/racks", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : undefined;
  try {
    const conds: any[] = [];
    if (branchId) conds.push(sql`rl.branch_id = ${branchId}`);
    const where = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`
      SELECT rl.*, b.name as branch_name,
        (SELECT count(*) FROM drug_rack_mapping drm WHERE drm.rack_location_id = rl.id) as assigned_drugs
      FROM rack_locations rl
      LEFT JOIN auth_branches b ON b.id = rl.branch_id
      ${where}
      ORDER BY rl.rack_code, rl.shelf, rl.bin
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/racks", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    branchId: z.number(),
    rackCode: z.string().min(1),
    shelf: z.string().optional(),
    bin: z.string().optional(),
    zoneType: z.enum(["ambient", "refrigerated", "frozen", "narcotic_safe"]).optional(),
    capacity: z.number().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO rack_locations (branch_id, rack_code, shelf, bin, zone_type, capacity)
      VALUES (${d.branchId}, ${d.rackCode}, ${d.shelf || null}, ${d.bin || null}, ${d.zoneType || 'ambient'}, ${d.capacity || 100})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/racks/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    rackCode: z.string().optional(),
    shelf: z.string().optional(),
    bin: z.string().optional(),
    zoneType: z.string().optional(),
    capacity: z.number().optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const sets: any[] = [];
    if (body.data.rackCode !== undefined) sets.push(sql`rack_code = ${body.data.rackCode}`);
    if (body.data.shelf !== undefined) sets.push(sql`shelf = ${body.data.shelf}`);
    if (body.data.bin !== undefined) sets.push(sql`bin = ${body.data.bin}`);
    if (body.data.zoneType !== undefined) sets.push(sql`zone_type = ${body.data.zoneType}`);
    if (body.data.capacity !== undefined) sets.push(sql`capacity = ${body.data.capacity}`);
    if (body.data.isActive !== undefined) sets.push(sql`is_active = ${body.data.isActive}`);
    if (sets.length === 0) { res.status(400).json({ error: "No fields" }); return; }
    const result = await db.execute(sql`UPDATE rack_locations SET ${sql.join(sets, sql`, `)} WHERE id = ${id} RETURNING *`);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/drug-rack-mapping", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    drugMasterId: z.number(),
    branchId: z.number(),
    rackLocationId: z.number(),
    primaryLocation: z.boolean().optional(),
    overrideLasaWarning: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;

    if (!d.overrideLasaWarning) {
      const rackLoc = await db.execute(sql`SELECT rack_code, shelf FROM rack_locations WHERE id = ${d.rackLocationId}`);
      if (rackLoc.rows.length > 0) {
        const rl = rackLoc.rows[0] as any;
        const lasaPairs = await db.execute(sql`
          SELECT lp.*,
            CASE WHEN lp.drug_a_id = ${d.drugMasterId} THEN lp.drug_b_id ELSE lp.drug_a_id END as paired_drug_id,
            CASE WHEN lp.drug_a_id = ${d.drugMasterId} THEN lp.drug_b_name ELSE lp.drug_a_name END as paired_drug_name
          FROM lasa_pairs lp
          WHERE (lp.drug_a_id = ${d.drugMasterId} OR lp.drug_b_id = ${d.drugMasterId}) AND lp.is_active = true
        `);
        const warnings: string[] = [];
        for (const pair of lasaPairs.rows as any[]) {
          if (!pair.paired_drug_id) continue;
          const locs = await db.execute(sql`
            SELECT drm.*, rll.rack_code, rll.shelf FROM drug_rack_mapping drm
            JOIN rack_locations rll ON rll.id = drm.rack_location_id
            WHERE drm.drug_master_id = ${pair.paired_drug_id} AND drm.branch_id = ${d.branchId}
          `);
          for (const loc of locs.rows as any[]) {
            if (loc.rack_code === rl.rack_code) {
              const extractShelfNum = (s: string): number => { const m = (s || '').match(/(\d+)/); return m ? parseInt(m[1]) : -999; };
              const gap = Math.abs(extractShelfNum(rl.shelf || '') - extractShelfNum(loc.shelf || ''));
              if (gap < 2) {
                warnings.push(`LASA pair "${pair.paired_drug_name}" is on shelf ${loc.shelf} of rack ${loc.rack_code}. Minimum 2-shelf gap recommended.`);
              }
            }
          }
        }
        if (warnings.length > 0) {
          res.status(409).json({ error: "LASA rack adjacency warning", warnings, requiresOverride: true, instructions: "To proceed, re-submit the request with overrideLasaWarning: true" });
          return;
        }
      }
    }

    if (d.primaryLocation) {
      await db.execute(sql`UPDATE drug_rack_mapping SET primary_location = false WHERE drug_master_id = ${d.drugMasterId} AND branch_id = ${d.branchId}`);
    }
    const result = await db.execute(sql`
      INSERT INTO drug_rack_mapping (drug_master_id, branch_id, rack_location_id, primary_location)
      VALUES (${d.drugMasterId}, ${d.branchId}, ${d.rackLocationId}, ${d.primaryLocation !== false})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.delete("/pharmacy/drug-rack-mapping/:id", requireAuth, requireRbac("pharmacy",null,null,"void"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    await db.execute(sql`DELETE FROM drug_rack_mapping WHERE id = ${id}`);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/generic-brands", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const search = req.query.search as string | undefined;
  try {
    const where = search ? sql`WHERE generic_name ILIKE ${'%' + search + '%'} OR brand_name ILIKE ${'%' + search + '%'}` : sql``;
    const rows = await db.execute(sql`SELECT * FROM generic_brand_mapping ${where} ORDER BY generic_name, brand_name`);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/generic-brands", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    genericName: z.string().min(1),
    brandName: z.string().min(1),
    manufacturer: z.string().optional(),
    strength: z.string().optional(),
    form: z.string().optional(),
    isPreferredGeneric: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO generic_brand_mapping (generic_name, brand_name, manufacturer, strength, form, is_preferred_generic)
      VALUES (${d.genericName}, ${d.brandName}, ${d.manufacturer || null}, ${d.strength || null}, ${d.form || null}, ${d.isPreferredGeneric || false})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/stats", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const stats = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM drug_master WHERE is_active = true) as total_drugs,
        (SELECT count(*) FROM drug_master WHERE is_formulary = true AND is_active = true) as formulary_drugs,
        (SELECT count(*) FROM drug_master WHERE is_formulary = false AND is_active = true) as non_formulary_drugs,
        (SELECT count(*) FROM drug_master WHERE schedule_type IN ('narcotic', 'psychotropic', 'X') AND is_active = true) as controlled_drugs,
        (SELECT count(*) FROM drug_master WHERE is_cold_chain = true AND is_active = true) as cold_chain_drugs,
        (SELECT count(*) FROM drug_master WHERE is_habit_forming = true AND is_active = true) as habit_forming_drugs,
        (SELECT count(*) FROM drug_categories WHERE is_active = true) as total_categories,
        (SELECT count(*) FROM drug_interactions) as total_interactions,
        (SELECT count(*) FROM drug_interactions WHERE severity = 'severe' OR severity = 'contraindicated') as severe_interactions,
        (SELECT count(*) FROM rack_locations WHERE is_active = true) as total_racks,
        (SELECT count(*) FROM drug_allergies_db) as allergy_entries
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== PATIENT & PRESCRIPTION MANAGEMENT =====================

// --- Pharmacy Patients ---
router.get("/pharmacy/patients", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const search = req.query.search as string || "";
    const rows = await db.execute(sql`
      SELECT pp.*, p.mrn, p.first_name as hmis_first_name, p.last_name as hmis_last_name
      FROM pharm_patients pp
      LEFT JOIN patients p ON pp.patient_id = p.id
      WHERE (${search} = '' OR pp.name ILIKE ${'%' + search + '%'} OR pp.phone ILIKE ${'%' + search + '%'} OR COALESCE(p.mrn,'') ILIKE ${'%' + search + '%'})
      ORDER BY pp.updated_at DESC
      LIMIT 100
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/patients/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const row = await db.execute(sql`
      SELECT pp.*, p.mrn, p.first_name as hmis_first_name, p.last_name as hmis_last_name
      FROM pharm_patients pp
      LEFT JOIN patients p ON pp.patient_id = p.id
      WHERE pp.id = ${id}
    `);
    if (!row.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const hist = await db.execute(sql`
      SELECT mh.*, dm.brand_name as drug_brand
      FROM pharm_medication_history mh
      LEFT JOIN drug_master dm ON mh.drug_master_id = dm.id
      WHERE mh.patient_id = ${id}
      ORDER BY mh.dispensed_date DESC LIMIT 50
    `);
    res.json({ ...row.rows[0], medication_history: hist.rows });
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/patients", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    patient_id: z.number().optional(),
    name: z.string().min(1),
    age: z.number().optional(),
    gender: z.string().optional(),
    phone: z.string().optional(),
    email: z.string().optional(),
    address: z.string().optional(),
    blood_group: z.string().optional(),
    known_allergies: z.any().optional(),
    chronic_conditions: z.any().optional(),
    current_medications: z.any().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const row = await db.execute(sql`
      INSERT INTO pharm_patients (patient_id, name, age, gender, phone, email, address, blood_group, known_allergies, chronic_conditions, current_medications)
      VALUES (${d.patient_id || null}, ${d.name}, ${d.age || null}, ${d.gender || null}, ${d.phone || null}, ${d.email || null}, ${d.address || null}, ${d.blood_group || null},
        ${JSON.stringify(d.known_allergies || [])}::jsonb, ${JSON.stringify(d.chronic_conditions || [])}::jsonb, ${JSON.stringify(d.current_medications || [])}::jsonb)
      RETURNING *
    `);
    res.status(201).json(row.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/patients/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const b = req.body;
    const row = await db.execute(sql`
      UPDATE pharm_patients SET
        name = COALESCE(${b.name || null}, name),
        age = COALESCE(${b.age || null}, age),
        gender = COALESCE(${b.gender || null}, gender),
        phone = COALESCE(${b.phone || null}, phone),
        email = COALESCE(${b.email || null}, email),
        address = COALESCE(${b.address || null}, address),
        blood_group = COALESCE(${b.blood_group || null}, blood_group),
        known_allergies = CASE WHEN ${b.known_allergies !== undefined} THEN ${JSON.stringify(b.known_allergies || [])}::jsonb ELSE known_allergies END,
        chronic_conditions = CASE WHEN ${b.chronic_conditions !== undefined} THEN ${JSON.stringify(b.chronic_conditions || [])}::jsonb ELSE chronic_conditions END,
        current_medications = CASE WHEN ${b.current_medications !== undefined} THEN ${JSON.stringify(b.current_medications || [])}::jsonb ELSE current_medications END,
        updated_at = now()
      WHERE id = ${id} RETURNING *
    `);
    res.json(row.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/patients/lookup-by-phone/:phone", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT pp.*, p.mrn FROM pharm_patients pp
      LEFT JOIN patients p ON pp.patient_id = p.id
      WHERE pp.phone ILIKE ${'%' + req.params.phone + '%'}
      ORDER BY pp.updated_at DESC LIMIT 10
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// --- Prescriptions ---
router.get("/pharmacy/prescriptions", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const status = req.query.status as string || "";
    const patientId = req.query.patientId as string || "";
    const rows = await db.execute(sql`
      SELECT rx.*, pp.name as patient_name, pp.phone as patient_phone, pp.known_allergies,
        (SELECT count(*) FROM pharm_prescription_items pi WHERE pi.prescription_id = rx.id) as item_count,
        (SELECT count(*) FROM pharm_prescription_items pi WHERE pi.prescription_id = rx.id AND pi.status = 'pending') as pending_items
      FROM pharm_prescriptions rx
      JOIN pharm_patients pp ON rx.patient_id = pp.id
      WHERE (${status} = '' OR rx.status = ${status})
        AND (${patientId} = '' OR rx.patient_id = ${parseInt(patientId) || 0})
      ORDER BY
        CASE rx.status
          WHEN 'received' THEN 1
          WHEN 'under_verification' THEN 2
          WHEN 'verified' THEN 3
          WHEN 'partially_dispensed' THEN 4
          WHEN 'on_hold' THEN 5
          WHEN 'fully_dispensed' THEN 6
          WHEN 'cancelled' THEN 7
        END,
        rx.created_at DESC
      LIMIT 200
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/prescriptions/queue", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT rx.*, pp.name as patient_name, pp.phone as patient_phone, pp.known_allergies,
        (SELECT count(*) FROM pharm_prescription_items pi WHERE pi.prescription_id = rx.id) as item_count,
        (SELECT count(*) FROM pharm_prescription_items pi WHERE pi.prescription_id = rx.id AND pi.status = 'pending') as pending_items
      FROM pharm_prescriptions rx
      JOIN pharm_patients pp ON rx.patient_id = pp.id
      WHERE rx.status IN ('received', 'under_verification', 'verified', 'partially_dispensed')
      ORDER BY
        CASE rx.status WHEN 'received' THEN 1 WHEN 'under_verification' THEN 2 WHEN 'verified' THEN 3 ELSE 4 END,
        rx.created_at ASC
      LIMIT 100
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/prescriptions/pending-hmis", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT p.id, p.patient_id, p.doctor_id, p.visit_id, p.medications, p.diagnosis, p.created_at,
        pt.first_name || ' ' || pt.last_name as patient_name, pt.phone, pt.mrn, pt.blood_group, pt.allergies,
        d.name as doctor_name
      FROM prescriptions p
      JOIN patients pt ON p.patient_id = pt.id
      LEFT JOIN doctors d ON p.doctor_id = d.id
      WHERE p.id NOT IN (SELECT hmis_prescription_id FROM pharm_prescriptions WHERE hmis_prescription_id IS NOT NULL)
        AND p.created_at > now() - interval '7 days'
      ORDER BY p.created_at DESC
      LIMIT 50
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/prescriptions/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const rx = await db.execute(sql`
      SELECT rx.*, pp.name as patient_name, pp.phone as patient_phone, pp.known_allergies,
        pp.chronic_conditions, pp.current_medications, pp.age as patient_age, pp.gender as patient_gender, pp.blood_group as patient_blood_group
      FROM pharm_prescriptions rx
      JOIN pharm_patients pp ON rx.patient_id = pp.id
      WHERE rx.id = ${id}
    `);
    if (!rx.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const items = await db.execute(sql`
      SELECT pi.*, dm.schedule_type, dm.is_habit_forming, dm.is_formulary,
        dm.drug_category_id, dc.name as category_name
      FROM pharm_prescription_items pi
      LEFT JOIN drug_master dm ON pi.drug_master_id = dm.id
      LEFT JOIN drug_categories dc ON dm.drug_category_id = dc.id
      WHERE pi.prescription_id = ${id}
      ORDER BY pi.id
    `);
    res.json({ ...rx.rows[0], items: items.rows });
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/prescriptions", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    patient_id: z.number(),
    hmis_prescription_id: z.number().optional(),
    visit_type: z.enum(["OPD", "IPD", "walkin", "teleconsult"]).default("walkin"),
    doctor_name: z.string().optional(),
    doctor_reg_number: z.string().optional(),
    doctor_id: z.number().optional(),
    prescription_source: z.enum(["digital", "paper", "verbal_emergency"]).default("digital"),
    notes: z.string().optional(),
    created_by: z.string().optional(),
    items: z.array(z.object({
      drug_master_id: z.number().optional(),
      brand_name: z.string(),
      generic_name: z.string(),
      strength: z.string().optional(),
      dosage_form: z.string().optional(),
      dose_quantity: z.number().optional(),
      dose_unit: z.string().optional(),
      frequency: z.string().optional(),
      duration_days: z.number().optional(),
      total_qty_prescribed: z.number().default(0),
      route: z.string().default("oral"),
      instructions: z.string().optional(),
      substitution_allowed: z.boolean().default(true),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const rx = await db.execute(sql`
      INSERT INTO pharm_prescriptions (patient_id, hmis_prescription_id, visit_type, doctor_name, doctor_reg_number, doctor_id, prescription_source, notes, created_by)
      VALUES (${d.patient_id}, ${d.hmis_prescription_id || null}, ${d.visit_type}, ${d.doctor_name || null}, ${d.doctor_reg_number || null}, ${d.doctor_id || null}, ${d.prescription_source}, ${d.notes || null}, ${d.created_by || null})
      RETURNING *
    `);
    const rxId = rx.rows[0].id;
    for (const item of d.items) {
      await db.execute(sql`
        INSERT INTO pharm_prescription_items (prescription_id, drug_master_id, brand_name, generic_name, strength, dosage_form, dose_quantity, dose_unit, frequency, duration_days, total_qty_prescribed, route, instructions, qty_pending, substitution_allowed)
        VALUES (${rxId}, ${item.drug_master_id || null}, ${item.brand_name}, ${item.generic_name}, ${item.strength || null}, ${item.dosage_form || null}, ${item.dose_quantity || null}, ${item.dose_unit || null}, ${item.frequency || null}, ${item.duration_days || null}, ${item.total_qty_prescribed}, ${item.route}, ${item.instructions || null}, ${item.total_qty_prescribed}, ${item.substitution_allowed})
      `);
    }
    res.status(201).json({ ...rx.rows[0], id: rxId });
  } catch (err) { dbError(res, err); }
});

// Import HMIS prescription into pharmacy queue
router.post("/pharmacy/prescriptions/import-hmis/:hmisId", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const hmisId = paramId(req.params.hmisId);
  if (!hmisId) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const existing = await db.execute(sql`SELECT id FROM pharm_prescriptions WHERE hmis_prescription_id = ${hmisId}`);
    if (existing.rows.length) { res.status(409).json({ error: "Already imported", prescription_id: existing.rows[0].id }); return; }
    const hmis = await db.execute(sql`
      SELECT p.*, pt.first_name, pt.last_name, pt.phone, pt.blood_group, pt.allergies as pt_allergies, pt.mrn,
        d.name as doctor_name
      FROM prescriptions p
      JOIN patients pt ON p.patient_id = pt.id
      LEFT JOIN doctors d ON p.doctor_id = d.id
      WHERE p.id = ${hmisId}
    `);
    if (!hmis.rows.length) { res.status(404).json({ error: "HMIS prescription not found" }); return; }
    const h = hmis.rows[0] as any;
    let pharmPatient = await db.execute(sql`SELECT id FROM pharm_patients WHERE patient_id = ${h.patient_id}`);
    if (!pharmPatient.rows.length) {
      pharmPatient = await db.execute(sql`
        INSERT INTO pharm_patients (patient_id, name, phone, blood_group)
        VALUES (${h.patient_id}, ${h.first_name + ' ' + h.last_name}, ${h.phone}, ${h.blood_group || null})
        RETURNING id
      `);
    }
    const patId = pharmPatient.rows[0].id;
    const visitType = h.visit_id ? 'OPD' : 'IPD';
    const rx = await db.execute(sql`
      INSERT INTO pharm_prescriptions (patient_id, hmis_prescription_id, visit_type, doctor_name, doctor_id, prescription_source, status, created_by)
      VALUES (${patId}, ${hmisId}, ${visitType}, ${h.doctor_name || 'Unknown'}, ${h.doctor_id}, 'digital', 'received', 'system')
      RETURNING *
    `);
    const rxId = rx.rows[0].id;
    const meds = Array.isArray(h.medications) ? h.medications : [];
    for (const med of meds) {
      const drugMatch = await db.execute(sql`SELECT id, generic_name, strength, dosage_form FROM drug_master WHERE brand_name ILIKE ${'%' + (med.name || '') + '%'} OR generic_name ILIKE ${'%' + (med.name || '') + '%'} LIMIT 1`);
      const dm = drugMatch.rows[0] as any;
      await db.execute(sql`
        INSERT INTO pharm_prescription_items (prescription_id, drug_master_id, brand_name, generic_name, strength, dosage_form, dose_quantity, dose_unit, frequency, duration_days, total_qty_prescribed, route, instructions, qty_pending)
        VALUES (${rxId}, ${dm?.id || null}, ${med.name || ''}, ${dm?.generic_name || med.name || ''}, ${dm?.strength || med.strength || null}, ${dm?.dosage_form || med.dosageForm || null},
          ${med.dosage ? parseFloat(med.dosage) || null : null}, ${med.unit || 'tablet'}, ${med.frequency || null}, ${med.duration ? parseInt(med.duration) || null : null},
          ${med.quantity ? parseInt(med.quantity) || 0 : 0}, ${med.route || 'oral'}, ${med.instructions || null}, ${med.quantity ? parseInt(med.quantity) || 0 : 0})
      `);
    }
    res.status(201).json({ ...rx.rows[0], id: rxId, items_imported: meds.length });
  } catch (err) { dbError(res, err); }
});

// Status updates
router.patch("/pharmacy/prescriptions/:id/status", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    status: z.enum(["received", "under_verification", "verified", "partially_dispensed", "fully_dispensed", "on_hold", "cancelled"]),
    hold_reason: z.string().optional(),
    verified_by: z.string().optional(),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const extra = d.status === 'verified'
      ? sql`, verified_by = ${d.verified_by || null}, verified_at = now()`
      : d.status === 'on_hold'
      ? sql`, hold_reason = ${d.hold_reason || null}`
      : sql``;
    const row = await db.execute(sql`
      UPDATE pharm_prescriptions SET status = ${d.status}, notes = COALESCE(${d.notes || null}, notes), updated_at = now() ${extra}
      WHERE id = ${id} RETURNING *
    `);
    res.json(row.rows[0]);
  } catch (err) { dbError(res, err); }
});

// Dispense items
router.post("/pharmacy/prescriptions/:id/dispense", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const rxId = paramId(req.params.id);
  if (!rxId) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    items: z.array(z.object({
      item_id: z.number(),
      qty_dispensed: z.number().min(0),
      substituted_drug_id: z.number().optional(),
      substitution_reason: z.string().optional(),
    })),
    dispensed_by: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const rx = await db.execute(sql`SELECT * FROM pharm_prescriptions WHERE id = ${rxId}`);
    if (!rx.rows.length) { res.status(404).json({ error: "Prescription not found" }); return; }
    const patientId = (rx.rows[0] as any).patient_id;

    // Phase 2 payment gate (SOFT): never blocks the dispense — the patient is
    // standing at the counter and we don't want to deny meds — but if no
    // succeeded intent / override is on file we surface a warning in the
    // response so the pharmacist can route them back to billing.
    const gate = await assertPaidOrOverridden(req, res, {
      module: "pharmacy",
      referenceType: "pharm_prescription",
      referenceId: rxId,
      mode: "soft",
      orgId: (req as any).user?.orgId ?? null,
    });
    const paymentWarning = gate.warning ?? null;
    for (const item of body.data.items) {
      if (item.qty_dispensed <= 0) continue;
      const pi = await db.execute(sql`SELECT * FROM pharm_prescription_items WHERE id = ${item.item_id} AND prescription_id = ${rxId}`);
      if (!pi.rows.length) continue;
      const current = pi.rows[0] as any;
      const newDispensed = (current.qty_dispensed || 0) + item.qty_dispensed;
      const newPending = Math.max(0, (current.total_qty_prescribed || 0) - newDispensed);
      const itemStatus = newPending <= 0 ? 'fully_dispensed' : 'partially_dispensed';
      const subFields = item.substituted_drug_id
        ? sql`, substituted_drug_id = ${item.substituted_drug_id}, substitution_reason = ${item.substitution_reason || null}`
        : sql``;
      await db.execute(sql`
        UPDATE pharm_prescription_items SET qty_dispensed = ${newDispensed}, qty_pending = ${newPending}, status = ${itemStatus} ${subFields}
        WHERE id = ${item.item_id}
      `);
      await db.execute(sql`
        INSERT INTO pharm_medication_history (patient_id, drug_master_id, drug_name, qty, prescription_id, dispensed_by)
        VALUES (${patientId}, ${item.substituted_drug_id || current.drug_master_id}, ${current.brand_name + ' (' + current.generic_name + ' ' + (current.strength || '') + ')'}, ${item.qty_dispensed}, ${rxId}, ${body.data.dispensed_by || null})
      `);
    }
    const allItems = await db.execute(sql`SELECT status FROM pharm_prescription_items WHERE prescription_id = ${rxId}`);
    const allDone = allItems.rows.every((r: any) => r.status === 'fully_dispensed' || r.status === 'cancelled');
    const anyDone = allItems.rows.some((r: any) => r.status === 'fully_dispensed' || r.status === 'partially_dispensed');
    const rxStatus = allDone ? 'fully_dispensed' : anyDone ? 'partially_dispensed' : 'verified';
    await db.execute(sql`UPDATE pharm_prescriptions SET status = ${rxStatus}, updated_at = now() WHERE id = ${rxId}`);
    res.json({ success: true, prescription_status: rxStatus, payment_warning: paymentWarning });
  } catch (err) { dbError(res, err); }
});

// Validate prescription (interaction + allergy + formulary + duplicate checks)
router.post("/pharmacy/prescriptions/:id/validate", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const rxId = paramId(req.params.id);
  if (!rxId) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const rx = await db.execute(sql`
      SELECT rx.*, pp.known_allergies, pp.current_medications
      FROM pharm_prescriptions rx
      JOIN pharm_patients pp ON rx.patient_id = pp.id
      WHERE rx.id = ${rxId}
    `);
    if (!rx.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const patient = rx.rows[0] as any;
    const items = await db.execute(sql`
      SELECT pi.*, dm.schedule_type, dm.is_habit_forming, dm.is_formulary, dm.generic_name as dm_generic, dc.name as category_name
      FROM pharm_prescription_items pi
      LEFT JOIN drug_master dm ON pi.drug_master_id = dm.id
      LEFT JOIN drug_categories dc ON dm.drug_category_id = dc.id
      WHERE pi.prescription_id = ${rxId}
    `);
    const warnings: any[] = [];
    const drugNames = items.rows.map((i: any) => i.generic_name || i.dm_generic || '');
    const currentMeds = Array.isArray(patient.current_medications) ? patient.current_medications : [];
    const allDrugNames = [...drugNames, ...currentMeds.map((m: any) => m.drug || '')];

    for (const item of items.rows as any[]) {
      const gn = item.generic_name || item.dm_generic || '';
      const baseGn = gn.split(/\s+/)[0];
      if (item.schedule_type && ['H1', 'X', 'narcotic'].includes(item.schedule_type) && patient.prescription_source === 'verbal_emergency') {
        warnings.push({ type: 'schedule', severity: 'severe', item_id: item.id, drug: item.brand_name, message: `${item.brand_name} is Schedule ${item.schedule_type} — mandatory written prescription required` });
      }
      if (!item.is_formulary && item.is_formulary !== null) {
        const alts = await db.execute(sql`SELECT dm.brand_name, dm.generic_name, dm.strength FROM generic_brand_mapping gbm JOIN drug_master dm ON gbm.drug_master_id = dm.id WHERE gbm.generic_name ILIKE ${'%' + baseGn + '%'} AND dm.is_formulary = true LIMIT 3`);
        warnings.push({ type: 'formulary', severity: 'info', item_id: item.id, drug: item.brand_name, message: `${item.brand_name} is non-formulary`, alternatives: alts.rows });
      }
      for (let j = 0; j < drugNames.length; j++) {
        if (drugNames[j] === gn) continue;
        const otherBase = drugNames[j].split(/\s+/)[0];
        const intCheck = await db.execute(sql`
          SELECT * FROM drug_interactions WHERE
            (drug_a_generic ILIKE ${'%' + baseGn + '%'} AND drug_b_generic ILIKE ${'%' + otherBase + '%'})
            OR (drug_a_generic ILIKE ${'%' + otherBase + '%'} AND drug_b_generic ILIKE ${'%' + baseGn + '%'})
          LIMIT 1
        `);
        if (intCheck.rows.length) {
          const int = intCheck.rows[0] as any;
          warnings.push({ type: 'interaction', severity: int.severity, item_id: item.id, drug: item.brand_name, interacts_with: drugNames[j],
            message: int.interaction_description, management: int.management_recommendation });
        }
      }
      for (const med of currentMeds) {
        const medBase = (med.drug || '').split(/\s+/)[0];
        if (!medBase || medBase === baseGn) continue;
        const intCheck = await db.execute(sql`
          SELECT * FROM drug_interactions WHERE
            (drug_a_generic ILIKE ${'%' + baseGn + '%'} AND drug_b_generic ILIKE ${'%' + medBase + '%'})
            OR (drug_a_generic ILIKE ${'%' + medBase + '%'} AND drug_b_generic ILIKE ${'%' + baseGn + '%'})
          LIMIT 1
        `);
        if (intCheck.rows.length) {
          const int = intCheck.rows[0] as any;
          warnings.push({ type: 'interaction_current_med', severity: int.severity, item_id: item.id, drug: item.brand_name, interacts_with: med.drug,
            message: `Interacts with current medication: ${med.drug} — ${int.interaction_description}`, management: int.management_recommendation });
        }
      }
      const allergies = Array.isArray(patient.known_allergies) ? patient.known_allergies : [];
      for (const allergy of allergies) {
        const allergyClass = (allergy.class || '').toLowerCase();
        const specificDrugs = (allergy.specific_drugs || []).map((d: string) => d.toLowerCase());
        if (specificDrugs.some((sd: string) => gn.toLowerCase().includes(sd) || baseGn.toLowerCase().includes(sd))) {
          warnings.push({ type: 'allergy', severity: 'severe', item_id: item.id, drug: item.brand_name,
            message: `ALLERGY ALERT: Patient allergic to ${allergy.specific_drugs.join(', ')} — Reaction: ${allergy.reaction}` });
        } else {
          const allergyDb = await db.execute(sql`SELECT * FROM drug_allergies_db WHERE drug_generic ILIKE ${'%' + baseGn + '%'} AND allergen_class ILIKE ${'%' + allergyClass + '%'} LIMIT 1`);
          if (allergyDb.rows.length) {
            warnings.push({ type: 'allergy_class', severity: 'severe', item_id: item.id, drug: item.brand_name,
              message: `ALLERGY CLASS ALERT: ${item.brand_name} belongs to ${allergyClass} class — Patient allergic (${allergy.reaction})` });
          }
        }
      }
      const sameClass = items.rows.filter((other: any) => other.id !== item.id && other.category_name && other.category_name === item.category_name);
      if (sameClass.length > 0) {
        warnings.push({ type: 'duplicate_therapy', severity: 'moderate', item_id: item.id, drug: item.brand_name,
          message: `Duplicate therapy: ${item.brand_name} and ${(sameClass[0] as any).brand_name} are in the same drug class (${item.category_name})` });
      }
    }

    const hasSevere = warnings.some(w => w.severity === 'severe' || w.severity === 'contraindicated');
    res.json({ prescription_id: rxId, warnings, has_blocking_warnings: hasSevere, total_warnings: warnings.length });
  } catch (err) { dbError(res, err); }
});

// Generic substitution suggestions
router.get("/pharmacy/substitutions/:drugMasterId", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.drugMasterId);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const drug = await db.execute(sql`SELECT generic_name FROM drug_master WHERE id = ${id}`);
    if (!drug.rows.length) { res.status(404).json({ error: "Drug not found" }); return; }
    const gn = (drug.rows[0] as any).generic_name;
    const alts = await db.execute(sql`
      SELECT dm.* FROM generic_brand_mapping gbm
      JOIN drug_master dm ON gbm.drug_master_id = dm.id
      WHERE gbm.generic_name ILIKE ${'%' + gn + '%'} AND dm.id != ${id} AND dm.is_active = true
      ORDER BY dm.is_formulary DESC, dm.brand_name
    `);
    res.json(alts.rows);
  } catch (err) { dbError(res, err); }
});

// Medication history for a patient
router.get("/pharmacy/patients/:id/medication-history", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const rows = await db.execute(sql`
      SELECT mh.*, dm.brand_name as drug_brand, dm.generic_name as drug_generic
      FROM pharm_medication_history mh
      LEFT JOIN drug_master dm ON mh.drug_master_id = dm.id
      WHERE mh.patient_id = ${id}
      ORDER BY mh.dispensed_date DESC LIMIT 100
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// Prescription stats
router.get("/pharmacy/prescriptions/stats/summary", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const stats = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM pharm_prescriptions WHERE status IN ('received','under_verification')) as pending_count,
        (SELECT count(*) FROM pharm_prescriptions WHERE status = 'verified') as verified_count,
        (SELECT count(*) FROM pharm_prescriptions WHERE status = 'partially_dispensed') as partial_count,
        (SELECT count(*) FROM pharm_prescriptions WHERE status = 'on_hold') as on_hold_count,
        (SELECT count(*) FROM pharm_prescriptions WHERE status = 'fully_dispensed' AND updated_at > now() - interval '24 hours') as dispensed_today,
        (SELECT count(*) FROM pharm_patients) as total_patients
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== DISPENSING COUNTER =====================

// List counters
router.get("/pharmacy/counters", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT c.*, ab.name as branch_name
      FROM counters c
      LEFT JOIN auth_branches ab ON ab.id = c.branch_id
      ORDER BY c.counter_type, c.counter_name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// Create counter
router.post("/pharmacy/counters", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    counter_name: z.string().min(1),
    counter_type: z.enum(["OPD","IPD","emergency","OTC"]),
    branch_id: z.number().optional(),
    assigned_pharmacist_id: z.number().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO counters (counter_name, counter_type, branch_id, assigned_pharmacist_id)
      VALUES (${d.counter_name}, ${d.counter_type}, ${d.branch_id || null}, ${d.assigned_pharmacist_id || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// Toggle counter active
router.patch("/pharmacy/counters/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    is_active: z.boolean().optional(),
    assigned_pharmacist_id: z.number().nullable().optional(),
    counter_name: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const sets: any[] = [];
    if (body.data.is_active !== undefined) sets.push(sql`is_active = ${body.data.is_active}`);
    if (body.data.assigned_pharmacist_id !== undefined) sets.push(sql`assigned_pharmacist_id = ${body.data.assigned_pharmacist_id}`);
    if (body.data.counter_name !== undefined) sets.push(sql`counter_name = ${body.data.counter_name}`);
    if (sets.length === 0) { res.status(400).json({ error: "No fields" }); return; }
    const result = await db.execute(sql`UPDATE counters SET ${sql.join(sets, sql`, `)} WHERE id = ${id} RETURNING *`);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// Dispensing queue dashboard stats
router.get("/pharmacy/dispensing/stats", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const bs = branchScopeSql(resolveRequestBranchScope(req), "branch_id") ?? sql`TRUE`;
    const stats = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM dispense_orders WHERE status = 'queued' AND ${bs}) as queued,
        (SELECT count(*) FROM dispense_orders WHERE status = 'in_progress' AND ${bs}) as in_progress,
        (SELECT count(*) FROM dispense_orders WHERE status = 'ready_for_pickup' AND ${bs}) as ready_for_pickup,
        (SELECT count(*) FROM dispense_orders WHERE status = 'dispensed' AND dispensed_at > now() - interval '24 hours' AND ${bs}) as dispensed_today,
        (SELECT count(*) FROM dispense_orders WHERE status = 'partially_dispensed' AND ${bs}) as partially_dispensed
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

// List dispense orders (queue)
router.get("/pharmacy/dispensing/orders", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const status = (req.query.status as string) || null;
  const counter_id = req.query.counter_id ? validId(req.query.counter_id as string) : null;
  try {
    let conds = [branchScopeSql(resolveRequestBranchScope(req), "d.branch_id") ?? sql`TRUE`];
    if (status) conds.push(sql`d.status = ${status}`);
    if (counter_id) conds.push(sql`d.counter_id = ${counter_id}`);
    const rows = await db.execute(sql`
      SELECT d.*, pp.name as patient_name, pp.phone as patient_phone,
        rx.prescription_number, rx.doctor_name, rx.visit_type,
        c.counter_name, c.counter_type,
        (SELECT count(*) FROM dispense_items di WHERE di.dispense_order_id = d.id) as item_count
      FROM dispense_orders d
      JOIN pharm_patients pp ON d.patient_id = pp.id
      LEFT JOIN pharm_prescriptions rx ON d.prescription_id = rx.id
      LEFT JOIN counters c ON d.counter_id = c.id
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY
        CASE d.priority WHEN 'stat' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END,
        d.created_at ASC
      LIMIT 200
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// Get single dispense order with items
router.get("/pharmacy/dispensing/orders/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const order = await db.execute(sql`
      SELECT d.*, pp.name as patient_name, pp.phone as patient_phone,
        pp.known_allergies, pp.age as patient_age, pp.gender as patient_gender,
        rx.prescription_number, rx.doctor_name, rx.visit_type, rx.doctor_reg_number,
        c.counter_name, c.counter_type
      FROM dispense_orders d
      JOIN pharm_patients pp ON d.patient_id = pp.id
      LEFT JOIN pharm_prescriptions rx ON d.prescription_id = rx.id
      LEFT JOIN counters c ON d.counter_id = c.id
      WHERE d.id = ${id} AND ${branchScopeSql(resolveRequestBranchScope(req), "d.branch_id") ?? sql`TRUE`}
    `);
    if (!order.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const items = await db.execute(sql`
      SELECT di.*, rl.rack_code, rl.zone_type, rl.shelf, rl.bin,
        pi.frequency, pi.duration_days, pi.route, pi.instructions, pi.dose_quantity, pi.dose_unit, pi.total_qty_prescribed,
        dm.schedule_type, dm.is_habit_forming, dm.dosage_form, dm.storage_condition, dm.is_formulary
      FROM dispense_items di
      LEFT JOIN rack_locations rl ON di.rack_location_id = rl.id
      LEFT JOIN pharm_prescription_items pi ON di.prescription_item_id = pi.id
      LEFT JOIN drug_master dm ON di.drug_master_id = dm.id
      WHERE di.dispense_order_id = ${id}
      ORDER BY di.id
    `);
    res.json({ ...order.rows[0], items: items.rows });
  } catch (err) { dbError(res, err); }
});

// Create dispense order from verified prescription
router.post("/pharmacy/dispensing/orders", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    prescription_id: z.number(),
    counter_id: z.number().optional(),
    priority: z.enum(["normal","urgent","stat"]).default("normal"),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const rx = await db.execute(sql`
      SELECT rx.*, pp.id as pp_id, pp.name as patient_name, pp.known_allergies
      FROM pharm_prescriptions rx
      JOIN pharm_patients pp ON rx.patient_id = pp.id
      WHERE rx.id = ${d.prescription_id}
    `);
    if (!rx.rows.length) { res.status(404).json({ error: "Prescription not found" }); return; }
    const rxData = rx.rows[0] as any;

    const existing = await db.execute(sql`SELECT id FROM dispense_orders WHERE prescription_id = ${d.prescription_id} AND status NOT IN ('dispensed','cancelled')`);
    if (existing.rows.length) { res.status(409).json({ error: "Active dispense order already exists", order_id: existing.rows[0].id }); return; }

    const seqResult = await db.execute(sql`SELECT nextval('dispense_number_seq') as num`);
    const dispNum = `DSP-${String((seqResult.rows[0] as any).num).padStart(5, '0')}`;

    const items = await db.execute(sql`
      SELECT pi.*, dm.schedule_type, dm.is_habit_forming, dm.storage_condition
      FROM pharm_prescription_items pi
      LEFT JOIN drug_master dm ON pi.drug_master_id = dm.id
      WHERE pi.prescription_id = ${d.prescription_id} AND pi.status != 'cancelled'
    `);

    const needsCounselling = (items.rows as any[]).some((it: any) =>
      it.schedule_type === 'narcotic' || it.schedule_type === 'psychotropic' ||
      it.is_habit_forming || ['inhaler','insulin','anticoagulant'].some(k => (it.generic_name || '').toLowerCase().includes(k))
    );

    const pickList = (items.rows as any[]).map((it: any) => ({
      drug: it.brand_name || it.generic_name,
      generic: it.generic_name,
      strength: it.strength,
      qty: it.qty_pending || it.total_qty_prescribed,
    }));

    const targetBranchId = userPrimaryBranch(req);
    if (!assertBranchAllowed(req, res, targetBranchId)) return;
    const order = await db.execute(sql`
      INSERT INTO dispense_orders (prescription_id, branch_id, counter_id, dispense_number, patient_id, status, pick_list, counselling_required, priority, notes)
      VALUES (${d.prescription_id}, ${targetBranchId}, ${d.counter_id || null}, ${dispNum}, ${rxData.pp_id}, 'queued', ${JSON.stringify(pickList)}::jsonb, ${needsCounselling}, ${d.priority}, ${d.notes || null})
      RETURNING *
    `);
    const orderId = (order.rows[0] as any).id;

    for (const it of items.rows as any[]) {
      const rackMapping = await db.execute(sql`
        SELECT drm.rack_location_id, rl.rack_code, rl.shelf, rl.bin
        FROM drug_rack_mapping drm
        JOIN rack_locations rl ON rl.id = drm.rack_location_id
        WHERE drm.drug_master_id = ${it.drug_master_id || 0}
        LIMIT 1
      `);
      const rack = rackMapping.rows[0] as any;
      await db.execute(sql`
        INSERT INTO dispense_items (dispense_order_id, prescription_item_id, drug_master_id, brand_name, generic_name, strength, rack_location_id, rack_code, qty_requested, qty_dispensed, mrp)
        VALUES (${orderId}, ${it.id}, ${it.drug_master_id || null}, ${it.brand_name}, ${it.generic_name}, ${it.strength || null}, ${rack?.rack_location_id || null}, ${rack ? `${rack.rack_code}-${rack.shelf}-${rack.bin}` : null}, ${it.qty_pending || it.total_qty_prescribed}, 0, ${0})
      `);
    }

    res.status(201).json(order.rows[0]);
  } catch (err) { dbError(res, err); }
});

// Update dispense order status / workflow
router.patch("/pharmacy/dispensing/orders/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    status: z.enum(["queued","in_progress","ready_for_pickup","dispensed","partially_dispensed","cancelled"]).optional(),
    counter_id: z.number().nullable().optional(),
    prepared_by: z.string().optional(),
    prepared_by_id: z.number().optional(),
    prepared_by_barcode: z.string().optional(),
    verified_by: z.string().optional(),
    dispensed_by: z.string().optional(),
    counselling_done: z.boolean().optional(),
    counselling_notes: z.string().optional(),
    otp_verified: z.boolean().optional(),
    priority: z.enum(["normal","urgent","stat"]).optional(),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const sets: any[] = [sql`updated_at = now()`];
    const d = body.data;
    if (d.status !== undefined) {
      sets.push(sql`status = ${d.status}`);
      if (d.status === 'in_progress' && d.prepared_by) sets.push(sql`prepared_at = now()`);
      if (d.status === 'ready_for_pickup' && d.verified_by) sets.push(sql`verified_at = now()`);
      if (d.status === 'dispensed' || d.status === 'partially_dispensed') sets.push(sql`dispensed_at = now()`);
    }
    if (d.counter_id !== undefined) sets.push(sql`counter_id = ${d.counter_id}`);
    if (d.prepared_by) {
      sets.push(sql`prepared_by = ${d.prepared_by}`);
      if (d.prepared_by_id) {
        sets.push(sql`prepared_by_id = ${d.prepared_by_id}`);
      } else if (d.prepared_by_barcode) {
        try {
          const empLookup = await db.execute(sql`SELECT id FROM hr_employees WHERE employee_code = ${d.prepared_by_barcode} AND date_of_leaving IS NULL`);
          if (empLookup.rows.length > 0) {
            sets.push(sql`prepared_by_id = ${(empLookup.rows[0] as any).id}`);
          }
        } catch (err) { console.error("Employee lookup for prepared_by failed:", err); }
      } else {
        const empId = await resolveEmployeeIdFromToken(req);
        if (empId) sets.push(sql`prepared_by_id = ${empId}`);
      }
    }
    if (d.verified_by) sets.push(sql`verified_by = ${d.verified_by}`);
    if (d.dispensed_by) sets.push(sql`dispensed_by = ${d.dispensed_by}`);
    if (d.counselling_done !== undefined) sets.push(sql`counselling_done = ${d.counselling_done}`);
    if (d.counselling_notes) sets.push(sql`counselling_notes = ${d.counselling_notes}`);
    if (d.otp_verified !== undefined) sets.push(sql`otp_verified = ${d.otp_verified}`);
    if (d.priority) sets.push(sql`priority = ${d.priority}`);
    if (d.notes) sets.push(sql`notes = ${d.notes}`);

    if (d.status === 'dispensed' || d.status === 'partially_dispensed') {
      try {
        const orderInfo = await db.execute(sql`SELECT branch_id, prepared_by_id FROM dispense_orders WHERE id = ${id}`);
        const orderBranchId = (orderInfo.rows[0] as any)?.branch_id;

        const dispItems = await db.execute(sql`
          SELECT di.drug_master_id, di.brand_name, di.generic_name FROM dispense_items di WHERE di.dispense_order_id = ${id}
        `);
        for (const di of dispItems.rows as any[]) {
          const drugName = di.brand_name || di.generic_name;
          const alertCheck = await db.execute(sql`
            SELECT lp.id, lp.risk_level FROM lasa_pairs lp
            WHERE lp.is_active = true AND lp.risk_level = 'high' AND (
              lp.drug_a_id = ${di.drug_master_id || 0} OR lp.drug_b_id = ${di.drug_master_id || 0}
              OR LOWER(lp.drug_a_name) = LOWER(${drugName || ''}) OR LOWER(lp.drug_b_name) = LOWER(${drugName || ''})
            )
            ${orderBranchId ? sql`AND (
              EXISTS (SELECT 1 FROM drug_rack_mapping drm WHERE drm.drug_master_id = lp.drug_a_id AND drm.branch_id = ${orderBranchId})
              OR EXISTS (SELECT 1 FROM drug_rack_mapping drm WHERE drm.drug_master_id = lp.drug_b_id AND drm.branch_id = ${orderBranchId})
              OR lp.drug_a_id IS NULL OR lp.drug_b_id IS NULL
            )` : sql``}
          `);
          for (const pair of alertCheck.rows as any[]) {
            const verCheck = await db.execute(sql`
              SELECT id FROM lasa_verifications WHERE order_id = ${id} AND lasa_pair_id = ${pair.id}
            `);
            if (verCheck.rows.length === 0) {
              res.status(400).json({ error: `LASA high-risk verification required for ${drugName} before dispensing. Second pharmacist must verify.` });
              return;
            }
          }
        }
      } catch (err) {
        console.error("LASA dispensing verification check failed:", err);
        res.status(500).json({ error: "LASA safety verification check failed. Cannot proceed with dispensing until verification system is available." });
        return;
      }
    }

    const result = await db.execute(sql`UPDATE dispense_orders SET ${sql.join(sets, sql`, `)} WHERE id = ${id} AND ${branchScopeSql(resolveRequestBranchScope(req), "branch_id") ?? sql`TRUE`} RETURNING *`);
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }

    if (d.status === 'dispensed' || d.status === 'partially_dispensed') {
      const order = result.rows[0] as any;
      const dispItems = await db.execute(sql`SELECT * FROM dispense_items WHERE dispense_order_id = ${id}`);
      for (const di of dispItems.rows as any[]) {
        if (di.prescription_item_id && di.qty_dispensed > 0) {
          await db.execute(sql`
            UPDATE pharm_prescription_items
            SET qty_dispensed = COALESCE(qty_dispensed,0) + ${di.qty_dispensed},
                qty_pending = GREATEST(0, COALESCE(total_qty_prescribed,0) - COALESCE(qty_dispensed,0) - ${di.qty_dispensed}),
                status = CASE WHEN COALESCE(qty_dispensed,0) + ${di.qty_dispensed} >= total_qty_prescribed THEN 'fully_dispensed' ELSE 'partially_dispensed' END
            WHERE id = ${di.prescription_item_id}
          `);
        }
      }
      if (order.prescription_id) {
        const allItems = await db.execute(sql`SELECT status FROM pharm_prescription_items WHERE prescription_id = ${order.prescription_id}`);
        const allDone = (allItems.rows as any[]).every((r: any) => r.status === 'fully_dispensed' || r.status === 'cancelled');
        await db.execute(sql`
          UPDATE pharm_prescriptions SET status = ${allDone ? 'fully_dispensed' : 'partially_dispensed'}, updated_at = now()
          WHERE id = ${order.prescription_id}
        `);
      }
    }

    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// Update dispense item (qty, batch, barcode verify)
router.patch("/pharmacy/dispensing/items/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    qty_dispensed: z.number().optional(),
    batch_no: z.string().optional(),
    expiry_date: z.string().optional(),
    unit_cost: z.number().optional(),
    mrp: z.number().optional(),
    barcode_verified: z.boolean().optional(),
    label_printed: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const sets: any[] = [];
    const d = body.data;
    if (d.qty_dispensed !== undefined) sets.push(sql`qty_dispensed = ${d.qty_dispensed}`);
    if (d.batch_no) sets.push(sql`batch_no = ${d.batch_no}`);
    if (d.expiry_date) sets.push(sql`expiry_date = ${d.expiry_date}`);
    if (d.unit_cost !== undefined) sets.push(sql`unit_cost = ${d.unit_cost}`);
    if (d.mrp !== undefined) sets.push(sql`mrp = ${d.mrp}`);
    if (d.barcode_verified !== undefined) sets.push(sql`barcode_verified = ${d.barcode_verified}`);
    if (d.label_printed !== undefined) sets.push(sql`label_printed = ${d.label_printed}`);
    if (sets.length === 0) { res.status(400).json({ error: "No fields" }); return; }
    const result = await db.execute(sql`UPDATE dispense_items SET ${sql.join(sets, sql`, `)} WHERE id = ${id} RETURNING *`);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// Generate label data for a dispense item
router.post("/pharmacy/dispensing/items/:id/label", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const item = await db.execute(sql`
      SELECT di.*, d.dispense_number, d.patient_id, d.prescription_id, d.dispensed_by,
        pp.name as patient_name, pp.age as patient_age,
        rx.doctor_name, rx.prescription_number,
        pi.frequency, pi.duration_days, pi.route, pi.instructions, pi.dose_quantity, pi.dose_unit,
        dm.schedule_type, dm.is_habit_forming
      FROM dispense_items di
      JOIN dispense_orders d ON d.id = di.dispense_order_id
      JOIN pharm_patients pp ON d.patient_id = pp.id
      LEFT JOIN pharm_prescriptions rx ON d.prescription_id = rx.id
      LEFT JOIN pharm_prescription_items pi ON di.prescription_item_id = pi.id
      LEFT JOIN drug_master dm ON di.drug_master_id = dm.id
      WHERE di.id = ${id}
    `);
    if (!item.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const it = item.rows[0] as any;

    const warnings: string[] = [];
    if (it.schedule_type === 'narcotic' || it.schedule_type === 'psychotropic') warnings.push("Controlled substance - follow dosage strictly");
    if ((it.generic_name || '').toLowerCase().includes('metformin')) warnings.push("Take with food");
    if ((it.generic_name || '').toLowerCase().includes('warfarin')) warnings.push("Avoid alcohol. Report unusual bleeding.");
    if ((it.generic_name || '').toLowerCase().includes('amoxicillin')) warnings.push("Complete full course even if feeling better");

    let lasaTallman = null;
    let lasaConfusable = null;
    try {
      const drugName = it.brand_name || it.generic_name;
      const lasaCheck = await db.execute(sql`
        SELECT lp.risk_level,
          CASE WHEN LOWER(lp.drug_a_name) = LOWER(${drugName}) OR lp.drug_a_id = ${it.drug_master_id || 0}
            THEN lp.drug_a_tallman ELSE lp.drug_b_tallman END as tallman,
          CASE WHEN LOWER(lp.drug_a_name) = LOWER(${drugName}) OR lp.drug_a_id = ${it.drug_master_id || 0}
            THEN lp.drug_b_name ELSE lp.drug_a_name END as confusable
        FROM lasa_pairs lp
        WHERE lp.is_active = true AND (
          lp.drug_a_id = ${it.drug_master_id || 0} OR lp.drug_b_id = ${it.drug_master_id || 0}
          OR LOWER(lp.drug_a_name) = LOWER(${drugName}) OR LOWER(lp.drug_b_name) = LOWER(${drugName})
        )
        LIMIT 1
      `);
      if (lasaCheck.rows.length > 0) {
        const lasa = lasaCheck.rows[0] as any;
        lasaTallman = lasa.tallman;
        lasaConfusable = lasa.confusable;
        warnings.push(`LASA WARNING: Do not confuse with ${lasa.confusable} (${lasa.risk_level} risk)`);
      }
    } catch (err) {
      console.error("LASA label check failed:", err);
    }

    const labelData = {
      patientName: it.patient_name,
      patientAge: it.patient_age,
      drugName: `${it.brand_name} (${it.generic_name})`,
      strength: it.strength,
      dose: `${it.dose_quantity || ''} ${it.dose_unit || ''} ${it.frequency || ''} ${it.route || ''}`.trim(),
      instructions: it.instructions || '',
      duration: it.duration_days ? `${it.duration_days} days` : '',
      qtyDispensed: it.qty_dispensed,
      batchNo: it.batch_no,
      expiryDate: it.expiry_date,
      dispenseNumber: it.dispense_number,
      prescriptionNumber: it.prescription_number,
      doctorName: it.doctor_name,
      pharmacistName: it.dispensed_by || 'Pharmacist',
      dispensingDate: new Date().toLocaleDateString(),
      warnings,
      lasaTallman,
      lasaConfusable,
    };

    const label = await db.execute(sql`
      INSERT INTO dispensing_labels (dispense_item_id, label_data, printed_at, printed_by)
      VALUES (${id}, ${JSON.stringify(labelData)}::jsonb, now(), ${it.dispensed_by || 'system'})
      RETURNING *
    `);
    await db.execute(sql`UPDATE dispense_items SET label_printed = true WHERE id = ${id}`);

    res.json({ ...label.rows[0], label_data: labelData });
  } catch (err) { dbError(res, err); }
});

// Emergency dispensing (bypass prescription)
router.post("/pharmacy/dispensing/emergency", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    patient_id: z.number(),
    counter_id: z.number().optional(),
    doctor_verbal_order: z.string().min(1),
    reason: z.string().min(1),
    items: z.array(z.object({
      drug_master_id: z.number().optional(),
      brand_name: z.string(),
      generic_name: z.string(),
      strength: z.string().optional(),
      qty_requested: z.number(),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const seqResult = await db.execute(sql`SELECT nextval('dispense_number_seq') as num`);
    const dispNum = `EMR-${String((seqResult.rows[0] as any).num).padStart(5, '0')}`;

    const order = await db.execute(sql`
      INSERT INTO dispense_orders (patient_id, branch_id, counter_id, dispense_number, status, priority, notes, counselling_required)
      VALUES (${d.patient_id}, ${1}, ${d.counter_id || null}, ${dispNum}, 'in_progress', 'stat', ${`EMERGENCY: ${d.reason} | Doctor verbal order: ${d.doctor_verbal_order}`}, false)
      RETURNING *
    `);
    const orderId = (order.rows[0] as any).id;

    for (const it of d.items) {
      await db.execute(sql`
        INSERT INTO dispense_items (dispense_order_id, drug_master_id, brand_name, generic_name, strength, qty_requested, qty_dispensed)
        VALUES (${orderId}, ${it.drug_master_id || null}, ${it.brand_name}, ${it.generic_name}, ${it.strength || null}, ${it.qty_requested}, 0)
      `);
    }

    res.status(201).json(order.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== OTC SALES & POS COUNTER =====================

// POS Session management
router.get("/pharmacy/pos/sessions", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const status = req.query.status as string || null;
  try {
    const scope = resolveRequestBranchScope(req);
    let cond = branchScopeSql(scope, "s.branch_id") ?? sql`TRUE`;
    if (status) cond = sql`${cond} AND s.status = ${status}`;
    const rows = await db.execute(sql`
      SELECT s.*, c.counter_name, c.counter_type
      FROM pos_sessions s
      LEFT JOIN counters c ON s.counter_id = c.id
      WHERE ${cond}
      ORDER BY s.session_open_at DESC LIMIT 50
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/pos/sessions/active", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT s.*, c.counter_name, c.counter_type
      FROM pos_sessions s
      LEFT JOIN counters c ON s.counter_id = c.id
      WHERE s.status = 'open' AND ${branchScopeSql(resolveRequestBranchScope(req), "s.branch_id") ?? sql`TRUE`}
      ORDER BY s.session_open_at DESC LIMIT 1
    `);
    res.json(rows.rows[0] || null);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/pos/sessions", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    counter_id: z.number().optional(),
    cashier_name: z.string().min(1),
    opening_cash: z.number().default(0),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const targetBranchId = userPrimaryBranch(req);
    if (!assertBranchAllowed(req, res, targetBranchId)) return;
    const existing = await db.execute(sql`SELECT id FROM pos_sessions WHERE status = 'open' AND branch_id = ${targetBranchId} LIMIT 1`);
    if (existing.rows.length) { res.status(409).json({ error: "An active session already exists. Close it first.", session_id: existing.rows[0].id }); return; }
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO pos_sessions (branch_id, counter_id, cashier_name, opening_cash, status)
      VALUES (${targetBranchId}, ${d.counter_id || null}, ${d.cashier_name}, ${d.opening_cash}, 'open')
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/pos/sessions/:id/close", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({ closing_cash: z.number() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const stats = await db.execute(sql`
      SELECT
        COALESCE(SUM(CASE WHEN status='completed' AND transaction_type='sale' THEN net_amount ELSE 0 END),0) as total_sales,
        COALESCE(SUM(CASE WHEN status='completed' AND transaction_type='return' THEN net_amount ELSE 0 END),0) as total_returns,
        COUNT(*) FILTER (WHERE status='completed') as transaction_count
      FROM pos_transactions WHERE session_id = ${id}
    `);
    const s = stats.rows[0] as any;
    const result = await db.execute(sql`
      UPDATE pos_sessions SET status = 'closed', session_close_at = now(),
        closing_cash = ${body.data.closing_cash},
        total_sales = ${s.total_sales}, total_returns = ${s.total_returns},
        transaction_count = ${s.transaction_count}
      WHERE id = ${id} RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// POS session summary
router.get("/pharmacy/pos/sessions/:id/summary", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const session = await db.execute(sql`
      SELECT s.*, c.counter_name FROM pos_sessions s
      LEFT JOIN counters c ON s.counter_id = c.id WHERE s.id = ${id}
    `);
    if (!session.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const txns = await db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE transaction_type='sale' AND status='completed') as sale_count,
        COUNT(*) FILTER (WHERE transaction_type='return') as return_count,
        COUNT(*) FILTER (WHERE status='voided') as void_count,
        COALESCE(SUM(CASE WHEN transaction_type='sale' AND status='completed' THEN net_amount ELSE 0 END),0) as total_sales,
        COALESCE(SUM(CASE WHEN transaction_type='return' THEN net_amount ELSE 0 END),0) as total_returns,
        COALESCE(SUM(CASE WHEN payment_mode='cash' AND status='completed' THEN net_amount ELSE 0 END),0) as cash_sales,
        COALESCE(SUM(CASE WHEN payment_mode='upi' AND status='completed' THEN net_amount ELSE 0 END),0) as upi_sales,
        COALESCE(SUM(CASE WHEN payment_mode='card' AND status='completed' THEN net_amount ELSE 0 END),0) as card_sales,
        COALESCE(SUM(gst_total),0) as total_gst,
        COALESCE(SUM(discount_amount),0) as total_discount
      FROM pos_transactions WHERE session_id = ${id}
    `);
    res.json({ ...session.rows[0], ...txns.rows[0] });
  } catch (err) { dbError(res, err); }
});

// Drug search for POS (fast, returns batch/price info)
router.get("/pharmacy/pos/drug-search", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const q = (req.query.q as string || '').trim();
  if (!q) { res.json([]); return; }
  try {
    const rows = await db.execute(sql`
      SELECT dm.id, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        dm.mrp, dm.gst_rate, dm.hsn_code, dm.schedule_type, dm.is_formulary,
        dm.unit_of_measure, dc.name as category_name,
        (SELECT json_agg(json_build_object('rack_code', rl.rack_code, 'shelf', rl.shelf, 'bin', rl.bin))
         FROM drug_rack_mapping drm JOIN rack_locations rl ON rl.id = drm.rack_location_id
         WHERE drm.drug_master_id = dm.id) as rack_info,
        (SELECT json_agg(json_build_object(
          'pairId', lp.id, 'riskLevel', lp.risk_level, 'similarityType', lp.similarity_type,
          'tallman', CASE WHEN lp.drug_a_id = dm.id OR LOWER(lp.drug_a_name) = LOWER(dm.brand_name) OR LOWER(lp.drug_a_name) = LOWER(dm.generic_name) THEN lp.drug_a_tallman ELSE lp.drug_b_tallman END,
          'confusableDrug', CASE WHEN lp.drug_a_id = dm.id OR LOWER(lp.drug_a_name) = LOWER(dm.brand_name) OR LOWER(lp.drug_a_name) = LOWER(dm.generic_name) THEN lp.drug_b_name ELSE lp.drug_a_name END,
          'confusableTallman', CASE WHEN lp.drug_a_id = dm.id OR LOWER(lp.drug_a_name) = LOWER(dm.brand_name) OR LOWER(lp.drug_a_name) = LOWER(dm.generic_name) THEN lp.drug_b_tallman ELSE lp.drug_a_tallman END
        ))
         FROM lasa_pairs lp
         WHERE lp.is_active = true AND (
           lp.drug_a_id = dm.id OR lp.drug_b_id = dm.id
           OR LOWER(lp.drug_a_name) = LOWER(dm.brand_name) OR LOWER(lp.drug_b_name) = LOWER(dm.brand_name)
           OR LOWER(lp.drug_a_name) = LOWER(dm.generic_name) OR LOWER(lp.drug_b_name) = LOWER(dm.generic_name)
         )
        ) as lasa_info
      FROM drug_master dm
      LEFT JOIN drug_categories dc ON dm.drug_category_id = dc.id
      WHERE dm.is_active = true AND (
        dm.brand_name ILIKE ${'%' + q + '%'} OR dm.generic_name ILIKE ${'%' + q + '%'}
        OR dm.hsn_code ILIKE ${'%' + q + '%'} OR CAST(dm.id AS TEXT) = ${q}
      )
      ORDER BY dm.brand_name LIMIT 20
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// Create POS transaction (sale)
router.post("/pharmacy/pos/transactions", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    session_id: z.number(),
    customer_name: z.string().optional(),
    customer_phone: z.string().optional(),
    patient_id: z.number().optional(),
    prescription_id: z.number().optional(),
    items: z.array(z.object({
      drug_id: z.number().optional(),
      brand_name: z.string(),
      generic_name: z.string().optional(),
      strength: z.string().optional(),
      batch_no: z.string().optional(),
      qty: z.number().min(1),
      mrp: z.number(),
      discount: z.number().default(0),
      gst_rate: z.number().default(0),
      hsn_code: z.string().optional(),
      schedule_type: z.string().optional(),
    })).min(1),
    discount_amount: z.number().default(0),
    discount_type: z.string().optional(),
    payment_mode: z.enum(["cash","upi","card","insurance","credit","split"]),
    payment_reference: z.string().optional(),
    split_payments: z.array(z.object({ mode: z.string(), amount: z.number(), reference: z.string().optional() })).optional(),
    insurance_company: z.string().optional(),
    policy_number: z.string().optional(),
    preauth_code: z.string().optional(),
    cashier_name: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;

    const sessionCheck = await db.execute(sql`SELECT id, status, branch_id FROM pos_sessions WHERE id = ${d.session_id} AND status = 'open' LIMIT 1`);
    if (!sessionCheck.rows.length) { res.status(400).json({ error: "No active POS session found. Open a session first." }); return; }
    const sessionBranchId = (sessionCheck.rows[0] as any).branch_id ?? userPrimaryBranch(req);
    if (!assertBranchAllowed(req, res, sessionBranchId)) return;

    // Schedule gate: block H/H1 without prescription
    const scheduleBlocked = d.items.filter(it => ['H','H1','X','narcotic','psychotropic'].includes(it.schedule_type || ''));
    if (scheduleBlocked.length > 0 && !d.prescription_id) {
      res.status(400).json({
        error: "Schedule H/H1/X drugs require a valid prescription",
        blocked_items: scheduleBlocked.map(it => it.brand_name),
      });
      return;
    }

    const itemsWithTotals = d.items.map(it => {
      const lineSubtotal = it.qty * it.mrp;
      const lineDiscount = it.discount || 0;
      const taxableAmount = lineSubtotal - lineDiscount;
      const gstAmount = taxableAmount * (it.gst_rate / 100);
      const lineTotal = taxableAmount + gstAmount;
      return { ...it, line_subtotal: lineSubtotal, gst_amount: gstAmount, line_total: lineTotal };
    });

    const subtotal = itemsWithTotals.reduce((s, it) => s + it.line_subtotal, 0);
    const gstTotal = itemsWithTotals.reduce((s, it) => s + it.gst_amount, 0);
    const netAmount = subtotal - d.discount_amount + gstTotal;

    const seqResult = await db.execute(sql`SELECT nextval('pos_txn_number_seq') as num`);
    const txnNum = `INV-${String((seqResult.rows[0] as any).num).padStart(6, '0')}`;

    const result = await db.execute(sql`
      INSERT INTO pos_transactions (session_id, branch_id, transaction_number, patient_id, customer_name, customer_phone,
        transaction_type, prescription_id, items, subtotal, discount_amount, discount_type, gst_total, net_amount,
        payment_mode, payment_reference, split_payments, insurance_company, policy_number, preauth_code, cashier_name, status)
      VALUES (${d.session_id}, ${sessionBranchId}, ${txnNum}, ${d.patient_id || null}, ${d.customer_name || null}, ${d.customer_phone || null},
        'sale', ${d.prescription_id || null}, ${JSON.stringify(itemsWithTotals)}::jsonb,
        ${subtotal}, ${d.discount_amount}, ${d.discount_type || null}, ${gstTotal}, ${netAmount},
        ${d.payment_mode}, ${d.payment_reference || null},
        ${d.split_payments ? JSON.stringify(d.split_payments) : null}::jsonb,
        ${d.insurance_company || null}, ${d.policy_number || null}, ${d.preauth_code || null},
        ${d.cashier_name || null}, 'completed')
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// List POS transactions
router.get("/pharmacy/pos/transactions", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const sessionId = req.query.session_id ? validId(req.query.session_id as string) : null;
  try {
    const conds: any[] = [branchScopeSql(resolveRequestBranchScope(req), "t.branch_id") ?? sql`TRUE`];
    if (sessionId) conds.push(sql`t.session_id = ${sessionId}`);
    const cond = conds.reduce((a, b) => sql`${a} AND ${b}`);
    const rows = await db.execute(sql`
      SELECT t.*, pp.name as patient_name FROM pos_transactions t
      LEFT JOIN pharm_patients pp ON t.patient_id = pp.id
      WHERE ${cond} ORDER BY t.created_at DESC LIMIT 100
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// Get single transaction
router.get("/pharmacy/pos/transactions/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const row = await db.execute(sql`
      SELECT t.*, pp.name as patient_name, pp.phone as patient_phone_record
      FROM pos_transactions t LEFT JOIN pharm_patients pp ON t.patient_id = pp.id
      WHERE t.id = ${id}
    `);
    if (!row.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const branchId = (row.rows[0] as any).branch_id;
    if (!assertBranchAllowed(req, res, branchId)) return;
    res.json(row.rows[0]);
  } catch (err) { dbError(res, err); }
});

// Void transaction
router.patch("/pharmacy/pos/transactions/:id/void", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({ voided_by: z.string().min(1), void_reason: z.string().min(1) }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const txn = await db.execute(sql`SELECT t.*, s.status as session_status FROM pos_transactions t LEFT JOIN pos_sessions s ON t.session_id = s.id WHERE t.id = ${id} AND t.status = 'completed' LIMIT 1`);
    if (!txn.rows.length) { res.status(404).json({ error: "Transaction not found or already voided" }); return; }
    if (!assertBranchAllowed(req, res, (txn.rows[0] as any).branch_id)) return;
    const result = await db.execute(sql`
      UPDATE pos_transactions SET status = 'voided', voided_by = ${body.data.voided_by}, void_reason = ${body.data.void_reason}
      WHERE id = ${id} AND status = 'completed' RETURNING *
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Transaction not found or already voided" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// Process return
router.post("/pharmacy/pos/returns", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    original_transaction_id: z.number(),
    return_reason: z.string().min(1),
    items: z.array(z.object({
      brand_name: z.string(),
      qty: z.number(),
      mrp: z.number(),
      refund_line_total: z.number(),
    })).min(1),
    refund_mode: z.enum(["cash","upi","store_credit"]),
    return_condition: z.enum(["good","damaged","expired"]).default("good"),
    approved_by: z.string().min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;

    const origTxn = await db.execute(sql`SELECT * FROM pos_transactions WHERE id = ${d.original_transaction_id} AND status = 'completed' LIMIT 1`);
    if (!origTxn.rows.length) { res.status(400).json({ error: "Original transaction not found or not eligible for return" }); return; }
    const orig = origTxn.rows[0] as any;
    const origBranchId = orig.branch_id ?? userPrimaryBranch(req);
    if (!assertBranchAllowed(req, res, origBranchId)) return;

    const refundAmount = d.items.reduce((s, it) => s + it.refund_line_total, 0);
    const result = await db.execute(sql`
      INSERT INTO pos_returns (original_transaction_id, branch_id, return_reason, items, refund_amount, refund_mode, return_condition, approved_by)
      VALUES (${d.original_transaction_id}, ${origBranchId}, ${d.return_reason}, ${JSON.stringify(d.items)}::jsonb, ${refundAmount}, ${d.refund_mode}, ${d.return_condition}, ${d.approved_by})
      RETURNING *
    `);
    await db.execute(sql`UPDATE pos_transactions SET status = 'refunded' WHERE id = ${d.original_transaction_id}`);

    const seqResult = await db.execute(sql`SELECT nextval('pos_txn_number_seq') as num`);
    const txnNum = `INV-${String((seqResult.rows[0] as any).num).padStart(6, '0')}`;
    await db.execute(sql`
      INSERT INTO pos_transactions (session_id, branch_id, transaction_number, patient_id, customer_name, customer_phone,
        transaction_type, items, subtotal, discount_amount, gst_total, net_amount, payment_mode, cashier_name, status)
      VALUES (${orig.session_id}, ${origBranchId}, ${txnNum}, ${orig.patient_id}, ${orig.customer_name}, ${orig.customer_phone},
        'return', ${JSON.stringify(d.items)}::jsonb, ${refundAmount}, 0, 0, ${refundAmount},
        ${d.refund_mode === 'store_credit' ? 'cash' : d.refund_mode}, ${d.approved_by}, 'completed')
    `);

    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// POS Stats
router.get("/pharmacy/pos/stats", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const scope = resolveRequestBranchScope(req);
    if (scope !== null && scope.length === 0) {
      res.json({ today_transactions: 0, today_sales: 0, today_returns: 0, active_sessions: 0 });
      return;
    }
    const bs = scope ? sql` AND branch_id = ANY(${scope}::int[])` : sql``;
    const stats = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM pos_transactions WHERE status='completed' AND created_at > now() - interval '24 hours'${bs}) as today_transactions,
        (SELECT COALESCE(SUM(net_amount),0) FROM pos_transactions WHERE status='completed' AND transaction_type='sale' AND created_at > now() - interval '24 hours'${bs}) as today_sales,
        (SELECT count(*) FROM pos_returns WHERE created_at > now() - interval '24 hours'${bs}) as today_returns,
        (SELECT count(*) FROM pos_sessions WHERE status='open'${bs}) as active_sessions
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

export default router;
