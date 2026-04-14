import React, { useState } from "react";

interface Recommendation {
  id?: string | number;
  title: string;
  description?: string;
  confidence?: number;
  category?: string;
  action?: string;
}

interface AiRecommendationPanelProps {
  title?: string;
  recommendations: Recommendation[];
  status: "success" | "error" | "timeout" | "unavailable" | "loading";
  interactionLogId?: number | null;
  disclaimer?: string;
  onAccept?: (recommendation: Recommendation, logId?: number | null) => void;
  onReject?: (recommendation: Recommendation, logId?: number | null) => void;
  onAcceptAll?: (logId?: number | null) => void;
  collapsible?: boolean;
  className?: string;
}

export function AiRecommendationPanel({
  title = "AI Recommendations",
  recommendations,
  status,
  interactionLogId,
  disclaimer,
  onAccept,
  onReject,
  onAcceptAll,
  collapsible = true,
  className = "",
}: AiRecommendationPanelProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [acceptedIds, setAcceptedIds] = useState<Set<string | number>>(new Set());
  const [rejectedIds, setRejectedIds] = useState<Set<string | number>>(new Set());

  if (status === "unavailable" || status === "timeout") {
    return null;
  }

  if (status === "loading") {
    return (
      <div className={`border border-blue-200 rounded-lg p-4 bg-blue-50 ${className}`}>
        <div className="flex items-center gap-2 text-blue-700">
          <span className="animate-spin">⟳</span>
          <span className="font-medium">AI is analyzing...</span>
        </div>
      </div>
    );
  }

  if (status === "error" || recommendations.length === 0) {
    return null;
  }

  const handleAccept = (rec: Recommendation, idx: number) => {
    const key = rec.id ?? idx;
    setAcceptedIds(prev => new Set(prev).add(key));
    onAccept?.(rec, interactionLogId);
  };

  const handleReject = (rec: Recommendation, idx: number) => {
    const key = rec.id ?? idx;
    setRejectedIds(prev => new Set(prev).add(key));
    onReject?.(rec, interactionLogId);
  };

  return (
    <div className={`border border-indigo-200 rounded-lg bg-indigo-50 overflow-hidden ${className}`}>
      <div
        className={`flex items-center justify-between px-4 py-2 bg-indigo-100 ${collapsible ? "cursor-pointer" : ""}`}
        onClick={() => collapsible && setCollapsed(!collapsed)}
      >
        <div className="flex items-center gap-2">
          <span className="text-indigo-600 font-bold text-sm">AI</span>
          <span className="font-medium text-indigo-800 text-sm">{title}</span>
          <span className="text-xs text-indigo-500 bg-indigo-200 px-1.5 py-0.5 rounded-full">
            DRAFT
          </span>
        </div>
        <div className="flex items-center gap-2">
          {onAcceptAll && !collapsed && (
            <button
              onClick={(e) => { e.stopPropagation(); onAcceptAll(interactionLogId); }}
              className="text-xs bg-indigo-600 text-white px-2 py-1 rounded hover:bg-indigo-700"
            >
              Accept All
            </button>
          )}
          {collapsible && (
            <span className="text-indigo-400 text-sm">{collapsed ? "▸" : "▾"}</span>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="p-3 space-y-2">
          {recommendations.map((rec, idx) => {
            const key = rec.id ?? idx;
            const isAccepted = acceptedIds.has(key);
            const isRejected = rejectedIds.has(key);

            return (
              <div
                key={key}
                className={`flex items-start justify-between p-2 rounded border ${
                  isAccepted ? "border-green-300 bg-green-50" :
                  isRejected ? "border-red-200 bg-red-50 opacity-60" :
                  "border-indigo-100 bg-white"
                }`}
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-sm text-gray-800">{rec.title}</span>
                    {rec.confidence != null && (
                      <span className="text-xs text-gray-400">
                        {(rec.confidence * 100).toFixed(0)}% confidence
                      </span>
                    )}
                    {rec.category && (
                      <span className="text-xs bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded">
                        {rec.category}
                      </span>
                    )}
                  </div>
                  {rec.description && (
                    <p className="text-xs text-gray-600 mt-0.5">{rec.description}</p>
                  )}
                </div>
                {!isAccepted && !isRejected && (onAccept || onReject) && (
                  <div className="flex gap-1 ml-2 flex-shrink-0">
                    {onAccept && (
                      <button
                        onClick={() => handleAccept(rec, idx)}
                        className="text-xs bg-green-100 text-green-700 px-2 py-1 rounded hover:bg-green-200"
                      >
                        Accept
                      </button>
                    )}
                    {onReject && (
                      <button
                        onClick={() => handleReject(rec, idx)}
                        className="text-xs bg-red-100 text-red-600 px-2 py-1 rounded hover:bg-red-200"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                )}
                {isAccepted && <span className="text-green-600 text-sm ml-2">✓ Accepted</span>}
                {isRejected && <span className="text-red-400 text-sm ml-2">✗ Dismissed</span>}
              </div>
            );
          })}
          {disclaimer && (
            <p className="text-xs text-indigo-400 italic pt-1 border-t border-indigo-100">
              {disclaimer}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default AiRecommendationPanel;
