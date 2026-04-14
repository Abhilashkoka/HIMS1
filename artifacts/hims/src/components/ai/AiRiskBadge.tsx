import React from "react";

interface AiRiskBadgeProps {
  level: "low" | "medium" | "high" | "critical" | "unknown";
  score?: number | null;
  label?: string;
  showScore?: boolean;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const LEVEL_STYLES: Record<string, { bg: string; text: string; border: string; icon: string }> = {
  low: { bg: "bg-green-50", text: "text-green-700", border: "border-green-200", icon: "✓" },
  medium: { bg: "bg-yellow-50", text: "text-yellow-700", border: "border-yellow-200", icon: "⚠" },
  high: { bg: "bg-orange-50", text: "text-orange-700", border: "border-orange-200", icon: "⚠" },
  critical: { bg: "bg-red-50", text: "text-red-700", border: "border-red-200", icon: "⛔" },
  unknown: { bg: "bg-gray-50", text: "text-gray-500", border: "border-gray-200", icon: "?" },
};

const SIZE_CLASSES: Record<string, string> = {
  sm: "text-xs px-2 py-0.5",
  md: "text-sm px-2.5 py-1",
  lg: "text-base px-3 py-1.5",
};

export function AiRiskBadge({ level, score, label, showScore = true, size = "md", className = "" }: AiRiskBadgeProps) {
  const style = LEVEL_STYLES[level] || LEVEL_STYLES.unknown;
  const sizeClass = SIZE_CLASSES[size] || SIZE_CLASSES.md;
  const displayLabel = label || level.charAt(0).toUpperCase() + level.slice(1);

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border font-medium ${style.bg} ${style.text} ${style.border} ${sizeClass} ${className}`}
      title={score != null ? `Risk score: ${(score * 100).toFixed(1)}%` : `Risk level: ${level}`}
    >
      <span className="flex-shrink-0">{style.icon}</span>
      <span>{displayLabel}</span>
      {showScore && score != null && (
        <span className="opacity-75">({(score * 100).toFixed(0)}%)</span>
      )}
    </span>
  );
}

export default AiRiskBadge;
