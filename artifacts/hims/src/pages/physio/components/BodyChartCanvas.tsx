import { useState, useRef, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Trash2, RotateCcw } from "lucide-react";

export type PainType = "sharp" | "dull" | "burning" | "aching" | "numbness";

export type BodySide = "left" | "right" | "midline";

export interface PainMarker {
  id: string;
  x: number;
  y: number;
  view: "front" | "back";
  painType: PainType;
  side: BodySide;
}

const PAIN_COLORS: Record<PainType, string> = {
  sharp: "#ef4444",
  dull: "#3b82f6",
  burning: "#f97316",
  aching: "#a855f7",
  numbness: "#6b7280",
};

const PAIN_LABELS: Record<PainType, string> = {
  sharp: "Sharp",
  dull: "Dull",
  burning: "Burning",
  aching: "Aching",
  numbness: "Numbness",
};

const SIDE_LABELS: Record<BodySide, string> = {
  left: "L",
  right: "R",
  midline: "M",
};

const SIDE_FULL_LABELS: Record<BodySide, string> = {
  left: "Left",
  right: "Right",
  midline: "Midline",
};

const SIDE_CYCLE: Record<BodySide, BodySide> = {
  left: "right",
  right: "midline",
  midline: "left",
};

// Anatomical reading order for the printed laterality summary.
const SIDE_SUMMARY_ORDER: BodySide[] = ["left", "right", "midline"];

/**
 * Tally markers by anatomical side for the printed/exported assessment.
 * Exported so the summary can be unit-tested without rendering.
 */
export function summarizeMarkerSides(
  markers: PainMarker[],
): Record<BodySide, number> {
  return markers.reduce(
    (acc, m) => {
      const side = ensureSide(m).side;
      acc[side] += 1;
      return acc;
    },
    { left: 0, right: 0, midline: 0 } as Record<BodySide, number>,
  );
}

// The body SVG uses a 250-wide viewBox with x=125 as the visual centerline.
// Anything within MIDLINE_TOLERANCE_PX of that line counts as midline so
// spine / sternum clicks don't get arbitrarily snapped left or right.
const MIDLINE_CENTER_X = 125;
const MIDLINE_TOLERANCE_PX = 6;

/**
 * Convert a marker's x-coordinate (and which view it was placed on) into an
 * anatomical side from the *patient's* perspective. Front view is mirrored
 * relative to the viewer (the patient is facing us), so a click on the
 * viewer's right side of the front diagram is the patient's LEFT.
 */
export function deriveSideFromX(x: number, view: "front" | "back"): BodySide {
  if (Math.abs(x - MIDLINE_CENTER_X) <= MIDLINE_TOLERANCE_PX) return "midline";
  const onViewerLeft = x < MIDLINE_CENTER_X;
  if (view === "front") {
    return onViewerLeft ? "right" : "left";
  }
  return onViewerLeft ? "left" : "right";
}

/**
 * Older saved markers may not have a `side` field yet. Backfill from the
 * stored coordinate so legacy records still render and read unambiguously.
 */
function ensureSide(m: PainMarker): PainMarker {
  if (m.side === "left" || m.side === "right" || m.side === "midline") return m;
  return { ...m, side: deriveSideFromX(m.x, m.view) };
}

export interface BodyChartCanvasProps {
  value: PainMarker[];
  onChange: (markers: PainMarker[]) => void;
  readOnly?: boolean;
}

const BODY_FRONT_PATHS = [
  "M100,30 Q100,10 110,8 Q120,6 125,10 Q130,6 140,8 Q150,10 150,30 Q150,40 125,42 Q100,40 100,30Z",
  "M108,44 L100,70 L95,100 L100,108 L115,108 L120,80 L125,80 L130,80 L135,108 L150,108 L155,100 L150,70 L142,44Z",
  "M100,70 L80,65 L60,80 L58,100 L62,100 L72,85 L95,100Z",
  "M150,70 L170,65 L190,80 L192,100 L188,100 L178,85 L155,100Z",
  "M100,108 L97,140 L95,170 L92,200 L100,200 L110,170 L115,140 L115,108Z",
  "M135,108 L135,140 L140,170 L150,200 L158,200 L155,170 L153,140 L150,108Z",
];

