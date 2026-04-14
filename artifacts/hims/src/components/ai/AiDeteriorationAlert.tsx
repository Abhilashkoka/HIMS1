import React, { useState, useEffect } from "react";

interface AiDeteriorationAlertProps {
  mewsScore: number;
  level: "low" | "medium" | "high" | "critical";
  alert: boolean;
  alertMessage?: string | null;
  patientName?: string;
  bedNumber?: string;
  wardName?: string;
  onAcknowledge?: () => void;
  onEscalate?: () => void;
  autoDismissSeconds?: number;
  className?: string;
}

const LEVEL_CONFIG: Record<string, { bg: string; border: string; text: string; icon: string; pulse: boolean }> = {
  low: { bg: "bg-green-50", border: "border-green-300", text: "text-green-800", icon: "✓", pulse: false },
  medium: { bg: "bg-yellow-50", border: "border-yellow-400", text: "text-yellow-800", icon: "⚠", pulse: false },
  high: { bg: "bg-orange-50", border: "border-orange-400", text: "text-orange-800", icon: "⚠", pulse: true },
  critical: { bg: "bg-red-50", border: "border-red-500", text: "text-red-800", icon: "🚨", pulse: true },
};

export function AiDeteriorationAlert({
  mewsScore,
  level,
  alert,
  alertMessage,
  patientName,
  bedNumber,
  wardName,
  onAcknowledge,
  onEscalate,
  autoDismissSeconds,
  className = "",
}: AiDeteriorationAlertProps) {
  const [dismissed, setDismissed] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(autoDismissSeconds || 0);

  useEffect(() => {
    if (!alert || !autoDismissSeconds) return;
    setSecondsLeft(autoDismissSeconds);
    const interval = setInterval(() => {
      setSecondsLeft(prev => {
        if (prev <= 1) {
          clearInterval(interval);
          if (onEscalate) onEscalate();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [alert, autoDismissSeconds, onEscalate]);

  if (dismissed || (!alert && level === "low")) return null;

  const config = LEVEL_CONFIG[level] || LEVEL_CONFIG.low;

  return (
    <div
      className={`rounded-lg border-2 p-4 ${config.bg} ${config.border} ${config.pulse ? "animate-pulse" : ""} ${className}`}
      role="alert"
    >
      <div className="flex items-start justify-between">
        <div className="flex items-start gap-3">
          <span className="text-2xl">{config.icon}</span>
          <div>
            <div className="flex items-center gap-2">
              <h4 className={`font-bold ${config.text}`}>
                MEWS Score: {mewsScore}
              </h4>
              <span className={`text-xs font-medium uppercase px-2 py-0.5 rounded-full ${config.bg} ${config.text} border ${config.border}`}>
                {level}
              </span>
            </div>
            {alertMessage && (
              <p className={`text-sm font-medium mt-1 ${config.text}`}>{alertMessage}</p>
            )}
            {(patientName || bedNumber) && (
              <p className="text-sm text-gray-600 mt-1">
                {patientName && <span className="font-medium">{patientName}</span>}
                {bedNumber && <span className="ml-2">Bed: {bedNumber}</span>}
                {wardName && <span className="ml-2">Ward: {wardName}</span>}
              </p>
            )}
            <p className="text-xs text-gray-500 mt-1">
              Automated MEWS scoring — verify clinically and take appropriate action
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-2 ml-4">
          {alert && onEscalate && (
            <button
              onClick={onEscalate}
              className="text-sm bg-red-600 text-white px-3 py-1.5 rounded font-medium hover:bg-red-700"
            >
              Escalate
            </button>
          )}
          {onAcknowledge && (
            <button
              onClick={() => { setDismissed(true); onAcknowledge(); }}
              className="text-sm bg-white border border-gray-300 text-gray-700 px-3 py-1.5 rounded hover:bg-gray-50"
            >
              Acknowledge
            </button>
          )}
          {!onAcknowledge && (
            <button
              onClick={() => setDismissed(true)}
              className="text-sm text-gray-400 hover:text-gray-600"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {autoDismissSeconds && secondsLeft > 0 && (
        <div className="mt-2">
          <div className="w-full bg-gray-200 rounded-full h-1">
            <div
              className={`h-1 rounded-full ${config.border.replace("border-", "bg-")}`}
              style={{ width: `${(secondsLeft / autoDismissSeconds) * 100}%`, transition: "width 1s linear" }}
            />
          </div>
          <p className="text-xs text-gray-400 mt-0.5">Auto-escalation in {secondsLeft}s if not acknowledged</p>
        </div>
      )}
    </div>
  );
}

export default AiDeteriorationAlert;
