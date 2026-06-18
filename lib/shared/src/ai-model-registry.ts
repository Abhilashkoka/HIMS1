/**
 * Shared registry for the multi-LLM routing layer — the SINGLE SOURCE OF TRUTH
 * for which AI providers, models, and tasks exist across the platform.
 *
 * From these declarations the platform derives:
 *   - The Settings → AI Models panel (provider cards + per-task routing table).
 *   - The backend resolver (`resolveModelForTask`) that maps an AI task to a
 *     concrete provider + model given an (org, branch) context.
 *   - The vision-capability filtering that prevents an image/vision task from
 *     being routed to a text-only model.
 *
 * Provider credentials are NEVER stored here or in application tables. Cloud
 * providers (OpenAI, Gemini, Anthropic, OpenRouter) are reached through Replit
 * AI Integrations whose credentials live in environment variables. The single
 * `local` provider is the operator's future self-hosted, OpenAI-compatible
 * endpoint; its base URL / model / key are supplied at runtime via the
 * `ai_provider_settings` table, not baked in here.
 */

export type AiProviderId =
  | "openai"
  | "gemini"
  | "anthropic"
  | "openrouter"
  | "local";

export interface AiModelOption {
  /** Model id passed verbatim to the provider SDK (e.g. "gpt-4o"). */
  id: string;
  /** Human-readable label shown in the Settings dropdown. */
  label: string;
  /** True if the model can accept image input (vision-capable). */
  multimodal: boolean;
}

export interface AiProviderEntry {
  id: AiProviderId;
  label: string;
  description: string;
  /**
   * Environment variable whose presence indicates this provider's credentials
   * are provisioned (cloud providers only). The resolver / status endpoint use
   * this to show a provider as "connected". The `local` provider has no env var
   * — its availability is driven by an `ai_provider_settings` row instead.
   */
  credentialEnvVar?: string;
  /** True for the operator-supplied custom/local OpenAI-compatible provider. */
  isLocal?: boolean;
  /**
   * Built-in selectable models. For `local` this is empty — the operator's
   * configured model name (from `ai_provider_settings`) is the only option.
   */
  models: ReadonlyArray<AiModelOption>;
}

/**
 * Registry of providers. Order is the display order in Settings.
 *
 * Model lists intentionally track the models exposed through Replit AI
 * Integrations at the time of writing. Adding a model is a one-line change
 * here; it immediately becomes selectable in the per-task routing table.
 */
export const AI_PROVIDERS: ReadonlyArray<AiProviderEntry> = [
  {
    id: "openai",
    label: "OpenAI",
    description: "GPT-4o family via Replit AI Integrations. Multimodal.",
    credentialEnvVar: "AI_INTEGRATIONS_OPENAI_BASE_URL",
    models: [
      { id: "gpt-4o", label: "GPT-4o", multimodal: true },
      { id: "gpt-4o-mini", label: "GPT-4o mini", multimodal: true },
    ],
  },
  {
    id: "gemini",
    label: "Google Gemini",
    description: "Gemini 2.5 family via Replit AI Integrations. Multimodal.",
    credentialEnvVar: "AI_INTEGRATIONS_GEMINI_BASE_URL",
    models: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", multimodal: true },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", multimodal: true },
    ],
  },
  {
    id: "anthropic",
    label: "Anthropic Claude",
    description: "Claude 4 family via Replit AI Integrations. Multimodal.",
    credentialEnvVar: "AI_INTEGRATIONS_ANTHROPIC_BASE_URL",
    models: [
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", multimodal: true },
      { id: "claude-opus-4-8", label: "Claude Opus 4.8", multimodal: true },
      { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", multimodal: true },
    ],
  },
  {
    id: "openrouter",
    label: "Grok / OpenRouter",
    description:
      "xAI Grok and other long-tail models via OpenRouter + Replit AI Integrations.",
    credentialEnvVar: "AI_INTEGRATIONS_OPENROUTER_BASE_URL",
    models: [
      { id: "x-ai/grok-4.20", label: "Grok 4.20", multimodal: true },
      { id: "x-ai/grok-4.3", label: "Grok 4.3", multimodal: true },
    ],
  },
  {
    id: "local",
    label: "Local LLM (custom)",
    description:
      "Your future self-hosted, OpenAI-compatible model. Configure its endpoint, model name, and key below, then enable it.",
    isLocal: true,
    models: [],
  },
];

