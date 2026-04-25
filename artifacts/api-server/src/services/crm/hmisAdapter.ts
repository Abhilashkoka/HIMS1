/**
 * HMIS Adapter (Spec Part 4.2)
 *
 * Sole bridge between the CRM module and the HMIS core. Per Rule 0 of the
 * spec, NO other CRM file may import HMIS schema/tables. Every consumer of
 * HMIS data inside CRM must go through this module.
 *
 * Operating modes (env CRM_HMIS_MODE):
 *   - "embedded" (default): query HMIS tables directly via Drizzle in the
 *     same process / database as CRM.
 *   - "api": call out to a remote HMIS service over HTTP using
 *     HMIS_API_BASE_URL + HMIS_API_TOKEN (Bearer). On any HTTP/network/parse
 *     failure, the helper returns `null` data with an `error` field so the
 *     rule-based fallbacks downstream keep working without crashing.
 *
 * Every public function:
 *   - Is wrapped in try/catch so it never throws into a CRM caller.
 *   - Returns a typed result object with explicit nulls + an `error` field
 *     when the underlying lookup fails, never undefined.
 */
import { and, count, eq, gte, sql } from "drizzle-orm";
import {
  db,
  authUsersTable,
  authSessionsTable,
  authOrganizationsTable,
  patientBillsTable,
} from "@workspace/db";

const HMIS_MODE = (process.env.CRM_HMIS_MODE || "embedded").toLowerCase();
const isEmbedded = HMIS_MODE === "embedded";
const HMIS_API_BASE_URL = process.env.HMIS_API_BASE_URL ?? "";
const HMIS_API_TOKEN = process.env.HMIS_API_TOKEN ?? "";
const HMIS_API_TIMEOUT_MS = Number(process.env.HMIS_API_TIMEOUT_MS ?? "5000");

/**
 * Issue a GET against the remote HMIS API. Returns the parsed JSON on success
 * or `{ error }` on any HTTP/network/parse failure. Never throws.
 */
async function hmisApiGet<T>(
  path: string,
): Promise<{ data: T | null; error?: string }> {
  if (!HMIS_API_BASE_URL) {
    return { data: null, error: "HMIS_API_BASE_URL is not configured" };
  }
  const url = `${HMIS_API_BASE_URL.replace(/\/$/, "")}${path}`;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), HMIS_API_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (HMIS_API_TOKEN) headers.Authorization = `Bearer ${HMIS_API_TOKEN}`;
    const res = await fetch(url, { method: "GET", headers, signal: ac.signal });
    if (!res.ok) {
      return {
        data: null,
        error: `HMIS API ${path} -> HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as T;
    return { data: json };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(t);
  }
}

/**
 * Issue a POST against the remote HMIS API. Same null-on-failure contract.
 */
async function hmisApiPost<T>(
  path: string,
  body: unknown,
): Promise<{ data: T | null; error?: string }> {
  if (!HMIS_API_BASE_URL) {
    return { data: null, error: "HMIS_API_BASE_URL is not configured" };
  }
  const url = `${HMIS_API_BASE_URL.replace(/\/$/, "")}${path}`;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), HMIS_API_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    if (HMIS_API_TOKEN) headers.Authorization = `Bearer ${HMIS_API_TOKEN}`;
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    if (!res.ok) {
      return {
        data: null,
        error: `HMIS API ${path} -> HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as T;
    return { data: json };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(t);
  }
}

export interface HmisUsage {
  sessionsLast30d: number | null;
  error?: string;
}

export interface HmisBillingHealth {
  overdueInvoices: number | null;
  totalDueAmount: number | null;
  error?: string;
}

export interface HmisModulesActive {
  modules: string[];
  error?: string;
}

export interface HmisLastLogin {
  lastLogin: Date | null;
  daysSinceLastLogin: number | null;
  error?: string;
}

export interface HmisSupportTickets {
  openTickets: number | null;
  openCriticalTickets: number | null;
  error?: string;
}

