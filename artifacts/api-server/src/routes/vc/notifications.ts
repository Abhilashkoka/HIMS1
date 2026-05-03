/**
 * VC notifications log — admin/coordinator visibility (Task #979).
 *
 * The booking + reminder flows enqueue rows into `vc_notifications_log`,
 * and `booking-notifications-dispatcher` flips them to `sent` or
 * `failed`. This router lets the VC coordinator inspect the recent
 * outbound traffic — especially the `failed` rows so they can re-run
 * the affected booking flow or fix the provider config.
 */
import { Router } from "express";
import { z } from "zod";
import { db, vcNotificationsLogTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import {
  resolveRequestBranchScope,
  branchScopeWhere,
} from "../../lib/branch-scope";

const router = Router();

const listQuery = z.object({
  status: z.enum(["queued", "sending", "sent", "failed", "delivered", "bounced"]).optional(),
  appointmentId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

router.get(
  "/vc/notifications",
  requireAuth,
  requireRbac("vc", "vc_appointments", null, "view"),
  async (req, res) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_QUERY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const wheres = [eq(vcNotificationsLogTable.orgId, orgId)];
    // Branch-scope: org_admin / super_admin see all branches; everyone
    // else (including branch-scoped VC coordinators) only sees rows
    // whose branch_id is in their allowed scope. Rows with a NULL
    // branch_id (e.g. cross-branch system reminders) are never exposed
    // to branch-scoped users — they only render for org/super admins.
    const scope = resolveRequestBranchScope(req);
    const branchClause = branchScopeWhere(vcNotificationsLogTable.branchId, scope);
    if (branchClause) wheres.push(branchClause);
    if (parsed.data.status) {
      wheres.push(eq(vcNotificationsLogTable.status, parsed.data.status));
    }
    if (parsed.data.appointmentId != null) {
      wheres.push(eq(vcNotificationsLogTable.appointmentId, parsed.data.appointmentId));
    }
    const rows = await db
      .select({
        id: vcNotificationsLogTable.id,
        appointmentId: vcNotificationsLogTable.appointmentId,
        patientId: vcNotificationsLogTable.patientId,
        notificationType: vcNotificationsLogTable.notificationType,
        channel: vcNotificationsLogTable.channel,
        status: vcNotificationsLogTable.status,
        recipient: vcNotificationsLogTable.recipient,
        errorMessage: vcNotificationsLogTable.errorMessage,
        sentAt: vcNotificationsLogTable.sentAt,
        failedAt: vcNotificationsLogTable.failedAt,
        createdAt: vcNotificationsLogTable.createdAt,
      })
      .from(vcNotificationsLogTable)
      .where(and(...wheres))
      .orderBy(desc(vcNotificationsLogTable.id))
      .limit(parsed.data.limit)
      .offset(parsed.data.offset);
    res.json({ rows, limit: parsed.data.limit, offset: parsed.data.offset });
  },
);

export default router;
