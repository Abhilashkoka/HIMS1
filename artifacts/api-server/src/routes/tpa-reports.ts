import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requirePermission, readOnly, requireWriteRole } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { resolveRequestBranchScope, branchScopeSql, type BranchScope } from "../lib/branch-scope";

const router = Router();

router.use("/tpa-reports", requireAuth);

interface ParsedFilters {
  dateFrom?: string;
  dateTo?: string;
  tpaId?: number;
  scheme?: string;
  branch?: string;
  branchScope: BranchScope;
  page: number;
  limit: number;
  offset: number;
}

function parseFilters(req: Request): ParsedFilters {
  const query = req.query;
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));
  const offset = (page - 1) * limit;
  const branchScope = resolveRequestBranchScope(req);
  let branch = query.branch ? String(query.branch) : undefined;
  return {
    dateFrom: query.dateFrom ? String(query.dateFrom) : undefined,
    dateTo: query.dateTo ? String(query.dateTo) : undefined,
    tpaId: query.tpaId ? Number(query.tpaId) : undefined,
    scheme: query.scheme ? String(query.scheme) : undefined,
    branch,
    branchScope,
    page, limit, offset
  };
}

/**
 * Build a branch-scope SQL clause for an aliased table whose own branch_id column
 * should be checked. Honours the requester's allowed branches and an optional
 * explicit ?branch=<id> filter (which must intersect the scope to take effect).
 *
 * Implemented on top of the shared typed `branchScopeSql` helper so this
 * surface uses the same scope-to-SQL mapping as the rest of the reporting
 * codebase (financial-reports, pharmacy-reports, etc.).
 */
function branchScopeCond(f: ParsedFilters, alias: string, opts: { allowNull?: boolean; column?: string } = {}) {
  // Validate alias / column to a strict identifier set before splicing into raw SQL.
  const safeIdent = (s: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s);
  const aliasOk = safeIdent(alias);
  const column = opts.column || "branch_id";
  const columnOk = safeIdent(column);
  if (!aliasOk || !columnOk) {
    return sql`FALSE`;
  }
  const colExpr = `${alias}.${column}`;
  const scope = f.branchScope;

  if (f.branch) {
    const explicit = Number(f.branch);
    if (!Number.isFinite(explicit)) return sql`FALSE`;
    if (scope !== null && !scope.includes(explicit)) return sql`FALSE`;
    return sql`${sql.raw(colExpr)} = ${explicit}`;
  }

  // branchScopeSql returns undefined for org/super admins (scope === null).
  // Preserve previous behaviour by yielding TRUE in that case so existing
  // callers that splice the clause unconditionally with `AND` still work.
  const base = branchScopeSql(scope, colExpr);
  if (base === undefined) return sql`TRUE`;
  // Deny-all (empty scope) must short-circuit BEFORE the allowNull wrapper —
  // otherwise `(col IS NULL OR FALSE)` would still expose rows with a NULL
  // branch_id to a user who has no allowed branches at all.
  if (Array.isArray(scope) && scope.length === 0) return sql`FALSE`;
  if (opts.allowNull) {
    return sql`(${sql.raw(colExpr)} IS NULL OR ${base})`;
  }
  return base;
}

function claimWhere(f: ParsedFilters, alias: string, dateCol: string, baseWhere: any) {
  let w = baseWhere;
  if (f.dateFrom) w = sql`${w} AND ${sql.identifier(alias)}.${sql.identifier(dateCol)} >= ${f.dateFrom}::date`;
  if (f.dateTo) w = sql`${w} AND ${sql.identifier(alias)}.${sql.identifier(dateCol)} <= ${f.dateTo}::date`;
  if (f.tpaId) w = sql`${w} AND ${sql.identifier(alias)}.${sql.identifier("tpa_id")} = ${f.tpaId}`;
  if (f.scheme) w = sql`${w} AND ${sql.identifier(alias)}.${sql.identifier("submission_type")} = ${f.scheme}`;
  w = sql`${w} AND ${branchScopeCond(f, alias, { allowNull: false })}`;
  return w;
}

function preauthWhere(f: ParsedFilters, alias: string, dateCol: string, baseWhere: any) {
  let w = baseWhere;
  if (f.dateFrom) w = sql`${w} AND ${sql.identifier(alias)}.${sql.identifier(dateCol)} >= ${f.dateFrom}::date`;
  if (f.dateTo) w = sql`${w} AND ${sql.identifier(alias)}.${sql.identifier(dateCol)} <= ${f.dateTo}::date`;
  if (f.tpaId) w = sql`${w} AND ${sql.identifier(alias)}.${sql.identifier("tpa_id")} = ${f.tpaId}`;
  w = sql`${w} AND ${branchScopeCond(f, alias, { allowNull: false })}`;
  return w;
}

function billWhere(f: ParsedFilters, alias: string, dateCol: string, baseWhere: any, opts?: { preauthAlias?: string; claimAlias?: string }) {
  let w = baseWhere;
  if (f.dateFrom) w = sql`${w} AND ${sql.identifier(alias)}.${sql.identifier(dateCol)} >= ${f.dateFrom}::date`;
  if (f.dateTo) w = sql`${w} AND ${sql.identifier(alias)}.${sql.identifier(dateCol)} <= ${f.dateTo}::date`;
  if (f.tpaId) w = sql`${w} AND ${sql.identifier(alias)}.${sql.identifier("tpa_id")} = ${f.tpaId}`;
  w = sql`${w} AND ${branchScopeCond(f, alias, { allowNull: false })}`;
  if (f.scheme && opts?.claimAlias) {
    w = sql`${w} AND EXISTS (SELECT 1 FROM claim_submissions _bcs WHERE _bcs.admission_id = ${sql.identifier(alias)}.${sql.identifier("admission_id")} AND _bcs.submission_type = ${f.scheme})`;
  }
  return w;
}

function paginatedResponse(data: any[], total: number, f: ParsedFilters) {
  return { data, total, page: f.page, limit: f.limit };
}

