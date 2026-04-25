/**
 * CRM Seed (Spec Part 3)
 *
 * Idempotent, per-org seeder that populates the CRM master tables a freshly
 * provisioned org needs before any CRM screen renders meaningful content:
 *
 *   - 12 lead sources                              (crm_lead_sources)
 *   - 2 pipelines: "HMIS Sales" + "Renewal"       (crm_pipelines)
 *   - 7 + 5 stages with probability / colour       (crm_pipeline_stages)
 *   - 1 default sales team                          (crm_teams)
 *   - 4 starter email templates                    (crm_email_templates)
 *
 * Idempotency strategy:
 *   - lead_sources has a unique (org_id, source_key) — uses onConflictDoNothing.
 *   - The other four tables have no DB-level uniqueness, so we use a
 *     deterministic "natural key" (pipeline_name / stage_key / team_name /
 *     template_name) SELECT-then-INSERT pattern.
 *   - To make that pattern safe across multiple API processes / replicas,
 *     the entire seed runs inside a single transaction holding a Postgres
 *     advisory lock keyed on (CRM_SEED_LOCK_NAMESPACE, orgId). Concurrent
 *     callers for the same org block until the holder commits, after which
 *     their SELECTs see the freshly inserted rows and they no-op. Re-runs
 *     therefore never duplicate or error, even under load.
 *
 * Tenancy contract: every row is org-scoped via org_id. The optional
 * branchId is only used for the default team (other rows are org-wide).
 * No HMIS tables are touched.
 */
