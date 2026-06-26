/**
 * Physiotherapy & Rehab addon — IPD Rehab Orders router (Phase 11).
 *
 * Endpoints (all auth + physioFeatureGuard + RBAC `physio_ipd`):
 *   GET    /api/physio/ipd-orders                       — list active orders
 *   GET    /api/physio/ipd-orders/by-admission/:admissionId
 *   GET    /api/physio/ipd-orders/:id
 *   POST   /api/physio/ipd-orders                       — create order
 *   POST   /api/physio/ipd-orders/:id/advance-phase     — request advance
 *   POST   /api/physio/ipd-orders/:id/sign-off-phase    — surgeon sign-off
 *   GET    /api/physio/ipd-orders/:id/alerts            — list surgeon alerts
 *   POST   /api/physio/ipd-orders/:id/alerts            — raise alert
 *
 * Orders carry the rehab protocol assignment for an admission. Phase
 * advancement honours the order's `phaseAdvancementAuth` mode:
 *   - `physio`           → applies immediately
 *   - `surgeon_approval` → moves the proposed phase into pending_phase_*
 *                          fields; cleared by /sign-off-phase
 *   - `joint`            → same pending-flow as surgeon_approval
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioIpdRehabOrdersTable,
  physioIpdSurgeonAlertsTable,
  physioRehabProtocolsTable,
  physioProtocolPhasesTable,
} from "@workspace/db";
import { and, asc, desc, eq, or, isNull } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { recordPhysioEvent } from "../../services/physio/notificationTypes";
import { isNotificationMuted } from "../../services/physio/snoozes";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const PHASE_AUTH_MODES = ["physio", "surgeon_approval", "joint"] as const;
const ORDER_STATUSES = ["active", "completed", "cancelled"] as const;
const ALERT_URGENCIES = ["low", "medium", "high", "critical"] as const;

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("missing orgId"), { status: 401 });
  return id;
}

function getBranchId(req: any): number | null {
  const b = req.user?.branchId;
  return typeof b === "number" && Number.isFinite(b) ? b : null;
}

async function loadVisibleOrder(req: any, id: number) {
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const conds: any[] = [
    eq(physioIpdRehabOrdersTable.id, id),
    eq(physioIpdRehabOrdersTable.orgId, orgId),
  ];
  const branchClause = branchScopeWhere(physioIpdRehabOrdersTable.branchId, scope);
  if (branchClause) conds.push(branchClause);
  const [row] = await db
    .select()
    .from(physioIpdRehabOrdersTable)
    .where(and(...conds))
    .limit(1);
  return row ?? null;
}

async function loadProtocolPhases(orgId: number, protocolId: number | null) {
  if (!protocolId) return [] as any[];
  const [proto] = await db
    .select({ id: physioRehabProtocolsTable.id, orgId: physioRehabProtocolsTable.orgId })
    .from(physioRehabProtocolsTable)
    .where(
      and(
        eq(physioRehabProtocolsTable.id, protocolId),
        or(
          isNull(physioRehabProtocolsTable.orgId),
          eq(physioRehabProtocolsTable.orgId, orgId),
        ),
      ),
    )
    .limit(1);
  if (!proto) return [];
  return db
    .select()
    .from(physioProtocolPhasesTable)
    .where(eq(physioProtocolPhasesTable.protocolId, protocolId))
    .orderBy(
      asc(physioProtocolPhasesTable.displayOrder),
      asc(physioProtocolPhasesTable.phaseNumber),
    );
}

// ── GET /ipd-orders ──────────────────────────────────────────────
router.get(
  "/physio/ipd-orders",
  requireAuth,
  requireRbac("physio", "physio_ipd", null, "view"),
  async (req, res) => {
    try {
      const orgId = getOrgId(req);
      const scope = resolveRequestBranchScope(req);
      const status = (req.query.status as string | undefined)?.trim();
      const conds: any[] = [eq(physioIpdRehabOrdersTable.orgId, orgId)];
      const branchClause = branchScopeWhere(physioIpdRehabOrdersTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      if (status && (ORDER_STATUSES as readonly string[]).includes(status)) {
        conds.push(eq(physioIpdRehabOrdersTable.orderStatus, status));
      } else {
        conds.push(eq(physioIpdRehabOrdersTable.orderStatus, "active"));
      }
      const rows = await db
        .select()
        .from(physioIpdRehabOrdersTable)
        .where(and(...conds))
        .orderBy(desc(physioIpdRehabOrdersTable.updatedAt))
        .limit(200);
      res.json({ orders: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio ipd-orders list failed");
      res.status(500).json({ code: "PHYSIO_IPD_LIST_FAILED" });
    }
  },
);

// ── GET /ipd-orders/by-admission/:admissionId ────────────────────
router.get(
  "/physio/ipd-orders/by-admission/:admissionId",
  requireAuth,
  requireRbac("physio", "physio_ipd", null, "view"),
  async (req, res) => {
    try {
      const orgId = getOrgId(req);
      const admissionId = Number(req.params.admissionId);
      if (!Number.isFinite(admissionId) || admissionId <= 0) {
        res.status(400).json({ code: "INVALID_ADMISSION_ID" });
        return;
      }
      const scope = resolveRequestBranchScope(req);
      const conds: any[] = [
        eq(physioIpdRehabOrdersTable.ipdAdmissionId, admissionId),
        eq(physioIpdRehabOrdersTable.orgId, orgId),
        eq(physioIpdRehabOrdersTable.orderStatus, "active"),
      ];
      const branchClause = branchScopeWhere(physioIpdRehabOrdersTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      const [order] = await db
        .select()
        .from(physioIpdRehabOrdersTable)
        .where(and(...conds))
        .orderBy(desc(physioIpdRehabOrdersTable.createdAt))
        .limit(1);
      if (!order) {
        res.json({ order: null, phases: [], alerts: [] });
        return;
      }
      const [phases, alerts] = await Promise.all([
        loadProtocolPhases(orgId, order.protocolId),
        db
          .select()
          .from(physioIpdSurgeonAlertsTable)
          .where(
            and(
              eq(physioIpdSurgeonAlertsTable.ipdOrderId, order.id),
              eq(physioIpdSurgeonAlertsTable.orgId, orgId),
            ),
          )
          .orderBy(desc(physioIpdSurgeonAlertsTable.createdAt))
          .limit(20),
      ]);
      res.json({ order, phases, alerts });
    } catch (err) {
      req.log?.error?.({ err }, "physio ipd-orders by-admission failed");
      res.status(500).json({ code: "PHYSIO_IPD_GET_FAILED" });
    }
  },
);

// ── GET /ipd-orders/:id ──────────────────────────────────────────
router.get(
  "/physio/ipd-orders/:id",
  requireAuth,
  requireRbac("physio", "physio_ipd", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      const id = Number(raw);
      const order = await loadVisibleOrder(req, id);
      if (!order) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const orgId = getOrgId(req);
      const [phases, alerts] = await Promise.all([
        loadProtocolPhases(orgId, order.protocolId),
        db
          .select()
          .from(physioIpdSurgeonAlertsTable)
          .where(
            and(
              eq(physioIpdSurgeonAlertsTable.ipdOrderId, id),
              eq(physioIpdSurgeonAlertsTable.orgId, orgId),
            ),
          )
          .orderBy(desc(physioIpdSurgeonAlertsTable.createdAt))
          .limit(50),
      ]);
      res.json({ order, phases, alerts });
    } catch (err) {
      req.log?.error?.({ err }, "physio ipd-orders get failed");
      res.status(500).json({ code: "PHYSIO_IPD_GET_FAILED" });
    }
  },
);

// ── POST /ipd-orders ─────────────────────────────────────────────
const createBody = z
  .object({
    ipdAdmissionId: z.number().int().positive(),
    patientId: z.number().int().positive(),
    physioReferralId: z.number().int().positive().optional(),
    orderingDoctorId: z.number().int().positive().optional(),
    surgeryType: z.string().max(120).optional(),
    surgeryDate: z.string().optional(),
    postOpDay: z.number().int().min(0).optional(),
    protocolId: z.number().int().positive().optional(),
    weightBearingStatus: z.string().max(8).optional(),
    romRestrictions: z.unknown().optional(),
    dressingPrecautions: z.string().optional(),
    dvtProphylaxisStatus: z.string().optional(),
    painManagementNotes: z.string().optional(),
    surgeonPrecautions: z.string().optional(),
    phaseAdvancementAuth: z.enum(PHASE_AUTH_MODES).optional(),
  })
  .strict();

router.post(
  "/physio/ipd-orders",
  requireAuth,
  requireRbac("physio", "physio_ipd", null, "create"),
  async (req, res) => {
    try {
      const orgId = getOrgId(req);
      const branchId = getBranchId(req);
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      // Don't double-create: if there's an active order for this
      // admission, return it instead of inserting a duplicate.
      const [existing] = await db
        .select()
        .from(physioIpdRehabOrdersTable)
        .where(
          and(
            eq(physioIpdRehabOrdersTable.orgId, orgId),
            eq(physioIpdRehabOrdersTable.ipdAdmissionId, parsed.data.ipdAdmissionId),
            eq(physioIpdRehabOrdersTable.orderStatus, "active"),
          ),
        )
        .limit(1);
      if (existing) {
        res.status(200).json(existing);
        return;
      }
      const [row] = await db
        .insert(physioIpdRehabOrdersTable)
        .values({
          orgId,
          branchId,
          ipdAdmissionId: parsed.data.ipdAdmissionId,
          patientId: parsed.data.patientId,
          orderingDoctorId: parsed.data.orderingDoctorId ?? req.user?.userId ?? null,
          physioReferralId: parsed.data.physioReferralId ?? null,
          surgeryType: parsed.data.surgeryType,
          surgeryDate: parsed.data.surgeryDate,
          postOpDay: parsed.data.postOpDay,
          protocolId: parsed.data.protocolId,
          weightBearingStatus: parsed.data.weightBearingStatus,
          romRestrictions: parsed.data.romRestrictions as any,
          dressingPrecautions: parsed.data.dressingPrecautions,
          dvtProphylaxisStatus: parsed.data.dvtProphylaxisStatus,
          painManagementNotes: parsed.data.painManagementNotes,
          surgeonPrecautions: parsed.data.surgeonPrecautions,
          phaseAdvancementAuth: parsed.data.phaseAdvancementAuth ?? "physio",
          currentPhaseNumber: 1,
        } as any)
        .returning();
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio ipd-orders create failed");
      res.status(500).json({ code: "PHYSIO_IPD_CREATE_FAILED" });
    }
  },
);

// ── POST /ipd-orders/:id/advance-phase ───────────────────────────
const advanceBody = z
  .object({
    targetPhase: z.number().int().min(1).max(20),
    reason: z.string().max(2000).optional(),
    aiCheckPassed: z.boolean().optional(),
    aiRecommendation: z.string().max(40).optional(),
    forceImmediate: z.boolean().optional(),
  })
  .strict();

router.post(
  "/physio/ipd-orders/:id/advance-phase",
  requireAuth,
  requireRbac("physio", "physio_ipd", null, "edit"),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const order = await loadVisibleOrder(req, id);
      if (!order) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const parsed = advanceBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      if (parsed.data.targetPhase <= order.currentPhaseNumber) {
        res.status(400).json({ code: "PHASE_NOT_ADVANCING", message: "Target phase must be ahead of current phase." });
        return;
      }
      const requiresSignoff =
        (order.phaseAdvancementAuth === "surgeon_approval" || order.phaseAdvancementAuth === "joint") &&
        !parsed.data.forceImmediate;
      const now = new Date();
      const patch: Record<string, unknown> = { updatedAt: now };
      if (requiresSignoff) {
        patch.pendingPhaseNumber = parsed.data.targetPhase;
        patch.pendingPhaseRequestedAt = now;
        patch.pendingPhaseRequestedBy = req.user?.userId ?? null;
      } else {
        patch.currentPhaseNumber = parsed.data.targetPhase;
        patch.lastPhaseAdvancedAt = now;
        patch.pendingPhaseNumber = null;
        patch.pendingPhaseRequestedAt = null;
        patch.pendingPhaseRequestedBy = null;
      }
      const [row] = await db
        .update(physioIpdRehabOrdersTable)
        .set(patch as any)
        .where(eq(physioIpdRehabOrdersTable.id, id))
        .returning();
      res.json({ order: row, pendingSignoff: requiresSignoff });
    } catch (err) {
      req.log?.error?.({ err }, "physio ipd-orders advance-phase failed");
      res.status(500).json({ code: "PHYSIO_IPD_ADVANCE_FAILED" });
    }
  },
);

// ── POST /ipd-orders/:id/sign-off-phase ──────────────────────────
const signOffBody = z.object({ approve: z.boolean(), notes: z.string().max(2000).optional() }).strict();

router.post(
  "/physio/ipd-orders/:id/sign-off-phase",
  requireAuth,
  requireRbac("physio", "physio_ipd", null, "edit"),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const order = await loadVisibleOrder(req, id);
      if (!order) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const parsed = signOffBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      if (order.pendingPhaseNumber == null) {
        res.status(400).json({ code: "NO_PENDING_PHASE" });
        return;
      }
      const now = new Date();
      const patch: Record<string, unknown> = { updatedAt: now };
      if (parsed.data.approve) {
        patch.currentPhaseNumber = order.pendingPhaseNumber;
        patch.lastPhaseAdvancedAt = now;
      }
      patch.pendingPhaseNumber = null;
      patch.pendingPhaseRequestedAt = null;
      patch.pendingPhaseRequestedBy = null;
      const [row] = await db
        .update(physioIpdRehabOrdersTable)
        .set(patch as any)
        .where(eq(physioIpdRehabOrdersTable.id, id))
        .returning();
      res.json({ order: row, approved: parsed.data.approve });
    } catch (err) {
      req.log?.error?.({ err }, "physio ipd-orders sign-off failed");
      res.status(500).json({ code: "PHYSIO_IPD_SIGNOFF_FAILED" });
    }
  },
);

// ── GET /ipd-orders/:id/alerts ───────────────────────────────────
router.get(
  "/physio/ipd-orders/:id/alerts",
  requireAuth,
  requireRbac("physio", "physio_ipd", null, "view"),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const order = await loadVisibleOrder(req, id);
      if (!order) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const orgId = getOrgId(req);
      const rows = await db
        .select()
        .from(physioIpdSurgeonAlertsTable)
        .where(
          and(
            eq(physioIpdSurgeonAlertsTable.ipdOrderId, id),
            eq(physioIpdSurgeonAlertsTable.orgId, orgId),
          ),
        )
        .orderBy(desc(physioIpdSurgeonAlertsTable.createdAt))
        .limit(50);
      res.json({ alerts: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio ipd-orders alerts list failed");
      res.status(500).json({ code: "PHYSIO_IPD_ALERTS_FAILED" });
    }
  },
);

// ── POST /ipd-orders/:id/alerts ──────────────────────────────────
const alertBody = z
  .object({
    surgeonId: z.number().int().positive().optional(),
    urgency: z.enum(ALERT_URGENCIES).optional(),
    concern: z.string().max(2000).optional(),
    message: z.string().max(4000),
    aiGenerated: z.boolean().optional(),
    aiModelUsed: z.string().max(40).optional(),
  })
  .strict();

router.post(
  "/physio/ipd-orders/:id/alerts",
  requireAuth,
  requireRbac("physio", "physio_ipd", null, "create"),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const order = await loadVisibleOrder(req, id);
      if (!order) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const parsed = alertBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const [row] = await db
        .insert(physioIpdSurgeonAlertsTable)
        .values({
          orgId: order.orgId,
          branchId: order.branchId,
          ipdOrderId: order.id,
          ipdAdmissionId: order.ipdAdmissionId,
          patientId: order.patientId,
          surgeonId: parsed.data.surgeonId ?? order.orderingDoctorId ?? null,
          raisedBy: req.user?.userId ?? null,
          urgency: parsed.data.urgency ?? "high",
          concern: parsed.data.concern,
          message: parsed.data.message,
          aiGenerated: parsed.data.aiGenerated ?? false,
          aiModelUsed: parsed.data.aiModelUsed,
        } as any)
        .returning();
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio ipd-orders alert create failed");
      res.status(500).json({ code: "PHYSIO_IPD_ALERT_CREATE_FAILED" });
    }
  },
);

// ── POST /ipd-orders/:id/alerts/:alertId/ack ─────────────────────
// Surgeon (or admin) acknowledges an open surgeon alert from the bed
// record / IPD orders page. Idempotent: re-acknowledging a row returns
// it unchanged. On first acknowledgement, notify the physio who raised
// the alert so their open-alert queue clears.
router.post(
  "/physio/ipd-orders/:id/alerts/:alertId/ack",
  requireAuth,
  requireRbac("physio", "physio_ipd", null, "edit"),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      const alertId = Number(req.params.alertId);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      if (!Number.isFinite(alertId) || alertId <= 0) { res.status(400).json({ code: "INVALID_ALERT_ID" }); return; }
      const order = await loadVisibleOrder(req, id);
      if (!order) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const orgId = getOrgId(req);
      const [existing] = await db
        .select()
        .from(physioIpdSurgeonAlertsTable)
        .where(
          and(
            eq(physioIpdSurgeonAlertsTable.id, alertId),
            eq(physioIpdSurgeonAlertsTable.ipdOrderId, id),
            eq(physioIpdSurgeonAlertsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "ALERT_NOT_FOUND" }); return; }
      if (existing.acknowledgedAt) {
        res.json({ alert: existing, alreadyAcknowledged: true });
        return;
      }
      const now = new Date();
      const [row] = await db
        .update(physioIpdSurgeonAlertsTable)
        .set({ acknowledgedAt: now, acknowledgedBy: req.user?.userId ?? null } as any)
        .where(eq(physioIpdSurgeonAlertsTable.id, alertId))
        .returning();
      // Notify the physio who raised the alert so their queue clears.
      // Task #1280 — honour the per-physio mute on
      // `physio_ipd_alert_acknowledged` from the raising physio's
      // personal Notification preferences. Skipping before
      // `recordPhysioEvent` means no audit row is written, matching the
      // late-arrival / HEP-alert mute semantics.
      const ackMuted =
        row?.raisedBy != null &&
        (await isNotificationMuted({
          orgId,
          physioId: row.raisedBy,
          notificationType: "physio_ipd_alert_acknowledged",
        }));
      if (row?.raisedBy && !ackMuted) {
        try {
          await recordPhysioEvent("physio_ipd_alert_acknowledged", {
            orgId,
            recipientType: "physio",
            recipientId: row.raisedBy,
            message: `Surgeon acknowledged the ${row.urgency} alert for admission #${row.ipdAdmissionId}.`,
            payload: { ipdOrderId: id, alertId, acknowledgedBy: req.user?.userId ?? null },
          });
        } catch (e) {
          req.log?.warn?.({ e }, "physio ipd alert ack notify failed");
        }
      }
      res.json({ alert: row, alreadyAcknowledged: false });
    } catch (err) {
      req.log?.error?.({ err }, "physio ipd-orders alert ack failed");
      res.status(500).json({ code: "PHYSIO_IPD_ALERT_ACK_FAILED" });
    }
  },
);

export default router;