// Posterior silhouette — intentionally distinct from BODY_FRONT_PATHS so
// clinicians can tell front vs back at a glance. Same 250x220 viewBox so
// any previously-stored marker x/y still lands in the same body region.
const BODY_BACK_PATHS = [
  // Back of head — smoother round skull with no chin/jaw indents
  "M100,30 Q100,8 125,8 Q150,8 150,30 Q150,42 125,42 Q100,42 100,30Z",
  // Upper back / shoulders — broader yoke without the chest contour notch
  "M108,44 L102,70 L96,100 L100,108 L150,108 L154,100 L148,70 L142,44Z",
  // Left arm (triceps side)
  "M102,70 L82,68 L62,84 L58,102 L64,104 L74,88 L96,100Z",
  // Right arm (triceps side)
  "M148,70 L168,68 L188,84 L192,102 L186,104 L178,88 L154,100Z",
  // Left leg (back of thigh + calf bulge)
  "M100,108 L97,140 L91,170 L89,200 L100,200 L107,170 L113,140 L115,108Z",
  // Right leg (back of thigh + calf bulge)
  "M135,108 L137,140 L143,170 L150,200 L161,200 L159,170 L153,140 L150,108Z",
];

function BodySvg({
  view,
  markers,
  activePainType,
  onAdd,
  onRemove,
  readOnly,
}: {
  view: "front" | "back";
  markers: PainMarker[];
  activePainType: PainType;
  onAdd: (x: number, y: number, view: "front" | "back") => void;
  onRemove: (id: string) => void;
  readOnly?: boolean;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const paths = view === "front" ? BODY_FRONT_PATHS : BODY_BACK_PATHS;
  const viewMarkers = markers.filter((m) => m.view === view);

  const handleClick = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      if (readOnly) return;
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const scaleX = 250 / rect.width;
      const scaleY = 220 / rect.height;
      const x = Math.round((e.clientX - rect.left) * scaleX);
      const y = Math.round((e.clientY - rect.top) * scaleY);
      onAdd(x, y, view);
    },
    [readOnly, onAdd, view],
  );

  return (
    <div className="flex flex-col items-center">
      <span className="text-xs font-medium mb-1 text-muted-foreground capitalize">{view}</span>
      <svg
        ref={svgRef}
        viewBox="0 0 250 220"
        className="w-full max-w-[200px] cursor-crosshair border rounded bg-white dark:bg-zinc-900"
        onClick={handleClick}
        data-testid={`body-chart-svg-${view}`}
      >
        {paths.map((d, i) => (
          <path key={i} d={d} fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.3" />
        ))}
        {view === "front" ? (
          <line x1="125" y1="42" x2="125" y2="108" stroke="currentColor" strokeWidth="0.5" opacity="0.15" />
        ) : (
          <g data-testid="body-chart-back-anatomy">
            {/* Spine — the most obvious posterior landmark */}
            <line
              x1="125"
              y1="44"
              x2="125"
              y2="108"
              stroke="currentColor"
              strokeWidth="1"
              opacity="0.55"
              strokeDasharray="2 1.5"
            />
            {/* Left scapula */}
            <path
              d="M110,54 Q117,64 121,74"
              fill="none"
              stroke="currentColor"
              strokeWidth="0.7"
              opacity="0.4"
            />
            {/* Right scapula */}
            <path
              d="M140,54 Q133,64 129,74"
              fill="none"
              stroke="currentColor"
              strokeWidth="0.7"
              opacity="0.4"
            />
            {/* Beltline / iliac crest */}
            <line
              x1="103"
              y1="100"
              x2="147"
              y2="100"
              stroke="currentColor"
              strokeWidth="0.5"
              opacity="0.3"
            />
          </g>
        )}

        {viewMarkers.map((m) => (
          <g key={m.id} onClick={(e) => { e.stopPropagation(); if (!readOnly) onRemove(m.id); }}>
            <circle
              cx={m.x}
              cy={m.y}
              r={8}
              fill={PAIN_COLORS[m.painType]}
              opacity={0.35}
              stroke={PAIN_COLORS[m.painType]}
              strokeWidth="1.5"
            />
            <circle
              cx={m.x}
              cy={m.y}
              r={3}
              fill={PAIN_COLORS[m.painType]}
            />
            <title>{PAIN_LABELS[m.painType]} pain ({SIDE_FULL_LABELS[ensureSide(m).side]}) — click to remove</title>
          </g>
        ))}
      </svg>
    </div>
  );
}

