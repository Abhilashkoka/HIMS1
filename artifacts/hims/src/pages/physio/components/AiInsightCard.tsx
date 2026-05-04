import { Sparkles } from "lucide-react";

export interface AiInsightCardProps {
  title?: string;
  content: React.ReactNode;
  modelUsed?: string;
  source?: string;
  latencyMs?: number;
  className?: string;
}

export function AiInsightCard({
  title = "AI Insight",
  content,
  modelUsed,
  source,
  latencyMs,
  className = "",
}: AiInsightCardProps) {
  return (
    <div
      className={`rounded-md border border-indigo-200 bg-indigo-50/50 dark:border-indigo-800 dark:bg-indigo-950/30 ${className}`}
      data-testid="ai-insight-card"
    >
      <div className="flex items-center gap-2 border-b border-indigo-200 dark:border-indigo-800 px-4 py-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 dark:bg-indigo-900 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:text-indigo-300">
          <Sparkles className="h-3 w-3" />
          AI
        </span>
        <span className="text-sm font-medium text-indigo-900 dark:text-indigo-100">{title}</span>
        {modelUsed && (
          <span className="ml-auto text-[10px] text-indigo-500 dark:text-indigo-400 font-mono">
            {modelUsed}
            {source ? ` · ${source}` : ""}
            {latencyMs != null ? ` · ${latencyMs}ms` : ""}
          </span>
        )}
      </div>
      <div className="px-4 py-3 text-sm text-indigo-900 dark:text-indigo-100" data-testid="ai-insight-content">
        {content}
      </div>
      <div className="border-t border-indigo-200 dark:border-indigo-800 px-4 py-1.5">
        <p className="text-[10px] text-indigo-400 dark:text-indigo-500 italic">
          AI-generated — verify clinical details before acting on this information.
        </p>
      </div>
    </div>
  );
}
