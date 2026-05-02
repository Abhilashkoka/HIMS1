/**
 * VC — admin endpoint for paginated AI invocation logs.
 *
 * Read-only window into `vc_ai_logs` for the future compliance
 * dashboard (Task #6) and AI-usage report (Task #9). Filters are
 * intentionally narrow — function key, success boolean, status enum,
 * date range, optional appointment_id — to match the queries those
 * views actually need; richer slicing can grow on demand.
 *
 * RBAC: gated on `vc.vc_ai.view:view` (the dedicated AI-logs
 * permission seeded under the `vc` module). Super-admin and
 * org/hospital-admin bypass this check via the role short-circuit
 * in `requireRbac`; the legacy `vc.vc_reports.vc_ai_usage:view`
 * permission is still seeded for the AI-usage rollup, but the raw
 * log feed lives behind its own permission so reports-viewer roles
 * don't pick it up by accident.
 */
import { Router } from "express";
import { z } from "zod";
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { db, vcAiLogsTable } from "@workspace/db";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";

const router = Router();

const querySchema = z.object({
  // Pagination
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  // Filters — all optional
  functionKey: z.string().min(1).max(50).optional(),
  status: z.enum(["ok", "error", "rate_limited", "disabled"]).optional(),
  /** Boolean projection of `status`. Accepts `true`/`false` as either
   *  literal booleans or the strings `"true"`/`"false"` from query
   *  strings. Use this when you only care about the success-vs-failure
   *  axis (e.g. compliance dashboard "% successful AI calls"). */
  success: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => (typeof v === "boolean" ? v : v === "true"))
    .optional(),
  appointmentId: z.coerce.number().int().min(1).optional(),
  /** ISO-8601 inclusive lower bound on `invoked_at`. */
  fromDate: z.string().datetime().optional(),
  /** ISO-8601 inclusive upper bound on `invoked_at`. */
  toDate: z.string().datetime().optional(),
});

/**
 * `GET /api/vc/admin/ai-logs?functionKey=…&status=…&fromDate=…&toDate=…&limit=…&offset=…`
 *
 * Returns `{ rows, total, limit, offset }`. Pre-orgId rows fall under
 * `org_id = 1` per the schema default, which matches the same fallback
 * vcFeatureGuard uses for legacy tokens — so single-tenant deployments
 * just see everything.
 */
router.get(
  "/vc/admin/ai-logs",
  requireAuth,
  requireRbac("vc", "vc_ai", "vc_ai_view", "view"),
  async (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        code: "INVALID_QUERY",
        error: parsed.error.issues[0]?.message ?? "invalid query",
      });
      return;
    }
    const {
      limit,
      offset,
      functionKey,
      status,
      success,
      appointmentId,
      fromDate,
      toDate,
    } = parsed.data;
    const orgId = req.user?.orgId ?? 1;

    const filters = [eq(vcAiLogsTable.orgId, orgId)];
    if (functionKey) filters.push(eq(vcAiLogsTable.functionKey, functionKey));
    if (status) filters.push(eq(vcAiLogsTable.status, status));
    if (typeof success === "boolean") filters.push(eq(vcAiLogsTable.success, success));
    if (typeof appointmentId === "number") filters.push(eq(vcAiLogsTable.appointmentId, appointmentId));
    if (fromDate) filters.push(gte(vcAiLogsTable.invokedAt, new Date(fromDate)));
    if (toDate) filters.push(lte(vcAiLogsTable.invokedAt, new Date(toDate)));
    const where = and(...filters);

    // PHI-safe projection. We deliberately do NOT return inputSnapshot,
    // outputSnapshot, or errorMessage from this route — anyone with the
    // `vc.vc_reports.vc_ai_usage:view` permission can hit it, including
    // broad reporting roles, and the snapshots/errors can carry hints of
    // patient content. Snapshots stay in the table for clinicians who
    // already have row-level access via the linked appointment / session.
    const [rows, totalRow] = await Promise.all([
      db
        .select({
          id: vcAiLogsTable.id,
          orgId: vcAiLogsTable.orgId,
          branchId: vcAiLogsTable.branchId,
          functionKey: vcAiLogsTable.functionKey,
          modelName: vcAiLogsTable.modelName,
          modelTier: vcAiLogsTable.modelTier,
          appointmentId: vcAiLogsTable.appointmentId,
          sessionId: vcAiLogsTable.sessionId,
          patientId: vcAiLogsTable.patientId,
          doctorId: vcAiLogsTable.doctorId,
          invokedBy: vcAiLogsTable.invokedBy,
          status: vcAiLogsTable.status,
          success: vcAiLogsTable.success,
          endpointCalled: vcAiLogsTable.endpointCalled,
          responsePreview: vcAiLogsTable.responsePreview,
          latencyMs: vcAiLogsTable.latencyMs,
          promptTokens: vcAiLogsTable.promptTokens,
          completionTokens: vcAiLogsTable.completionTokens,
          costUsd: vcAiLogsTable.costUsd,
          invokedAt: vcAiLogsTable.invokedAt,
        })
        .from(vcAiLogsTable)
        .where(where)
        .orderBy(desc(vcAiLogsTable.invokedAt))
        .limit(limit)
        .offset(offset),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(vcAiLogsTable)
        .where(where),
    ]);

    res.json({
      rows,
      total: totalRow[0]?.n ?? 0,
      limit,
      offset,
    });
  },
);

export default router;
