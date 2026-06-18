import { db } from "@workspace/db";
import { aiTaskRoutesTable, aiProviderSettingsTable } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  AI_PROVIDERS,
  AI_TASKS,
  getAiTask,
  getAiProvider,
  isKnownAiProvider,
  isKnownAiTask,
  isBuiltinVisionModel,
  type AiProviderId,
} from "@workspace/shared";

/**
 * Multi-LLM routing resolver. Maps an AI task → concrete provider + model for a
 * given (org, branch) context, mirroring the precedence and runtime-DDL pattern
 * of `module-toggles.ts`:
 *   branch row > org row > registry default (AI_TASKS).
 *
 * Provider availability (cloud env creds, or a configured + enabled `local`
 * provider) is layered on top. When a task resolves to a provider that is not
 * usable, we transparently fall back to the registry default cloud provider
 * (local→cloud fallback is ON by default), and — for multimodal tasks — we
 * guarantee the final model is vision-capable.
 */

export interface ResolvedModel {
  /** Task that was resolved. */
  taskKey: string;
  /** Final provider the AI service should call. */
  providerId: AiProviderId;
  /** Final model id to send to that provider. */
  modelId: string;
  /** True if the final provider is the operator's custom/local endpoint. */
  isLocal: boolean;
  /** local provider only — passed to the AI service so it can reach the endpoint. */
  baseUrl?: string;
  apiKey?: string;
  /** True when we deviated from the configured route (fallback fired). */
  fellBack: boolean;
  /** Human-readable reason for a fallback, for logging/telemetry. */
  fallbackReason?: string;
}

/* ───────────────────────── runtime table creation ───────────────────────── */

let tablesReady: Promise<void> | null = null;
export function ensureAiModelTables(): Promise<void> {
  if (!tablesReady) {
    tablesReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS ai_task_routes (
          id          SERIAL PRIMARY KEY,
          org_id      INTEGER NOT NULL,
          branch_id   INTEGER,
          task_key    VARCHAR(64) NOT NULL,
          provider_id VARCHAR(32) NOT NULL,
          model_id    VARCHAR(128) NOT NULL,
          updated_by  INTEGER,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await db.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS ai_task_routes_org_uq
          ON ai_task_routes(org_id, task_key) WHERE branch_id IS NULL
      `);
      await db.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS ai_task_routes_branch_uq
          ON ai_task_routes(org_id, branch_id, task_key) WHERE branch_id IS NOT NULL
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS ai_task_routes_org_idx ON ai_task_routes(org_id)
      `);
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS ai_provider_settings (
          id              SERIAL PRIMARY KEY,
          org_id          INTEGER NOT NULL,
          branch_id       INTEGER,
          provider_id     VARCHAR(32) NOT NULL,
          is_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
          base_url        VARCHAR(512),
          model           VARCHAR(128),
          api_key         VARCHAR(512),
          supports_vision BOOLEAN NOT NULL DEFAULT FALSE,
          updated_by      INTEGER,
          created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await db.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS ai_provider_settings_org_uq
          ON ai_provider_settings(org_id, provider_id) WHERE branch_id IS NULL
      `);
      await db.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS ai_provider_settings_branch_uq
          ON ai_provider_settings(org_id, branch_id, provider_id) WHERE branch_id IS NOT NULL
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS ai_provider_settings_org_idx ON ai_provider_settings(org_id)
      `);
    })();
  }
  return tablesReady;
}

/* ───────────────────────── provider settings ───────────────────────── */

export interface ResolvedProviderSetting {
  providerId: AiProviderId;
  isEnabled: boolean;
  baseUrl: string | null;
  model: string | null;
  apiKey: string | null;
  supportsVision: boolean;
  /** True if a cloud provider has its credential env var provisioned. */
  credentialAvailable: boolean;
}

/** True if a cloud provider's credential env var is set. Local is never "env-available". */
export function cloudCredentialAvailable(providerId: string): boolean {
  const entry = getAiProvider(providerId);
  if (!entry || entry.isLocal || !entry.credentialEnvVar) return false;
  return Boolean(process.env[entry.credentialEnvVar]);
}

/**
 * Resolve effective provider settings (branch over org) for one provider.
 * Cloud providers default to enabled when their creds are present; the local
 * provider defaults to disabled until an admin configures + enables it.
 */
