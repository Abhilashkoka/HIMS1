import { Router } from "express";
import { sql } from "drizzle-orm";
import { z } from "zod/v4";
import { db } from "@workspace/db";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { paramId } from "../lib/query";

const router = Router();

const MODULE_ENUM = ["pathology", "radiology", "pharmacy"] as const;
const REF_TYPE_ENUM = ["path_order", "radiology_order", "pharm_prescription"] as const;

void (async () => {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS billing_overrides (
        id SERIAL PRIMARY KEY,
        module VARCHAR(30) NOT NULL,
        reference_type VARCHAR(40) NOT NULL,
        reference_id INTEGER NOT NULL,
        reason TEXT NOT NULL,
        override_kind VARCHAR(20) NOT NULL DEFAULT 'waive',
        amount_waived BIGINT,
        org_id INTEGER,
        branch_id INTEGER,
        created_by INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        active BOOLEAN NOT NULL DEFAULT TRUE,
        revoked_at TIMESTAMPTZ,
        revoked_by INTEGER
      )
    `);
    // Lookup index for the gate's hot-path query.
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS billing_overrides_by_ref
        ON billing_overrides (module, reference_type, reference_id)
        WHERE active = true
    `);
    // Enforce one ACTIVE override per (org, module, ref) at the DB level so two
    // concurrent POSTs cannot both win past the application-level 409 check.
    // COALESCE(org_id, 0) collapses the NULL-org case to a deterministic key
    // (Postgres treats NULLs as distinct in unique indexes otherwise).
    await db.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS billing_overrides_active_unique
        ON billing_overrides ((COALESCE(org_id, 0)), module, reference_type, reference_id)
        WHERE active = true
    `);
    console.log("[BillingOverrides] table bootstrapped");
  } catch (e) {
    console.error("[BillingOverrides] bootstrap failed", e);
  }
})();

const CreateBody = z.object({
  module: z.enum(MODULE_ENUM),
  reference_type: z.enum(REF_TYPE_ENUM),
  reference_id: z.number().int().positive(),
  reason: z.string().trim().min(5, "Reason must be at least 5 characters"),
  override_kind: z.enum(["waive", "defer", "concession"]).optional(),
  amount_waived: z.number().int().nonnegative().optional(),
});

router.post(
  "/api/billing/overrides",
  requireAuth,
  requireRbac("billing", null, null, "override"),
  async (req, res): Promise<void> => {
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
    const u = (req as any).user || {};
    const orgId: number | null = u.orgId ?? null;
    const branchId: number | null = u.branchId ?? null;
    const userId: number | null = u.userId ?? u.id ?? null;
    if (!userId) { res.status(401).json({ error: "Authenticated user id missing" }); return; }

    try {
      // Race-safe insert: the partial unique index does the heavy lifting; if a
      // concurrent request already created the row we get DO NOTHING + an empty
      // RETURNING, and we surface the existing active override as a 409.
      const inserted = await db.execute(sql`
        INSERT INTO billing_overrides
          (module, reference_type, reference_id, reason, override_kind, amount_waived, org_id, branch_id, created_by)
        VALUES (
          ${parsed.data.module},
          ${parsed.data.reference_type},
          ${parsed.data.reference_id},
          ${parsed.data.reason},
          ${parsed.data.override_kind ?? "waive"},
          ${parsed.data.amount_waived ?? null},
          ${orgId},
          ${branchId},
          ${userId}
        )
        ON CONFLICT ON CONSTRAINT billing_overrides_active_unique DO NOTHING
        RETURNING *
      `);
      if (!inserted.rows.length) {
        const existing = await db.execute(sql`
          SELECT id FROM billing_overrides
          WHERE module = ${parsed.data.module}
            AND reference_type = ${parsed.data.reference_type}
            AND reference_id = ${parsed.data.reference_id}
            AND active = true
            AND COALESCE(org_id, 0) = COALESCE(${orgId}::int, 0)
          LIMIT 1
        `);
        res.status(409).json({
          error: "An active override already exists for this order. Revoke the existing one before issuing a new one.",
          existing_id: existing.rows.length ? (existing.rows[0] as any).id : null,
        });
        return;
      }
      await db.execute(sql`
        INSERT INTO activity_log (type, description, branch_id)
        VALUES (
          'billing_override',
          ${`Override [${parsed.data.module}/${parsed.data.reference_type}#${parsed.data.reference_id}] by user ${userId}: ${parsed.data.reason}`},
          ${branchId}
        )
      `);
      res.status(201).json(inserted.rows[0]);
    } catch (e: any) {
      res.status(500).json({ error: e?.message ?? "Internal error" });
    }
  },
);

const ListQuery = z.object({
  module: z.enum(MODULE_ENUM).optional(),
  reference_type: z.enum(REF_TYPE_ENUM).optional(),
  reference_id: z.coerce.number().int().positive().optional(),
  include_revoked: z
    .union([z.literal("true"), z.literal("false")])
    .optional()
    .transform((v) => v === "true"),
});

router.get(
  "/api/billing/overrides",
  requireAuth,
  requireRbac("billing", null, null, "view"),
  async (req, res): Promise<void> => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
    const u = (req as any).user || {};
    const orgId: number | null = u.orgId ?? null;
    const { module: mod, reference_type, reference_id, include_revoked } = parsed.data;
    try {
      const rows = await db.execute(sql`
        SELECT * FROM billing_overrides
        WHERE COALESCE(org_id, 0) = COALESCE(${orgId}::int, 0)
          ${include_revoked ? sql`` : sql`AND active = true`}
          ${mod ? sql`AND module = ${mod}` : sql``}
          ${reference_type ? sql`AND reference_type = ${reference_type}` : sql``}
          ${reference_id ? sql`AND reference_id = ${reference_id}` : sql``}
        ORDER BY created_at DESC
        LIMIT 200
      `);
      res.json(rows.rows);
    } catch (e: any) {
      res.status(500).json({ error: e?.message ?? "Internal error" });
    }
  },
);

router.patch(
  "/api/billing/overrides/:id/revoke",
  requireAuth,
  requireRbac("billing", null, null, "override"),
  async (req, res): Promise<void> => {
    const id = paramId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const u = (req as any).user || {};
    const orgId: number | null = u.orgId ?? null;
    const branchId: number | null = u.branchId ?? null;
    const userId: number | null = u.userId ?? u.id ?? null;
    if (!userId) { res.status(401).json({ error: "Authenticated user id missing" }); return; }
    try {
      // Scope by caller org so revoking only touches the caller's tenant.
      const r = await db.execute(sql`
        UPDATE billing_overrides
        SET active = false, revoked_at = NOW(), revoked_by = ${userId}
        WHERE id = ${id}
          AND active = true
          AND COALESCE(org_id, 0) = COALESCE(${orgId}::int, 0)
        RETURNING *
      `);
      if (!r.rows.length) { res.status(404).json({ error: "Active override not found" }); return; }
      await db.execute(sql`
        INSERT INTO activity_log (type, description, branch_id)
        VALUES ('billing_override_revoke', ${`Override #${id} revoked by user ${userId}`}, ${branchId})
      `);
      res.json(r.rows[0]);
    } catch (e: any) {
      res.status(500).json({ error: e?.message ?? "Internal error" });
    }
  },
);

export default router;