router.get("/tpa-reports/operational/preauth-pending", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);
    const where = preauthWhere(f, "pr", "created_at", sql`WHERE pr.status IN ('submitted','acknowledged','query_raised')`);

    const [data, countResult] = await Promise.all([
      db.execute(sql`
        SELECT pr.id, pr.preauth_number, pr.status, pr.admission_type, pr.estimated_cost,
          pr.submitted_at, pr.tat_deadline, pr.created_at,
          p.first_name || ' ' || p.last_name as patient_name, p.mrn,
          t.tpa_name,
          CASE WHEN pr.tat_deadline IS NOT NULL AND pr.tat_deadline < NOW() THEN true ELSE false END as is_overdue,
          EXTRACT(EPOCH FROM (NOW() - pr.submitted_at))/3600 as hours_pending
        FROM preauth_requests pr
        LEFT JOIN patients p ON pr.patient_id = p.id
        LEFT JOIN tpa_master t ON pr.tpa_id = t.id
        ${where}
        ORDER BY pr.tat_deadline ASC NULLS LAST, pr.created_at DESC
        LIMIT ${f.limit} OFFSET ${f.offset}
      `),
      db.execute(sql`SELECT count(*) as total FROM preauth_requests pr ${where}`)
    ]);

    res.json(paginatedResponse(data.rows as any[], Number(countResult.rows[0]?.total || 0), f));
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/operational/preauth-tat", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);
    const where = preauthWhere(f, "pr", "submitted_at", sql`WHERE pr.submitted_at IS NOT NULL AND pr.status IN ('approved','partially_approved','denied')`);

    const [summary, breachList] = await Promise.all([
      db.execute(sql`
        SELECT t.id as tpa_id, t.tpa_name,
          count(*) as total_requests,
          count(*) FILTER (WHERE pr.admission_type = 'emergency') as emergency_count,
          count(*) FILTER (WHERE pr.admission_type = 'planned') as planned_count,
          count(*) FILTER (WHERE pr.tat_deadline IS NOT NULL AND pr.updated_at <= pr.tat_deadline) as within_tat,
          count(*) FILTER (WHERE pr.tat_deadline IS NOT NULL AND pr.updated_at > pr.tat_deadline) as breached_tat,
          ROUND(AVG(EXTRACT(EPOCH FROM (pr.updated_at - pr.submitted_at))/3600)::numeric, 1) as avg_response_hours,
          ROUND(
            (count(*) FILTER (WHERE pr.tat_deadline IS NOT NULL AND pr.updated_at <= pr.tat_deadline)::numeric /
             NULLIF(count(*) FILTER (WHERE pr.tat_deadline IS NOT NULL), 0) * 100)::numeric, 1
          ) as compliance_percent
        FROM preauth_requests pr
        LEFT JOIN tpa_master t ON pr.tpa_id = t.id
        ${where}
        GROUP BY t.id, t.tpa_name
        ORDER BY compliance_percent ASC NULLS LAST
      `),
      db.execute(sql`
        SELECT pr.id, pr.preauth_number, pr.admission_type, pr.submitted_at, pr.tat_deadline, pr.updated_at,
          p.first_name || ' ' || p.last_name as patient_name, t.tpa_name,
          EXTRACT(EPOCH FROM (pr.updated_at - pr.tat_deadline))/3600 as breach_hours
        FROM preauth_requests pr
        LEFT JOIN patients p ON pr.patient_id = p.id
        LEFT JOIN tpa_master t ON pr.tpa_id = t.id
        ${where} AND pr.tat_deadline IS NOT NULL AND pr.updated_at > pr.tat_deadline
        ORDER BY breach_hours DESC
        LIMIT ${f.limit} OFFSET ${f.offset}
      `)
    ]);

    res.json({
      summary: summary.rows,
      breachList: breachList.rows,
      irdaiRules: { emergency_hours: 2, planned_hours: 6 }
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/operational/query-pending", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);

    let claimQWhere = sql`WHERE cq.status IN ('open','overdue')`;
    if (f.tpaId) claimQWhere = sql`${claimQWhere} AND cs.tpa_id = ${f.tpaId}`;
    if (f.dateFrom) claimQWhere = sql`${claimQWhere} AND cq.query_received_at >= ${f.dateFrom}::date`;
    if (f.dateTo) claimQWhere = sql`${claimQWhere} AND cq.query_received_at <= ${f.dateTo}::date`;
    if (f.scheme) claimQWhere = sql`${claimQWhere} AND cs.submission_type = ${f.scheme}`;
    claimQWhere = sql`${claimQWhere} AND ${branchScopeCond(f, "cs", { allowNull: false })}`;

    let preauthQWhere = sql`WHERE pq.status = 'pending'`;
    if (f.tpaId) preauthQWhere = sql`${preauthQWhere} AND pr.tpa_id = ${f.tpaId}`;
    if (f.dateFrom) preauthQWhere = sql`${preauthQWhere} AND pq.query_date >= ${f.dateFrom}::date`;
    if (f.dateTo) preauthQWhere = sql`${preauthQWhere} AND pq.query_date <= ${f.dateTo}::date`;
    preauthQWhere = sql`${preauthQWhere} AND ${branchScopeCond(f, "pr", { allowNull: false })}`;

    let workloadWhere = sql`WHERE cq.status IN ('open','overdue')`;
    if (f.tpaId) workloadWhere = sql`${workloadWhere} AND cs.tpa_id = ${f.tpaId}`;
    if (f.dateFrom) workloadWhere = sql`${workloadWhere} AND cq.query_received_at >= ${f.dateFrom}::date`;
    if (f.dateTo) workloadWhere = sql`${workloadWhere} AND cq.query_received_at <= ${f.dateTo}::date`;
    if (f.scheme) workloadWhere = sql`${workloadWhere} AND cs.submission_type = ${f.scheme}`;
    workloadWhere = sql`${workloadWhere} AND ${branchScopeCond(f, "cs", { allowNull: false })}`;

    const [claimQueries, preauthQueries, workloadByUser] = await Promise.all([
      db.execute(sql`
        SELECT cq.id, cq.claim_id, cq.query_text, cq.query_type, cq.query_received_at,
          cq.response_deadline, cq.assigned_to, cq.status,
          cs.claim_number, t.tpa_name,
          p.first_name || ' ' || p.last_name as patient_name,
          CASE WHEN cq.response_deadline IS NOT NULL AND cq.response_deadline < NOW() THEN true ELSE false END as is_overdue
        FROM claim_queries cq
        JOIN claim_submissions cs ON cq.claim_id = cs.id
        LEFT JOIN patients p ON cs.patient_id = p.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${claimQWhere}
        ORDER BY cq.response_deadline ASC NULLS LAST
        LIMIT ${f.limit} OFFSET ${f.offset}
      `),
      db.execute(sql`
        SELECT pq.id, pq.preauth_id, pq.query_text, pq.query_date,
          pq.response_deadline, pq.status,
          pr.preauth_number, t.tpa_name,
          p.first_name || ' ' || p.last_name as patient_name,
          CASE WHEN pq.response_deadline IS NOT NULL AND pq.response_deadline < NOW() THEN true ELSE false END as is_overdue
        FROM preauth_queries pq
        JOIN preauth_requests pr ON pq.preauth_id = pr.id
        LEFT JOIN patients p ON pr.patient_id = p.id
        LEFT JOIN tpa_master t ON pr.tpa_id = t.id
        ${preauthQWhere}
        ORDER BY pq.response_deadline ASC NULLS LAST
        LIMIT ${f.limit} OFFSET ${f.offset}
      `),
      db.execute(sql`
        SELECT cq.assigned_to,
          count(*) as total_queries,
          count(*) FILTER (WHERE cq.response_deadline IS NOT NULL AND cq.response_deadline < NOW()) as overdue
        FROM claim_queries cq
        JOIN claim_submissions cs ON cq.claim_id = cs.id
        ${workloadWhere}
        GROUP BY cq.assigned_to
        ORDER BY total_queries DESC
      `)
    ]);

    res.json({
      claimQueries: claimQueries.rows,
      preauthQueries: preauthQueries.rows,
      workloadByUser: workloadByUser.rows
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/operational/active-insurance-admissions", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);

    let where = sql`WHERE ia.status = 'admitted' AND ib.id IS NOT NULL`;
    if (f.tpaId) where = sql`${where} AND ib.tpa_id = ${f.tpaId}`;
    if (f.dateFrom) where = sql`${where} AND ia.admission_date >= ${f.dateFrom}::date`;
    if (f.dateTo) where = sql`${where} AND ia.admission_date <= ${f.dateTo}::date`;
    where = sql`${where} AND ${branchScopeCond(f, "pr", { allowNull: false })}`;
    if (f.scheme) where = sql`${where} AND EXISTS (SELECT 1 FROM claim_submissions _cs WHERE _cs.admission_id = ia.id AND _cs.submission_type = ${f.scheme})`;

    const [data, countResult] = await Promise.all([
      db.execute(sql`
        SELECT DISTINCT ON (ia.id) ia.id as admission_id, ia.admission_date, ia.diagnosis,
          p.first_name || ' ' || p.last_name as patient_name, p.mrn,
          t.tpa_name,
          ib.bill_number, ib.total_billed_amount, ib.approved_amount,
          pr.preauth_number, pr.estimated_cost,
          pa.approved_amount as preauth_approved_amount,
          EXTRACT(DAY FROM (NOW() - ia.admission_date)) as los_days,
          CASE WHEN ib.total_billed_amount > COALESCE(pa.approved_amount, pr.estimated_cost, 0) * 0.8
            THEN 'threshold_alert' ELSE 'normal' END as cost_status
        FROM ipd_admissions ia
        JOIN patients p ON ia.patient_id = p.id
        LEFT JOIN insurance_bills ib ON ib.admission_id = ia.id
        LEFT JOIN tpa_master t ON ib.tpa_id = t.id
        LEFT JOIN preauth_requests pr ON pr.admission_id = ia.id AND pr.status IN ('approved','partially_approved')
        LEFT JOIN preauth_approvals pa ON pa.preauth_id = pr.id
        ${where}
        ORDER BY ia.id, ia.admission_date ASC
        LIMIT ${f.limit} OFFSET ${f.offset}
      `),
      db.execute(sql`
        SELECT count(DISTINCT ia.id) as total
        FROM ipd_admissions ia
        LEFT JOIN insurance_bills ib ON ib.admission_id = ia.id
        LEFT JOIN preauth_requests pr ON pr.admission_id = ia.id AND pr.status IN ('approved','partially_approved')
        ${where}
      `)
    ]);

    res.json(paginatedResponse(data.rows as any[], Number(countResult.rows[0]?.total || 0), f));
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/operational/discharge-pending", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);

    let where = sql`WHERE ia.status = 'discharged' AND (cs.id IS NULL OR cs.status IN ('draft','submitted','query_raised'))`;
    if (f.tpaId) where = sql`${where} AND ib.tpa_id = ${f.tpaId}`;
    if (f.dateFrom) where = sql`${where} AND ia.discharge_date >= ${f.dateFrom}::date`;
    if (f.dateTo) where = sql`${where} AND ia.discharge_date <= ${f.dateTo}::date`;
    // Scope on the admission's branch (always present) so rows with no
    // claim_submission yet (cs.id IS NULL) are still returned to scoped users.
    where = sql`${where} AND ${branchScopeCond(f, "ia", { allowNull: false })}`;
    if (f.scheme) where = sql`${where} AND cs.submission_type = ${f.scheme}`;

    const [data, countResult] = await Promise.all([
      db.execute(sql`
        SELECT DISTINCT ON (ia.id) ia.id as admission_id, ia.admission_date, ia.discharge_date, ia.diagnosis,
          p.first_name || ' ' || p.last_name as patient_name, p.mrn,
          t.tpa_name,
          ib.bill_number, ib.total_billed_amount, ib.status as bill_status,
          cs.claim_number, cs.status as claim_status,
          EXTRACT(DAY FROM (NOW() - ia.discharge_date)) as days_since_discharge
        FROM ipd_admissions ia
        JOIN patients p ON ia.patient_id = p.id
        LEFT JOIN insurance_bills ib ON ib.admission_id = ia.id
        LEFT JOIN tpa_master t ON ib.tpa_id = t.id
        LEFT JOIN claim_submissions cs ON cs.admission_id = ia.id
        ${where}
        ORDER BY ia.id, ia.discharge_date DESC NULLS LAST
        LIMIT ${f.limit} OFFSET ${f.offset}
      `),
      db.execute(sql`
        SELECT count(DISTINCT ia.id) as total
        FROM ipd_admissions ia
        LEFT JOIN insurance_bills ib ON ib.admission_id = ia.id
        LEFT JOIN claim_submissions cs ON cs.admission_id = ia.id
        ${where}
      `)
    ]);

    res.json(paginatedResponse(data.rows as any[], Number(countResult.rows[0]?.total || 0), f));
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/financial/outstanding-aging", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);

    const result = await db.execute(sql`
      SELECT t.id as tpa_id, t.tpa_name,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '30 days'), 0) as bucket_0_30,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '30 days') as count_0_30,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '60 days' AND cs.created_at < NOW() - INTERVAL '30 days'), 0) as bucket_31_60,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '60 days' AND cs.created_at < NOW() - INTERVAL '30 days') as count_31_60,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '90 days' AND cs.created_at < NOW() - INTERVAL '60 days'), 0) as bucket_61_90,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '90 days' AND cs.created_at < NOW() - INTERVAL '60 days') as count_61_90,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '180 days' AND cs.created_at < NOW() - INTERVAL '90 days'), 0) as bucket_91_180,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '180 days' AND cs.created_at < NOW() - INTERVAL '90 days') as count_91_180,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at < NOW() - INTERVAL '180 days'), 0) as bucket_above_180,
        count(*) FILTER (WHERE cs.created_at < NOW() - INTERVAL '180 days') as count_above_180,
        COALESCE(sum(cs.claim_amount), 0) as total_outstanding,
        count(*) as total_claims
      FROM tpa_master t
      LEFT JOIN claim_submissions cs ON cs.tpa_id = t.id
        AND cs.status NOT IN ('settled','rejected','closed')
        ${f.dateFrom ? sql`AND cs.created_at >= ${f.dateFrom}::date` : sql``}
        ${f.dateTo ? sql`AND cs.created_at <= ${f.dateTo}::date` : sql``}
        ${f.scheme ? sql`AND cs.submission_type = ${f.scheme}` : sql``}
        AND ${branchScopeCond(f, "cs", { allowNull: false })}
      WHERE t.status = 'active'
      ${f.tpaId ? sql`AND t.id = ${f.tpaId}` : sql``}
      GROUP BY t.id, t.tpa_name
      ORDER BY total_outstanding DESC
    `);

    res.json({ data: result.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/financial/outstanding-aging/:tpaId/claims", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { tpaId } = req.params;
    const f = parseFilters(req);
    const bucket = req.query.bucket as string;

    let bucketCondition = sql`1=1`;
    switch (bucket) {
      case "0-30": bucketCondition = sql`cs.created_at >= NOW() - INTERVAL '30 days'`; break;
      case "31-60": bucketCondition = sql`cs.created_at >= NOW() - INTERVAL '60 days' AND cs.created_at < NOW() - INTERVAL '30 days'`; break;
      case "61-90": bucketCondition = sql`cs.created_at >= NOW() - INTERVAL '90 days' AND cs.created_at < NOW() - INTERVAL '60 days'`; break;
      case "91-180": bucketCondition = sql`cs.created_at >= NOW() - INTERVAL '180 days' AND cs.created_at < NOW() - INTERVAL '90 days'`; break;
      case "above-180": bucketCondition = sql`cs.created_at < NOW() - INTERVAL '180 days'`; break;
    }

    let where = sql`WHERE cs.tpa_id = ${Number(tpaId)} AND cs.status NOT IN ('settled','rejected','closed') AND ${bucketCondition}`;
    if (f.dateFrom) where = sql`${where} AND cs.created_at >= ${f.dateFrom}::date`;
    if (f.dateTo) where = sql`${where} AND cs.created_at <= ${f.dateTo}::date`;
    if (f.scheme) where = sql`${where} AND cs.submission_type = ${f.scheme}`;
    where = sql`${where} AND ${branchScopeCond(f, "cs", { allowNull: false })}`;

    const [data, countResult] = await Promise.all([
      db.execute(sql`
        SELECT cs.id, cs.claim_number, cs.claim_amount, cs.status, cs.created_at,
          cs.submission_date, cs.tpa_claim_reference,
          p.first_name || ' ' || p.last_name as patient_name, p.mrn,
          EXTRACT(DAY FROM (NOW() - cs.created_at)) as age_days
        FROM claim_submissions cs
        JOIN patients p ON cs.patient_id = p.id
        ${where}
        ORDER BY cs.created_at ASC
        LIMIT ${f.limit} OFFSET ${f.offset}
      `),
      db.execute(sql`SELECT count(*) as total FROM claim_submissions cs ${where}`)
    ]);

    res.json(paginatedResponse(data.rows as any[], Number(countResult.rows[0]?.total || 0), f));
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/financial/settlement-stats", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);
    const where = claimWhere(f, "cs", "created_at", sql`WHERE 1=1`);

    const [byTpa, monthlyTrend] = await Promise.all([
      db.execute(sql`
        SELECT t.id as tpa_id, t.tpa_name,
          count(*) as total_claims,
          count(*) FILTER (WHERE cs.status = 'submitted') as submitted,
          count(*) FILTER (WHERE cs.status = 'settled') as settled,
          count(*) FILTER (WHERE cs.status NOT IN ('settled','rejected','closed')) as pending,
          count(*) FILTER (WHERE cs.status = 'rejected') as rejected,
          COALESCE(sum(cs.claim_amount), 0) as total_claimed,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status = 'settled'), 0) as total_settled_amount,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status NOT IN ('settled','rejected','closed')), 0) as total_pending_amount,
          ROUND(
            (COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status = 'settled'), 0)::numeric /
             NULLIF(COALESCE(sum(cs.claim_amount), 0), 0) * 100)::numeric, 1
          ) as settlement_percent
        FROM claim_submissions cs
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        GROUP BY t.id, t.tpa_name
        ORDER BY total_claimed DESC
      `),
      db.execute(sql`
        SELECT date_trunc('month', cs.created_at)::date as month,
          t.id as tpa_id, t.tpa_name,
          count(*) as total_claims,
          count(*) FILTER (WHERE cs.status = 'submitted') as submitted,
          count(*) FILTER (WHERE cs.status = 'settled') as settled,
          COALESCE(sum(cs.claim_amount), 0) as total_claimed,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status = 'settled'), 0) as settled_amount
        FROM claim_submissions cs
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        GROUP BY date_trunc('month', cs.created_at), t.id, t.tpa_name
        ORDER BY month DESC
        LIMIT 60
      `)
    ]);

    res.json({ byTpa: byTpa.rows, monthlyTrend: monthlyTrend.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/financial/deduction-analysis", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);
    const where = billWhere(f, "ib", "created_at", sql`WHERE 1=1`, { preauthAlias: "ib", claimAlias: "ib" });

    const [summary, byReason, byTpa] = await Promise.all([
      db.execute(sql`
        SELECT
          count(*) as total_deductions,
          COALESCE(sum(bnp.amount), 0) as total_deduction_amount,
          count(DISTINCT bnp.bill_id) as bills_with_deductions
        FROM bill_non_payables bnp
        LEFT JOIN insurance_bills ib ON bnp.bill_id = ib.id
        ${where}
      `),
      db.execute(sql`
        SELECT bnp.reason_category,
          count(*) as count,
          COALESCE(sum(bnp.amount), 0) as total_amount,
          ROUND(AVG(bnp.amount)::numeric, 2) as avg_amount
        FROM bill_non_payables bnp
        LEFT JOIN insurance_bills ib ON bnp.bill_id = ib.id
        ${where}
        GROUP BY bnp.reason_category
        ORDER BY total_amount DESC
      `),
      db.execute(sql`
        SELECT t.id as tpa_id, t.tpa_name,
          count(*) as deduction_count,
          COALESCE(sum(bnp.amount), 0) as deduction_amount,
          COALESCE(sum(ib.total_billed_amount), 0) as total_billed,
          ROUND(
            (COALESCE(sum(bnp.amount), 0)::numeric /
             NULLIF(COALESCE(sum(ib.total_billed_amount), 0), 0) * 100)::numeric, 1
          ) as deduction_percent
        FROM bill_non_payables bnp
        JOIN insurance_bills ib ON bnp.bill_id = ib.id
        LEFT JOIN tpa_master t ON ib.tpa_id = t.id
        ${where}
        GROUP BY t.id, t.tpa_name
        ORDER BY deduction_amount DESC
      `)
    ]);

    res.json({
      summary: summary.rows[0],
      byReason: byReason.rows,
      byTpa: byTpa.rows
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/financial/copay-collection", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);
    const where = billWhere(f, "ib", "created_at", sql`WHERE ib.copay_amount > 0`, { preauthAlias: "ib", claimAlias: "ib" });

    const [summary, byTpa] = await Promise.all([
      db.execute(sql`
        SELECT
          count(*) as total_bills,
          COALESCE(sum(ib.copay_amount), 0) as total_copay_billed,
          COALESCE(sum(ib.patient_payable_amount), 0) as total_patient_payable,
          COALESCE(sum(ib.total_billed_amount), 0) as total_billed
        FROM insurance_bills ib
        ${where}
      `),
      db.execute(sql`
        SELECT t.id as tpa_id, t.tpa_name,
          count(*) as bill_count,
          COALESCE(sum(ib.copay_amount), 0) as copay_billed,
          COALESCE(sum(ib.patient_payable_amount), 0) as patient_payable,
          COALESCE(sum(ib.total_billed_amount), 0) as total_billed,
          ROUND(
            (COALESCE(sum(ib.copay_amount), 0)::numeric /
             NULLIF(COALESCE(sum(ib.total_billed_amount), 0), 0) * 100)::numeric, 1
          ) as copay_percent
        FROM insurance_bills ib
        LEFT JOIN tpa_master t ON ib.tpa_id = t.id
        ${where}
        GROUP BY t.id, t.tpa_name
        ORDER BY copay_billed DESC
      `)
    ]);

    res.json({ summary: summary.rows[0], byTpa: byTpa.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/financial/scheme-revenue", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);
    const where = claimWhere(f, "cs", "created_at", sql`WHERE 1=1`);

    const [byScheme, monthlyTrend] = await Promise.all([
      db.execute(sql`
        SELECT cs.submission_type as scheme,
          count(*) as claim_count,
          COALESCE(sum(cs.claim_amount), 0) as total_claimed,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status = 'settled'), 0) as settled_amount,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status NOT IN ('settled','rejected','closed')), 0) as pending_amount
        FROM claim_submissions cs
        ${where}
        GROUP BY cs.submission_type
        ORDER BY total_claimed DESC
      `),
      db.execute(sql`
        SELECT date_trunc('month', cs.created_at)::date as month,
          cs.submission_type as scheme,
          count(*) as claim_count,
          COALESCE(sum(cs.claim_amount), 0) as total_amount
        FROM claim_submissions cs
        ${where}
        GROUP BY date_trunc('month', cs.created_at), cs.submission_type
        ORDER BY month DESC
        LIMIT 60
      `)
    ]);

    res.json({ byScheme: byScheme.rows, monthlyTrend: monthlyTrend.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/financial/corporate-outstanding", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);

    // Corporate accounts are org-level (no branch_id). Restrict the per-claim
    // bucket sums to the caller's branch scope so multi-branch hospitals don't
    // see receivables raised by sibling branches.
    const claimBranch = branchScopeCond(f, "cs", { allowNull: false });

    let where = sql`WHERE ca.is_active = true AND ${branchScopeCond(f, "ca", { allowNull: true })}`;
    if (f.tpaId) where = sql`${where} AND ca.tpa_id = ${f.tpaId}`;
    // For branch-scoped users, the org-level outstanding balance fields can leak
    // sibling-branch totals; substitute the bucket-sum (which IS branch-scoped)
    // when the caller does not have visibility across all branches.
    const useScopedOutstanding = f.branchScope !== null;

    const result = await db.execute(sql`
      SELECT ca.id, ca.company_name, ca.credit_limit,
        ${useScopedOutstanding
          ? sql`COALESCE((SELECT sum(cs.claim_amount) FROM claim_submissions cs WHERE cs.submission_type='corporate' AND cs.tpa_claim_reference = ca.id::text AND cs.status NOT IN ('settled','rejected','closed') AND ${claimBranch}), 0)`
          : sql`COALESCE(ca.current_outstanding, 0)`} as outstanding_balance,
        ca.payment_cycle_days,
        CASE WHEN COALESCE(ca.current_outstanding, 0) > COALESCE(ca.credit_limit, 0) AND ca.credit_limit > 0
          THEN true ELSE false END as credit_limit_breached,
        CASE
          WHEN COALESCE(ca.current_outstanding, 0) = 0 THEN 'clear'
          WHEN COALESCE(ca.current_outstanding, 0) <= COALESCE(ca.credit_limit, 0) * 0.5 THEN 'low'
          WHEN COALESCE(ca.current_outstanding, 0) <= COALESCE(ca.credit_limit, 0) * 0.8 THEN 'medium'
          ELSE 'high'
        END as risk_level,
        COALESCE((SELECT sum(cs.claim_amount) FROM claim_submissions cs WHERE cs.submission_type = 'corporate' AND cs.tpa_claim_reference = ca.id::text AND cs.status NOT IN ('settled','rejected','closed') AND cs.created_at >= NOW() - INTERVAL '30 days' AND ${claimBranch}), 0) as bucket_0_30,
        COALESCE((SELECT sum(cs.claim_amount) FROM claim_submissions cs WHERE cs.submission_type = 'corporate' AND cs.tpa_claim_reference = ca.id::text AND cs.status NOT IN ('settled','rejected','closed') AND cs.created_at >= NOW() - INTERVAL '60 days' AND cs.created_at < NOW() - INTERVAL '30 days' AND ${claimBranch}), 0) as bucket_31_60,
        COALESCE((SELECT sum(cs.claim_amount) FROM claim_submissions cs WHERE cs.submission_type = 'corporate' AND cs.tpa_claim_reference = ca.id::text AND cs.status NOT IN ('settled','rejected','closed') AND cs.created_at >= NOW() - INTERVAL '90 days' AND cs.created_at < NOW() - INTERVAL '60 days' AND ${claimBranch}), 0) as bucket_61_90,
        COALESCE((SELECT sum(cs.claim_amount) FROM claim_submissions cs WHERE cs.submission_type = 'corporate' AND cs.tpa_claim_reference = ca.id::text AND cs.status NOT IN ('settled','rejected','closed') AND cs.created_at >= NOW() - INTERVAL '180 days' AND cs.created_at < NOW() - INTERVAL '90 days' AND ${claimBranch}), 0) as bucket_91_180,
        COALESCE((SELECT sum(cs.claim_amount) FROM claim_submissions cs WHERE cs.submission_type = 'corporate' AND cs.tpa_claim_reference = ca.id::text AND cs.status NOT IN ('settled','rejected','closed') AND cs.created_at < NOW() - INTERVAL '180 days' AND ${claimBranch}), 0) as bucket_above_180
      FROM corporate_accounts ca
      ${where}
      ORDER BY outstanding_balance DESC
    `);

    res.json({ data: result.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/financial/monthly-reconciliation", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);

    // tpa_monthly_reconciliation is org-level. Branch users (or any caller passing
    // an explicit ?branch=) only see months where at least one matching claim
    // contributed to that TPA in that period. Route the branch predicate through
    // the shared `branchScopeCond` helper so the explicit `?branch=` query param
    // is honoured the same way as every other /tpa-reports endpoint.
    const restrictsBranch = f.branch !== undefined || f.branchScope !== null;
    const branchClause = !restrictsBranch
      ? sql`TRUE`
      : sql`EXISTS (
          SELECT 1 FROM claim_submissions _cs
          WHERE _cs.tpa_id = r.tpa_id
            AND date_trunc('month', _cs.created_at) = make_date(r.reconciliation_year, r.reconciliation_month, 1)
            AND ${branchScopeCond(f, "_cs", { allowNull: true })}
        )`;

    let where = sql`WHERE ${branchClause}`;
    if (f.tpaId) where = sql`${where} AND r.tpa_id = ${f.tpaId}`;
    if (f.dateFrom) {
      const fromDate = new Date(f.dateFrom);
      where = sql`${where} AND (r.reconciliation_year > ${fromDate.getFullYear()} OR (r.reconciliation_year = ${fromDate.getFullYear()} AND r.reconciliation_month >= ${fromDate.getMonth() + 1}))`;
    }
    if (f.dateTo) {
      const toDate = new Date(f.dateTo);
      where = sql`${where} AND (r.reconciliation_year < ${toDate.getFullYear()} OR (r.reconciliation_year = ${toDate.getFullYear()} AND r.reconciliation_month <= ${toDate.getMonth() + 1}))`;
    }

    const result = await db.execute(sql`
      SELECT r.*, t.tpa_name,
        CASE WHEN r.discrepancy_amount != 0 THEN true ELSE false END as has_discrepancy
      FROM tpa_monthly_reconciliation r
      LEFT JOIN tpa_master t ON t.id = r.tpa_id
      ${where}
      ORDER BY r.reconciliation_year DESC, r.reconciliation_month DESC
    `);

    res.json({ data: result.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/performance/denial-rate", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);
    const where = claimWhere(f, "cs", "created_at", sql`WHERE cs.status IN ('settled','rejected')`);

    const [byTpa, topReasons, monthlyTrend] = await Promise.all([
      db.execute(sql`
        SELECT t.id as tpa_id, t.tpa_name,
          count(*) as total_decided,
          count(*) FILTER (WHERE cs.status = 'rejected') as denied,
          count(*) FILTER (WHERE cs.status = 'settled') as settled,
          ROUND(
            (count(*) FILTER (WHERE cs.status = 'rejected')::numeric /
             NULLIF(count(*), 0) * 100)::numeric, 1
          ) as denial_rate
        FROM claim_submissions cs
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        GROUP BY t.id, t.tpa_name
        ORDER BY denial_rate DESC
      `),
      db.execute(sql`
        SELECT bnp.reason_category, bnp.reason,
          count(*) as count,
          COALESCE(sum(bnp.amount), 0) as total_amount
        FROM bill_non_payables bnp
        JOIN insurance_bills ib ON bnp.bill_id = ib.id
        WHERE ${branchScopeCond(f, "bnp", { allowNull: false })}
        ${f.tpaId ? sql`AND ib.tpa_id = ${f.tpaId}` : sql``}
        ${f.dateFrom ? sql`AND bnp.created_at >= ${f.dateFrom}::date` : sql``}
        ${f.dateTo ? sql`AND bnp.created_at <= ${f.dateTo}::date` : sql``}
        GROUP BY bnp.reason_category, bnp.reason
        ORDER BY count DESC
        LIMIT 10
      `),
      db.execute(sql`
        SELECT date_trunc('month', cs.created_at)::date as month,
          t.id as tpa_id, t.tpa_name,
          count(*) as total_decided,
          count(*) FILTER (WHERE cs.status = 'rejected') as denied,
          ROUND(
            (count(*) FILTER (WHERE cs.status = 'rejected')::numeric /
             NULLIF(count(*), 0) * 100)::numeric, 1
          ) as denial_rate
        FROM claim_submissions cs
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        GROUP BY date_trunc('month', cs.created_at), t.id, t.tpa_name
        ORDER BY month DESC
        LIMIT 60
      `)
    ]);

    res.json({ byTpa: byTpa.rows, topReasons: topReasons.rows, monthlyTrend: monthlyTrend.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/performance/query-rate", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);
    const where = claimWhere(f, "cs", "created_at", sql`WHERE 1=1`);

    const [byTpa, frequentReasons, monthlyTrend] = await Promise.all([
      db.execute(sql`
        SELECT t.id as tpa_id, t.tpa_name,
          count(DISTINCT cs.id) as total_claims,
          count(DISTINCT cq.id) as total_queries,
          count(DISTINCT cs.id) FILTER (WHERE cq.id IS NOT NULL) as claims_with_queries,
          ROUND(
            (count(DISTINCT cs.id) FILTER (WHERE cq.id IS NOT NULL)::numeric /
             NULLIF(count(DISTINCT cs.id), 0) * 100)::numeric, 1
          ) as query_rate
        FROM claim_submissions cs
        LEFT JOIN claim_queries cq ON cq.claim_id = cs.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        GROUP BY t.id, t.tpa_name
        ORDER BY query_rate DESC
      `),
      db.execute(sql`
        SELECT cq.query_type,
          count(*) as count
        FROM claim_queries cq
        JOIN claim_submissions cs ON cq.claim_id = cs.id
        ${where}
        GROUP BY cq.query_type
        ORDER BY count DESC
        LIMIT 10
      `),
      db.execute(sql`
        SELECT date_trunc('month', cs.created_at)::date as month,
          t.id as tpa_id, t.tpa_name,
          count(DISTINCT cs.id) as total_claims,
          count(DISTINCT cs.id) FILTER (WHERE cq.id IS NOT NULL) as claims_with_queries,
          ROUND(
            (count(DISTINCT cs.id) FILTER (WHERE cq.id IS NOT NULL)::numeric /
             NULLIF(count(DISTINCT cs.id), 0) * 100)::numeric, 1
          ) as query_rate
        FROM claim_submissions cs
        LEFT JOIN claim_queries cq ON cq.claim_id = cs.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        GROUP BY date_trunc('month', cs.created_at), t.id, t.tpa_name
        ORDER BY month DESC
        LIMIT 60
      `)
    ]);

    res.json({ byTpa: byTpa.rows, frequentReasons: frequentReasons.rows, monthlyTrend: monthlyTrend.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/performance/preauth-outcome", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);
    const where = preauthWhere(f, "pr", "created_at", sql`WHERE pr.status IN ('approved','partially_approved','denied')`);

    const [byTpa, denialReasons, monthlyTrend] = await Promise.all([
      db.execute(sql`
        SELECT t.id as tpa_id, t.tpa_name,
          count(*) as total,
          count(*) FILTER (WHERE pr.status = 'approved') as approved,
          count(*) FILTER (WHERE pr.status = 'partially_approved') as partially_approved,
          count(*) FILTER (WHERE pr.status = 'denied') as denied,
          ROUND((count(*) FILTER (WHERE pr.status = 'approved')::numeric / NULLIF(count(*), 0) * 100)::numeric, 1) as approval_rate,
          ROUND((count(*) FILTER (WHERE pr.status = 'partially_approved')::numeric / NULLIF(count(*), 0) * 100)::numeric, 1) as partial_rate,
          ROUND((count(*) FILTER (WHERE pr.status = 'denied')::numeric / NULLIF(count(*), 0) * 100)::numeric, 1) as denial_rate
        FROM preauth_requests pr
        LEFT JOIN tpa_master t ON pr.tpa_id = t.id
        ${where}
        GROUP BY t.id, t.tpa_name
        ORDER BY denial_rate DESC
      `),
      db.execute(sql`
        SELECT pr.denial_category, pr.denial_reason,
          count(*) as count
        FROM preauth_requests pr
        ${where} AND pr.status = 'denied' AND pr.denial_category IS NOT NULL
        GROUP BY pr.denial_category, pr.denial_reason
        ORDER BY count DESC
        LIMIT 10
      `),
      db.execute(sql`
        SELECT date_trunc('month', pr.created_at)::date as month,
          count(*) as total,
          count(*) FILTER (WHERE pr.status = 'approved') as approved,
          count(*) FILTER (WHERE pr.status = 'partially_approved') as partially_approved,
          count(*) FILTER (WHERE pr.status = 'denied') as denied
        FROM preauth_requests pr
        ${where}
        GROUP BY date_trunc('month', pr.created_at)
        ORDER BY month DESC
        LIMIT 12
      `)
    ]);

    res.json({ byTpa: byTpa.rows, denialReasons: denialReasons.rows, monthlyTrend: monthlyTrend.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/performance/claim-tat", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);
    const where = claimWhere(f, "cs", "submission_date", sql`WHERE cs.status = 'settled' AND cs.submission_date IS NOT NULL`);

    const [byTpa, monthlyTrend] = await Promise.all([
      db.execute(sql`
        SELECT t.id as tpa_id, t.tpa_name,
          count(*) as settled_claims,
          ROUND(AVG(EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp)))::numeric, 1) as avg_tat_days,
          MIN(EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp)))::integer as min_tat_days,
          MAX(EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp)))::integer as max_tat_days,
          PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp))) as median_tat_days,
          count(*) FILTER (WHERE EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp)) <= 30) as within_30_days,
          count(*) FILTER (WHERE EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp)) > 30 AND EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp)) <= 60) as days_31_60,
          count(*) FILTER (WHERE EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp)) > 60) as above_60_days,
          t.payment_cycle_days as benchmark_days,
          CASE WHEN AVG(EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp))) <= COALESCE(t.payment_cycle_days, 30)
            THEN 'within_benchmark' ELSE 'above_benchmark' END as benchmark_status
        FROM claim_submissions cs
        JOIN claim_settlements cst ON cst.claim_id = cs.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        GROUP BY t.id, t.tpa_name, t.payment_cycle_days
        ORDER BY avg_tat_days DESC
      `),
      db.execute(sql`
        SELECT date_trunc('month', cs.submission_date)::date as month,
          count(*) as settled_claims,
          ROUND(AVG(EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp)))::numeric, 1) as avg_tat_days
        FROM claim_submissions cs
        JOIN claim_settlements cst ON cst.claim_id = cs.id
        ${where}
        GROUP BY date_trunc('month', cs.submission_date)
        ORDER BY month DESC
        LIMIT 12
      `)
    ]);

    res.json({ byTpa: byTpa.rows, monthlyTrend: monthlyTrend.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/dashboard", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const f = parseFilters(req);

    let csFilter = sql`1=1`;
    if (f.tpaId) csFilter = sql`${csFilter} AND cs.tpa_id = ${f.tpaId}`;
    if (f.scheme) csFilter = sql`${csFilter} AND cs.submission_type = ${f.scheme}`;
    csFilter = sql`${csFilter} AND ${branchScopeCond(f, "cs", { allowNull: false })}`;

    let prFilter = sql`1=1`;
    if (f.tpaId) prFilter = sql`${prFilter} AND pr.tpa_id = ${f.tpaId}`;
    prFilter = sql`${prFilter} AND ${branchScopeCond(f, "pr", { allowNull: false })}`;

    const hasDateRange = !!(f.dateFrom && f.dateTo);
    const monthStart = hasDateRange ? sql`${f.dateFrom}::date` : sql`date_trunc('month', CURRENT_DATE)`;
    const monthEnd = hasDateRange ? sql`${f.dateTo}::date` : sql`CURRENT_DATE`;
    const lookback = hasDateRange ? sql`${f.dateFrom}::date` : sql`NOW() - INTERVAL '6 months'`;
    const lookbackEnd = hasDateRange ? sql`${f.dateTo}::date` : sql`NOW()`;
    const trendStart = hasDateRange ? sql`${f.dateFrom}::date` : sql`NOW() - INTERVAL '12 months'`;

    const [
      outstandingKpi,
      monthClaims,
      monthSettlements,
      overdueCount,
      avgTat,
      denialRate,
      openPreauths,
      monthlyRevenue,
      tpaOutstandingTop10,
      settlementTrend,
      agingDonut,
      denialByTpa,
      prevMonthOutstanding
    ] = await Promise.all([
      db.execute(sql`
        SELECT COALESCE(sum(cs.claim_amount), 0) as total_outstanding
        FROM claim_submissions cs
        WHERE cs.status NOT IN ('settled','rejected','closed') AND ${csFilter}
      `),
      db.execute(sql`
        SELECT count(*) as count, COALESCE(sum(cs.claim_amount), 0) as amount
        FROM claim_submissions cs
        WHERE cs.created_at >= ${monthStart} AND cs.created_at <= ${monthEnd} AND ${csFilter}
      `),
      db.execute(sql`
        SELECT count(*) as count, COALESCE(sum(cst.gross_settlement_amount), 0) as amount
        FROM claim_settlements cst
        JOIN claim_submissions cs ON cst.claim_id = cs.id
        WHERE cst.settlement_date >= ${monthStart} AND cst.settlement_date <= ${monthEnd} AND ${csFilter}
      `),
      db.execute(sql`
        SELECT count(*) as count, COALESCE(sum(cs.claim_amount), 0) as amount
        FROM claim_submissions cs
        WHERE cs.status NOT IN ('settled','rejected','closed')
          AND cs.created_at < NOW() - INTERVAL '90 days' AND ${csFilter}
      `),
      db.execute(sql`
        SELECT ROUND(AVG(EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp)))::numeric, 1) as avg_days
        FROM claim_submissions cs
        JOIN claim_settlements cst ON cst.claim_id = cs.id
        WHERE cs.submission_date IS NOT NULL
          AND cs.submission_date >= ${lookback} AND cs.submission_date <= ${lookbackEnd} AND ${csFilter}
      `),
      db.execute(sql`
        SELECT
          count(*) as total_decided,
          count(*) FILTER (WHERE cs.status = 'rejected') as denied,
          ROUND(
            (count(*) FILTER (WHERE cs.status = 'rejected')::numeric /
             NULLIF(count(*), 0) * 100)::numeric, 1
          ) as rate
        FROM claim_submissions cs
        WHERE cs.status IN ('settled','rejected')
          AND cs.created_at >= ${lookback} AND cs.created_at <= ${lookbackEnd} AND ${csFilter}
      `),
      db.execute(sql`
        SELECT count(*) as count
        FROM preauth_requests pr
        WHERE pr.status IN ('draft','submitted','acknowledged','query_raised') AND ${prFilter}
      `),
      db.execute(sql`
        SELECT date_trunc('month', cs.created_at)::date as month,
          cs.submission_type as payer_type,
          COALESCE(sum(cs.claim_amount), 0) as revenue
        FROM claim_submissions cs
        WHERE cs.created_at >= ${trendStart} AND cs.created_at <= ${lookbackEnd} AND ${csFilter}
        GROUP BY date_trunc('month', cs.created_at), cs.submission_type
        ORDER BY month
      `),
      db.execute(sql`
        SELECT t.tpa_name,
          COALESCE(sum(cs.claim_amount), 0) as outstanding
        FROM claim_submissions cs
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        WHERE cs.status NOT IN ('settled','rejected','closed') AND ${csFilter}
        GROUP BY t.tpa_name
        ORDER BY outstanding DESC
        LIMIT 10
      `),
      db.execute(sql`
        SELECT date_trunc('month', cs.created_at)::date as month,
          COALESCE(sum(cs.claim_amount), 0) as claimed,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status = 'settled'), 0) as settled,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status = 'rejected'), 0) as rejected
        FROM claim_submissions cs
        WHERE cs.created_at >= ${trendStart} AND cs.created_at <= ${lookbackEnd} AND ${csFilter}
        GROUP BY date_trunc('month', cs.created_at)
        ORDER BY month
      `),
      db.execute(sql`
        SELECT
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '30 days'), 0) as bucket_0_30,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '60 days' AND cs.created_at < NOW() - INTERVAL '30 days'), 0) as bucket_31_60,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '90 days' AND cs.created_at < NOW() - INTERVAL '60 days'), 0) as bucket_61_90,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '180 days' AND cs.created_at < NOW() - INTERVAL '90 days'), 0) as bucket_91_180,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at < NOW() - INTERVAL '180 days'), 0) as bucket_above_180
        FROM claim_submissions cs
        WHERE cs.status NOT IN ('settled','rejected','closed') AND ${csFilter}
      `),
      db.execute(sql`
        SELECT t.tpa_name,
          count(*) as total_decided,
          count(*) FILTER (WHERE cs.status = 'rejected') as denied,
          ROUND(
            (count(*) FILTER (WHERE cs.status = 'rejected')::numeric /
             NULLIF(count(*), 0) * 100)::numeric, 1
          ) as denial_rate
        FROM claim_submissions cs
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        WHERE cs.status IN ('settled','rejected')
          AND cs.created_at >= ${lookback} AND cs.created_at <= ${lookbackEnd} AND ${csFilter}
        GROUP BY t.tpa_name
        ORDER BY denial_rate DESC
        LIMIT 10
      `),
      db.execute(sql`
        SELECT COALESCE(sum(cs.claim_amount), 0) as total
        FROM claim_submissions cs
        WHERE cs.status NOT IN ('settled','rejected','closed')
          AND cs.created_at < date_trunc('month', CURRENT_DATE) AND ${csFilter}
      `)
    ]);

    const currentOutstanding = Number(outstandingKpi.rows[0]?.total_outstanding || 0);
    const prevOutstanding = Number(prevMonthOutstanding.rows[0]?.total || 0);
    const momChange = prevOutstanding > 0
      ? Math.round(((currentOutstanding - prevOutstanding) / prevOutstanding) * 1000) / 10
      : 0;

    res.json({
      kpis: {
        totalOutstanding: currentOutstanding,
        outstandingMomPercent: momChange,
        monthClaimsSubmitted: Number(monthClaims.rows[0]?.count || 0),
        monthClaimsAmount: Number(monthClaims.rows[0]?.amount || 0),
        monthSettlements: Number(monthSettlements.rows[0]?.count || 0),
        monthSettlementAmount: Number(monthSettlements.rows[0]?.amount || 0),
        overdue90Days: Number(overdueCount.rows[0]?.count || 0),
        overdue90Amount: Number(overdueCount.rows[0]?.amount || 0),
        avgSettlementTatDays: Number(avgTat.rows[0]?.avg_days || 0),
        denialRate: Number(denialRate.rows[0]?.rate || 0),
        openPreauths: Number(openPreauths.rows[0]?.count || 0),
      },
      charts: {
        monthlyRevenueByPayer: monthlyRevenue.rows,
        tpaOutstandingTop10: tpaOutstandingTop10.rows,
        claimSettlementTrend: settlementTrend.rows,
        agingDonut: agingDonut.rows[0],
        denialRateByTpa: denialByTpa.rows,
      }
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

const REPORT_QUERIES: Record<string, (f: ParsedFilters) => any> = {
  "preauth-pending": (f) => {
    const where = preauthWhere(f, "pr", "created_at", sql`WHERE pr.status IN ('submitted','acknowledged','query_raised')`);
    return {
      query: sql`
        SELECT pr.preauth_number, pr.status, pr.admission_type, pr.estimated_cost,
          pr.submitted_at, pr.tat_deadline,
          p.first_name || ' ' || p.last_name as patient_name, p.mrn, t.tpa_name
        FROM preauth_requests pr
        LEFT JOIN patients p ON pr.patient_id = p.id
        LEFT JOIN tpa_master t ON pr.tpa_id = t.id
        ${where}
        ORDER BY pr.created_at DESC
      `,
      headers: ["Preauth Number","Status","Admission Type","Estimated Cost","Submitted At","TAT Deadline","Patient Name","MRN","TPA Name"]
    };
  },
  "preauth-tat": (f) => {
    const where = preauthWhere(f, "pr", "submitted_at", sql`WHERE pr.submitted_at IS NOT NULL AND pr.status IN ('approved','partially_approved','denied')`);
    return {
      query: sql`
        SELECT pr.preauth_number, pr.admission_type, pr.status, pr.submitted_at, pr.tat_deadline, pr.updated_at,
          p.first_name || ' ' || p.last_name as patient_name, t.tpa_name,
          ROUND(EXTRACT(EPOCH FROM (pr.updated_at - pr.submitted_at))/3600::numeric, 1) as response_hours,
          CASE WHEN pr.tat_deadline IS NOT NULL AND pr.updated_at > pr.tat_deadline THEN 'BREACHED' ELSE 'COMPLIANT' END as tat_status
        FROM preauth_requests pr
        LEFT JOIN patients p ON pr.patient_id = p.id
        LEFT JOIN tpa_master t ON pr.tpa_id = t.id
        ${where}
        ORDER BY pr.submitted_at DESC
      `,
      headers: ["Preauth Number","Admission Type","Status","Submitted At","TAT Deadline","Updated At","Patient Name","TPA Name","Response Hours","TAT Status"]
    };
  },
  "query-pending": (f) => {
    let where = sql`WHERE cq.status IN ('open','overdue')`;
    if (f.tpaId) where = sql`${where} AND cs.tpa_id = ${f.tpaId}`;
    if (f.dateFrom) where = sql`${where} AND cq.query_received_at >= ${f.dateFrom}::date`;
    if (f.dateTo) where = sql`${where} AND cq.query_received_at <= ${f.dateTo}::date`;
    if (f.scheme) where = sql`${where} AND cs.submission_type = ${f.scheme}`;
    where = sql`${where} AND ${branchScopeCond(f, "cs", { allowNull: false })}`;
    return {
      query: sql`
        SELECT cq.id, cs.claim_number, cq.query_text, cq.query_type, cq.query_received_at,
          cq.response_deadline, cq.assigned_to, cq.status,
          p.first_name || ' ' || p.last_name as patient_name, t.tpa_name,
          CASE WHEN cq.response_deadline IS NOT NULL AND cq.response_deadline < NOW() THEN 'OVERDUE' ELSE 'PENDING' END as urgency
        FROM claim_queries cq
        JOIN claim_submissions cs ON cq.claim_id = cs.id
        LEFT JOIN patients p ON cs.patient_id = p.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        ORDER BY cq.response_deadline ASC NULLS LAST
      `,
      headers: ["ID","Claim Number","Query Text","Query Type","Received At","Deadline","Assigned To","Status","Patient Name","TPA Name","Urgency"]
    };
  },
  "active-insurance-admissions": (f) => {
    let where = sql`WHERE ia.status = 'admitted' AND ib.id IS NOT NULL`;
    if (f.tpaId) where = sql`${where} AND ib.tpa_id = ${f.tpaId}`;
    if (f.dateFrom) where = sql`${where} AND ia.admission_date >= ${f.dateFrom}::date`;
    if (f.dateTo) where = sql`${where} AND ia.admission_date <= ${f.dateTo}::date`;
    where = sql`${where} AND ${branchScopeCond(f, "pr", { allowNull: false })}`;
    return {
      query: sql`
        SELECT DISTINCT ON (ia.id) ia.id as admission_id, ia.admission_date, ia.diagnosis,
          p.first_name || ' ' || p.last_name as patient_name, p.mrn,
          t.tpa_name, ib.bill_number, ib.total_billed_amount, ib.approved_amount,
          EXTRACT(DAY FROM (NOW() - ia.admission_date))::integer as los_days
        FROM ipd_admissions ia
        JOIN patients p ON ia.patient_id = p.id
        LEFT JOIN insurance_bills ib ON ib.admission_id = ia.id
        LEFT JOIN tpa_master t ON ib.tpa_id = t.id
        LEFT JOIN preauth_requests pr ON pr.admission_id = ia.id
        ${where}
        ORDER BY ia.id, ia.admission_date ASC
      `,
      headers: ["Admission ID","Admission Date","Diagnosis","Patient Name","MRN","TPA Name","Bill Number","Billed Amount","Approved Amount","LOS Days"]
    };
  },
  "discharge-pending": (f) => {
    let where = sql`WHERE ia.status = 'discharged' AND (cs.id IS NULL OR cs.status IN ('draft','submitted','query_raised'))`;
    if (f.tpaId) where = sql`${where} AND ib.tpa_id = ${f.tpaId}`;
    if (f.dateFrom) where = sql`${where} AND ia.discharge_date >= ${f.dateFrom}::date`;
    if (f.dateTo) where = sql`${where} AND ia.discharge_date <= ${f.dateTo}::date`;
    // Scope on the admission's branch so no-claim rows (cs.id IS NULL) are
    // still visible to scoped users.
    where = sql`${where} AND ${branchScopeCond(f, "ia", { allowNull: false })}`;
    return {
      query: sql`
        SELECT DISTINCT ON (ia.id) ia.id as admission_id, ia.admission_date, ia.discharge_date, ia.diagnosis,
          p.first_name || ' ' || p.last_name as patient_name, p.mrn,
          t.tpa_name, ib.bill_number, cs.claim_number, cs.status as claim_status,
          EXTRACT(DAY FROM (NOW() - ia.discharge_date))::integer as days_since_discharge
        FROM ipd_admissions ia
        JOIN patients p ON ia.patient_id = p.id
        LEFT JOIN insurance_bills ib ON ib.admission_id = ia.id
        LEFT JOIN tpa_master t ON ib.tpa_id = t.id
        LEFT JOIN claim_submissions cs ON cs.admission_id = ia.id
        ${where}
        ORDER BY ia.id, ia.discharge_date DESC
      `,
      headers: ["Admission ID","Admission Date","Discharge Date","Diagnosis","Patient Name","MRN","TPA Name","Bill Number","Claim Number","Claim Status","Days Since Discharge"]
    };
  },
  "outstanding-aging": (f) => {
    let where = sql`WHERE cs.status NOT IN ('settled','rejected','closed')`;
    if (f.tpaId) where = sql`${where} AND cs.tpa_id = ${f.tpaId}`;
    if (f.scheme) where = sql`${where} AND cs.submission_type = ${f.scheme}`;
    where = sql`${where} AND ${branchScopeCond(f, "cs", { allowNull: false })}`;
    return {
      query: sql`
        SELECT cs.claim_number, cs.claim_amount, cs.status, cs.created_at, cs.submission_date,
          p.first_name || ' ' || p.last_name as patient_name, p.mrn, t.tpa_name,
          EXTRACT(DAY FROM (NOW() - cs.created_at))::integer as age_days,
          CASE
            WHEN cs.created_at >= NOW() - INTERVAL '30 days' THEN '0-30'
            WHEN cs.created_at >= NOW() - INTERVAL '60 days' THEN '31-60'
            WHEN cs.created_at >= NOW() - INTERVAL '90 days' THEN '61-90'
            WHEN cs.created_at >= NOW() - INTERVAL '180 days' THEN '91-180'
            ELSE '>180'
          END as aging_bucket
        FROM claim_submissions cs
        JOIN patients p ON cs.patient_id = p.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        ORDER BY cs.created_at ASC
      `,
      headers: ["Claim Number","Claim Amount","Status","Created At","Submission Date","Patient Name","MRN","TPA Name","Age Days","Aging Bucket"]
    };
  },
  "settlement-stats": (f) => {
    const where = claimWhere(f, "cs", "created_at", sql`WHERE 1=1`);
    return {
      query: sql`
        SELECT cs.claim_number, cs.claim_amount, cs.status, cs.created_at,
          cs.submission_date, p.first_name || ' ' || p.last_name as patient_name,
          t.tpa_name, cst.settlement_date, cst.gross_settlement_amount, cst.net_amount_received
        FROM claim_submissions cs
        JOIN patients p ON cs.patient_id = p.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        LEFT JOIN claim_settlements cst ON cst.claim_id = cs.id
        ${where}
        ORDER BY cs.created_at DESC
      `,
      headers: ["Claim Number","Claim Amount","Status","Created At","Submission Date","Patient Name","TPA Name","Settlement Date","Gross Settlement","Net Received"]
    };
  },
  "deduction-analysis": (f) => {
    const where = billWhere(f, "ib", "created_at", sql`WHERE 1=1`, { preauthAlias: "ib", claimAlias: "ib" });
    return {
      query: sql`
        SELECT ib.bill_number, bnp.item_name, bnp.amount, bnp.reason, bnp.reason_category,
          t.tpa_name, bnp.created_at
        FROM bill_non_payables bnp
        JOIN insurance_bills ib ON bnp.bill_id = ib.id
        LEFT JOIN tpa_master t ON ib.tpa_id = t.id
        ${where}
        ORDER BY bnp.amount DESC
      `,
      headers: ["Bill Number","Item Name","Amount","Reason","Reason Category","TPA Name","Created At"]
    };
  },
  "copay-collection": (f) => {
    const where = billWhere(f, "ib", "created_at", sql`WHERE ib.copay_amount > 0`, { preauthAlias: "ib", claimAlias: "ib" });
    return {
      query: sql`
        SELECT ib.bill_number, ib.total_billed_amount, ib.copay_amount, ib.patient_payable_amount,
          t.tpa_name, p.first_name || ' ' || p.last_name as patient_name, ib.created_at
        FROM insurance_bills ib
        LEFT JOIN tpa_master t ON ib.tpa_id = t.id
        LEFT JOIN patients p ON ib.patient_id = p.id
        ${where}
        ORDER BY ib.copay_amount DESC
      `,
      headers: ["Bill Number","Total Billed","Copay Amount","Patient Payable","TPA Name","Patient Name","Created At"]
    };
  },
  "scheme-revenue": (f) => {
    const where = claimWhere(f, "cs", "created_at", sql`WHERE 1=1`);
    return {
      query: sql`
        SELECT cs.claim_number, cs.submission_type as scheme, cs.claim_amount, cs.status,
          p.first_name || ' ' || p.last_name as patient_name, t.tpa_name, cs.created_at
        FROM claim_submissions cs
        JOIN patients p ON cs.patient_id = p.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        ORDER BY cs.created_at DESC
      `,
      headers: ["Claim Number","Scheme","Claim Amount","Status","Patient Name","TPA Name","Created At"]
    };
  },
  "corporate-outstanding": (f) => {
    const claimBranch = branchScopeCond(f, "cs", { allowNull: false });
    const useScopedOutstanding = f.branchScope !== null;
    return {
      query: sql`
        SELECT ca.company_name, ca.credit_limit,
          ${useScopedOutstanding
            ? sql`COALESCE((SELECT sum(cs.claim_amount) FROM claim_submissions cs WHERE cs.submission_type='corporate' AND cs.tpa_claim_reference = ca.id::text AND cs.status NOT IN ('settled','rejected','closed') AND ${claimBranch}), 0)`
            : sql`COALESCE(ca.current_outstanding, 0)`} as outstanding_balance,
          ca.payment_cycle_days,
          CASE WHEN COALESCE(ca.current_outstanding, 0) > COALESCE(ca.credit_limit, 0) AND ca.credit_limit > 0
            THEN 'YES' ELSE 'NO' END as credit_limit_breached
        FROM corporate_accounts ca
        WHERE ca.is_active = true
          AND ${branchScopeCond(f, "ca", { allowNull: true })}
        ORDER BY outstanding_balance DESC
      `,
      headers: ["Company Name","Credit Limit","Outstanding Balance","Payment Cycle Days","Credit Limit Breached"]
    };
  },
  "monthly-reconciliation": (f) => {
    // Reconciliation rows are org-level by TPA; restrict to rows that have at
    // least one claim_submission visible to the caller's branch scope.
    // Org/super admin (branchScope === null) sees the full reconciliation
    // dataset; branch-scoped users only see (TPA, year, month) triples that
    // have at least one claim_submission visible to their branch scope.
    let where = sql`WHERE 1=1`;
    if (f.branchScope !== null) {
      const cb = branchScopeCond(f, "cs2", { allowNull: false });
      where = sql`WHERE EXISTS (
        SELECT 1 FROM claim_submissions cs2
        WHERE cs2.tpa_id = r.tpa_id
          AND EXTRACT(YEAR FROM cs2.created_at) = r.reconciliation_year
          AND EXTRACT(MONTH FROM cs2.created_at) = r.reconciliation_month
          AND ${cb}
      )`;
    }
    if (f.tpaId) where = sql`${where} AND r.tpa_id = ${f.tpaId}`;
    if (f.dateFrom) {
      const fd = new Date(f.dateFrom);
      where = sql`${where} AND (r.reconciliation_year > ${fd.getFullYear()} OR (r.reconciliation_year = ${fd.getFullYear()} AND r.reconciliation_month >= ${fd.getMonth() + 1}))`;
    }
    if (f.dateTo) {
      const td = new Date(f.dateTo);
      where = sql`${where} AND (r.reconciliation_year < ${td.getFullYear()} OR (r.reconciliation_year = ${td.getFullYear()} AND r.reconciliation_month <= ${td.getMonth() + 1}))`;
    }
    return {
      query: sql`
        SELECT t.tpa_name, r.reconciliation_month, r.reconciliation_year,
          r.opening_balance, r.claims_submitted_amount, r.claims_submitted_count,
          r.settlements_received_amount, r.settlements_received_count,
          r.deductions_amount, r.tds_amount, r.closing_balance,
          r.discrepancy_amount, r.status
        FROM tpa_monthly_reconciliation r
        LEFT JOIN tpa_master t ON t.id = r.tpa_id
        ${where}
        ORDER BY r.reconciliation_year DESC, r.reconciliation_month DESC
      `,
      headers: ["TPA Name","Month","Year","Opening Balance","Claims Submitted Amt","Claims Count","Settlements Amt","Settlements Count","Deductions","TDS","Closing Balance","Discrepancy","Status"]
    };
  },
  "denial-rate": (f) => {
    const where = claimWhere(f, "cs", "created_at", sql`WHERE cs.status IN ('settled','rejected')`);
    return {
      query: sql`
        SELECT cs.claim_number, cs.claim_amount, cs.status, cs.created_at,
          p.first_name || ' ' || p.last_name as patient_name, t.tpa_name
        FROM claim_submissions cs
        JOIN patients p ON cs.patient_id = p.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        ORDER BY cs.created_at DESC
      `,
      headers: ["Claim Number","Claim Amount","Status","Created At","Patient Name","TPA Name"]
    };
  },
  "query-rate": (f) => {
    const where = claimWhere(f, "cs", "created_at", sql`WHERE 1=1`);
    return {
      query: sql`
        SELECT cs.claim_number, cs.claim_amount, cs.status, t.tpa_name,
          p.first_name || ' ' || p.last_name as patient_name,
          count(cq.id) as query_count, cs.created_at
        FROM claim_submissions cs
        LEFT JOIN claim_queries cq ON cq.claim_id = cs.id
        JOIN patients p ON cs.patient_id = p.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        GROUP BY cs.id, cs.claim_number, cs.claim_amount, cs.status, t.tpa_name,
          p.first_name, p.last_name, cs.created_at
        ORDER BY query_count DESC
      `,
      headers: ["Claim Number","Claim Amount","Status","TPA Name","Patient Name","Query Count","Created At"]
    };
  },
  "preauth-outcome": (f) => {
    const where = preauthWhere(f, "pr", "created_at", sql`WHERE pr.status IN ('approved','partially_approved','denied')`);
    return {
      query: sql`
        SELECT pr.preauth_number, pr.status, pr.admission_type, pr.estimated_cost,
          pr.denial_category, pr.denial_reason,
          p.first_name || ' ' || p.last_name as patient_name, t.tpa_name, pr.created_at
        FROM preauth_requests pr
        LEFT JOIN patients p ON pr.patient_id = p.id
        LEFT JOIN tpa_master t ON pr.tpa_id = t.id
        ${where}
        ORDER BY pr.created_at DESC
      `,
      headers: ["Preauth Number","Status","Admission Type","Estimated Cost","Denial Category","Denial Reason","Patient Name","TPA Name","Created At"]
    };
  },
  "claim-tat": (f) => {
    const where = claimWhere(f, "cs", "submission_date", sql`WHERE cs.status = 'settled' AND cs.submission_date IS NOT NULL`);
    return {
      query: sql`
        SELECT cs.claim_number, cs.claim_amount, cs.submission_date,
          cst.settlement_date, cst.gross_settlement_amount,
          EXTRACT(DAY FROM (cst.settlement_date::timestamp - cs.submission_date::timestamp))::integer as tat_days,
          p.first_name || ' ' || p.last_name as patient_name, t.tpa_name
        FROM claim_submissions cs
        JOIN claim_settlements cst ON cst.claim_id = cs.id
        JOIN patients p ON cs.patient_id = p.id
        LEFT JOIN tpa_master t ON cs.tpa_id = t.id
        ${where}
        ORDER BY tat_days DESC
      `,
      headers: ["Claim Number","Claim Amount","Submission Date","Settlement Date","Gross Settlement","TAT Days","Patient Name","TPA Name"]
    };
  }
};

router.get("/tpa-reports/export/csv", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const reportName = req.query.report as string;
    if (!reportName || !REPORT_QUERIES[reportName]) {
      res.status(400).json({ error: `Invalid report name. Available: ${Object.keys(REPORT_QUERIES).join(", ")}` });
      return;
    }

    const f = parseFilters(req);
    const { query, headers } = REPORT_QUERIES[reportName](f);
    const result = await db.execute(query);

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${reportName}-${new Date().toISOString().slice(0, 10)}.csv"`);

    const escapeCsv = (val: any) => {
      if (val === null || val === undefined) return "";
      const str = String(val);
      if (str.includes(",") || str.includes('"') || str.includes("\n")) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    // Prepend a UTF-8 BOM (\uFEFF) so Microsoft Excel on Windows auto-detects
    // UTF-8 instead of CP-1252 and renders non-Latin characters correctly.
    res.write("\uFEFF" + headers.join(",") + "\n");

    for (const row of result.rows) {
      const values = Object.values(row as any).map(escapeCsv);
      res.write(values.join(",") + "\n");
    }

    res.end();
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/tpa-reports/lookup-options", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const branchClause =
      scope === null
        ? sql`TRUE`
        : scope.length === 0
        ? sql`FALSE`
        : sql`id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`;
    const [tpas, schemes, branches] = await Promise.all([
      db.execute(sql`SELECT id, tpa_name FROM tpa_master WHERE status = 'active' ORDER BY tpa_name`),
      db.execute(sql`SELECT DISTINCT submission_type as scheme FROM claim_submissions WHERE submission_type IS NOT NULL ORDER BY submission_type`),
      db.execute(sql`
        SELECT id, code as branch_code, name as branch_name
        FROM auth_branches
        WHERE is_active = TRUE AND ${branchClause}
        ORDER BY name
      `)
    ]);
    res.json({ tpas: tpas.rows, schemes: schemes.rows, branches: branches.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

export default router;
