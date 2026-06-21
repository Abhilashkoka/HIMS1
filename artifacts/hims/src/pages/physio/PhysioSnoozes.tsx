/**
 * Physio Active Snoozes — admin viewer (Task #1249).
 *
 * Now that the snoozes table is bounded (Task #1176), this page
 * surfaces it. Admins previously had no visibility into which
 * physios have silenced which episodes' review reminders. This list
 * answers "why isn't Dr. X being nagged about this stale episode?"
 * without ad-hoc SQL.
 *
 * Each row shows the physio, the episode + patient it was silenced
 * for, when the snooze lapses, the reason, and who set it — with a
 * "Clear" action that drops the snooze so the J4 review-due nag
 * resumes on the next scheduler tick. Backed by the admin-gated
 * `GET /physio/admin/snoozes` + `DELETE /physio/admin/snoozes/...`
 * endpoints (org/branch scoped server-side).
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, RefreshCw, AlertTriangle, BellOff, Clock } from "lucide-react";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { physioApi, type PhysioActiveSnooze } from "@/lib/physio-api";

function patientName(s: PhysioActiveSnooze): string {
  const first = s.patientFirstName ?? "";
  const last = s.patientLastName ?? "";
  const name = `${first} ${last}`.trim();
  if (name) return name;
  return s.patientId != null ? `Patient #${s.patientId}` : "—";
}

function physioLabel(s: PhysioActiveSnooze): string {
  return s.physioName?.trim() || `Physio #${s.physioId}`;
}

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

/**
 * Human "lapses in 3 days" hint. The list is ordered soonest-first,
 * so the rows about to resume nagging surface at the top.
 */
function lapsesIn(iso: string): string {
  const until = new Date(iso).getTime();
  if (Number.isNaN(until)) return "";
  const ms = until - Date.now();
  if (ms <= 0) return "lapsing now";
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `lapses in ${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `lapses in ${hours} h`;
  const days = Math.round(hours / 24);
  return `lapses in ${days} day${days === 1 ? "" : "s"}`;
}

export default function PhysioSnoozes() {
  const [rows, setRows] = useState<PhysioActiveSnooze[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [clearingKey, setClearingKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await physioApi.listActiveSnoozes();
      setRows(r.snoozes);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to load active snoozes",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleClear = useCallback(
    async (s: PhysioActiveSnooze) => {
      const key = `${s.physioId}:${s.episodeId}`;
      setClearingKey(key);
      setActionError(null);
      try {
        await physioApi.clearTeamSnooze(s.physioId, s.episodeId);
        // Optimistically drop the row — the snooze is gone and the
        // review-due nag resumes on the next J4 tick.
        setRows((prev) =>
          prev.filter(
            (r) => !(r.physioId === s.physioId && r.episodeId === s.episodeId),
          ),
        );
      } catch (e) {
        setActionError(
          e instanceof Error ? e.message : "Failed to clear snooze",
        );
      } finally {
        setClearingKey(null);
      }
    },
    [],
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <div className="mb-4 flex items-center justify-between">
        <Link
          href="/physio"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          data-testid="link-back-dashboard"
        >
          <ArrowLeft className="h-4 w-4" /> Dashboard
        </Link>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted"
          data-testid="button-refresh"
        >
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      <PhysioSubNav />

      <header className="mb-5">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <BellOff className="h-5 w-5 text-primary" /> Active Review Snoozes
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Review reminders currently silenced across the team. Clearing a
          snooze resumes the daily review-due nag for that physio and episode.
        </p>
      </header>

      {actionError && (
        <div
          role="alert"
          className="mb-4 flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-300"
        >
          <AlertTriangle className="h-4 w-4" /> {actionError}
        </div>
      )}

      {loading ? (
        <p className="py-8 text-center text-sm text-muted-foreground" data-testid="text-loading">
          Loading active snoozes…
        </p>
      ) : error ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-3 text-sm text-red-800 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-300"
          data-testid="text-error"
        >
          <AlertTriangle className="h-4 w-4" /> {error}
        </div>
      ) : rows.length === 0 ? (
        <div
          className="rounded-md border border-dashed border-border py-12 text-center text-sm text-muted-foreground"
          data-testid="text-empty"
        >
          No active review snoozes. Every physio's review reminders are live.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm" data-testid="table-snoozes">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2 font-medium">Physio</th>
                <th className="px-3 py-2 font-medium">Patient</th>
                <th className="px-3 py-2 font-medium">Episode</th>
                <th className="px-3 py-2 font-medium">Snoozed until</th>
                <th className="px-3 py-2 font-medium">Reason</th>
                <th className="px-3 py-2 font-medium">Set by</th>
                <th className="px-3 py-2 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const key = `${s.physioId}:${s.episodeId}`;
                return (
                  <tr
                    key={key}
                    className="border-b border-border last:border-0 hover:bg-muted/30"
                    data-testid={`row-snooze-${key}`}
                  >
                    <td className="px-3 py-2 font-medium" data-testid={`text-physio-${key}`}>
                      {physioLabel(s)}
                    </td>
                    <td className="px-3 py-2">
                      <div>{patientName(s)}</div>
                      {s.patientMrn && (
                        <div className="text-xs text-muted-foreground">
                          MRN {s.patientMrn}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <Link
                        href={`/physio/episodes/${s.episodeId}`}
                        className="text-primary hover:underline"
                        data-testid={`link-episode-${key}`}
                      >
                        {s.episodeNumber ?? `Episode #${s.episodeId}`}
                      </Link>
                      {s.diagnosis && (
                        <div className="text-xs text-muted-foreground">
                          {s.diagnosis}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <div>{formatTime(s.snoozedUntil)}</div>
                      <div className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
                        <Clock className="h-3 w-3" /> {lapsesIn(s.snoozedUntil)}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {s.reason || "—"}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {s.setByName || (s.createdBy != null ? `User #${s.createdBy}` : "—")}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => void handleClear(s)}
                        disabled={clearingKey === key}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
                        data-testid={`button-clear-${key}`}
                      >
                        {clearingKey === key ? "Clearing…" : "Clear"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