import {
  db,
  crmLeadSourcesTable,
  crmPipelinesTable,
  crmPipelineStagesTable,
  crmTeamsTable,
  crmEmailTemplatesTable,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";

// Drizzle's transaction callback receives a `tx` with the same query
// surface as `db`. We type our helpers against that inferred type so the
// whole seed runs on a single pinned connection (required for the
// advisory lock to actually guard the SELECT-then-INSERT pairs).
type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// 32-bit "namespace" key for CRM seed advisory locks. Combined with
// orgId via the two-int form `pg_advisory_xact_lock(int, int)` so locks
// for different subsystems / different orgs never collide.
// 0x43524D53 = ASCII "CRMS".
const CRM_SEED_LOCK_NAMESPACE = 0x43524d53;

interface LeadSourceSeed {
  sourceKey: string;
  sourceName: string;
  sourceCategory: string;
  displayOrder: number;
}

const LEAD_SOURCES: LeadSourceSeed[] = [
  { sourceKey: "website_form",     sourceName: "Website Form",            sourceCategory: "digital",  displayOrder: 1 },
  { sourceKey: "google_ads",       sourceName: "Google Ads",              sourceCategory: "digital",  displayOrder: 2 },
  { sourceKey: "referral_doctor",  sourceName: "Doctor Referral",         sourceCategory: "referral", displayOrder: 3 },
  { sourceKey: "referral_hospital",sourceName: "Hospital Referral",       sourceCategory: "referral", displayOrder: 4 },
  { sourceKey: "cold_call",        sourceName: "Cold Call",               sourceCategory: "outbound", displayOrder: 5 },
  { sourceKey: "exhibition",       sourceName: "Exhibition / Conference", sourceCategory: "offline",  displayOrder: 6 },
  { sourceKey: "whatsapp",         sourceName: "WhatsApp",                sourceCategory: "digital",  displayOrder: 7 },
  { sourceKey: "email_campaign",   sourceName: "Email Campaign",          sourceCategory: "digital",  displayOrder: 8 },
  { sourceKey: "linkedin",         sourceName: "LinkedIn",                sourceCategory: "digital",  displayOrder: 9 },
  { sourceKey: "partner",          sourceName: "Channel Partner",         sourceCategory: "referral", displayOrder: 10 },
  { sourceKey: "walk_in",          sourceName: "Walk-in",                 sourceCategory: "offline",  displayOrder: 11 },
  { sourceKey: "inbound_call",     sourceName: "Inbound Call",            sourceCategory: "offline",  displayOrder: 12 },
];

interface PipelineStageSeed {
  stageKey: string;
  stageName: string;
  stageType: "open" | "won" | "lost" | "on_hold";
  probabilityPct: number;
  displayOrder: number;
  color: string;
  expectedDurationDays?: number;
  autoCreateTask?: boolean;
  autoTaskTitle?: string;
  autoTaskDueDays?: number;
}

// HMIS Sales stages: New -> Qualified -> Demo Scheduled -> Proposal Sent ->
// Negotiation -> Won / Lost (per task spec line 23). Auto-task hooks are
// retained from the v2.0 build prompt where they apply.
const HMIS_STAGES: PipelineStageSeed[] = [
  { stageKey: "new",            stageName: "New",            stageType: "open", probabilityPct: 10,  displayOrder: 1, color: "#94A3B8", expectedDurationDays: 2 },
  { stageKey: "qualified",      stageName: "Qualified",      stageType: "open", probabilityPct: 25,  displayOrder: 2, color: "#60A5FA", expectedDurationDays: 3,  autoCreateTask: true, autoTaskTitle: "Send introduction email",    autoTaskDueDays: 1 },
  { stageKey: "demo_scheduled", stageName: "Demo Scheduled", stageType: "open", probabilityPct: 40,  displayOrder: 3, color: "#818CF8", expectedDurationDays: 7 },
  { stageKey: "proposal_sent",  stageName: "Proposal Sent",  stageType: "open", probabilityPct: 65,  displayOrder: 4, color: "#F59E0B", expectedDurationDays: 7,  autoCreateTask: true, autoTaskTitle: "Send proposal within 48hrs", autoTaskDueDays: 2 },
  { stageKey: "negotiation",    stageName: "Negotiation",    stageType: "open", probabilityPct: 80,  displayOrder: 5, color: "#F97316", expectedDurationDays: 10 },
  { stageKey: "won",            stageName: "Won",            stageType: "won",  probabilityPct: 100, displayOrder: 6, color: "#22C55E" },
  { stageKey: "lost",           stageName: "Lost",           stageType: "lost", probabilityPct: 0,   displayOrder: 7, color: "#EF4444" },
];

// Renewal stages: Upcoming -> Notified -> Negotiation -> Renewed / Churned.
const RENEWAL_STAGES: PipelineStageSeed[] = [
  { stageKey: "upcoming",    stageName: "Upcoming",    stageType: "open", probabilityPct: 50,  displayOrder: 1, color: "#F59E0B" },
  { stageKey: "notified",    stageName: "Notified",    stageType: "open", probabilityPct: 60,  displayOrder: 2, color: "#60A5FA" },
  { stageKey: "negotiation", stageName: "Negotiation", stageType: "open", probabilityPct: 80,  displayOrder: 3, color: "#F97316" },
  { stageKey: "renewed",     stageName: "Renewed",     stageType: "won",  probabilityPct: 100, displayOrder: 4, color: "#22C55E" },
  { stageKey: "churned",     stageName: "Churned",     stageType: "lost", probabilityPct: 0,   displayOrder: 5, color: "#EF4444" },
];

interface EmailTemplateSeed {
  templateName: string;
  templateCategory: string;
  subject: string;
  bodyHtml: string;
  variables: string[];
}

const EMAIL_TEMPLATES: EmailTemplateSeed[] = [
  {
    templateName: "Initial Introduction",
    templateCategory: "intro",
    subject: "Transform {{hospital_name}} with HMIS",
    bodyHtml:
      "<p>Dear {{contact_name}},</p>" +
      "<p>We help hospitals across India manage their operations with our complete HMIS platform — OPD, IPD, Pharmacy, Lab, Radiology, Finance and more, integrated with AI.</p>" +
      "<p>Can we schedule a 30-minute demo?</p>" +
      "<p>Best regards,<br>{{sender_name}}</p>",
    variables: ["{{hospital_name}}", "{{contact_name}}", "{{sender_name}}"],
  },
  {
    templateName: "Post Demo Follow-up",
    templateCategory: "follow_up",
    subject: "Following up on HMIS demo — {{hospital_name}}",
    bodyHtml:
      "<p>Dear {{contact_name}},</p>" +
      "<p>Thank you for your time during our demo. I am attaching the proposal as discussed. Happy to answer any questions.</p>" +
      "<p>Best regards,<br>{{sender_name}}</p>",
    variables: ["{{hospital_name}}", "{{contact_name}}", "{{sender_name}}"],
  },
  {
    templateName: "Contract Renewal — 60 Days",
    templateCategory: "renewal",
    subject: "Your HMIS contract renewal — Action needed",
    bodyHtml:
      "<p>Dear {{contact_name}},</p>" +
      "<p>Your HMIS subscription for {{hospital_name}} renews on {{renewal_date}}. We have prepared a renewal proposal with new modules. Can we connect this week?</p>" +
      "<p>Best regards,<br>{{sender_name}}</p>",
    variables: ["{{hospital_name}}", "{{contact_name}}", "{{renewal_date}}", "{{sender_name}}"],
  },
  {
    templateName: "Onboarding Welcome",
    templateCategory: "onboarding",
    subject: "Welcome to HMIS — {{hospital_name}}",
    bodyHtml:
      "<p>Dear {{contact_name}},</p>" +
      "<p>Welcome aboard! Your implementation manager {{manager_name}} will contact you within 24 hours. Expected go-live: {{golive_date}}.</p>" +
      "<p>Best regards,<br>{{sender_name}}</p>",
    variables: ["{{hospital_name}}", "{{contact_name}}", "{{manager_name}}", "{{golive_date}}", "{{sender_name}}"],
  },
];

export interface SeedCrmResult {
  orgId: number;
  leadSourcesInserted: number;
  pipelinesInserted: number;
  stagesInserted: number;
  teamsInserted: number;
  templatesInserted: number;
  alreadySeeded: boolean;
}

/**
 * Seed the CRM master tables for a single org. Safe to call repeatedly —
 * every insert is guarded by a natural-key check or a unique constraint.
 *
 * @param orgId      Tenant org_id (required).
 * @param branchId   Optional branch_id — only used for the default team's
 *                   `branch_id` column. All other rows are org-wide.
 * @param createdBy  Optional auth_users.id stamped on `created_by` columns.
 *                   Pass `null` (default) when seeding from a system context.
 */
export async function seedCrmForOrg(
  orgId: number,
  branchId: number | null = null,
  createdBy: number | null = null,
): Promise<SeedCrmResult> {
  if (!Number.isInteger(orgId) || orgId <= 0) {
    throw new Error(`seedCrmForOrg: invalid orgId ${orgId}`);
  }

  // The whole seed runs inside one transaction so that the advisory lock
  // and every SELECT-then-INSERT pair share a single pinned connection.
  // Concurrent calls for the same orgId from any process / replica block
  // here until the holder commits, after which their SELECTs find the
  // freshly inserted rows and they no-op. This is what makes the
  // operation truly idempotent globally, not just per process.
  return await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${CRM_SEED_LOCK_NAMESPACE}::int, ${orgId}::int)`,
    );

    // ── LEAD SOURCES ─────────────────────────────────────────────
    const leadSourceRows = LEAD_SOURCES.map(s => ({
      orgId,
      sourceKey: s.sourceKey,
      sourceName: s.sourceName,
      sourceCategory: s.sourceCategory,
      displayOrder: s.displayOrder,
      isActive: true,
    }));
    const leadInserted = await tx
      .insert(crmLeadSourcesTable)
      .values(leadSourceRows)
      .onConflictDoNothing({ target: [crmLeadSourcesTable.orgId, crmLeadSourcesTable.sourceKey] })
      .returning({ id: crmLeadSourcesTable.id });

    // ── PIPELINES ────────────────────────────────────────────────
    const hmisPipelineId = await ensurePipeline(tx, orgId, branchId, createdBy, {
      pipelineName: "HMIS Sales",
      pipelineType: "sales",
      isDefault: true,
      displayOrder: 1,
    });
    const renewalPipelineId = await ensurePipeline(tx, orgId, branchId, createdBy, {
      pipelineName: "Renewal",
      pipelineType: "renewal",
      isDefault: false,
      displayOrder: 2,
    });
    const pipelinesInserted = (hmisPipelineId.created ? 1 : 0) + (renewalPipelineId.created ? 1 : 0);

    // ── PIPELINE STAGES ──────────────────────────────────────────
    let stagesInserted = 0;
    for (const s of HMIS_STAGES) {
      if (await ensureStage(tx, orgId, hmisPipelineId.id, s)) stagesInserted++;
    }
    for (const s of RENEWAL_STAGES) {
      if (await ensureStage(tx, orgId, renewalPipelineId.id, s)) stagesInserted++;
    }

    // ── DEFAULT SALES TEAM ───────────────────────────────────────
    const teamCreated = await ensureTeam(tx, orgId, branchId, "HMIS Sales Team");

    // ── EMAIL TEMPLATES ──────────────────────────────────────────
    let templatesInserted = 0;
    for (const t of EMAIL_TEMPLATES) {
      if (await ensureEmailTemplate(tx, orgId, createdBy, t)) templatesInserted++;
    }

    return {
      orgId,
      leadSourcesInserted: leadInserted.length,
      pipelinesInserted,
      stagesInserted,
      teamsInserted: teamCreated ? 1 : 0,
      templatesInserted,
      alreadySeeded:
        leadInserted.length === 0 &&
        pipelinesInserted === 0 &&
        stagesInserted === 0 &&
        !teamCreated &&
        templatesInserted === 0,
    };
  });
}

async function ensurePipeline(
  tx: DbTx,
  orgId: number,
  branchId: number | null,
  createdBy: number | null,
  spec: {
    pipelineName: string;
    pipelineType: string;
    isDefault: boolean;
    displayOrder: number;
  },
): Promise<{ id: number; created: boolean }> {
  const [existing] = await tx
    .select({ id: crmPipelinesTable.id })
    .from(crmPipelinesTable)
    .where(and(
      eq(crmPipelinesTable.orgId, orgId),
      eq(crmPipelinesTable.pipelineName, spec.pipelineName),
    ))
    .limit(1);
  if (existing) return { id: existing.id, created: false };

  const [row] = await tx
    .insert(crmPipelinesTable)
    .values({
      orgId,
      branchId: branchId ?? null,
      pipelineName: spec.pipelineName,
      pipelineType: spec.pipelineType,
      currency: "INR",
      isDefault: spec.isDefault,
      displayOrder: spec.displayOrder,
      isActive: true,
      createdBy: createdBy ?? null,
    })
    .returning({ id: crmPipelinesTable.id });
  return { id: row.id, created: true };
}

async function ensureStage(
  tx: DbTx,
  orgId: number,
  pipelineId: number,
  spec: PipelineStageSeed,
): Promise<boolean> {
  const [existing] = await tx
    .select({ id: crmPipelineStagesTable.id })
    .from(crmPipelineStagesTable)
    .where(and(
      eq(crmPipelineStagesTable.pipelineId, pipelineId),
      eq(crmPipelineStagesTable.stageKey, spec.stageKey),
    ))
    .limit(1);
  if (existing) return false;

  await tx.insert(crmPipelineStagesTable).values({
    pipelineId,
    orgId,
    stageKey: spec.stageKey,
    stageName: spec.stageName,
    stageType: spec.stageType,
    probabilityPct: spec.probabilityPct,
    displayOrder: spec.displayOrder,
    color: spec.color,
    expectedDurationDays: spec.expectedDurationDays ?? null,
    autoCreateTask: spec.autoCreateTask ?? false,
    autoTaskTitle: spec.autoTaskTitle ?? null,
    autoTaskDueDays: spec.autoTaskDueDays ?? null,
    isActive: true,
  });
  return true;
}

async function ensureTeam(
  tx: DbTx,
  orgId: number,
  branchId: number | null,
  teamName: string,
): Promise<boolean> {
  const [existing] = await tx
    .select({ id: crmTeamsTable.id })
    .from(crmTeamsTable)
    .where(and(
      eq(crmTeamsTable.orgId, orgId),
      eq(crmTeamsTable.teamName, teamName),
    ))
    .limit(1);
  if (existing) return false;

  await tx.insert(crmTeamsTable).values({
    orgId,
    branchId: branchId ?? null,
    teamName,
    teamType: "sales",
    description: "Default sales team — auto-created by CRM bootstrap.",
    isActive: true,
  });
  return true;
}

async function ensureEmailTemplate(
  tx: DbTx,
  orgId: number,
  createdBy: number | null,
  spec: EmailTemplateSeed,
): Promise<boolean> {
  const [existing] = await tx
    .select({ id: crmEmailTemplatesTable.id })
    .from(crmEmailTemplatesTable)
    .where(and(
      eq(crmEmailTemplatesTable.orgId, orgId),
      eq(crmEmailTemplatesTable.templateName, spec.templateName),
    ))
    .limit(1);
  if (existing) return false;

  await tx.insert(crmEmailTemplatesTable).values({
    orgId,
    templateName: spec.templateName,
    templateCategory: spec.templateCategory,
    subject: spec.subject,
    bodyHtml: spec.bodyHtml,
    variables: spec.variables,
    isShared: true,
    createdBy: createdBy ?? null,
  });
  return true;
}

/**
 * Process-lifetime cache of orgs we've already attempted to seed, so the
 * first-touch middleware doesn't hammer the DB on every CRM API call.
 *
 * Stores promises (not booleans) so concurrent first-touch requests for the
 * same org coalesce onto a single seed run instead of racing.
 */
const seededOrgs = new Map<number, Promise<void>>();

/**
 * Trigger seedCrmForOrg exactly once per org per process. Subsequent calls
 * for the same org return the cached promise immediately. Errors are NOT
 * cached — a failed seed will be retried on the next call.
 */
export function ensureCrmSeeded(
  orgId: number,
  branchId: number | null = null,
  createdBy: number | null = null,
): Promise<void> {
  const cached = seededOrgs.get(orgId);
  if (cached) return cached;

  const p = seedCrmForOrg(orgId, branchId, createdBy)
    .then(() => undefined)
    .catch(err => {
      // Drop from cache so a future request can retry.
      seededOrgs.delete(orgId);
      throw err;
    });
  seededOrgs.set(orgId, p);
  return p;
}

/** Test-only: clear the per-process cache. */
export function _resetCrmSeedCache(): void {
  seededOrgs.clear();
}

/**
 * Startup hook. Logs a single line so the boot sequence visibly confirms
 * the CRM seed module is wired in alongside the other bootstrappers
 * (RBAC, AI Hub, TPA, Webhooks, etc.).
 */
export function bootstrapCrmSeed(): void {
  console.log("[CRM Seed] ready");
}
