import type {
  SymptomPhoto,
  SymptomPhotoAiResult,
} from "@/lib/symptom-photos-api";

/**
 * Renders the AI vision analysis for one symptom photo. Mirrors the
 * `/ai/multimodal` result shape (findings / overall_impression /
 * recommended_next_steps / urgent_review_needed / disclaimer) and degrades
 * gracefully to free text or status messaging. Always shows the
 * human-confirmation disclaimer — AI output is advisory only.
 */

const CONFIDENCE_COLOR: Record<string, string> = {
  high: "bg-red-50 text-red-700 border-red-200",
  moderate: "bg-amber-50 text-amber-700 border-amber-200",
  low: "bg-gray-50 text-gray-600 border-gray-200",
};

function StatusPill({ status }: { status: SymptomPhoto["aiStatus"] }) {
  const map: Record<SymptomPhoto["aiStatus"], { label: string; cls: string }> = {
    pending: { label: "AI queued", cls: "bg-gray-100 text-gray-600" },
    analyzing: { label: "AI analysing…", cls: "bg-purple-100 text-purple-700" },
    done: { label: "AI analysed", cls: "bg-green-100 text-green-700" },
    error: { label: "AI error", cls: "bg-red-100 text-red-700" },
    unavailable: { label: "AI unavailable", cls: "bg-amber-100 text-amber-700" },
  };
  const { label, cls } = map[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}>
      {status === "analyzing" && (
        <svg className="h-3 w-3 animate-spin" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
      )}
      {label}
    </span>
  );
}

export function SymptomPhotoAiCard({ photo }: { photo: SymptomPhoto }) {
  const { aiStatus, aiFindings, aiModel, aiError } = photo;
  const result: SymptomPhotoAiResult | null = aiFindings;

  return (
    <div className="rounded-md border border-purple-100 bg-purple-50/40 p-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-purple-700">
          AI Vision Analysis
        </span>
        <div className="flex items-center gap-1.5">
          {aiModel && (
            <span className="rounded bg-white px-1.5 py-0.5 text-[10px] text-gray-500" title="Model used">
              {aiModel}
            </span>
          )}
          <StatusPill status={aiStatus} />
        </div>
      </div>

      {aiStatus === "error" && (
        <div className="text-xs text-red-700">{aiError || "Analysis failed."}</div>
      )}
      {aiStatus === "unavailable" && (
        <div className="text-xs text-amber-700">
          {aiError || "AI service is currently unavailable. Try Re-analyse later."}
        </div>
      )}
      {(aiStatus === "pending" || aiStatus === "analyzing") && (
        <div className="text-xs text-gray-500">Awaiting AI findings…</div>
      )}

      {aiStatus === "done" && result && (
        <div className="space-y-2 text-xs text-gray-700">
          {result.urgent_review_needed && (
            <div className="rounded border border-red-200 bg-red-50 px-2 py-1 font-medium text-red-700">
              ⚠ Urgent clinician review suggested
            </div>
          )}
          {result.overall_impression && (
            <p className="text-gray-800">{result.overall_impression}</p>
          )}
          {Array.isArray(result.findings) && result.findings.length > 0 && (
            <ul className="space-y-1.5">
              {result.findings.map((f, i) => (
                <li key={i} className="rounded bg-white/70 p-1.5">
                  {f.observation && <div className="text-gray-700">{f.observation}</div>}
                  {Array.isArray(f.possible_conditions) && f.possible_conditions.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {f.possible_conditions.map((c, j) => (
                        <span
                          key={j}
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${CONFIDENCE_COLOR[c.confidence ?? "low"] ?? CONFIDENCE_COLOR.low}`}
                          title={c.reasoning}
                        >
                          {c.condition}
                          {c.confidence ? ` · ${c.confidence}` : ""}
                        </span>
                      ))}
                    </div>
                  )}
                  {Array.isArray(f.red_flags) && f.red_flags.length > 0 && (
                    <div className="mt-1 text-[11px] text-red-600">
                      Red flags: {f.red_flags.join(", ")}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {Array.isArray(result.recommended_next_steps) &&
            result.recommended_next_steps.length > 0 && (
              <div>
                <div className="font-medium text-gray-600">Suggested next steps</div>
                <ul className="ml-4 list-disc">
                  {result.recommended_next_steps.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>
            )}
          {!result.overall_impression &&
            !result.findings?.length &&
            result.text && <p className="text-gray-700">{result.text}</p>}
          <p className="border-t border-purple-100 pt-1.5 text-[10px] italic text-gray-500">
            {result.disclaimer ||
              "AI image analysis — a clinician must examine the patient and confirm."}
          </p>
        </div>
      )}
    </div>
  );
}
