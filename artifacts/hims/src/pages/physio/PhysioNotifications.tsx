/**
 * Physio Notifications — admin viewer (Task #1080).
 *
 * Renders the dispatch state of the most recent rows in
 * `physio_notifications_log` so an admin can confirm SMS / WhatsApp /
 * email actually went out, see why anything failed, and trigger a
 * manual drain when investigating an issue.
 *
 * Two panels:
 *   - Per-channel summary chips for the last 24 h.
 *   - A filterable table of the most recent attempts (status,
 *     channel, type filters; paginated 50 at a time).
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import {
  ArrowLeft,
  RefreshCw,
  AlertTriangle,
  Send,
  RotateCw,
} from "lucide-react";
import { PhysioSubNav } from "./components/PhysioSubNav";
import {
  physioNotificationsApi,
  type PhysioNotificationLogRow,
  type PhysioNotificationSummary,
  type PhysioNotificationStatus,
} from "@/lib/physio-api";

const CHANNELS = ["in_app", "sms", "whatsapp", "email", "push"] as const;
const STATUSES: PhysioNotificationStatus[] = [
  "queued",
  "sending",
  "sent",
  "failed",
  "skipped",
];

function statusClass(s: PhysioNotificationStatus): string {
  switch (s) {
    case "sent":
      return "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300";
    case "failed":
      return "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300";
    case "queued":
      return "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300";
    case "sending":
      return "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300";
    case "skipped":
      return "bg-muted text-muted-foreground";
  }
}

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

/**
 * Task #1236 — how many stale-HEP days the dropped-update batcher
 * (Task #1229) merged into a single `physio_queued_log_dropped` email.
 *
 * The batcher collapses near-identical stale-HEP rejections that
 * arrive in the same offline-queue flush into one queued row, folding
 * every affected day into `payload.logDates`. A row that merged N days
 * therefore replaced N would-be emails. We return the count of unique
 * day strings (0 when the row isn't a dropped-update row or carries no
 * day list) so the viewer can surface the underlying volume.
 */
function mergedDayCount(row: PhysioNotificationLogRow): number {
  if (row.notificationType !== "physio_queued_log_dropped") return 0;
  const list = row.payload?.["logDates"];
  if (!Array.isArray(list)) return 0;
  const days = new Set(
    list.filter((d): d is string => typeof d === "string"),
  );
  return days.size;
}

