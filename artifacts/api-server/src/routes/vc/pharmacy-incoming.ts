/**
 * Additive pharmacy push (Task #960).
 *
 *   GET  /pharmacy/incoming-prescription            — list queued
 *   POST /pharmacy/incoming-prescription/:id/consume — mark consumed
 *
 * The vc_pharmacy_incoming_rx table is the seam between the VC
 * module and the existing pharmacy module: VC writes when a Rx is
 * signed, pharmacy reads on its own cadence. Nothing in the
 * pharmacy module's own tables is touched.
 */
import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensureVcTables } from "../../services/vc/bootstrap";

const router = Router();

router.get(
  "/pharmacy/incoming-prescription",
  requireAuth,
  requireRbac("pharmacy", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const u = (req as any).user;
    const orgId = u?.orgId ?? 1;
    const limit = Math.min(Number(req.query.limit ?? 50), 200);
    const rows = await db.execute<any>(sql`
      SELECT id, vc_prescription_id, appointment_id, patient_id, doctor_id,
             status, payload, created_at
        FROM vc_pharmacy_incoming_rx
       WHERE org_id = ${orgId} AND status = 'queued'
       ORDER BY created_at ASC
       LIMIT ${limit};
    `);
    res.json({ ok: true, items: rows.rows });
  },
);

router.post(
  "/pharmacy/incoming-prescription/:id/consume",
  requireAuth,
  requireRbac("pharmacy", null, null, "edit"),
  async (req, res) => {
    await ensureVcTables();
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "INVALID_ID" });
      return;
    }
    const u = (req as any).user;
    const r = await db.execute<any>(sql`
      UPDATE vc_pharmacy_incoming_rx
         SET status = 'consumed', consumed_at = NOW(),
             consumed_by = ${u?.userId ?? null}, updated_at = NOW()
       WHERE id = ${id} AND status = 'queued'
       RETURNING id;
    `);
    if (r.rows.length === 0) {
      res.status(409).json({ error: "ALREADY_CONSUMED_OR_MISSING" });
      return;
    }
    res.json({ ok: true });
  },
);

export default router;
