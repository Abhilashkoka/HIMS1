// SCOPE: org-wide — TPA / insurer master data (companies, plans, tariffs) is
// org-level catalog. Per-claim/preauth scoping is enforced in tpa-integration.ts.
import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requirePermission, readOnly, requireWriteRole } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";

const router = Router();

router.use("/tpa", requireAuth);

// ── Dashboard ──
router.get("/tpa/dashboard", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const [tpas, cards, schemes, corps, expiring] = await Promise.all([
      db.execute(sql`SELECT count(*) as total, count(*) FILTER (WHERE status='active') as active FROM tpa_master`),
      db.execute(sql`SELECT count(*) as total, count(*) FILTER (WHERE is_active=true) as active FROM tariff_rate_cards`),
      db.execute(sql`SELECT count(*) as total, count(*) FILTER (WHERE is_active=true) as active FROM government_schemes`),
      db.execute(sql`SELECT count(*) as total, sum(current_outstanding) as outstanding FROM corporate_accounts WHERE is_active=true`),
      db.execute(sql`SELECT id, tpa_name, valid_upto, status FROM tpa_master WHERE valid_upto IS NOT NULL AND valid_upto <= CURRENT_DATE + INTERVAL '90 days' AND status = 'active' ORDER BY valid_upto ASC LIMIT 10`),
    ]);
    res.json({
      tpas: tpas.rows[0],
      rate_cards: cards.rows[0],
      schemes: schemes.rows[0],
      corporates: corps.rows[0],
      expiring_empanelments: expiring.rows,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── Insurance Companies ──
router.get("/tpa/insurance-companies", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM insurance_companies ORDER BY company_name`);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/insurance-companies", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { company_name, company_type, gstin, pan, registered_address } = req.body;
    if (!company_name) return res.status(400).json({ error: "company_name required" });
    const result = await db.execute(sql`
      INSERT INTO insurance_companies (company_name, company_type, gstin, pan, registered_address)
      VALUES (${company_name}, ${company_type || 'private_sector'}, ${gstin || null}, ${pan || null}, ${registered_address || null})
      RETURNING *`);
    return res.json({ message: "Insurance company created", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/tpa/insurance-companies/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params; const f = req.body; const s: any[] = [];
    if (f.company_name !== undefined) s.push(sql`company_name = ${f.company_name}`);
    if (f.company_type !== undefined) s.push(sql`company_type = ${f.company_type}`);
    if (f.gstin !== undefined) s.push(sql`gstin = ${f.gstin}`);
    if (f.pan !== undefined) s.push(sql`pan = ${f.pan}`);
    if (f.registered_address !== undefined) s.push(sql`registered_address = ${f.registered_address}`);
    if (f.is_active !== undefined) s.push(sql`is_active = ${f.is_active}`);
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE insurance_companies SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── TPA Master ──
router.get("/tpa/master", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, search } = req.query;
    const parts = [sql`SELECT t.*, ic.company_name as insurer_name FROM tpa_master t LEFT JOIN insurance_companies ic ON t.insurance_company_id = ic.id`];
    const conds: any[] = [];
    if (status && status !== "all") conds.push(sql`t.status = ${status}`);
    if (search) conds.push(sql`(t.tpa_name ILIKE ${'%' + search + '%'} OR t.empanelment_number ILIKE ${'%' + search + '%'})`);
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY t.tpa_name`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/master", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.tpa_name) return res.status(400).json({ error: "tpa_name required" });
    const result = await db.execute(sql`
      INSERT INTO tpa_master (insurance_company_id, tpa_name, tpa_type, empanelment_number, empanelment_date, valid_upto,
        preauth_email, preauth_phone, preauth_portal_url, claims_email, claims_phone,
        escalation_contact_name, escalation_phone, escalation_email,
        submission_mode, payment_cycle_days, tds_applicable, tds_rate_percent, gst_on_tds, status)
      VALUES (${b.insurance_company_id || null}, ${b.tpa_name}, ${b.tpa_type || 'TPA'},
        ${b.empanelment_number || null}, ${b.empanelment_date || null}, ${b.valid_upto || null},
        ${b.preauth_email || null}, ${b.preauth_phone || null}, ${b.preauth_portal_url || null},
        ${b.claims_email || null}, ${b.claims_phone || null},
        ${b.escalation_contact_name || null}, ${b.escalation_phone || null}, ${b.escalation_email || null},
        ${b.submission_mode || 'online_portal'}, ${b.payment_cycle_days || 30},
        ${b.tds_applicable || false}, ${b.tds_rate_percent || 0}, ${b.gst_on_tds || false}, 'active')
      RETURNING *`);
    return res.json({ message: "TPA created", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/tpa/master/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params; const f = req.body; const s: any[] = [];
    const fields = ['tpa_name','tpa_type','insurance_company_id','empanelment_number','empanelment_date','valid_upto',
      'preauth_email','preauth_phone','preauth_portal_url','claims_email','claims_phone',
      'escalation_contact_name','escalation_phone','escalation_email',
      'submission_mode','payment_cycle_days','tds_applicable','tds_rate_percent','gst_on_tds',
      'status','is_active','empanelment_document_url','mou_document_url'];
    for (const k of fields) { if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`); }
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE tpa_master SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── TPA Contacts ──
router.get("/tpa/contacts/:tpaId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM tpa_contacts WHERE tpa_id = ${Number(req.params.tpaId)} ORDER BY is_primary DESC, contact_name`);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/contacts", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, contact_name, designation, department, phone, email, is_primary } = req.body;
    if (!tpa_id || !contact_name) return res.status(400).json({ error: "tpa_id and contact_name required" });
    const result = await db.execute(sql`
      INSERT INTO tpa_contacts (tpa_id, contact_name, designation, department, phone, email, is_primary)
      VALUES (${tpa_id}, ${contact_name}, ${designation || null}, ${department || 'preauth'}, ${phone || null}, ${email || null}, ${is_primary || false})
      RETURNING *`);
    return res.json({ message: "Contact added", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.delete("/tpa/contacts/:id", requireRbac("billing","billing_tpa",null,"void"), async (req: Request, res: Response) => {
  try {
    await db.execute(sql`DELETE FROM tpa_contacts WHERE id = ${Number(req.params.id)}`);
    res.json({ message: "Deleted" });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── Rate Cards ──
router.get("/tpa/rate-cards", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { tpa_id } = req.query;
    const parts = [sql`SELECT rc.*, t.tpa_name FROM tariff_rate_cards rc LEFT JOIN tpa_master t ON rc.tpa_id = t.id`];
    if (tpa_id) parts.push(sql`WHERE rc.tpa_id = ${Number(tpa_id)}`);
    parts.push(sql`ORDER BY rc.effective_from DESC NULLS LAST`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/rate-cards", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, card_name, effective_from, effective_to, room_type, daily_rate, approved_by } = req.body;
    if (!tpa_id || !card_name) return res.status(400).json({ error: "tpa_id and card_name required" });
    const result = await db.execute(sql`
      INSERT INTO tariff_rate_cards (tpa_id, card_name, effective_from, effective_to, room_type, daily_rate, approved_by)
      VALUES (${tpa_id}, ${card_name}, ${effective_from || null}, ${effective_to || null}, ${room_type || 'general'}, ${daily_rate || 0}, ${approved_by || null})
      RETURNING *`);
    return res.json({ message: "Rate card created", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/tpa/rate-cards/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params; const f = req.body; const s: any[] = [];
    if (f.card_name !== undefined) s.push(sql`card_name = ${f.card_name}`);
    if (f.effective_from !== undefined) s.push(sql`effective_from = ${f.effective_from}`);
    if (f.effective_to !== undefined) s.push(sql`effective_to = ${f.effective_to}`);
    if (f.room_type !== undefined) s.push(sql`room_type = ${f.room_type}`);
    if (f.daily_rate !== undefined) s.push(sql`daily_rate = ${f.daily_rate}`);
    if (f.is_active !== undefined) s.push(sql`is_active = ${f.is_active}`);
    if (f.approved_by !== undefined) s.push(sql`approved_by = ${f.approved_by}`);
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE tariff_rate_cards SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── Procedure Rates ──
router.get("/tpa/procedure-rates", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { rate_card_id, tpa_id, search } = req.query;
    const parts = [sql`SELECT * FROM tariff_procedure_rates`];
    const conds: any[] = [];
    if (rate_card_id) conds.push(sql`rate_card_id = ${Number(rate_card_id)}`);
    if (tpa_id) conds.push(sql`tpa_id = ${Number(tpa_id)}`);
    if (search) conds.push(sql`(procedure_name ILIKE ${'%' + search + '%'} OR icd10_code ILIKE ${'%' + search + '%'} OR cpt_code ILIKE ${'%' + search + '%'})`);
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY procedure_name`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/procedure-rates", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.rate_card_id || !b.procedure_name) return res.status(400).json({ error: "rate_card_id and procedure_name required" });
    const result = await db.execute(sql`
      INSERT INTO tariff_procedure_rates (rate_card_id, tpa_id, procedure_name, icd10_code, cpt_code, procedure_category,
        package_rate, includes_room, includes_pharmacy, includes_consumables, includes_doctor_fee, max_stay_days, implant_billing, notes)
      VALUES (${b.rate_card_id}, ${b.tpa_id || null}, ${b.procedure_name}, ${b.icd10_code || null}, ${b.cpt_code || null},
        ${b.procedure_category || 'surgical'}, ${b.package_rate || 0}, ${b.includes_room || false}, ${b.includes_pharmacy || false},
        ${b.includes_consumables || false}, ${b.includes_doctor_fee || false}, ${b.max_stay_days || null}, ${b.implant_billing || 'separate'}, ${b.notes || null})
      RETURNING *`);
    return res.json({ message: "Procedure rate added", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/tpa/procedure-rates/bulk", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { rate_card_id, tpa_id, procedures } = req.body;
    if (!rate_card_id || !procedures?.length) return res.status(400).json({ error: "rate_card_id and procedures array required" });
    let inserted = 0;
    for (const p of procedures) {
      await db.execute(sql`
        INSERT INTO tariff_procedure_rates (rate_card_id, tpa_id, procedure_name, icd10_code, cpt_code, procedure_category,
          package_rate, includes_room, includes_pharmacy, includes_consumables, includes_doctor_fee, max_stay_days, implant_billing)
        VALUES (${rate_card_id}, ${tpa_id || null}, ${p.procedure_name || 'Unknown'}, ${p.icd10_code || null}, ${p.cpt_code || null},
          ${p.procedure_category || 'surgical'}, ${p.package_rate || 0}, ${p.includes_room || false}, ${p.includes_pharmacy || false},
          ${p.includes_consumables || false}, ${p.includes_doctor_fee || false}, ${p.max_stay_days || null}, ${p.implant_billing || 'separate'})`);
      inserted++;
    }
    return res.json({ message: `${inserted} procedure rates imported`, count: inserted });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.delete("/tpa/procedure-rates/:id", requireRbac("billing","billing_tpa",null,"void"), async (req: Request, res: Response) => {
  try {
    await db.execute(sql`DELETE FROM tariff_procedure_rates WHERE id = ${Number(req.params.id)}`);
    res.json({ message: "Deleted" });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── Exclusion Rules ──
router.get("/tpa/exclusions", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, rate_card_id } = req.query;
    const parts = [sql`SELECT * FROM tpa_exclusion_rules`];
    const conds: any[] = [];
    if (tpa_id) conds.push(sql`tpa_id = ${Number(tpa_id)}`);
    if (rate_card_id) conds.push(sql`rate_card_id = ${Number(rate_card_id)}`);
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY item_name`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/exclusions", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, rate_card_id, exclusion_type, item_name, item_code, exclusion_reason, is_absolute } = req.body;
    if (!tpa_id || !item_name) return res.status(400).json({ error: "tpa_id and item_name required" });
    const result = await db.execute(sql`
      INSERT INTO tpa_exclusion_rules (tpa_id, rate_card_id, exclusion_type, item_name, item_code, exclusion_reason, is_absolute)
      VALUES (${tpa_id}, ${rate_card_id || null}, ${exclusion_type || 'item'}, ${item_name}, ${item_code || null}, ${exclusion_reason || null}, ${is_absolute !== false})
      RETURNING *`);
    return res.json({ message: "Exclusion added", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/tpa/exclusions/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params; const f = req.body;
    const s: any[] = [];
    if (f.is_active !== undefined) s.push(sql`is_active = ${f.is_active}`);
    if (f.exclusion_reason !== undefined) s.push(sql`exclusion_reason = ${f.exclusion_reason}`);
    if (s.length === 0) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE tpa_exclusion_rules SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── Sub-limit Rules ──
router.get("/tpa/sublimits", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, rate_card_id } = req.query;
    const parts = [sql`SELECT * FROM tpa_sublimit_rules`];
    const conds: any[] = [];
    if (tpa_id) conds.push(sql`tpa_id = ${Number(tpa_id)}`);
    if (rate_card_id) conds.push(sql`rate_card_id = ${Number(rate_card_id)}`);
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY benefit_type`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/sublimits", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, rate_card_id, benefit_type, limit_type, limit_value, applies_to, notes } = req.body;
    if (!tpa_id || !benefit_type) return res.status(400).json({ error: "tpa_id and benefit_type required" });
    const result = await db.execute(sql`
      INSERT INTO tpa_sublimit_rules (tpa_id, rate_card_id, benefit_type, limit_type, limit_value, applies_to, notes)
      VALUES (${tpa_id}, ${rate_card_id || null}, ${benefit_type}, ${limit_type || 'per_day'}, ${limit_value || 0}, ${applies_to || 'all'}, ${notes || null})
      RETURNING *`);
    return res.json({ message: "Sub-limit added", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.delete("/tpa/sublimits/:id", requireRbac("billing","billing_tpa",null,"void"), async (req: Request, res: Response) => {
  try {
    await db.execute(sql`DELETE FROM tpa_sublimit_rules WHERE id = ${Number(req.params.id)}`);
    res.json({ message: "Deleted" });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── Copay Rules ──
router.get("/tpa/copay-rules", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, rate_card_id } = req.query;
    const parts = [sql`SELECT * FROM copay_rules`];
    const conds: any[] = [];
    if (tpa_id) conds.push(sql`tpa_id = ${Number(tpa_id)}`);
    if (rate_card_id) conds.push(sql`rate_card_id = ${Number(rate_card_id)}`);
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY applies_to`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/copay-rules", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, rate_card_id, copay_type, copay_percent, copay_amount, applies_to, condition_details } = req.body;
    if (!tpa_id) return res.status(400).json({ error: "tpa_id required" });
    const result = await db.execute(sql`
      INSERT INTO copay_rules (tpa_id, rate_card_id, copay_type, copay_percent, copay_amount, applies_to, condition_details)
      VALUES (${tpa_id}, ${rate_card_id || null}, ${copay_type || 'fixed_percent'}, ${copay_percent || null}, ${copay_amount || null}, ${applies_to || 'all'}, ${condition_details || null})
      RETURNING *`);
    return res.json({ message: "Copay rule added", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.delete("/tpa/copay-rules/:id", requireRbac("billing","billing_tpa",null,"void"), async (req: Request, res: Response) => {
  try {
    await db.execute(sql`DELETE FROM copay_rules WHERE id = ${Number(req.params.id)}`);
    res.json({ message: "Deleted" });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── Government Schemes ──
router.get("/tpa/government-schemes", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM government_schemes ORDER BY scheme_name`);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/government-schemes", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.scheme_name) return res.status(400).json({ error: "scheme_name required" });
    const result = await db.execute(sql`
      INSERT INTO government_schemes (scheme_name, scheme_type, state, scheme_code, portal_url, api_endpoint,
        empanelment_id, empanelment_valid_upto, helpdesk_phone, helpdesk_email)
      VALUES (${b.scheme_name}, ${b.scheme_type || 'PMJAY'}, ${b.state || null}, ${b.scheme_code || null},
        ${b.portal_url || null}, ${b.api_endpoint || null}, ${b.empanelment_id || null},
        ${b.empanelment_valid_upto || null}, ${b.helpdesk_phone || null}, ${b.helpdesk_email || null})
      RETURNING *`);
    return res.json({ message: "Scheme created", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/tpa/government-schemes/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params; const f = req.body; const s: any[] = [];
    const fields = ['scheme_name','scheme_type','state','scheme_code','portal_url','api_endpoint',
      'empanelment_id','empanelment_valid_upto','helpdesk_phone','helpdesk_email','is_active'];
    for (const k of fields) { if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`); }
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE government_schemes SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── Corporate Accounts ──
router.get("/tpa/corporate-accounts", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { search } = req.query;
    const parts = [sql`SELECT ca.*, (SELECT count(*) FROM corporate_employees ce WHERE ce.corporate_account_id = ca.id AND ce.is_active = true) as active_employees FROM corporate_accounts ca`];
    if (search) parts.push(sql`WHERE ca.company_name ILIKE ${'%' + search + '%'}`);
    parts.push(sql`ORDER BY ca.company_name`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/corporate-accounts", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.company_name) return res.status(400).json({ error: "company_name required" });
    const result = await db.execute(sql`
      INSERT INTO corporate_accounts (company_name, industry, hr_contact_name, hr_phone, hr_email,
        insurance_provider, policy_number, policy_valid_upto, credit_limit, payment_cycle_days, billing_cycle)
      VALUES (${b.company_name}, ${b.industry || null}, ${b.hr_contact_name || null}, ${b.hr_phone || null}, ${b.hr_email || null},
        ${b.insurance_provider || null}, ${b.policy_number || null}, ${b.policy_valid_upto || null},
        ${b.credit_limit || 0}, ${b.payment_cycle_days || 30}, ${b.billing_cycle || 'monthly'})
      RETURNING *`);
    return res.json({ message: "Corporate account created", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/tpa/corporate-accounts/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params; const f = req.body; const s: any[] = [];
    const fields = ['company_name','industry','hr_contact_name','hr_phone','hr_email',
      'insurance_provider','policy_number','policy_valid_upto','credit_limit','current_outstanding',
      'payment_cycle_days','billing_cycle','is_active'];
    for (const k of fields) { if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`); }
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE corporate_accounts SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── Corporate Employees ──
router.get("/tpa/corporate-employees/:accountId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM corporate_employees WHERE corporate_account_id = ${Number(req.params.accountId)} ORDER BY employee_name`);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/tpa/corporate-employees", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.corporate_account_id || !b.employee_name) return res.status(400).json({ error: "corporate_account_id and employee_name required" });
    const result = await db.execute(sql`
      INSERT INTO corporate_employees (corporate_account_id, employee_name, employee_id, designation,
        date_of_birth, gender, sum_insured, dependents, policy_start_date, policy_end_date)
      VALUES (${b.corporate_account_id}, ${b.employee_name}, ${b.employee_id || null}, ${b.designation || null},
        ${b.date_of_birth || null}, ${b.gender || null}, ${b.sum_insured || 0},
        ${JSON.stringify(b.dependents || [])}, ${b.policy_start_date || null}, ${b.policy_end_date || null})
      RETURNING *`);
    return res.json({ message: "Employee added", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/tpa/corporate-employees/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params; const f = req.body; const s: any[] = [];
    if (f.is_active !== undefined) s.push(sql`is_active = ${f.is_active}`);
    if (f.sum_insured !== undefined) s.push(sql`sum_insured = ${f.sum_insured}`);
    if (f.designation !== undefined) s.push(sql`designation = ${f.designation}`);
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE corporate_employees SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── Rate Comparison ──
router.get("/tpa/rate-comparison", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { procedure_name } = req.query;
    if (!procedure_name) return res.status(400).json({ error: "procedure_name required" });
    const result = await db.execute(sql`
      SELECT pr.*, rc.card_name, rc.room_type, rc.daily_rate, t.tpa_name
      FROM tariff_procedure_rates pr
      JOIN tariff_rate_cards rc ON pr.rate_card_id = rc.id
      JOIN tpa_master t ON pr.tpa_id = t.id
      WHERE pr.procedure_name ILIKE ${'%' + procedure_name + '%'}
        AND rc.is_active = true
      ORDER BY pr.package_rate ASC`);
    return res.json(result.rows);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

export default router;
