import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const router = Router();
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

router.get("/pharmacy/categories", async (_req, res) => {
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

router.post("/pharmacy/categories", async (req, res) => {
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

router.patch("/pharmacy/categories/:id", async (req, res) => {
  const id = validId(req.params.id);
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

router.get("/pharmacy/drugs", async (req, res) => {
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

router.get("/pharmacy/drugs/:id", async (req, res) => {
  const id = validId(req.params.id);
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

router.post("/pharmacy/drugs", async (req, res) => {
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

router.patch("/pharmacy/drugs/:id", async (req, res) => {
  const id = validId(req.params.id);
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

router.put("/pharmacy/drugs/:id/formulary", async (req, res) => {
  const id = validId(req.params.id);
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

router.post("/pharmacy/drugs/bulk-import", async (req, res) => {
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

router.get("/pharmacy/interactions", async (req, res) => {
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

router.post("/pharmacy/interactions", async (req, res) => {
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

router.delete("/pharmacy/interactions/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    await db.execute(sql`DELETE FROM drug_interactions WHERE id = ${id}`);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/check-interactions", async (req, res) => {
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

router.get("/pharmacy/allergies", async (_req, res) => {
  try {
    const rows = await db.execute(sql`SELECT * FROM drug_allergies_db ORDER BY drug_generic`);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/allergies", async (req, res) => {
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

router.get("/pharmacy/racks", async (req, res) => {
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

router.post("/pharmacy/racks", async (req, res) => {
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

router.patch("/pharmacy/racks/:id", async (req, res) => {
  const id = validId(req.params.id);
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

router.post("/pharmacy/drug-rack-mapping", async (req, res) => {
  const body = z.object({
    drugMasterId: z.number(),
    branchId: z.number(),
    rackLocationId: z.number(),
    primaryLocation: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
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

router.delete("/pharmacy/drug-rack-mapping/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    await db.execute(sql`DELETE FROM drug_rack_mapping WHERE id = ${id}`);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/generic-brands", async (req, res) => {
  const search = req.query.search as string | undefined;
  try {
    const where = search ? sql`WHERE generic_name ILIKE ${'%' + search + '%'} OR brand_name ILIKE ${'%' + search + '%'}` : sql``;
    const rows = await db.execute(sql`SELECT * FROM generic_brand_mapping ${where} ORDER BY generic_name, brand_name`);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/generic-brands", async (req, res) => {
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

router.get("/pharmacy/stats", async (_req, res) => {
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

export default router;