export function BodyChartCanvas({ value, onChange, readOnly }: BodyChartCanvasProps) {
  const [activePainType, setActivePainType] = useState<PainType>("sharp");

  const addMarker = useCallback(
    (x: number, y: number, view: "front" | "back") => {
      const id = `${view}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const side = deriveSideFromX(x, view);
      onChange([...value, { id, x, y, view, painType: activePainType, side }]);
    },
    [value, onChange, activePainType],
  );

  const removeMarker = useCallback(
    (id: string) => {
      onChange(value.filter((m) => m.id !== id));
    },
    [value, onChange],
  );

  const cycleMarkerSide = useCallback(
    (id: string) => {
      onChange(
        value.map((m) => {
          if (m.id !== id) return m;
          const current = ensureSide(m).side;
          return { ...m, side: SIDE_CYCLE[current] };
        }),
      );
    },
    [value, onChange],
  );

  return (
    <div className="space-y-3" data-testid="body-chart-canvas">
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <Label className="text-xs">Pain type:</Label>
          {(Object.keys(PAIN_COLORS) as PainType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setActivePainType(t)}
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs border transition-colors ${
                activePainType === t
                  ? "border-foreground bg-muted font-medium"
                  : "border-transparent hover:bg-muted/50"
              }`}
              data-testid={`body-chart-pain-type-${t}`}
            >
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: PAIN_COLORS[t] }}
              />
              {PAIN_LABELS[t]}
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <BodySvg
          view="front"
          markers={value}
          activePainType={activePainType}
          onAdd={addMarker}
          onRemove={removeMarker}
          readOnly={readOnly}
        />
        <BodySvg
          view="back"
          markers={value}
          activePainType={activePainType}
          onAdd={addMarker}
          onRemove={removeMarker}
          readOnly={readOnly}
        />
      </div>

      {!readOnly && value.length > 0 && (
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            {value.length} marker{value.length !== 1 ? "s" : ""} placed
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onChange([])}
            data-testid="body-chart-clear"
          >
            <RotateCcw className="h-3 w-3 mr-1" /> Clear all
          </Button>
        </div>
      )}

      {readOnly && (
        <div
          className="text-xs text-muted-foreground"
          data-testid="body-chart-side-summary"
        >
          {value.length === 0 ? (
            "No pain markers recorded"
          ) : (
            <>
              {value.length} marker{value.length !== 1 ? "s" : ""} —{" "}
              {(() => {
                const counts = summarizeMarkerSides(value);
                return SIDE_SUMMARY_ORDER.map((side, i) => (
                  <span
                    key={side}
                    data-testid={`body-chart-side-summary-${side}`}
                  >
                    {i > 0 ? ", " : ""}
                    {counts[side]} {side}
                  </span>
                ));
              })()}
            </>
          )}
        </div>
      )}

      {value.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {value.map((rawMarker) => {
            const m = ensureSide(rawMarker);
            return (
              <span
                key={m.id}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] border"
                style={{ borderColor: PAIN_COLORS[m.painType] }}
                data-testid={`body-chart-chip-${m.id}`}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: PAIN_COLORS[m.painType] }} />
                {PAIN_LABELS[m.painType]}{" "}
                {readOnly ? (
                  <span data-testid={`body-chart-chip-side-${m.id}`}>
                    [{SIDE_LABELS[m.side]}]
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => cycleMarkerSide(m.id)}
                    className="rounded px-1 -mx-0.5 font-medium hover:bg-muted"
                    title={`Side: ${SIDE_FULL_LABELS[m.side]} — click to change`}
                    data-testid={`body-chart-chip-side-${m.id}`}
                  >
                    [{SIDE_LABELS[m.side]}]
                  </button>
                )}{" "}
                ({m.view} {m.x},{m.y})
                {!readOnly && (
                  <button type="button" onClick={() => removeMarker(m.id)} className="ml-0.5 opacity-50 hover:opacity-100">
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                )}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
