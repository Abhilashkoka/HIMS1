/**
 * Physio review-due snooze + notification preferences router
 * (Task #1157).
 *
 * Three concerns colocated here so the silencing surface is one
 * file's worth of HTTP:
 *
 *   POST   /physio/reviews/:episodeId/snooze
 *   DELETE /physio/reviews/:episodeId/snooze
 *   GET    /physio/reviews/:episodeId/snooze
 *     Per-(physio, episode) "park the J4 nag" toggle. Episode
 *     visibility is enforced through the existing branch-scoped
 *     loader so a clinician cannot snooze across orgs / branches.
 *
 *   GET    /physio/notifications/preferences
 *   PUT    /physio/notifications/preferences
 *     Per-physio mute toggles. Currently only `physio_review_due` is
 *     consumed by the scheduler, but the storage is keyed by
 *     notification_type so future preferences land here too.
 *
 * RBAC piggybacks on `physio_assessments` (view/edit) since reviews
 * are the resource being silenced — same gating used by
 * `routes/physio/reviews.ts`.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { physioCareEpisodesTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import {
  branchScopeWhere,
  resolveRequestBranchScope,
} from "../../lib/branch-scope";
import {
  clearReviewSnoozeForPhysio,
  getActiveReviewSnooze,
  getMutedNotificationTypes,
  listActiveReviewSnoozes,
  setNotificationMute,
  snoozeReviewForPhysio,
  REVIEW_SNOOZE_PRESETS,
} from "../../services/physio/snoozes";
import {
  isPhysioNotificationType,
  PHYSIO_DISPATCH_GATED_TYPES,
  PHYSIO_NOTIFICATION_REGISTRY,
  PHYSIO_NOTIFICATION_TYPES,
  type PhysioNotificationType,
} from "../../services/physio/notificationTypes";

const router = Router();

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) {
    throw Object.assign(new Error("missing orgId"), { status: 401 });
  }
  return id;
}

/**
 * `physio_id` here is `doctors.id` — every other physio route in
 * this module assumes `req.user.userId` IS the doctor id (see
 * `reviews.ts` and `sessions.ts`). We mirror the convention so the
 * snooze key matches what the scheduler resolves from
 * `e.primary_physio_id`.
 */
function getActorPhysioId(req: any): number | null {
  const id = Number(req.user?.userId);
  return Number.isFinite(id) && id > 0 ? id : null;
}

async function loadVisibleEpisode(req: any, episodeId: number) {
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const conds: any[] = [
    eq(physioCareEpisodesTable.id, episodeId),
    eq(physioCareEpisodesTable.orgId, orgId),
  ];
  const branchClause = branchScopeWhere(physioCareEpisodesTable.branchId, scope);
  if (branchClause) conds.push(branchClause);
  const [row] = await db
    .select({
      id: physioCareEpisodesTable.id,
      orgId: physioCareEpisodesTable.orgId,
    })
    .from(physioCareEpisodesTable)
    .where(and(...conds))
    .limit(1);
  return row ?? null;
}

// Allowed snooze presets exposed in the email CTAs. The route also
// accepts arbitrary `days` from 1..90 so the in-app UI can grow a
// custom-snooze picker later, but anything outside that band is a
// 400 (the service layer also enforces this).
const ALLOWED_DAYS = REVIEW_SNOOZE_PRESETS.map((p) => p.days);
const snoozeBody = z
  .object({
    days: z
      .number()
      .int()
      .min(1)
      .max(90),
    reason: z.string().max(40).optional(),
  })
  .strict();

router.post(
  "/physio/reviews/:episodeId/snooze",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      const episodeId = Number(req.params.episodeId);
      if (!Number.isFinite(episodeId) || episodeId <= 0) {
        res.status(400).json({ code: "INVALID_EPISODE_ID" });
        return;
      }
      const parsed = snoozeBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const physioId = getActorPhysioId(req);
      if (physioId == null) {
        res.status(401).json({ code: "TOKEN_MISSING_USER" });
        return;
      }
      const ep = await loadVisibleEpisode(req, episodeId);
      if (!ep) {
        res.status(404).json({ code: "EPISODE_NOT_FOUND" });
        return;
      }
      const row = await snoozeReviewForPhysio({
        orgId: ep.orgId,
        physioId,
        episodeId: ep.id,
        days: parsed.data.days,
        reason: parsed.data.reason ?? null,
        actingUserId: physioId,
      });
      res.status(201).json({ snooze: row, allowedDays: ALLOWED_DAYS });
    } catch (err: any) {
      if (err?.status === 400) {
        res.status(400).json({ code: err.code ?? "INVALID_REQUEST", message: err.message });
        return;
      }
      req.log?.error?.({ err }, "physio review snooze failed");
      res.status(500).json({ code: "PHYSIO_REVIEW_SNOOZE_FAILED" });
    }
  },
);