export interface AiTaskEntry {
  /** Stable task key persisted in `ai_task_routes` and sent to the AI service. */
  key: string;
  /** Human-readable label shown in the routing table. */
  label: string;
  /** Short description shown beside the row. */
  description: string;
  /** Group used to bucket tasks in the UI. */
  category: "clinical" | "documentation" | "operations";
  /**
   * True if this task sends image input and therefore MUST resolve to a
   * vision-capable model. The routing table filters the dropdown accordingly
   * and the resolver refuses to route it to a text-only model.
   */
  multimodal: boolean;
  /** Provider used when no `ai_task_routes` row exists at any scope. */
  defaultProvider: AiProviderId;
  /** Model used when no `ai_task_routes` row exists at any scope. */
  defaultModel: string;
}

/**
 * Registry of routable AI tasks. Defaults all point at OpenAI gpt-4o, which is
 * already provisioned and multimodal, so every task has a safe out-of-the-box
 * model even before an admin configures anything.
 */
export const AI_TASKS: ReadonlyArray<AiTaskEntry> = [
  {
    key: "symptom_photo_diagnosis",
    label: "Symptom photo analysis",
    description:
      "Analyze pre-consultation symptom photos for diagnostic suggestions.",
    category: "clinical",
    multimodal: true,
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  },
  {
    key: "diagnosis_assist",
    label: "Diagnosis assist",
    description: "Differential diagnosis suggestions from clinical context.",
    category: "clinical",
    multimodal: false,
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  },
  {
    key: "drug_interaction",
    label: "Drug interaction check",
    description: "Flag potential drug-drug and drug-allergy interactions.",
    category: "clinical",
    multimodal: false,
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  },
  {
    key: "soap_generation",
    label: "SOAP note generation",
    description: "Draft structured SOAP notes from a consultation transcript.",
    category: "documentation",
    multimodal: false,
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  },
  {
    key: "discharge_summary",
    label: "Discharge summary",
    description: "Generate a discharge summary draft from the encounter.",
    category: "documentation",
    multimodal: false,
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  },
  {
    key: "clinical_summary",
    label: "Clinical summarization",
    description: "Summarize patient history, reports, or long notes.",
    category: "documentation",
    multimodal: false,
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  },
  {
    key: "general_query",
    label: "General clinical assistant",
    description: "Fallback for generic AI Hub queries with no dedicated task.",
    category: "clinical",
    multimodal: false,
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  },
  {
    key: "grievance_classification",
    label: "Grievance classification",
    description: "Classify and route patient grievances.",
    category: "operations",
    multimodal: false,
    defaultProvider: "openai",
    defaultModel: "gpt-4o",
  },
];

export const AI_TASK_CATEGORY_ORDER: ReadonlyArray<{
  id: AiTaskEntry["category"];
  label: string;
}> = [
  { id: "clinical", label: "Clinical" },
  { id: "documentation", label: "Documentation" },
  { id: "operations", label: "Operations" },
];

const PROVIDER_BY_ID = new Map(AI_PROVIDERS.map((p) => [p.id, p]));
const TASK_BY_KEY = new Map(AI_TASKS.map((t) => [t.key, t]));

export function getAiProvider(id: string): AiProviderEntry | null {
  return PROVIDER_BY_ID.get(id as AiProviderId) ?? null;
}

export function isKnownAiProvider(id: string): id is AiProviderId {
  return PROVIDER_BY_ID.has(id as AiProviderId);
}

export function getAiTask(key: string): AiTaskEntry | null {
  return TASK_BY_KEY.get(key) ?? null;
}

export function isKnownAiTask(key: string): boolean {
  return TASK_BY_KEY.has(key);
}

/**
 * True if `modelId` is a known vision-capable built-in model for `providerId`.
 * The `local` provider is treated as vision-capable iff the caller flags it
 * (its capability is operator-asserted, since we can't introspect a custom
 * endpoint) — see `resolveModelForTask`.
 */
export function isBuiltinVisionModel(providerId: string, modelId: string): boolean {
  const provider = getAiProvider(providerId);
  if (!provider) return false;
  const model = provider.models.find((m) => m.id === modelId);
  return model?.multimodal === true;
}

/** All built-in (provider, model) pairs that are vision-capable. */
export function listVisionModels(): Array<{ providerId: AiProviderId; model: AiModelOption }> {
  const out: Array<{ providerId: AiProviderId; model: AiModelOption }> = [];
  for (const p of AI_PROVIDERS) {
    for (const m of p.models) {
      if (m.multimodal) out.push({ providerId: p.id, model: m });
    }
  }
  return out;
}