export async function resolveProviderSetting(
  orgId: number,
  branchId: number | null,
  providerId: AiProviderId,
): Promise<ResolvedProviderSetting> {
  const entry = getAiProvider(providerId);
  const isLocal = entry?.isLocal === true;
  let row:
    | {
        isEnabled: boolean;
        baseUrl: string | null;
        model: string | null;
        apiKey: string | null;
        supportsVision: boolean;
      }
    | undefined;

  if (branchId != null) {
    [row] = await db
      .select({
        isEnabled: aiProviderSettingsTable.isEnabled,
        baseUrl: aiProviderSettingsTable.baseUrl,
        model: aiProviderSettingsTable.model,
        apiKey: aiProviderSettingsTable.apiKey,
        supportsVision: aiProviderSettingsTable.supportsVision,
      })
      .from(aiProviderSettingsTable)
      .where(and(
        eq(aiProviderSettingsTable.orgId, orgId),
        eq(aiProviderSettingsTable.branchId, branchId),
        eq(aiProviderSettingsTable.providerId, providerId),
      ))
      .limit(1);
  }
  if (!row) {
    [row] = await db
      .select({
        isEnabled: aiProviderSettingsTable.isEnabled,
        baseUrl: aiProviderSettingsTable.baseUrl,
        model: aiProviderSettingsTable.model,
        apiKey: aiProviderSettingsTable.apiKey,
        supportsVision: aiProviderSettingsTable.supportsVision,
      })
      .from(aiProviderSettingsTable)
      .where(and(
        eq(aiProviderSettingsTable.orgId, orgId),
        isNull(aiProviderSettingsTable.branchId),
        eq(aiProviderSettingsTable.providerId, providerId),
      ))
      .limit(1);
  }

  const credentialAvailable = cloudCredentialAvailable(providerId);
  // Default-enabled: cloud providers are on when creds exist; local is off
  // until explicitly configured + enabled.
  const defaultEnabled = isLocal ? false : credentialAvailable;
  return {
    providerId,
    isEnabled: row?.isEnabled ?? defaultEnabled,
    baseUrl: row?.baseUrl ?? null,
    model: row?.model ?? null,
    apiKey: row?.apiKey ?? null,
    supportsVision: row?.supportsVision ?? false,
    credentialAvailable,
  };
}

/**
 * A provider is "usable" if it is enabled AND has a way to authenticate:
 *   - cloud: credential env var present
 *   - local: an enabled row with a base_url and a model configured
 */
function providerUsable(s: ResolvedProviderSetting): boolean {
  if (!s.isEnabled) return false;
  const entry = getAiProvider(s.providerId);
  if (entry?.isLocal) {
    return Boolean(s.baseUrl && s.model);
  }
  return s.credentialAvailable;
}

/** Whether a provider+model can accept image input, honoring local self-assertion. */
function isVisionCapable(
  providerId: AiProviderId,
  modelId: string,
  setting: ResolvedProviderSetting,
): boolean {
  const entry = getAiProvider(providerId);
  if (entry?.isLocal) return setting.supportsVision;
  return isBuiltinVisionModel(providerId, modelId);
}

/* ───────────────────────── task route resolution ───────────────────────── */

interface TaskRoute {
  providerId: AiProviderId;
  modelId: string;
}

async function loadTaskRoute(
  orgId: number,
  branchId: number | null,
  taskKey: string,
): Promise<TaskRoute | null> {
  if (branchId != null) {
    const [branchRow] = await db
      .select({
        providerId: aiTaskRoutesTable.providerId,
        modelId: aiTaskRoutesTable.modelId,
      })
      .from(aiTaskRoutesTable)
      .where(and(
        eq(aiTaskRoutesTable.orgId, orgId),
        eq(aiTaskRoutesTable.branchId, branchId),
        eq(aiTaskRoutesTable.taskKey, taskKey),
      ))
      .limit(1);
    if (branchRow && isKnownAiProvider(branchRow.providerId)) {
      return { providerId: branchRow.providerId, modelId: branchRow.modelId };
    }
  }
  const [orgRow] = await db
    .select({
      providerId: aiTaskRoutesTable.providerId,
      modelId: aiTaskRoutesTable.modelId,
    })
    .from(aiTaskRoutesTable)
    .where(and(
      eq(aiTaskRoutesTable.orgId, orgId),
      isNull(aiTaskRoutesTable.branchId),
      eq(aiTaskRoutesTable.taskKey, taskKey),
    ))
    .limit(1);
  if (orgRow && isKnownAiProvider(orgRow.providerId)) {
    return { providerId: orgRow.providerId, modelId: orgRow.modelId };
  }
  return null;
}

/**
 * Resolve a task to a concrete, usable provider + model.
 *
 * Strategy:
 *   1. Start from the configured route (branch → org), else the registry default.
 *   2. If the chosen provider is not usable (disabled / unconfigured local /
 *      missing creds), fall back to the registry default provider, then to any
 *      usable provider — local→cloud fallback is ON.
 *   3. For multimodal tasks, ensure the final model is vision-capable; if not,
 *      switch to a vision-capable model on a usable provider.
 */
