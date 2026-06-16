import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { db, pool } from "@workspace/db";
import { branchFilterRaw, resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";
import { requireUserOrgId } from "../lib/tenant-scope";

const router = Router();

router.get("/roster/templates", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { department_id, branch_id } = req.query as any;
    const bf = branchFilterRaw(req, "", 2);
    let q = `SELECT * FROM roster_templates WHERE org_id = $1 AND ${bf.clause}`;
    const params: any[] = [orgId, ...bf.params];
    let idx = bf.nextParam;
    if (branch_id) {
      const scope = resolveRequestBranchScope(req);
      if (!isBranchAllowed(scope, Number(branch_id))) { res.json([]); return; }
      q += ` AND branch_id = $${idx}`; params.push(Number(branch_id)); idx++;
    }
    if (department_id) { q += ` AND department_id = $${idx}`; params.push(department_id); idx++; }
    q += " ORDER BY template_name";
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/templates", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const user = (req as any).user;
    const { template_name, template_code, department_id, branch_id, template_type, rotation_weeks, template_data, is_default } = req.body;
    const scope = resolveRequestBranchScope(req);
    let bId: number | null = branch_id ?? user.branchId ?? null;
    if (bId == null && Array.isArray(scope) && scope.length) bId = scope[0];
    if (!assertBranchAllowed(req, res, bId, { allowNull: false })) return;
    const r = await pool.query(
      `INSERT INTO roster_templates (org_id, branch_id, template_name, template_code, department_id,
       template_type, rotation_weeks, template_data, is_default, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [orgId, bId, template_name, template_code, department_id,
       template_type || 'weekly', rotation_weeks || 1, JSON.stringify(template_data || []),
       is_default || false, user.id]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/templates/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const existing = await pool.query("SELECT branch_id FROM roster_templates WHERE id = $1", [req.params.id]);
    if (!existing.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id, { allowNull: true })) return;
    const { template_name, template_data, is_default, is_active, rotation_weeks } = req.body;
    const r = await pool.query(
      `UPDATE roster_templates SET template_name=COALESCE($2,template_name),
       template_data=COALESCE($3,template_data), is_default=COALESCE($4,is_default),
       is_active=COALESCE($5,is_active), rotation_weeks=COALESCE($6,rotation_weeks),
       updated_at=NOW() WHERE id=$1 RETURNING *`,
      [req.params.id, template_name,
       template_data ? JSON.stringify(template_data) : null,
       is_default, is_active, rotation_weeks]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.delete("/roster/templates/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"void"), async (req: Request, res: Response) => {
  try {
    const existing = await pool.query("SELECT branch_id FROM roster_templates WHERE id = $1", [req.params.id]);
    if (!existing.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id, { allowNull: true })) return;
    await pool.query("DELETE FROM roster_templates WHERE id = $1", [req.params.id]);
    res.json({ success: true });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/templates/:id/apply", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const user = (req as any).user;
    const { target_start_date, department_id, branch_id } = req.body;
    const tmpl = await pool.query("SELECT * FROM roster_templates WHERE id = $1", [req.params.id]);
    if (!tmpl.rows[0]) return res.status(404).json({ error: "Template not found" });
    const t = tmpl.rows[0];
    if (!assertBranchAllowed(req, res, (t as any).branch_id, { allowNull: true })) return;
    const targetBranch = branch_id ?? t.branch_id;
    if (!assertBranchAllowed(req, res, targetBranch, { allowNull: false })) return;
    const data = typeof t.template_data === 'string' ? JSON.parse(t.template_data) : (t.template_data || []);

    let applied = 0;
    const startDate = new Date(target_start_date);

    for (const entry of data) {
      const assignDate = new Date(startDate);
      assignDate.setDate(assignDate.getDate() + (entry.day_offset || 0));
      const dateStr = assignDate.toISOString().split("T")[0];

      await pool.query(
        `INSERT INTO roster_assignments (org_id, branch_id, department_id, staff_id, shift_id,
         assignment_date, assignment_type, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'scheduled',$8)
         ON CONFLICT DO NOTHING`,
        [orgId, targetBranch, department_id || t.department_id,
         entry.staff_id, entry.shift_id, dateStr, entry.assignment_type || 'regular', user.id]);
      applied++;
    }

    return res.json({ applied, template: t.template_name, target_start_date });
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

router.post("/roster/copy", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const user = (req as any).user;
    const { source_start_date, source_end_date, target_start_date, department_id, branch_id,
      copy_assignments, copy_oncall, copy_leaves } = req.body;
    const scope = resolveRequestBranchScope(req);
    let bId: number | null = branch_id ?? user.branchId ?? null;
    if (bId == null && Array.isArray(scope) && scope.length) bId = scope[0];
    if (!assertBranchAllowed(req, res, bId, { allowNull: false })) return;

    const sourceDays = Math.ceil((new Date(source_end_date).getTime() - new Date(source_start_date).getTime()) / 86400000) + 1;
    const target_end_date = new Date(target_start_date);
    target_end_date.setDate(target_end_date.getDate() + sourceDays - 1);

    const job = await pool.query(
      `INSERT INTO roster_copy_jobs (org_id, branch_id, source_start_date, source_end_date,
       target_start_date, target_end_date, department_id, copy_assignments, copy_oncall,
       copy_leaves, status, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'processing',$11) RETURNING *`,
      [orgId, bId, source_start_date, source_end_date, target_start_date,
       target_end_date.toISOString().split("T")[0], department_id,
       copy_assignments !== false, copy_oncall !== false, copy_leaves || false, user.id]);

    let assignmentsCopied = 0;
    let staffCopied = new Set();

    if (copy_assignments !== false) {
      const bf = branchFilterRaw(req, "", 4);
      let q = `SELECT * FROM roster_assignments WHERE org_id = $3
        AND assignment_date BETWEEN $1 AND $2 AND ${bf.clause}`;
      const params: any[] = [source_start_date, source_end_date, orgId, ...bf.params];
      let idx = bf.nextParam;
      if (department_id) { q += ` AND department_id = $${idx}`; params.push(department_id); idx++; }
      const sourceAssignments = await pool.query(q, params);

      for (const sa of sourceAssignments.rows) {
        const dayOffset = Math.ceil((new Date(sa.assignment_date).getTime() - new Date(source_start_date).getTime()) / 86400000);
        const newDate = new Date(target_start_date);
        newDate.setDate(newDate.getDate() + dayOffset);
        const dateStr = newDate.toISOString().split("T")[0];

        // Only copy into branches the user is allowed to write
        if (!isBranchAllowed(scope, sa.branch_id)) continue;

        await pool.query(
          `INSERT INTO roster_assignments (org_id, branch_id, department_id, staff_id, shift_id,
           assignment_date, assignment_type, status, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'scheduled',$8)
           ON CONFLICT DO NOTHING`,
          [orgId, sa.branch_id, sa.department_id, sa.staff_id, sa.shift_id, dateStr,
           sa.assignment_type, user.id]);
        assignmentsCopied++;
        staffCopied.add(sa.staff_id);
      }
    }

    await pool.query(
      `UPDATE roster_copy_jobs SET status='completed', staff_count_copied=$2, assignments_copied=$3 WHERE id=$1`,
      [job.rows[0].id, staffCopied.size, assignmentsCopied]);

    res.json({ job_id: job.rows[0].id, staff_count_copied: staffCopied.size, assignments_copied: assignmentsCopied });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/copy/history", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const bf = branchFilterRaw(req, "", 2);
    const r = await pool.query(`SELECT * FROM roster_copy_jobs WHERE org_id = $1 AND ${bf.clause} ORDER BY created_at DESC LIMIT 50`, [orgId, ...bf.params]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/versions", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const user = (req as any).user;
    const { version_label, department_id, branch_id, roster_start_date, roster_end_date } = req.body;
    const scope = resolveRequestBranchScope(req);
    let bId: number | null = branch_id ?? user.branchId ?? null;
    if (bId == null && Array.isArray(scope) && scope.length) bId = scope[0];
    if (!assertBranchAllowed(req, res, bId, { allowNull: false })) return;

    const bf = branchFilterRaw(req, "", 4);
    let q = `SELECT * FROM roster_assignments WHERE org_id = $3
      AND assignment_date BETWEEN $1 AND $2 AND ${bf.clause}`;
    const params: any[] = [roster_start_date, roster_end_date, orgId, ...bf.params];
    let idx = bf.nextParam;
    if (department_id) { q += ` AND department_id = $${idx}`; params.push(department_id); idx++; }
    const assignments = await pool.query(q, params);

    const r = await pool.query(
      `INSERT INTO roster_versions (org_id, branch_id, version_label, department_id,
       roster_start_date, roster_end_date, snapshot_data, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [orgId, bId, version_label, department_id,
       roster_start_date, roster_end_date,
       JSON.stringify({ assignments: assignments.rows, count: assignments.rows.length }),
       user.id]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/versions", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const bf = branchFilterRaw(req, "", 2);
    const r = await pool.query(
      `SELECT id, org_id, branch_id, version_label, department_id, roster_start_date,
       roster_end_date, created_by, created_at, restored_at, restored_by
       FROM roster_versions WHERE org_id = $1 AND ${bf.clause} ORDER BY created_at DESC LIMIT 50`, [orgId, ...bf.params]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/versions/:id/restore", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const user = (req as any).user;
    const ver = await pool.query("SELECT * FROM roster_versions WHERE id = $1", [req.params.id]);
    if (!ver.rows[0]) return res.status(404).json({ error: "Version not found" });
    const v = ver.rows[0];
    if (!assertBranchAllowed(req, res, (v as any).branch_id, { allowNull: true })) return;
    const scope = resolveRequestBranchScope(req);
    const data = typeof v.snapshot_data === 'string' ? JSON.parse(v.snapshot_data) : v.snapshot_data;

    const bf = branchFilterRaw(req, "", 4);
    let q = `DELETE FROM roster_assignments WHERE org_id = $3 AND assignment_date BETWEEN $1 AND $2 AND ${bf.clause}`;
    const params: any[] = [v.roster_start_date, v.roster_end_date, orgId, ...bf.params];
    let idx = bf.nextParam;
    if (v.department_id) { q += ` AND department_id = $${idx}`; params.push(v.department_id); idx++; }
    await pool.query(q, params);

    let restored = 0;
    for (const a of (data.assignments || [])) {
      if (!isBranchAllowed(scope, a.branch_id)) continue;
      await pool.query(
        `INSERT INTO roster_assignments (org_id, branch_id, department_id, staff_id, shift_id,
         assignment_date, assignment_type, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'scheduled',$8) ON CONFLICT DO NOTHING`,
        [orgId, a.branch_id, a.department_id, a.staff_id, a.shift_id,
         a.assignment_date, a.assignment_type, user.id]);
      restored++;
    }

    await pool.query("UPDATE roster_versions SET restored_at = NOW(), restored_by = $2 WHERE id = $1",
      [req.params.id, user.id]);

    return res.json({ restored, version: v.version_label });
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

export default router;