export default function PhysioNotifications() {
  const [summary, setSummary] = useState<PhysioNotificationSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [rows, setRows] = useState<PhysioNotificationLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [runMessage, setRunMessage] = useState<string | null>(null);

  // Task #1106 — per-row retry state. `retryingId` disables the row's
  // button while a retry is in flight; `editingId` opens an inline
  // recipient editor (used when the row failed with no recipient on
  // file); `editRecipient` holds the draft address; `retryMessage`
  // surfaces the outcome of the most recent retry.
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editRecipient, setEditRecipient] = useState<string>("");
  const [retryMessage, setRetryMessage] = useState<string | null>(null);

  const [filterStatus, setFilterStatus] = useState<string>("");
  const [filterChannel, setFilterChannel] = useState<string>("");
  const [filterType, setFilterType] = useState<string>("");
  const [offset, setOffset] = useState(0);
  const limit = 50;

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await physioNotificationsApi.list({
        status: filterStatus || undefined,
        channel: filterChannel || undefined,
        type: filterType || undefined,
        limit,
        offset,
      });
      setRows(r.rows);
      setTotal(r.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [filterStatus, filterChannel, filterType, offset]);

  const loadSummary = useCallback(async () => {
    setSummaryError(null);
    try {
      setSummary(await physioNotificationsApi.summary(24));
    } catch (e) {
      setSummaryError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);
  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleRunDispatch = async () => {
    setRunning(true);
    setRunMessage(null);
    try {
      const r = await physioNotificationsApi.runDispatch(100);
      setRunMessage(
        `Drained ${r.scanned} queued row${r.scanned === 1 ? "" : "s"} — ${r.sent} sent, ${r.failed} failed.`,
      );
      await Promise.all([loadList(), loadSummary()]);
    } catch (e) {
      setRunMessage(`Dispatch failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRunning(false);
    }
  };

  const handleRetry = async (id: number, recipient?: string) => {
    setRetryingId(id);
    setRetryMessage(null);
    try {
      const r = await physioNotificationsApi.retry(id, recipient);
      if (r.sent) {
        setRetryMessage(`Row #${id} re-sent successfully.`);
      } else if (r.reason === "send_failed") {
        setRetryMessage(`Row #${id} failed again: ${r.error}`);
      } else {
        setRetryMessage(
          `Row #${id} could not be re-queued${r.status ? ` (now '${r.status}')` : ""}.`,
        );
      }
      setEditingId(null);
      setEditRecipient("");
      await Promise.all([loadList(), loadSummary()]);
    } catch (e) {
      setRetryMessage(
        `Retry failed for row #${id}: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setRetryingId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / limit));
  const currentPage = Math.floor(offset / limit) + 1;

  return (
    <div className="container mx-auto p-6" data-testid="physio-notifications-page">
      <div className="mb-4 flex items-center gap-3">
        <Link href="/physio" className="text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="inline h-4 w-4" /> Back to Physio
        </Link>
      </div>
      <PhysioSubNav />

      <div className="mb-6 flex items-end justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold">Notifications</h1>
          <p className="text-sm text-muted-foreground">
            Dispatch status of recent physiotherapy notifications. Last 24 hours summarised below.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded border border-border px-3 py-1.5 text-sm hover:bg-muted"
            onClick={() => { void loadList(); void loadSummary(); }}
            disabled={loading}
            data-testid="physio-notifications-refresh"
          >
            <RefreshCw className={loading ? "h-4 w-4 animate-spin" : "h-4 w-4"} /> Refresh
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50"
            onClick={() => void handleRunDispatch()}
            disabled={running}
            data-testid="physio-notifications-run-dispatch"
          >
            <Send className={running ? "h-4 w-4 animate-pulse" : "h-4 w-4"} />
            {running ? "Dispatching…" : "Run dispatch"}
          </button>
        </div>
      </div>

      {runMessage ? (
        <div className="mb-4 rounded border border-border bg-muted/30 p-3 text-sm" data-testid="physio-notifications-run-message">
          {runMessage}
        </div>
      ) : null}

      {retryMessage ? (
        <div className="mb-4 rounded border border-border bg-muted/30 p-3 text-sm" data-testid="physio-notifications-retry-message">
          {retryMessage}
        </div>
      ) : null}

      {/* Per-channel summary */}
      <div className="mb-6">
        {summaryError ? (
          <div className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-900/20 dark:text-red-300">
            <AlertTriangle className="mr-1 inline h-4 w-4" /> Failed to load summary: {summaryError}
          </div>
        ) : (
          <>
          {/* Task #1175 — silenced chip rolling up snoozed +
              muted reminders that the scheduler never queued.
              Tooltip explains whether the silence was a per-
              episode snooze or a per-physio mute. */}
          {summary?.silenced && summary.silenced.total > 0 ? (
            <div
              className="mb-3 inline-flex flex-wrap items-center gap-2 rounded border border-violet-300 bg-violet-50 px-3 py-2 text-sm text-violet-900 dark:border-violet-700 dark:bg-violet-900/20 dark:text-violet-200"
              data-testid="physio-notifications-summary-silenced"
              title={
                `Reminders the scheduler suppressed in the last ${summary.lookbackHours}h:\n` +
                `• Snoozed (per-episode): ${summary.silenced.snoozed}\n` +
                `• Muted (per-physio): ${summary.silenced.muted}` +
                (summary.silenced.silencedUnspecified > 0
                  ? `\n• Stale-episode sweep (snooze or mute): ${summary.silenced.silencedUnspecified}`
                  : "")
              }
            >
              <span className="font-medium" data-testid="physio-notifications-silenced-total">
                {summary.silenced.total}
              </span>
              <span>silenced</span>
              <span className="text-xs text-violet-700 dark:text-violet-300">
                (snoozed {summary.silenced.snoozed} · muted {summary.silenced.muted}
                {summary.silenced.silencedUnspecified > 0
                  ? ` · other ${summary.silenced.silencedUnspecified}`
                  : ""}
                )
              </span>
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {CHANNELS.map((ch) => {
              const c = summary?.channels[ch] ?? {
                queued: 0, sending: 0, sent: 0, failed: 0, skipped: 0,
              };
              return (
                <div
                  key={ch}
                  className="rounded border border-border bg-card p-3"
                  data-testid={`physio-notifications-summary-${ch}`}
                >
                  <div className="mb-1 text-xs uppercase tracking-wide text-muted-foreground">{ch}</div>
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                    <span className="font-medium">{c.sent}</span>
                    <span className="text-muted-foreground">sent</span>
                    {c.failed > 0 ? (
                      <>
                        <span className="font-medium text-red-700 dark:text-red-300">{c.failed}</span>
                        <span className="text-muted-foreground">failed</span>
                      </>
                    ) : null}
                    {c.queued > 0 ? (
                      <>
                        <span className="font-medium text-amber-700 dark:text-amber-300">{c.queued}</span>
                        <span className="text-muted-foreground">queued</span>
                      </>
                    ) : null}
                    {c.skipped > 0 ? (
                      <>
                        <span className="font-medium text-muted-foreground">{c.skipped}</span>
                        <span className="text-muted-foreground">skipped</span>
                      </>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
          </>
        )}
      </div>

      {/* Filters */}
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="flex flex-col text-xs text-muted-foreground">
          Status
          <select
            className="mt-1 rounded border border-border bg-background px-2 py-1 text-sm"
            value={filterStatus}
            onChange={(e) => { setOffset(0); setFilterStatus(e.target.value); }}
            data-testid="physio-notifications-filter-status"
          >
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-xs text-muted-foreground">
          Channel
          <select
            className="mt-1 rounded border border-border bg-background px-2 py-1 text-sm"
            value={filterChannel}
            onChange={(e) => { setOffset(0); setFilterChannel(e.target.value); }}
            data-testid="physio-notifications-filter-channel"
          >
            <option value="">All</option>
            {CHANNELS.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-xs text-muted-foreground">
          Type
          <input
            type="text"
            className="mt-1 rounded border border-border bg-background px-2 py-1 text-sm"
            value={filterType}
            placeholder="exact, e.g. physio_reminder_24h"
            onChange={(e) => { setOffset(0); setFilterType(e.target.value); }}
            data-testid="physio-notifications-filter-type"
          />
        </label>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded border border-border">
        <table className="w-full text-sm" data-testid="physio-notifications-table">
          <thead className="bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left">When</th>
              <th className="px-3 py-2 text-left">Type</th>
              <th className="px-3 py-2 text-left">Channel</th>
              <th className="px-3 py-2 text-left">Recipient</th>
              <th className="px-3 py-2 text-left">Status</th>
              <th className="px-3 py-2 text-left">Detail</th>
              <th className="px-3 py-2 text-left">Action</th>
            </tr>
          </thead>
          <tbody>
            {loading && rows.length === 0 ? (
              <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">Loading…</td></tr>
            ) : error ? (
              <tr><td colSpan={7} className="px-3 py-6 text-center text-red-700 dark:text-red-300">{error}</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">No notifications match these filters.</td></tr>
            ) : (
              rows.map((r) => (
                <tr key={r.id} className="border-t border-border" data-testid={`physio-notifications-row-${r.id}`}>
                  <td className="px-3 py-2 whitespace-nowrap">{formatTime(r.createdAt)}</td>
                  <td className="px-3 py-2 font-mono text-xs">
                    {r.notificationType}
                    {(() => {
                      const days = mergedDayCount(r);
                      return days > 1 ? (
                        <span
                          className="ml-1 inline-block rounded bg-sky-100 px-1.5 py-0.5 font-sans text-[10px] font-medium text-sky-800 dark:bg-sky-900/30 dark:text-sky-300"
                          title={`This single email replaced ${days} would-be stale-HEP emails — the batcher merged ${days} dropped log days into one notification.`}
                          data-testid={`physio-notifications-merged-${r.id}`}
                        >
                          {days} days merged
                        </span>
                      ) : null;
                    })()}
                  </td>
                  <td className="px-3 py-2">{r.channel}</td>
                  <td className="px-3 py-2 break-all">
                    {r.recipient ?? <span className="text-muted-foreground">—</span>}
                    {r.recipientType ? (
                      <span className="ml-1 text-xs text-muted-foreground">({r.recipientType}{r.recipientId != null ? `#${r.recipientId}` : ""})</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded px-2 py-0.5 text-xs ${statusClass(r.status)}`} data-testid={`physio-notifications-status-${r.id}`}>
                      {r.status}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {r.errorMessage ? (
                      <span className="text-red-700 dark:text-red-300" title={r.errorMessage}>
                        {r.errorMessage.length > 80 ? r.errorMessage.slice(0, 80) + "…" : r.errorMessage}
                      </span>
                    ) : r.providerMessageId ? (
                      <span className="text-xs text-muted-foreground">id: {r.providerMessageId}</span>
                    ) : r.sentAt ? (
                      <span className="text-xs text-muted-foreground">sent {formatTime(r.sentAt)}</span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {r.status === "failed" ? (
                      editingId === r.id ? (
                        <div className="flex flex-col gap-1" data-testid={`physio-notifications-retry-editor-${r.id}`}>
                          <input
                            type="text"
                            className="rounded border border-border bg-background px-2 py-1 text-xs"
                            value={editRecipient}
                            placeholder="new recipient (phone / email)"
                            onChange={(e) => setEditRecipient(e.target.value)}
                            data-testid={`physio-notifications-retry-input-${r.id}`}
                          />
                          <div className="flex gap-1">
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 rounded bg-primary px-2 py-1 text-xs text-primary-foreground hover:opacity-90 disabled:opacity-50"
                              onClick={() => void handleRetry(r.id, editRecipient)}
                              disabled={retryingId === r.id}
                              data-testid={`physio-notifications-retry-save-${r.id}`}
                            >
                              <RotateCw className={retryingId === r.id ? "h-3 w-3 animate-spin" : "h-3 w-3"} />
                              {retryingId === r.id ? "Retrying…" : "Save & retry"}
                            </button>
                            <button
                              type="button"
                              className="rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
                              onClick={() => { setEditingId(null); setEditRecipient(""); }}
                              disabled={retryingId === r.id}
                              data-testid={`physio-notifications-retry-cancel-${r.id}`}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
                            onClick={() => void handleRetry(r.id)}
                            disabled={retryingId === r.id}
                            data-testid={`physio-notifications-retry-${r.id}`}
                          >
                            <RotateCw className={retryingId === r.id ? "h-3 w-3 animate-spin" : "h-3 w-3"} />
                            {retryingId === r.id ? "Retrying…" : "Retry"}
                          </button>
                          <button
                            type="button"
                            className="text-xs text-muted-foreground underline hover:text-foreground disabled:opacity-50"
                            onClick={() => { setEditingId(r.id); setEditRecipient(r.recipient ?? ""); }}
                            disabled={retryingId === r.id}
                            data-testid={`physio-notifications-retry-edit-${r.id}`}
                          >
                            Edit recipient
                          </button>
                        </div>
                      )
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
        <span>
          Showing {rows.length === 0 ? 0 : offset + 1}–{offset + rows.length} of {total}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            className="rounded border border-border px-2 py-1 disabled:opacity-50"
            onClick={() => setOffset(Math.max(0, offset - limit))}
            disabled={offset === 0 || loading}
            data-testid="physio-notifications-prev"
          >
            Prev
          </button>
          <span>Page {currentPage} of {totalPages}</span>
          <button
            type="button"
            className="rounded border border-border px-2 py-1 disabled:opacity-50"
            onClick={() => setOffset(offset + limit)}
            disabled={offset + rows.length >= total || loading}
            data-testid="physio-notifications-next"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
