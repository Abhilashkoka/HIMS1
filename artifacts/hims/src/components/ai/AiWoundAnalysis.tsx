import React from "react";

interface WoundAnalysisResult {
  wound_type?: string;
  wound_stage?: string;
  wound_size?: { length?: number; width?: number; depth?: number; unit?: string };
  tissue_type?: string;
  infection_indicators?: string[];
  healing_progress?: string;
  healing_score?: number;
  recommendations?: string[];
  trajectory?: {
    trend?: "improving" | "stable" | "worsening";
    estimated_healing_days?: number;
    previous_scores?: number[];
  };
}

interface AiWoundAnalysisProps {
  analysis: WoundAnalysisResult | null;
  status: "success" | "error" | "timeout" | "unavailable" | "loading";
  interactionLogId?: number | null;
  onAccept?: (logId?: number | null) => void;
  onReject?: (logId?: number | null) => void;
  className?: string;
}

const TREND_STYLES: Record<string, { icon: string; color: string; label: string }> = {
  improving: { icon: "↗", color: "text-green-600", label: "Improving" },
  stable: { icon: "→", color: "text-yellow-600", label: "Stable" },
  worsening: { icon: "↘", color: "text-red-600", label: "Worsening" },
};

export function AiWoundAnalysis({
  analysis,
  status,
  interactionLogId,
  onAccept,
  onReject,
  className = "",
}: AiWoundAnalysisProps) {
  if (status === "loading") {
    return (
      <div className={`border border-blue-200 rounded-lg p-4 bg-blue-50 ${className}`}>
        <div className="flex items-center gap-2 text-blue-700">
          <span className="animate-spin">⟳</span>
          <span>Analyzing wound image...</span>
        </div>
      </div>
    );
  }

  if (status !== "success" || !analysis) return null;

  const trend = analysis.trajectory?.trend;
  const trendStyle = trend ? TREND_STYLES[trend] : null;

  return (
    <div className={`border border-purple-200 rounded-lg bg-purple-50 overflow-hidden ${className}`}>
      <div className="flex items-center justify-between px-4 py-2 bg-purple-100">
        <div className="flex items-center gap-2">
          <span className="text-purple-600 font-bold text-sm">AI</span>
          <span className="font-medium text-purple-800 text-sm">Wound Analysis</span>
          <span className="text-xs text-purple-500 bg-purple-200 px-1.5 py-0.5 rounded-full">DRAFT</span>
        </div>
      </div>

      <div className="p-4 space-y-3">
        <div className="grid grid-cols-2 gap-3 text-sm">
          {analysis.wound_type && (
            <div>
              <span className="text-gray-500 text-xs">Type</span>
              <p className="font-medium">{analysis.wound_type}</p>
            </div>
          )}
          {analysis.wound_stage && (
            <div>
              <span className="text-gray-500 text-xs">Stage</span>
              <p className="font-medium">{analysis.wound_stage}</p>
            </div>
          )}
          {analysis.tissue_type && (
            <div>
              <span className="text-gray-500 text-xs">Tissue</span>
              <p className="font-medium">{analysis.tissue_type}</p>
            </div>
          )}
          {analysis.healing_progress && (
            <div>
              <span className="text-gray-500 text-xs">Progress</span>
              <p className="font-medium">{analysis.healing_progress}</p>
            </div>
          )}
          {analysis.wound_size && (
            <div className="col-span-2">
              <span className="text-gray-500 text-xs">Size</span>
              <p className="font-medium">
                {analysis.wound_size.length ?? "?"} x {analysis.wound_size.width ?? "?"} x {analysis.wound_size.depth ?? "?"} {analysis.wound_size.unit || "cm"}
              </p>
            </div>
          )}
        </div>

        {analysis.healing_score != null && (
          <div>
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="text-gray-500">Healing Score</span>
              <span className="font-medium">{analysis.healing_score}/10</span>
            </div>
            <div className="w-full bg-gray-200 rounded-full h-2">
              <div
                className={`h-2 rounded-full ${
                  analysis.healing_score >= 7 ? "bg-green-500" :
                  analysis.healing_score >= 4 ? "bg-yellow-500" : "bg-red-500"
                }`}
                style={{ width: `${(analysis.healing_score / 10) * 100}%` }}
              />
            </div>
          </div>
        )}

        {trendStyle && analysis.trajectory && (
          <div className="flex items-center gap-2 p-2 bg-white rounded border border-purple-100">
            <span className={`text-lg ${trendStyle.color}`}>{trendStyle.icon}</span>
            <div>
              <span className={`font-medium text-sm ${trendStyle.color}`}>{trendStyle.label}</span>
              {analysis.trajectory.estimated_healing_days && (
                <span className="text-xs text-gray-500 ml-2">
                  ~{analysis.trajectory.estimated_healing_days} days estimated
                </span>
              )}
            </div>
          </div>
        )}

        {analysis.infection_indicators && analysis.infection_indicators.length > 0 && (
          <div className="p-2 bg-red-50 rounded border border-red-200">
            <p className="text-xs font-medium text-red-700 mb-1">Infection Indicators</p>
            <ul className="text-xs text-red-600 space-y-0.5">
              {analysis.infection_indicators.map((ind, i) => (
                <li key={i}>• {ind}</li>
              ))}
            </ul>
          </div>
        )}

        {analysis.recommendations && analysis.recommendations.length > 0 && (
          <div>
            <p className="text-xs font-medium text-gray-600 mb-1">Recommendations</p>
            <ul className="text-xs text-gray-700 space-y-0.5">
              {analysis.recommendations.map((rec, i) => (
                <li key={i}>• {rec}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex items-center justify-between pt-2 border-t border-purple-100">
          <p className="text-xs text-purple-400 italic">
            AI analysis — confirm findings clinically
          </p>
          {(onAccept || onReject) && (
            <div className="flex gap-2">
              {onAccept && (
                <button
                  onClick={() => onAccept(interactionLogId)}
                  className="text-xs bg-green-100 text-green-700 px-3 py-1 rounded hover:bg-green-200"
                >
                  Accept
                </button>
              )}
              {onReject && (
                <button
                  onClick={() => onReject(interactionLogId)}
                  className="text-xs bg-red-100 text-red-600 px-3 py-1 rounded hover:bg-red-200"
                >
                  Dismiss
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default AiWoundAnalysis;
