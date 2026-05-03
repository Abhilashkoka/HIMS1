/**
 * Per-org ICE-server admin REST router (Task #981).
 *
 * Mounted under the existing VC router so it lives at
 * `/api/vc/settings/ice-servers`. Reads use `vc_settings:view`,
 * writes use `vc_ai_toggles:configure` to match the existing VC
 * settings RBAC pattern (super_admin / org_admin always pass; other
 * roles need an explicit grant).
 *
 * Credentials ARE returned in the listing response — admins need to
 * see what's configured to manage it. The patient portal never hits
 * this router; it only receives the active ICE set baked into the
 * `/portal/start` payload.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import {
  createIceServer,
  deleteIceServer,
  getIceServerById,
  listIceServers,
  updateIceServer,
} from "../../services/vc/ice-servers";

const router = Router();

const urlsSchema = z
  .array(z.string().min(1).max(400))
  .min(1, { message: "At least one URL is required" })
  .max(8)
  .refine(
    (arr) =>
      arr.every((u) =>
        /^stun:|^stuns:|^turn:|^turns:/i.test(u.trim()),
      ),
    { message: "URLs must start with stun:, stuns:, turn:, or turns:" },
  );

const createBody = z.object({
  label: z.string().max(120).nullable().optional(),
  urls: urlsSchema,
  username: z.string().max(200).nullable().optional(),
  credential: z.string().max(400).nullable().optional(),
  isActive: z.boolean().optional(),
});

const updateBody = z.object({
  label: z.string().max(120).nullable().optional(),
  urls: urlsSchema.optional(),
  username: z.string().max(200).nullable().optional(),
  credential: z.string().max(400).nullable().optional(),
  isActive: z.boolean().optional(),
});

router.get(
  "/vc/settings/ice-servers",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "view"),
  async (req, res) => {
    try {
      const rows = await listIceServers(req.user?.orgId);
      res.json({ iceServers: rows });
    } catch (err) {
      console.error("[vc/ice-servers] GET list failed", err);
      res.status(500).json({ code: "VC_ICE_SERVERS_LIST_FAILED" });
    }
  },
);

router.post(
  "/vc/settings/ice-servers",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "configure"),
  async (req, res) => {
    try {
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const created = await createIceServer(req.user?.orgId, {
        label: parsed.data.label ?? null,
        urls: parsed.data.urls,
        username: parsed.data.username ?? null,
        credential: parsed.data.credential ?? null,
        isActive: parsed.data.isActive ?? true,
      });
      res.status(201).json(created);
    } catch (err) {
      console.error("[vc/ice-servers] POST failed", err);
      res.status(500).json({ code: "VC_ICE_SERVERS_CREATE_FAILED" });
    }
  },
);

router.patch(
  "/vc/settings/ice-servers/:id",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "configure"),
  async (req, res) => {
    try {
      const id = Number(req.params["id"]);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ code: "INVALID_ID" });
        return;
      }
      const parsed = updateBody.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const existing = await getIceServerById(req.user?.orgId, id);
      if (!existing) {
        res.status(404).json({ code: "ICE_SERVER_NOT_FOUND" });
        return;
      }
      const next = await updateIceServer(req.user?.orgId, id, parsed.data);
      if (!next) {
        res.status(404).json({ code: "ICE_SERVER_NOT_FOUND" });
        return;
      }
      res.json(next);
    } catch (err) {
      console.error("[vc/ice-servers] PATCH failed", err);
      res.status(500).json({ code: "VC_ICE_SERVERS_UPDATE_FAILED" });
    }
  },
);

router.delete(
  "/vc/settings/ice-servers/:id",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "configure"),
  async (req, res) => {
    try {
      const id = Number(req.params["id"]);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ code: "INVALID_ID" });
        return;
      }
      const ok = await deleteIceServer(req.user?.orgId, id);
      if (!ok) {
        res.status(404).json({ code: "ICE_SERVER_NOT_FOUND" });
        return;
      }
      res.status(204).end();
    } catch (err) {
      console.error("[vc/ice-servers] DELETE failed", err);
      res.status(500).json({ code: "VC_ICE_SERVERS_DELETE_FAILED" });
    }
  },
);

export default router;
