// SCOPE: org-wide — formulary master (drug formulary, restriction policies) is
// shared across all branches. RBAC controls write access.
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const router = Router();
router.use("/pharmacy/formulary", requireAuth, requirePharmacyAccess("formulary"));

function nextReqNumber(): string {
  const d = new Date();
  return `FR-${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}-${String(Math.floor(Math.random()*9000)+1000)}`;
}

// ── Committees ──

router.get("/pharmacy/formulary/committees", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM formulary_committees WHERE is_active = true ORDER BY committee_name`);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/formulary/committees", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { committee_name, chairperson_id, secretary_id, members, meeting_frequency } = req.body;
    if (!committee_name) return res.status(400).json({ error: "committee_name required" });
    const result = await db.execute(sql`
      INSERT INTO formulary_committees (committee_name, chairperson_id, secretary_id, members, meeting_frequency)
      VALUES (${committee_name}, ${chairperson_id || null}, ${secretary_id || null}, ${JSON.stringify(members || [])}, ${meeting_frequency || 'quarterly'})
      RETURNING *
    `);
    return res.json({ message: "Committee created", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/pharmacy/formulary/committees/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const s: any[] = [];
    if (f.committee_name !== undefined) s.push(sql`committee_name = ${f.committee_name}`);
    if (f.chairperson_id !== undefined) s.push(sql`chairperson_id = ${f.chairperson_id}`);
    if (f.secretary_id !== undefined) s.push(sql`secretary_id = ${f.secretary_id}`);
    if (f.members !== undefined) s.push(sql`members = ${JSON.stringify(f.members)}`);
    if (f.meeting_frequency !== undefined) s.push(sql`meeting_frequency = ${f.meeting_frequency}`);
    if (f.is_active !== undefined) s.push(sql`is_active = ${f.is_active}`);
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE formulary_committees SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── Meetings ──

router.get("/pharmacy/formulary/meetings", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const committeeId = req.query.committee_id ? Number(req.query.committee_id) : null;
    const parts = [sql`SELECT m.*, c.committee_name FROM formulary_meetings m LEFT JOIN formulary_committees c ON c.id = m.committee_id`];
    if (committeeId) parts.push(sql`WHERE m.committee_id = ${committeeId}`);
    parts.push(sql`ORDER BY m.meeting_date DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/formulary/meetings", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { committee_id, meeting_date, meeting_time, venue, agenda } = req.body;
    if (!committee_id || !meeting_date) return res.status(400).json({ error: "committee_id and meeting_date required" });
    const result = await db.execute(sql`
      INSERT INTO formulary_meetings (committee_id, meeting_date, meeting_time, venue, agenda)
      VALUES (${Number(committee_id)}, ${meeting_date}, ${meeting_time || null}, ${venue || null}, ${JSON.stringify(agenda || [])})
      RETURNING *
    `);
    return res.json({ message: "Meeting scheduled", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/formulary/meetings/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT m.*, c.committee_name, c.members as committee_members
      FROM formulary_meetings m LEFT JOIN formulary_committees c ON c.id = m.committee_id
      WHERE m.id = ${Number(req.params.id)}
    `);
    if (result.rows.length === 0) return res.status(404).json({ error: "Not found" });
    const pending = await db.execute(sql`
      SELECT * FROM formulary_requests WHERE committee_meeting_id = ${Number(req.params.id)} OR (status = 'committee_pending' AND committee_meeting_id IS NULL) ORDER BY urgency DESC, request_date
    `);
    return res.json({ ...(result.rows[0] as any), pending_requests: pending.rows });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/pharmacy/formulary/meetings/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const s: any[] = [];
    if (f.meeting_date !== undefined) s.push(sql`meeting_date = ${f.meeting_date}`);
    if (f.meeting_time !== undefined) s.push(sql`meeting_time = ${f.meeting_time}`);
    if (f.venue !== undefined) s.push(sql`venue = ${f.venue}`);
    if (f.agenda !== undefined) s.push(sql`agenda = ${JSON.stringify(f.agenda)}`);
    if (f.minutes !== undefined) s.push(sql`minutes = ${f.minutes}`);
    if (f.attendance !== undefined) s.push(sql`attendance = ${JSON.stringify(f.attendance)}`);
    if (f.status !== undefined) s.push(sql`status = ${f.status}`);
    if (f.minutes_approved_by !== undefined) {
      s.push(sql`minutes_approved_by = ${f.minutes_approved_by}`);
      s.push(sql`approved_at = NOW()`);
    }
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE formulary_meetings SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Meeting updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── Formulary Requests ──

router.get("/pharmacy/formulary/requests", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const status = req.query.status as string || "all";
    const parts = [sql`SELECT * FROM formulary_requests`];
    if (status !== "all") parts.push(sql`WHERE status = ${status}`);
    parts.push(sql`ORDER BY CASE urgency WHEN 'urgent' THEN 0 ELSE 1 END, request_date DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/formulary/requests", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { request_type, drug_master_id, proposed_drug_details, requested_by, clinical_justification,
            evidence_references, nlem_aligned, who_essential, urgency } = req.body;
    if (!request_type || !clinical_justification) return res.status(400).json({ error: "request_type and clinical_justification required" });
    const rn = nextReqNumber();
    const result = await db.execute(sql`
      INSERT INTO formulary_requests (request_number, request_type, drug_master_id, proposed_drug_details, requested_by,
        clinical_justification, evidence_references, nlem_aligned, who_essential, urgency)
      VALUES (${rn}, ${request_type}, ${drug_master_id || null}, ${JSON.stringify(proposed_drug_details || {})},
        ${requested_by || null}, ${clinical_justification}, ${evidence_references || null},
        ${nlem_aligned || false}, ${who_essential || false}, ${urgency || 'routine'})
      RETURNING *
    `);
    return res.json({ message: "Request submitted", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/formulary/requests/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM formulary_requests WHERE id = ${Number(req.params.id)}`);
    if (result.rows.length === 0) return res.status(404).json({ error: "Not found" });
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/pharmacy/formulary/requests/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const s: any[] = [];
    if (f.status !== undefined) s.push(sql`status = ${f.status}`);
    if (f.reviewed_by_pharmacist !== undefined) s.push(sql`reviewed_by_pharmacist = ${f.reviewed_by_pharmacist}`);
    if (f.pharmacist_review_notes !== undefined) s.push(sql`pharmacist_review_notes = ${f.pharmacist_review_notes}`);
    if (f.committee_meeting_id !== undefined) s.push(sql`committee_meeting_id = ${f.committee_meeting_id}`);
    if (f.committee_decision !== undefined) s.push(sql`committee_decision = ${f.committee_decision}`);
    if (f.committee_notes !== undefined) s.push(sql`committee_notes = ${f.committee_notes}`);
    if (f.decision_date !== undefined) s.push(sql`decision_date = ${f.decision_date}`);
    if (f.implemented_by !== undefined) {
      s.push(sql`implemented_by = ${f.implemented_by}`);
      s.push(sql`implemented_at = NOW()`);
    }
    if (f.urgency !== undefined) s.push(sql`urgency = ${f.urgency}`);
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE formulary_requests SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Request updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── Restriction Rules ──

router.get("/pharmacy/formulary/restrictions", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM formulary_restriction_rules WHERE is_active = true ORDER BY drug_name, restriction_type`);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/formulary/restrictions", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { drug_master_id, drug_name, restriction_type, restriction_notes, approved_by, valid_from, valid_to } = req.body;
    if (!restriction_type) return res.status(400).json({ error: "restriction_type required" });
    const result = await db.execute(sql`
      INSERT INTO formulary_restriction_rules (drug_master_id, drug_name, restriction_type, restriction_notes, approved_by, valid_from, valid_to)
      VALUES (${drug_master_id || null}, ${drug_name || null}, ${restriction_type}, ${restriction_notes || null},
        ${approved_by || null}, ${valid_from || new Date().toISOString().slice(0,10)}, ${valid_to || null})
      RETURNING *
    `);
    return res.json({ message: "Restriction added", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.delete("/pharmacy/formulary/restrictions/:id", requireAuth, requireRbac("pharmacy",null,null,"void"), async (req: Request, res: Response) => {
  try {
    await db.execute(sql`UPDATE formulary_restriction_rules SET is_active = false WHERE id = ${Number(req.params.id)}`);
    res.json({ message: "Restriction deactivated" });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── Dashboard ──

router.get("/pharmacy/formulary/dashboard", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const committeeCount = await db.execute(sql`SELECT COUNT(*) as count FROM formulary_committees WHERE is_active = true`);
    const requestCounts = await db.execute(sql`SELECT status, COUNT(*) as count FROM formulary_requests GROUP BY status`);
    const byType = await db.execute(sql`SELECT request_type, COUNT(*) as count FROM formulary_requests GROUP BY request_type`);
    const urgentPending = await db.execute(sql`
      SELECT * FROM formulary_requests WHERE urgency = 'urgent' AND status NOT IN ('implemented', 'closed')
      ORDER BY request_date LIMIT 5
    `);
    const recentDecisions = await db.execute(sql`
      SELECT * FROM formulary_requests WHERE committee_decision IS NOT NULL
      ORDER BY decision_date DESC LIMIT 5
    `);
    const upcomingMeetings = await db.execute(sql`
      SELECT m.*, c.committee_name FROM formulary_meetings m
      LEFT JOIN formulary_committees c ON c.id = m.committee_id
      WHERE m.meeting_date >= CURRENT_DATE AND m.status = 'scheduled'
      ORDER BY m.meeting_date LIMIT 3
    `);
    const restrictionCount = await db.execute(sql`SELECT COUNT(*) as count FROM formulary_restriction_rules WHERE is_active = true`);
    const nlemStats = await db.execute(sql`
      SELECT
        COUNT(CASE WHEN nlem_aligned = true THEN 1 END) as nlem_count,
        COUNT(CASE WHEN who_essential = true THEN 1 END) as who_count,
        COUNT(*) as total
      FROM formulary_requests WHERE committee_decision = 'approved'
    `);

    res.json({
      committee_count: Number((committeeCount.rows[0] as any)?.count || 0),
      request_counts: requestCounts.rows,
      by_type: byType.rows,
      urgent_pending: urgentPending.rows,
      recent_decisions: recentDecisions.rows,
      upcoming_meetings: upcomingMeetings.rows,
      restriction_count: Number((restrictionCount.rows[0] as any)?.count || 0),
      nlem_stats: nlemStats.rows[0] || { nlem_count: 0, who_count: 0, total: 0 },
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── Reports ──

router.get("/pharmacy/formulary/reports/revision-history", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT * FROM formulary_requests WHERE committee_decision IS NOT NULL
      ORDER BY decision_date DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/formulary/reports/decision-log", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT r.*, m.meeting_date, m.meeting_number
      FROM formulary_requests r
      LEFT JOIN formulary_meetings m ON m.id = r.committee_meeting_id
      WHERE r.committee_decision IS NOT NULL
      ORDER BY r.decision_date DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/formulary/reports/nlem-coverage", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const approved = await db.execute(sql`
      SELECT *, proposed_drug_details FROM formulary_requests
      WHERE committee_decision = 'approved' AND status = 'implemented'
      ORDER BY nlem_aligned DESC, who_essential DESC
    `);
    const total = approved.rows.length;
    const nlem = approved.rows.filter((r: any) => r.nlem_aligned).length;
    const who = approved.rows.filter((r: any) => r.who_essential).length;
    res.json({
      total_approved: total,
      nlem_aligned: nlem,
      who_essential: who,
      nlem_pct: total > 0 ? Math.round(nlem * 100 / total) : 0,
      who_pct: total > 0 ? Math.round(who * 100 / total) : 0,
      drugs: approved.rows,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

export default router;
