/**
 * VC slots router — doctor / receptionist availability CRUD.
 *
 * Mounted under `/vc` so the canonical route is `POST /vc/slots`. The
 * `vcFeatureGuard` upstream already 403s requests for orgs/branches
 * without the addon, so per-route auth here only needs to confirm the
 * caller has the `vc.vc_slots:*` permissions.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import {
  createSlots,
  listSlots,
  cancelSlot,
  cancelRecurrence,
  getSlotById,
  updateSlot,
} from "../../services/vc/slots";
import { resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");
const isoDateTime = z.string().datetime();

const slotInputSchema = z.object({
  doctorId: z.coerce.number().int().positive(),
  slotDate: isoDate,
  startAt: isoDateTime,
  endAt: isoDateTime,
  durationMins: z.coerce.number().int().min(5).max(120).default(15),
  feeAmount: z.union([z.string(), z.number()]).optional(),
  currency: z.string().length(3).optional(),
  recurrenceKey: z.string().max(80).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
});

const createBodySchema = z.object({
  slots: z.array(slotInputSchema).min(1).max(200),
});

const listQuerySchema = z.object({
  doctorId: z.coerce.number().int().positive().optional(),
  fromDate: isoDate.optional(),
  toDate: isoDate.optional(),
  status: z.enum(["open", "reserved", "booked", "cancelled", "blocked"]).optional(),
});

router.post(
  "/vc/slots",
  requireAuth,
  requireRbac("vc", "vc_slots", "vc_publish_slots", "create"),
  async (req, res) => {
    const parsed = createBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const branchId = req.user?.branchId ?? null;
    const ids = await createSlots(
      { orgId, branchId },
      parsed.data.slots.map((s) => ({
        doctorId: s.doctorId,
        slotDate: s.slotDate,
        startAt: new Date(s.startAt),
        endAt: new Date(s.endAt),
        durationMins: s.durationMins,
        feeAmount: s.feeAmount ?? null,
        currency: s.currency ?? "INR",
        recurrenceKey: s.recurrenceKey ?? null,
        notes: s.notes ?? null,
      })),
    );
    res.status(201).json({ ids });
  },
);

router.get(
  "/vc/slots",
  requireAuth,
  requireRbac("vc", "vc_slots", null, "view"),
  async (req, res) => {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_QUERY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const scope = resolveRequestBranchScope(req);
    const rows = await listSlots({ orgId, branchScope: scope, ...parsed.data });
    res.json({ rows });
  },
);

router.get(
  "/vc/slots/:id",
  requireAuth,
  requireRbac("vc", "vc_slots", null, "view"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const scope = resolveRequestBranchScope(req);
    const row = await getSlotById(orgId, id, scope);
    if (!row) {
      res.status(404).json({ code: "SLOT_NOT_FOUND" });
      return;
    }
    res.json(row);
  },
);

const patchBodySchema = z
  .object({
    feeAmount: z.union([z.string(), z.number()]).nullable().optional(),
    currency: z.string().length(3).optional(),
    notes: z.string().max(2000).nullable().optional(),
    durationMins: z.coerce.number().int().min(5).max(120).optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: "no patch fields supplied" });

router.patch(
  "/vc/slots/:id",
  requireAuth,
  requireRbac("vc", "vc_slots", "vc_publish_slots", "create"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const parsed = patchBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const scope = resolveRequestBranchScope(req);
    const row = await updateSlot(orgId, id, parsed.data, scope);
    if (!row) {
      // Either the slot is in another org/branch, or it is no longer
      // in the `open` state and therefore not editable.
      res.status(409).json({ code: "SLOT_NOT_EDITABLE" });
      return;
    }
    res.json(row);
  },
);

router.delete(
  "/vc/slots/:id",
  requireAuth,
  requireRbac("vc", "vc_slots", "vc_block_slots", "void"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const scope = resolveRequestBranchScope(req);
    const reason = typeof req.body?.reason === "string" ? req.body.reason : "";
    const r = await cancelSlot(orgId, id, reason, scope);
    if (r.updated === 0) {
      res.status(409).json({ code: "SLOT_NOT_CANCELLABLE", message: "Slot is not in an open/reserved state" });
      return;
    }
    res.json({ cancelled: true });
  },
);

router.post(
  "/vc/slots/recurrence/:key/cancel",
  requireAuth,
  requireRbac("vc", "vc_slots", "vc_recurring_slots", "void"),
  async (req, res) => {
    const keyParam = req.params["key"];
    const key = Array.isArray(keyParam) ? keyParam[0] : keyParam;
    if (!key || key.length > 80) {
      res.status(400).json({ code: "INVALID_KEY" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const r = await cancelRecurrence(orgId, key);
    res.json(r);
  },
);

export default router;