export async function resolveModelForTask(
  orgId: number,
  branchId: number | null,
  taskKey: string,
): Promise<ResolvedModel> {
  const task = getAiTask(taskKey);
  if (!task) {
    throw new Error(`Unknown AI task: ${taskKey}`);
  }

  const configured =
    (await loadTaskRoute(orgId, branchId, taskKey)) ?? {
      providerId: task.defaultProvider,
      modelId: task.defaultModel,
    };

  // Cache provider settings as we probe them.
  const settingCache = new Map<AiProviderId, ResolvedProviderSetting>();
  const getSetting = async (p: AiProviderId): Promise<ResolvedProviderSetting> => {
    let s = settingCache.get(p);
    if (!s) {
      s = await resolveProviderSetting(orgId, branchId, p);
      settingCache.set(p, s);
    }
    return s;
  };

  const finalize = (
    providerId: AiProviderId,
    modelId: string,
    setting: ResolvedProviderSetting,
    fellBack: boolean,
    fallbackReason?: string,
  ): ResolvedModel => {
    const entry = getAiProvider(providerId);
    const isLocal = entry?.isLocal === true;
    return {
      taskKey,
      providerId,
      modelId,
      isLocal,
      baseUrl: isLocal ? setting.baseUrl ?? undefined : undefined,
      apiKey: isLocal ? setting.apiKey ?? undefined : undefined,
      fellBack,
      fallbackReason,
    };
  };

  // Build the candidate order: configured first, then registry default, then
  // every other provider (cloud preferred over local for the last-resort scan).
  const candidates: TaskRoute[] = [configured];
  if (
    configured.providerId !== task.defaultProvider ||
    configured.modelId !== task.defaultModel
  ) {
    candidates.push({ providerId: task.defaultProvider, modelId: task.defaultModel });
  }
  for (const p of AI_PROVIDERS) {
    if (p.isLocal) continue; // cloud first
    const firstModel = p.models[0];
    if (firstModel) candidates.push({ providerId: p.id, modelId: firstModel.id });
  }

  let firstUsable: { route: TaskRoute; setting: ResolvedProviderSetting } | null = null;

  for (const cand of candidates) {
    const setting = await getSetting(cand.providerId);
    if (!providerUsable(setting)) continue;
    if (!firstUsable) firstUsable = { route: cand, setting };

    // For local providers we may need to override the model to the configured one.
    const entry = getAiProvider(cand.providerId);
    const effectiveModel = entry?.isLocal ? setting.model ?? cand.modelId : cand.modelId;

    if (task.multimodal && !isVisionCapable(cand.providerId, effectiveModel, setting)) {
      continue; // need a vision model; keep scanning
    }

    const fellBack =
      cand.providerId !== configured.providerId || effectiveModel !== configured.modelId;
    const reason = fellBack
      ? `configured route ${configured.providerId}/${configured.modelId} unavailable or not vision-capable`
      : undefined;
    return finalize(cand.providerId, effectiveModel, setting, fellBack, reason);
  }

  // Multimodal task but no usable vision-capable provider found. Prefer a
  // vision-capable built-in on any usable provider before giving up.
  if (task.multimodal) {
    for (const p of AI_PROVIDERS) {
      const setting = await getSetting(p.id);
      if (!providerUsable(setting)) continue;
      const visionModel = p.isLocal
        ? setting.supportsVision
          ? setting.model
          : null
        : p.models.find((m) => m.multimodal)?.id ?? null;
      if (visionModel) {
        return finalize(p.id, visionModel, setting, true, "forced vision-capable fallback");
      }
    }
  }

  // Last resort: return the first usable provider even if not ideal, else the
  // configured route unchanged (the AI service will surface the failure).
  if (firstUsable) {
    const entry = getAiProvider(firstUsable.route.providerId);
    const model = entry?.isLocal
      ? firstUsable.setting.model ?? firstUsable.route.modelId
      : firstUsable.route.modelId;
    return finalize(firstUsable.route.providerId, model, firstUsable.setting, true, "no preferred provider usable");
  }

  const setting = await getSetting(configured.providerId);
  return finalize(configured.providerId, configured.modelId, setting, false, "no usable provider; returning configured route");
}

/* ───────────────────────── admin / settings views ───────────────────────── */

export interface AiSettingsView {
  providers: Array<{
    id: AiProviderId;
    label: string;
    description: string;
    isLocal: boolean;
    credentialAvailable: boolean;
    /** Effective org-level setting. */
    isEnabled: boolean;
    baseUrl: string | null;
    model: string | null;
    /** Never returns the stored key; only whether one is set. */
    hasApiKey: boolean;
    supportsVision: boolean;
    models: ReadonlyArray<{ id: string; label: string; multimodal: boolean }>;
  }>;
  tasks: Array<{
    key: string;
    label: string;
    description: string;
    category: string;
    multimodal: boolean;
    defaultProvider: AiProviderId;
    defaultModel: string;
    /** Configured org-level route, if any. */
    providerId: AiProviderId | null;
    modelId: string | null;
  }>;
}

