import { useMemo } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceLine,
} from "recharts";
import type { PhysioOutcomeScore, OutcomeScoreName } from "@/lib/physio-api";

export interface OutcomeGoalLine {
  scoreName: OutcomeScoreName;
  targetValue: number;
  label?: string;
}

export interface OutcomeTrendChartProps {
  scores: PhysioOutcomeScore[];
  goals?: OutcomeGoalLine[];
  height?: number;
}

const SERIES_COLORS = [
  "#2563eb",
  "#dc2626",
  "#16a34a",
  "#ea580c",
  "#9333ea",
  "#0891b2",
  "#ca8a04",
  "#be185d",
  "#15803d",
  "#7c3aed",
];

function formatDate(d: string): string {
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

interface TrendRow {
  date: string;
  dateLabel: string;
  [scoreName: string]: number | string;
}

export function OutcomeTrendChart({
  scores,
  goals = [],
  height = 280,
}: OutcomeTrendChartProps) {
  const { rows, scoreNames, colorByScore } = useMemo(() => {
    const sorted = [...scores].sort(
      (a, b) => new Date(a.scoreDate).getTime() - new Date(b.scoreDate).getTime(),
    );
    const byDate = new Map<string, TrendRow>();
    const namesSet = new Set<string>();
    for (const s of sorted) {
      if (s.rawScore == null) continue;
      const raw = Number(s.rawScore);
      if (!Number.isFinite(raw)) continue;
      const key = s.scoreDate.slice(0, 10);
      if (!byDate.has(key)) {
        byDate.set(key, { date: key, dateLabel: formatDate(key) });
      }
      const row = byDate.get(key)!;
      row[s.scoreName] = raw;
      namesSet.add(s.scoreName);
    }
    const names = [...namesSet];
    const colors: Record<string, string> = {};
    names.forEach((n, i) => { colors[n] = SERIES_COLORS[i % SERIES_COLORS.length]; });
    return {
      rows: [...byDate.values()],
      scoreNames: names,
      colorByScore: colors,
    };
  }, [scores]);

  if (rows.length === 0) {
    return (
      <div
        className="rounded-md border border-dashed bg-card p-6 text-center text-sm text-muted-foreground"
        data-testid="outcome-trend-chart-empty"
      >
        No outcome scores recorded yet. Record a baseline score to begin tracking trends.
      </div>
    );
  }

  return (
    <div
      className="rounded-md border bg-card p-3"
      style={{ width: "100%", minWidth: 0 }}
      data-testid="outcome-trend-chart"
    >
      <ResponsiveContainer width="100%" height={height}>
        <LineChart data={rows} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis dataKey="dateLabel" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
          <Tooltip
            contentStyle={{ fontSize: 12 }}
            labelFormatter={(label) => `Date: ${label}`}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          {scoreNames.map((name) => (
            <Line
              key={name}
              type="monotone"
              dataKey={name}
              stroke={colorByScore[name]}
              strokeWidth={2}
              dot={{ r: 3 }}
              activeDot={{ r: 5 }}
              connectNulls
              isAnimationActive={false}
            />
          ))}
          {goals.map((g, idx) => (
            <ReferenceLine
              key={`goal-${idx}-${g.scoreName}`}
              y={g.targetValue}
              stroke={colorByScore[g.scoreName] ?? "#64748b"}
              strokeDasharray="4 4"
              strokeWidth={1.5}
              label={{
                value: g.label ?? `${g.scoreName} goal: ${g.targetValue}`,
                position: "right",
                fontSize: 10,
                fill: colorByScore[g.scoreName] ?? "#64748b",
              }}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
