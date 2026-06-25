import { db } from "@workspace/db";
import { orgSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

// Single-tenant fallback for legacy tokens that pre-date the orgId
// claim. All public functions in this module accept `orgId` as their
// first argument so the route layer can thread `req.user.orgId` from
// the JWT and we are multi-tenant-ready.
const ORG_ID_FALLBACK = 1;

/**
 * Typed accessor for the VC AI sub-feature toggles persisted on the
 * `org_settings` row. Other modules should NEVER read/write these
 * columns directly — call these helpers so the column list and the
 * "missing row → defaults" behaviour stay in one place.
 */
export const VC_AI_TOGGLE_KEYS = [
  "vcAiEnabled",
  "vcAiSmartTriage",
  "vcAiSymptomQa",
  "vcAiFaceMatch",
  "vcAiIdCardOcr",
  "vcAiEligibilityExtract",
  "vcAiLiveCaptionsDeepgram",
  "vcAiTranslation",
  "vcAiSessionTranscription",
  "vcAiClinicalSummary",
  "vcAiDiagnosisSuggest",
  "vcAiPrescriptionSuggest",
  "vcAiDrugInteraction",
  "vcAiRedFlagAlerts",
  "vcAiFollowupPlanner",
  "vcAiPatientSummaryEmail",
  "vcAiNoShowPredictor",
] as const;

export type VcAiToggleKey = (typeof VC_AI_TOGGLE_KEYS)[number];

/**
 * Identity map of toggle keys to their `orgSettingsTable` column
 * properties. The `satisfies` clause forces a future column rename in
 * `lib/db/src/schema/auth.ts` to fail compilation here rather than
 * silently no-op the SELECT/UPDATE — the same column-rename hole that
 * Task #1182 closed for the physio helper. No hand-typed `vc_ai_*`
 * strings live in this module outside the schema declaration.
 */
const VC_AI_TOGGLE_TO_COLUMN_KEY = {
  vcAiEnabled: "vcAiEnabled",
  vcAiSmartTriage: "vcAiSmartTriage",
  vcAiSymptomQa: "vcAiSymptomQa",
  vcAiFaceMatch: "vcAiFaceMatch",
  vcAiIdCardOcr: "vcAiIdCardOcr",
  vcAiEligibilityExtract: "vcAiEligibilityExtract",
  vcAiLiveCaptionsDeepgram: "vcAiLiveCaptionsDeepgram",
  vcAiTranslation: "vcAiTranslation",
  vcAiSessionTranscription: "vcAiSessionTranscription",
  vcAiClinicalSummary: "vcAiClinicalSummary",
  vcAiDiagnosisSuggest: "vcAiDiagnosisSuggest",
  vcAiPrescriptionSuggest: "vcAiPrescriptionSuggest",
  vcAiDrugInteraction: "vcAiDrugInteraction",
  vcAiRedFlagAlerts: "vcAiRedFlagAlerts",
  vcAiFollowupPlanner: "vcAiFollowupPlanner",
  vcAiPatientSummaryEmail: "vcAiPatientSummaryEmail",
  vcAiNoShowPredictor: "vcAiNoShowPredictor",
} as const satisfies Record<VcAiToggleKey, keyof typeof orgSettingsTable.$inferInsert>;

export interface VcAiToggleState {
  vcAiEnabled: boolean;
  vcAiSmartTriage: boolean;
  vcAiSymptomQa: boolean;
  vcAiFaceMatch: boolean;
  vcAiIdCardOcr: boolean;
  vcAiEligibilityExtract: boolean;
  vcAiLiveCaptionsDeepgram: boolean;
  vcAiTranslation: boolean;
  vcAiSessionTranscription: boolean;
  vcAiClinicalSummary: boolean;
  vcAiDiagnosisSuggest: boolean;
  vcAiPrescriptionSuggest: boolean;
  vcAiDrugInteraction: boolean;
  vcAiRedFlagAlerts: boolean;
  vcAiFollowupPlanner: boolean;
  vcAiPatientSummaryEmail: boolean;
  vcAiNoShowPredictor: boolean;
  vcAiDeepgramApiKeySet: boolean;
}

function resolveOrgId(orgId: number | null | undefined): number {
  return typeof orgId === "number" && orgId > 0 ? orgId : ORG_ID_FALLBACK;
}

/**
 * Fetch VC toggles + a "deepgram key set?" flag (we never return the
 * key itself from the API; we only say whether it's configured).
 * Returns sensible defaults when no `org_settings` row exists yet.
 *
 * `orgId` should come from `req.user.orgId` so per-org isolation holds.
 *
 * Per-tenant lookup keys on `org_settings.org_id` (the multi-tenant
 * key established by migration `0005_org_settings_org_id.sql`).
 * `org_settings.id` is now a pure surrogate PK and MUST NOT be used as
 * a tenant discriminator — see Task #1148.
 */
export async function getVcAiToggles(orgId: number | null | undefined): Promise<VcAiToggleState> {
  const id = resolveOrgId(orgId);
  // Typed SELECT against orgSettingsTable: the column references are
  // checked at compile time, so renaming any vc_ai_* column in the
  // schema would surface as a TS error here rather than a silent
  // wrong/empty read at runtime.
  const [row] = await db
    .select({
      vcAiEnabled: orgSettingsTable.vcAiEnabled,
      vcAiSmartTriage: orgSettingsTable.vcAiSmartTriage,
      vcAiSymptomQa: orgSettingsTable.vcAiSymptomQa,
      vcAiFaceMatch: orgSettingsTable.vcAiFaceMatch,
      vcAiIdCardOcr: orgSettingsTable.vcAiIdCardOcr,
      vcAiEligibilityExtract: orgSettingsTable.vcAiEligibilityExtract,
      vcAiLiveCaptionsDeepgram: orgSettingsTable.vcAiLiveCaptionsDeepgram,
      vcAiTranslation: orgSettingsTable.vcAiTranslation,
      vcAiSessionTranscription: orgSettingsTable.vcAiSessionTranscription,
      vcAiClinicalSummary: orgSettingsTable.vcAiClinicalSummary,
      vcAiDiagnosisSuggest: orgSettingsTable.vcAiDiagnosisSuggest,
      vcAiPrescriptionSuggest: orgSettingsTable.vcAiPrescriptionSuggest,
      vcAiDrugInteraction: orgSettingsTable.vcAiDrugInteraction,
      vcAiRedFlagAlerts: orgSettingsTable.vcAiRedFlagAlerts,
      vcAiFollowupPlanner: orgSettingsTable.vcAiFollowupPlanner,
      vcAiPatientSummaryEmail: orgSettingsTable.vcAiPatientSummaryEmail,
      vcAiNoShowPredictor: orgSettingsTable.vcAiNoShowPredictor,
      vcAiDeepgramApiKey: orgSettingsTable.vcAiDeepgramApiKey,
    })
    .from(orgSettingsTable)
    .where(eq(orgSettingsTable.orgId, id))
    .limit(1);
  if (!row) {
    return {
      vcAiEnabled: true,
      vcAiSmartTriage: true,
      vcAiSymptomQa: true,
      vcAiFaceMatch: true,
      vcAiIdCardOcr: true,
      vcAiEligibilityExtract: true,
      vcAiLiveCaptionsDeepgram: false,
      vcAiTranslation: true,
      vcAiSessionTranscription: true,
      vcAiClinicalSummary: true,
      vcAiDiagnosisSuggest: true,
      vcAiPrescriptionSuggest: true,
      vcAiDrugInteraction: true,
      vcAiRedFlagAlerts: true,
      vcAiFollowupPlanner: true,
      vcAiPatientSummaryEmail: true,
      vcAiNoShowPredictor: true,
      vcAiDeepgramApiKeySet: false,
    };
  }
  return {
    vcAiEnabled: row.vcAiEnabled,
    vcAiSmartTriage: row.vcAiSmartTriage,
    vcAiSymptomQa: row.vcAiSymptomQa,
    vcAiFaceMatch: row.vcAiFaceMatch,
    vcAiIdCardOcr: row.vcAiIdCardOcr,
    vcAiEligibilityExtract: row.vcAiEligibilityExtract,
    vcAiLiveCaptionsDeepgram: row.vcAiLiveCaptionsDeepgram,
    vcAiTranslation: row.vcAiTranslation,
    vcAiSessionTranscription: row.vcAiSessionTranscription,
    vcAiClinicalSummary: row.vcAiClinicalSummary,
    vcAiDiagnosisSuggest: row.vcAiDiagnosisSuggest,
    vcAiPrescriptionSuggest: row.vcAiPrescriptionSuggest,
    vcAiDrugInteraction: row.vcAiDrugInteraction,
    vcAiRedFlagAlerts: row.vcAiRedFlagAlerts,
    vcAiFollowupPlanner: row.vcAiFollowupPlanner,
    vcAiPatientSummaryEmail: row.vcAiPatientSummaryEmail,
    vcAiNoShowPredictor: row.vcAiNoShowPredictor,
    vcAiDeepgramApiKeySet: !!row.vcAiDeepgramApiKey,
  };
}

/**
 * Update a subset of VC AI toggles + optionally set/clear the Deepgram
 * key. Pass `deepgramApiKey: ""` to clear it; omit to leave unchanged;
 * pass a non-empty string to set it.
 *
 * Creates the `org_settings` row if it didn't exist (matches how the
 * rest of the codebase upserts to id=<orgId> for the per-tenant org).
 */
export async function updateVcAiToggles(
  orgId: number | null | undefined,
  input: {
    toggles?: Partial<Record<VcAiToggleKey, boolean>>;
    deepgramApiKey?: string;
  },
): Promise<VcAiToggleState> {
  const id = resolveOrgId(orgId);
  // Each assignment below targets a typed `orgSettingsTable.<field>`
  // property via the VC_AI_TOGGLE_TO_COLUMN_KEY map (and the literal
  // `vcAiDeepgramApiKey` key), so the typechecker rejects any future
  // column rename that wasn't propagated through the schema rather than
  // silently no-op'ing the UPDATE.
  type OrgSettingsUpdate = Parameters<
    ReturnType<typeof db.update<typeof orgSettingsTable>>["set"]
  >[0];
  const updates: OrgSettingsUpdate = {};
  for (const key of VC_AI_TOGGLE_KEYS) {
    const v = input.toggles?.[key];
    if (typeof v === "boolean") updates[VC_AI_TOGGLE_TO_COLUMN_KEY[key]] = v;
  }
  if (input.deepgramApiKey !== undefined) {
    updates.vcAiDeepgramApiKey = input.deepgramApiKey === "" ? null : input.deepgramApiKey;
  }
  if (Object.keys(updates).length === 0) {
    return getVcAiToggles(id);
  }
  // Upsert into the per-org row, keyed on `org_id` (the multi-tenant
  // discriminator). `org_settings.id` is a surrogate PK only and is
  // intentionally not referenced here — Task #1148.
  const [exists] = await db
    .select({ id: orgSettingsTable.id })
    .from(orgSettingsTable)
    .where(eq(orgSettingsTable.orgId, id))
    .limit(1);
  if (exists) {
    await db.update(orgSettingsTable)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(orgSettingsTable.orgId, id));
  } else {
    // First-run insert into the per-org org_settings row. Drizzle's
    // typed insert is too strict for a partial that touches only VC
    // columns (it expects every NOT-NULL column), so we go through the
    // typed `values()` cast against the column shape — this is the
    // upsert pattern used elsewhere in the codebase. Only `org_id` is
    // populated; `id` auto-fills from the serial sequence and must
    // not be used as a tenant key (see migration
    // `0005_org_settings_org_id.sql`).
    const insertValues: typeof orgSettingsTable.$inferInsert = {
      orgId: id,
      ...updates,
    } as typeof orgSettingsTable.$inferInsert;
    await db.insert(orgSettingsTable).values(insertValues);
  }
  return getVcAiToggles(id);
}