router.delete(
  "/physio/reviews/:episodeId/snooze",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      const episodeId = Number(req.params.episodeId);
      if (!Number.isFinite(episodeId) || episodeId <= 0) {
        res.status(400).json({ code: "INVALID_EPISODE_ID" });
        return;
      }
      const physioId = getActorPhysioId(req);
      if (physioId == null) {
        res.status(401).json({ code: "TOKEN_MISSING_USER" });
        return;
      }
      const ep = await loadVisibleEpisode(req, episodeId);
      if (!ep) {
        res.status(404).json({ code: "EPISODE_NOT_FOUND" });
        return;
      }
      await clearReviewSnoozeForPhysio({
        orgId: ep.orgId,
        physioId,
        episodeId: ep.id,
      });
      res.json({ ok: true });
    } catch (err) {
      req.log?.error?.({ err }, "physio review unsnooze failed");
      res.status(500).json({ code: "PHYSIO_REVIEW_UNSNOOZE_FAILED" });
    }
  },
);

router.get(
  "/physio/reviews/:episodeId/snooze",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res) => {
    try {
      const episodeId = Number(req.params.episodeId);
      if (!Number.isFinite(episodeId) || episodeId <= 0) {
        res.status(400).json({ code: "INVALID_EPISODE_ID" });
        return;
      }
      const physioId = getActorPhysioId(req);
      if (physioId == null) {
        res.status(401).json({ code: "TOKEN_MISSING_USER" });
        return;
      }
      const ep = await loadVisibleEpisode(req, episodeId);
      if (!ep) {
        res.status(404).json({ code: "EPISODE_NOT_FOUND" });
        return;
      }
      const snooze = await getActiveReviewSnooze({
        orgId: ep.orgId,
        physioId,
        episodeId: ep.id,
      });
      res.json({ snooze, allowedDays: ALLOWED_DAYS });
    } catch (err) {
      req.log?.error?.({ err }, "physio review snooze read failed");
      res.status(500).json({ code: "PHYSIO_REVIEW_SNOOZE_READ_FAILED" });
    }
  },
);

// ─── Per-physio notification preferences ─────────────────────────
//
// `mutedTypes` is a flat string[] so the body shape is identical
// between GET and PUT — the UI hands back exactly what it received,
// edited. The PUT replaces the full set rather than diffing because
// the prefs surface is small (one master toggle today) and a "set
// to exactly this" semantic is easier to reason about than a patch.

const prefsBody = z
  .object({
    mutedTypes: z.array(z.string()).max(PHYSIO_NOTIFICATION_TYPES.length),
  })
  .strict();

router.get(
  "/physio/notifications/preferences",
  requireAuth,
  // Anyone signed in can read/write their own prefs — there's no
  // org-admin scope here. We still gate with `view` on assessments
  // for parity with the snooze endpoints (and so non-physio users
  // who shouldn't even see the prefs page get a 403).
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res) => {
    try {
      const orgId = getOrgId(req);
      const physioId = getActorPhysioId(req);
      if (physioId == null) {
        res.status(401).json({ code: "TOKEN_MISSING_USER" });
        return;
      }
      const muted = await getMutedNotificationTypes({ orgId, physioId });
      // Task #1210 — also project the catalogue of physio-recipient
      // notification types from the registry so the prefs UI can
      // render one row per type (with the registry's `label`)
      // instead of hand-rolling each row. `gated` tells the UI
      // whether the dispatch site has been wired to honour the mute
      // — types not yet gated still save the mute (the storage is
      // type-keyed) but the UI surfaces a "coming soon" tooltip.
      const gated = new Set<string>(PHYSIO_DISPATCH_GATED_TYPES as readonly string[]);
      const availableTypes = PHYSIO_NOTIFICATION_REGISTRY
        .filter((r) => r.recipient === "physio")
        .map((r) => ({
          type: r.type,
          label: r.label,
          gated: gated.has(r.type),
        }));
      res.json({ mutedTypes: muted, availableTypes });
    } catch (err) {
      req.log?.error?.({ err }, "physio notification prefs read failed");
      res.status(500).json({ code: "PHYSIO_NOTIF_PREFS_READ_FAILED" });
    }
  },
);