export interface HmisUserCount {
  userCount: number | null;
  error?: string;
}

export interface HmisCreateOrgResult {
  hmisOrgId: number | null;
  error?: string;
}

/** Sessions in the last 30 days for the given HMIS org. */
export async function getOrgUsage(hmisOrgId: number): Promise<HmisUsage> {
  if (!isEmbedded) {
    const r = await hmisApiGet<{ sessionsLast30d: number }>(
      `/api/orgs/${hmisOrgId}/usage`,
    );
    if (r.error || !r.data) return { sessionsLast30d: null, error: r.error };
    return { sessionsLast30d: Number(r.data.sessionsLast30d ?? 0) };
  }
  try {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const rows = await db
      .select({ c: count() })
      .from(authSessionsTable)
      .innerJoin(authUsersTable, eq(authSessionsTable.userId, authUsersTable.id))
      .where(
        and(
          eq(authUsersTable.orgId, hmisOrgId),
          gte(authSessionsTable.lastActiveAt, since),
        ),
      );
    return { sessionsLast30d: Number(rows[0]?.c ?? 0) };
  } catch (err) {
    return {
      sessionsLast30d: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Overdue invoices for a HMIS org. The HMIS schema does not currently model
 * invoice "overdue" status as a single column, so we approximate with
 * patient_bills whose payment_status is partial / unpaid and whose bill_date
 * is older than 30 days. Adjust the rule here when the HMIS team adds an
 * explicit dunning column.
 */
export async function getOrgBillingHealth(
  hmisOrgId: number,
): Promise<HmisBillingHealth> {
  if (!isEmbedded) {
    const r = await hmisApiGet<{
      overdueInvoices: number;
      totalDueAmount: number;
    }>(`/api/orgs/${hmisOrgId}/billing-health`);
    if (r.error || !r.data)
      return {
        overdueInvoices: null,
        totalDueAmount: null,
        error: r.error,
      };
    return {
      overdueInvoices: Number(r.data.overdueInvoices ?? 0),
      totalDueAmount: Number(r.data.totalDueAmount ?? 0),
    };
  }
  try {
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const rows = await db
      .select({
        c: count(),
        due: sql<string>`coalesce(sum(coalesce(${patientBillsTable.balanceDue}::numeric, 0)), 0)`,
      })
      .from(patientBillsTable)
      .where(
        and(
          eq(patientBillsTable.orgId, hmisOrgId),
          sql`${patientBillsTable.paymentStatus} in ('unpaid','partial')`,
          sql`${patientBillsTable.billDate} < ${cutoff}`,
        ),
      );
    return {
      overdueInvoices: Number(rows[0]?.c ?? 0),
      totalDueAmount: Number(rows[0]?.due ?? 0),
    };
  } catch (err) {
    return {
      overdueInvoices: null,
      totalDueAmount: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Distinct active modules. The HMIS module-activation table is not yet wired
 * into this codebase (it lives in the spec but has no schema yet), so we
 * return an empty list — never throw — so health-score callers fall back on
 * sessions / billing signals only.
 */
export async function getOrgModulesActive(
  hmisOrgId: number,
): Promise<HmisModulesActive> {
  if (!isEmbedded) {
    const r = await hmisApiGet<{ modules: string[] }>(
      `/api/orgs/${hmisOrgId}/modules`,
    );
    if (r.error || !r.data) return { modules: [], error: r.error };
    return { modules: Array.isArray(r.data.modules) ? r.data.modules : [] };
  }
  return { modules: [] };
}

/** Most-recent last_login_at across all users in the org. */
export async function getOrgLastLogin(
  hmisOrgId: number,
): Promise<HmisLastLogin> {
  if (!isEmbedded) {
    const r = await hmisApiGet<{ lastLogin: string | null }>(
      `/api/orgs/${hmisOrgId}/last-login`,
    );
    if (r.error || !r.data)
      return { lastLogin: null, daysSinceLastLogin: null, error: r.error };
    const last = r.data.lastLogin ? new Date(r.data.lastLogin) : null;
    const days =
      last !== null
        ? Math.floor((Date.now() - last.getTime()) / (24 * 60 * 60 * 1000))
        : null;
    return { lastLogin: last, daysSinceLastLogin: days };
  }
  try {
    const rows = await db
      .select({
        last: sql<Date | null>`max(${authUsersTable.lastLoginAt})`,
      })
      .from(authUsersTable)
      .where(eq(authUsersTable.orgId, hmisOrgId));
    const last = rows[0]?.last ? new Date(rows[0].last as Date) : null;
    const days =
      last !== null
        ? Math.floor((Date.now() - last.getTime()) / (24 * 60 * 60 * 1000))
        : null;
    return { lastLogin: last, daysSinceLastLogin: days };
  } catch (err) {
    return {
      lastLogin: null,
      daysSinceLastLogin: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Open support ticket count for a HMIS org. The HMIS does not yet have a
 * support_tickets table — return zero instead of throwing so health scores
 * still compute (they will just under-weight the support dimension).
 */
export async function getOrgSupportTickets(
  hmisOrgId: number,
): Promise<HmisSupportTickets> {
  if (!isEmbedded) {
    const r = await hmisApiGet<{
      openTickets: number;
      openCriticalTickets: number;
    }>(`/api/orgs/${hmisOrgId}/support-tickets`);
    if (r.error || !r.data)
      return {
        openTickets: null,
        openCriticalTickets: null,
        error: r.error,
      };
    return {
      openTickets: Number(r.data.openTickets ?? 0),
      openCriticalTickets: Number(r.data.openCriticalTickets ?? 0),
    };
  }
  return { openTickets: 0, openCriticalTickets: 0 };
}

/** Active user count for the HMIS org. */
export async function getOrgUserCount(
  hmisOrgId: number,
): Promise<HmisUserCount> {
  if (!isEmbedded) {
    const r = await hmisApiGet<{ userCount: number }>(
      `/api/orgs/${hmisOrgId}/user-count`,
    );
    if (r.error || !r.data) return { userCount: null, error: r.error };
    return { userCount: Number(r.data.userCount ?? 0) };
  }
  try {
    const rows = await db
      .select({ c: count() })
      .from(authUsersTable)
      .where(
        and(
          eq(authUsersTable.orgId, hmisOrgId),
          eq(authUsersTable.isActive, true),
        ),
      );
    return { userCount: Number(rows[0]?.c ?? 0) };
  } catch (err) {
    return {
      userCount: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface CreateHmisOrgInput {
  orgName: string;
  shortName?: string;
}

/**
 * Provision a new HMIS organisation row. Used by the onboarding service when
 * the deal closes "won" and the implementation team asks for a sandbox org.
 *
 * NOTE: This deliberately does NOT seed any HMIS-side master data — that is
 * the HMIS team's bootstrap concern, not the CRM's.
 */
export async function createHmisOrg(
  input: CreateHmisOrgInput,
): Promise<HmisCreateOrgResult> {
  if (!isEmbedded) {
    const r = await hmisApiPost<{ id: number }>(`/api/orgs`, {
      name: input.orgName,
      shortName: input.shortName,
    });
    if (r.error || !r.data) return { hmisOrgId: null, error: r.error };
    return { hmisOrgId: Number(r.data.id) };
  }
  try {
    const shortCode = (input.shortName ?? input.orgName.slice(0, 20))
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 20) || `ORG${Date.now()}`.slice(0, 20);
    const [row] = await db
      .insert(authOrganizationsTable)
      .values({
        name: input.orgName,
        shortCode,
      })
      .returning({ id: authOrganizationsTable.id });
    return { hmisOrgId: row?.id ?? null };
  } catch (err) {
    return {
      hmisOrgId: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