/** Org-level settings snapshot for the Settings → AI Models admin panel. */
export async function loadAiSettingsForOrg(orgId: number): Promise<AiSettingsView> {
  const providerRows = await db
    .select()
    .from(aiProviderSettingsTable)
    .where(and(eq(aiProviderSettingsTable.orgId, orgId), isNull(aiProviderSettingsTable.branchId)));
  const routeRows = await db
    .select()
    .from(aiTaskRoutesTable)
    .where(and(eq(aiTaskRoutesTable.orgId, orgId), isNull(aiTaskRoutesTable.branchId)));

  const providerByid = new Map(providerRows.map((r) => [r.providerId, r]));
  const routeByKey = new Map(routeRows.map((r) => [r.taskKey, r]));

  const providers = AI_PROVIDERS.map((p) => {
    const row = providerByid.get(p.id);
    const credentialAvailable = cloudCredentialAvailable(p.id);
    const defaultEnabled = p.isLocal ? false : credentialAvailable;
    return {
      id: p.id,
      label: p.label,
      description: p.description,
      isLocal: p.isLocal === true,
      credentialAvailable,
      isEnabled: row?.isEnabled ?? defaultEnabled,
      baseUrl: row?.baseUrl ?? null,
      model: row?.model ?? null,
      hasApiKey: Boolean(row?.apiKey),
      supportsVision: row?.supportsVision ?? false,
      models: p.models,
    };
  });

  const tasks = AI_TASKS.map((t) => {
    const row = routeByKey.get(t.key);
    return {
      key: t.key,
      label: t.label,
      description: t.description,
      category: t.category,
      multimodal: t.multimodal,
      defaultProvider: t.defaultProvider,
      defaultModel: t.defaultModel,
      providerId: (row?.providerId as AiProviderId) ?? null,
      modelId: row?.modelId ?? null,
    };
  });

  return { providers, tasks };
}

/* ───────────────────────── mutations ───────────────────────── */

export function validateTaskKey(key: unknown): key is string {
  return typeof key === "string" && isKnownAiTask(key);
}

export function validateProviderId(id: unknown): id is AiProviderId {
  return typeof id === "string" && isKnownAiProvider(id);
}

/** Upsert an org-level task route. */
export async function upsertTaskRoute(args: {
  orgId: number;
  taskKey: string;
  providerId: AiProviderId;
  modelId: string;
  updatedBy?: number;
}): Promise<void> {
  await db.execute(sql`
    INSERT INTO ai_task_routes (org_id, branch_id, task_key, provider_id, model_id, updated_by, updated_at)
    VALUES (${args.orgId}, NULL, ${args.taskKey}, ${args.providerId}, ${args.modelId}, ${args.updatedBy ?? null}, NOW())
    ON CONFLICT (org_id, task_key) WHERE branch_id IS NULL
    DO UPDATE SET provider_id = EXCLUDED.provider_id, model_id = EXCLUDED.model_id,
      updated_by = EXCLUDED.updated_by, updated_at = NOW()
  `);
}

/** Upsert an org-level provider setting. Pass `apiKey: undefined` to leave it unchanged. */
export async function upsertProviderSetting(args: {
  orgId: number;
  providerId: AiProviderId;
  isEnabled: boolean;
  baseUrl?: string | null;
  model?: string | null;
  apiKey?: string | null;
  supportsVision?: boolean;
  updatedBy?: number;
}): Promise<void> {
  // Insert path includes api_key; update path only overwrites api_key when a
  // value (including explicit null to clear) was supplied.
  const updateApiKey = args.apiKey !== undefined;
  await db.execute(sql`
    INSERT INTO ai_provider_settings
      (org_id, branch_id, provider_id, is_enabled, base_url, model, api_key, supports_vision, updated_by, updated_at)
    VALUES
      (${args.orgId}, NULL, ${args.providerId}, ${args.isEnabled},
       ${args.baseUrl ?? null}, ${args.model ?? null}, ${args.apiKey ?? null},
       ${args.supportsVision ?? false}, ${args.updatedBy ?? null}, NOW())
    ON CONFLICT (org_id, provider_id) WHERE branch_id IS NULL
    DO UPDATE SET
      is_enabled = EXCLUDED.is_enabled,
      base_url = EXCLUDED.base_url,
      model = EXCLUDED.model,
      ${updateApiKey ? sql`api_key = EXCLUDED.api_key,` : sql``}
      supports_vision = EXCLUDED.supports_vision,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()
  `);
}