router.put(
  "/physio/notifications/preferences",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      const orgId = getOrgId(req);
      const physioId = getActorPhysioId(req);
      if (physioId == null) {
        res.status(401).json({ code: "TOKEN_MISSING_USER" });
        return;
      }
      const parsed = prefsBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      // Reject unknown notification types up front — a typo in the
      // UI must not silently land in the table where it would never
      // gate a real send.
      const requested = new Set<PhysioNotificationType>();
      for (const t of parsed.data.mutedTypes) {
        if (!isPhysioNotificationType(t)) {
          res.status(400).json({ code: "INVALID_NOTIFICATION_TYPE", type: t });
          return;
        }
        requested.add(t);
      }
      // Replace-the-set semantics: anything currently muted that
      // isn't in the new list gets unmuted, and vice versa.
      const existing = new Set(await getMutedNotificationTypes({ orgId, physioId }));
      const toAdd: PhysioNotificationType[] = [];
      const toRemove: PhysioNotificationType[] = [];
      for (const t of requested) if (!existing.has(t)) toAdd.push(t);
      for (const t of existing) if (!requested.has(t)) toRemove.push(t);
      for (const t of toAdd) {
        await setNotificationMute({ orgId, physioId, notificationType: t, muted: true });
      }
      for (const t of toRemove) {
        await setNotificationMute({ orgId, physioId, notificationType: t, muted: false });
      }
      const muted = await getMutedNotificationTypes({ orgId, physioId });
      res.json({ mutedTypes: muted });
    } catch (err) {
      req.log?.error?.({ err }, "physio notification prefs update failed");
      res.status(500).json({ code: "PHYSIO_NOTIF_PREFS_UPDATE_FAILED" });
    }
  },
);

// ─── Admin: active snoozes across the team (Task #1249) ──────────
//
// Org/branch admins have no visibility today into which physios have
// silenced which episodes' review reminders. This pair of endpoints
// surfaces every currently-active snooze (`snoozed_until > NOW()`)
// and lets an admin clear one from the row — answering "why isn't
// Dr. X being nagged about this stale episode?" without ad-hoc SQL.
//
// Gating: `physio_assessments` view/edit (same resource the snooze
// silences) PLUS an explicit admin-role check. `requireRbac` already
// bypasses for org_admin / super_admin, but a plain therapist with
// view rights must not see the whole team's snoozes — so we re-check
// the role here and 403 non-admins.

const ADMIN_ROLES = new Set(["org_admin", "super_admin", "branch_admin"]);

function isAdminRole(req: any): boolean {
  return ADMIN_ROLES.has(String(req.user?.role ?? ""));
}

router.get(
  "/physio/admin/snoozes",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res) => {
    try {
      if (!isAdminRole(req)) {
        res.status(403).json({ code: "ADMIN_ONLY" });
        return;
      }
      const orgId = getOrgId(req);
      const scope = resolveRequestBranchScope(req);
      const snoozes = await listActiveReviewSnoozes({
        orgId,
        branchIds: scope,
      });
      res.json({ snoozes, count: snoozes.length });
    } catch (err) {
      req.log?.error?.({ err }, "physio admin snoozes list failed");
      res.status(500).json({ code: "PHYSIO_ADMIN_SNOOZES_FAILED" });
    }
  },
);

router.delete(
  "/physio/admin/snoozes/:physioId/:episodeId",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      if (!isAdminRole(req)) {
        res.status(403).json({ code: "ADMIN_ONLY" });
        return;
      }
      const physioId = Number(req.params.physioId);
      const episodeId = Number(req.params.episodeId);
      if (!Number.isFinite(physioId) || physioId <= 0) {
        res.status(400).json({ code: "INVALID_PHYSIO_ID" });
        return;
      }
      if (!Number.isFinite(episodeId) || episodeId <= 0) {
        res.status(400).json({ code: "INVALID_EPISODE_ID" });
        return;
      }
      // Branch-scope the target episode so a branch_admin cannot clear
      // a snooze on an episode outside their allowed branches.
      const ep = await loadVisibleEpisode(req, episodeId);
      if (!ep) {
        res.status(404).json({ code: "EPISODE_NOT_FOUND" });
        return;
      }
      await clearReviewSnoozeForPhysio({
        orgId: ep.orgId,
        physioId,
        episodeId: ep.id,
      });
      res.json({ ok: true });
    } catch (err) {
      req.log?.error?.({ err }, "physio admin snooze clear failed");
      res.status(500).json({ code: "PHYSIO_ADMIN_SNOOZE_CLEAR_FAILED" });
    }
  },
);

export default router;
