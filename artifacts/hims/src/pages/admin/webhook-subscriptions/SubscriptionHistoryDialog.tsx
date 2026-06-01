import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { useToast } from "@/hooks/use-toast";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Download, X } from "lucide-react";
import type {
  Subscription,
  SubscriptionAuditRow,
} from "../WebhookSubscriptions";
import {
  dateInputToBoundary,
  formatLocalDateInputValue,
  HISTORY_DATE_PRESETS,
} from "./auditHistoryDates";

const API = import.meta.env.VITE_API_URL || "/api";

function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  return authFetch(`${API}${url}`, init).then(async (r) => {
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${r.status})`);
    }
    return r.json();
  });
}

interface AuditPageDTO {
  rows: SubscriptionAuditRow[];
  oldestId: number | null;
  hasMore: boolean;
  pageSize: number;
  appliedFilters?: {
    actorUserId: number | null;
    afterCreatedAt: string | null;
    beforeCreatedAt: string | null;
  };
}

interface AuditActor {
  actor_user_id: number;
  actor_name: string | null;
}

// "All actors" sentinel for the actor <Select> — the Radix Select
// can't hold an empty string value, so we use a literal token and map
// it back to "no actor filter" before building the query.
const ALL_ACTORS = "__all__";

interface Props {
  target: Subscription | null;
  onClose: () => void;
}

// Inner body is keyed by subscription id from the parent so all filter
// + pagination state resets cleanly whenever a different subscription's
// history is opened (no leaking the previous webhook's older pages or
// chosen actor into the next one).
function SubscriptionHistoryBody({
  target,
  onClose,
}: {
  target: Subscription;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [actorFilter, setActorFilter] = useState<string>(ALL_ACTORS);
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");
  // Accumulated older pages fetched via "Load older". The head page
  // comes from the react-query cache; older pages are appended here
  // and merged + de-duped for render.
  const [olderRows, setOlderRows] = useState<SubscriptionAuditRow[]>([]);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const actorUserId = actorFilter === ALL_ACTORS ? null : Number(actorFilter);

  // Both ends typed but To is before From — disable export and flag it
  // so admins don't ship an empty file. The browser min/max on the
  // pickers prevents this in the calendar, but typed input can still
  // produce it.
  const dateRangeBackwards =
    fromDate !== "" && toDate !== "" && fromDate > toDate;

  const buildQuery = (extra?: { beforeId?: number }): string => {
    const params = new URLSearchParams();
    if (actorUserId !== null && Number.isFinite(actorUserId)) {
      params.set("actorUserId", String(actorUserId));
    }
    const fromStamp = dateInputToBoundary(fromDate, "start");
    if (fromStamp !== null) params.set("afterCreatedAt", fromStamp);
    const toStamp = dateInputToBoundary(toDate, "end");
    if (toStamp !== null) params.set("beforeCreatedAt", toStamp);
    if (extra?.beforeId !== undefined) {
      params.set("beforeId", String(extra.beforeId));
    }
    const qs = params.toString();
    return `/public-api/webhooks/${target.id}/audit${qs ? `?${qs}` : ""}`;
  };

  const headQuery = useQuery<AuditPageDTO>({
    queryKey: [
      "public-api-webhook-subscription-audit",
      target.id,
      actorUserId,
      fromDate,
      toDate,
    ],
    queryFn: () => jsonFetch<AuditPageDTO>(buildQuery()),
    enabled: !dateRangeBackwards,
  });

  // Distinct actors who have edited this subscription, for the dropdown.
  const actorsQuery = useQuery<{ actors: AuditActor[] }>({
    queryKey: ["public-api-webhook-subscription-audit-actors", target.id],
    queryFn: () =>
      jsonFetch<{ actors: AuditActor[] }>(
        `/public-api/webhooks/${target.id}/audit/actors`,
      ),
  });

  // Reset the older-pages buffer whenever the active filter set changes:
  // the accumulated tail was pulled under the previous filters and would
  // mix unrelated rows into the new view.
  useEffect(() => {
    setOlderRows([]);
    setLoadingOlder(false);
  }, [actorUserId, fromDate, toDate]);

  // Re-derive whether older rows may exist from the head page. A full
  // head page means the server may have more; a short one means we've
  // already seen everything. Guard on data !== undefined so the button
  // isn't retired before the head page resolves.
  useEffect(() => {
    if (headQuery.data === undefined) return;
    setHasMoreOlder(headQuery.data.hasMore);
  }, [headQuery.data]);

  const combinedRows = useMemo<SubscriptionAuditRow[]>(() => {
    const head = headQuery.data?.rows ?? [];
    const seen = new Set<number>();
    const merged: SubscriptionAuditRow[] = [];
    for (const r of [...head, ...olderRows]) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      merged.push(r);
    }
    merged.sort((a, b) => b.id - a.id);
    return merged;
  }, [headQuery.data, olderRows]);

  const loadOlder = async () => {
    if (loadingOlder) return;
    const oldest = combinedRows.length > 0
      ? combinedRows[combinedRows.length - 1]!.id
      : null;
    if (oldest === null) return;
    setLoadingOlder(true);
    try {
      const page = await jsonFetch<AuditPageDTO>(
        buildQuery({ beforeId: oldest }),
      );
      setOlderRows((prev) => [...prev, ...page.rows]);
      setHasMoreOlder(page.hasMore);
    } catch (e) {
      toast({
        title: "Failed to load older edits",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setLoadingOlder(false);
    }
  };

  const applyPreset = (id: string) => {
    const preset = HISTORY_DATE_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    const { fromDate: f, toDate: t } = preset.compute(new Date());
    setFromDate(f);
    setToDate(t);
  };

  const clearFilters = () => {
    setActorFilter(ALL_ACTORS);
    setFromDate("");
    setToDate("");
  };

  const hasActiveFilter =
    actorFilter !== ALL_ACTORS || fromDate !== "" || toDate !== "";

  const downloadCsv = async () => {
    if (downloading || dateRangeBackwards) return;
    setDownloading(true);
    try {
      // Reuse buildQuery to keep the export aligned with the on-screen
      // filters, then swap the path to the .csv route.
      const filtered = buildQuery();
      const csvUrl = filtered.replace(
        `/public-api/webhooks/${target.id}/audit`,
        `/public-api/webhooks/${target.id}/audit.csv`,
      );
      const res = await authFetch(`${API}${csvUrl}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `subscription-${target.id}-history.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast({
        title: "Export failed",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setDownloading(false);
    }
  };

  const todayInput = formatLocalDateInputValue(new Date());

  return (
    <DialogContent className="max-w-2xl" data-testid="dialog-subscription-history">
      <DialogHeader>
        <DialogTitle>Edit history</DialogTitle>
        <DialogDescription>
          Every saved change to this subscription's URL, event types, or active
          flag. Newest first — filter by who made the change or when, export to
          CSV, and load older edits as needed.
        </DialogDescription>
      </DialogHeader>

      <div
        className="text-xs text-muted-foreground font-mono break-all"
        data-testid="text-history-subscription-url"
      >
        {target.url}
      </div>

      {/* Filter bar */}
      <div className="grid gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Actor
          </Label>
          <Select value={actorFilter} onValueChange={setActorFilter}>
            <SelectTrigger
              className="h-8 text-xs"
              data-testid="select-history-actor"
            >
              <SelectValue placeholder="All actors" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_ACTORS} data-testid="option-history-actor-all">
                All actors
              </SelectItem>
              {(actorsQuery.data?.actors ?? []).map((a) => (
                <SelectItem
                  key={a.actor_user_id}
                  value={String(a.actor_user_id)}
                  data-testid={`option-history-actor-${a.actor_user_id}`}
                >
                  {a.actor_name ?? `User #${a.actor_user_id}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Quick range
          </Label>
          <div className="flex flex-wrap gap-1">
            {HISTORY_DATE_PRESETS.map((p) => (
              <Button
                key={p.id}
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-[11px]"
                data-testid={`button-history-preset-${p.id}`}
                onClick={() => applyPreset(p.id)}
              >
                {p.label}
              </Button>
            ))}
          </div>
        </div>

        <div className="space-y-1">
          <Label
            htmlFor="history-from-date"
            className="text-[11px] uppercase tracking-wide text-muted-foreground"
          >
            From
          </Label>
          <Input
            id="history-from-date"
            type="date"
            value={fromDate}
            max={toDate || todayInput}
            className="h-8 text-xs"
            data-testid="input-history-from-date"
            onChange={(e) => setFromDate(e.target.value)}
          />
        </div>

        <div className="space-y-1">
          <Label
            htmlFor="history-to-date"
            className="text-[11px] uppercase tracking-wide text-muted-foreground"
          >
            To
          </Label>
          <Input
            id="history-to-date"
            type="date"
            value={toDate}
            min={fromDate || undefined}
            max={todayInput}
            className="h-8 text-xs"
            data-testid="input-history-to-date"
            onChange={(e) => setToDate(e.target.value)}
          />
          {dateRangeBackwards ? (
            <p
              className="text-[11px] text-destructive"
              data-testid="text-history-date-range-error"
            >
              "To" date is before "From" date.
            </p>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 sm:col-span-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-[11px]"
            disabled={!hasActiveFilter}
            data-testid="button-history-clear-filters"
            onClick={clearFilters}
          >
            <X className="mr-1 h-3 w-3" /> Clear filters
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-[11px]"
            disabled={
              downloading ||
              dateRangeBackwards ||
              combinedRows.length === 0
            }
            data-testid="button-history-export-csv"
            onClick={downloadCsv}
          >
            <Download className="mr-1 h-3 w-3" />
            {downloading ? "Exporting…" : "Download CSV"}
          </Button>
        </div>
      </div>

      <div className="mt-1 max-h-[55vh] overflow-y-auto pr-1">
        {headQuery.isLoading ? (
          <p
            className="text-xs text-muted-foreground"
            data-testid="text-subscription-history-loading"
          >
            Loading history...
          </p>
        ) : headQuery.error ? (
          <p
            className="text-xs text-destructive"
            data-testid="text-subscription-history-error"
          >
            {(headQuery.error as Error).message}
          </p>
        ) : combinedRows.length === 0 ? (
          <p
            className="text-xs text-muted-foreground"
            data-testid="text-subscription-history-empty"
          >
            {hasActiveFilter
              ? "No edits match these filters."
              : "No edits recorded for this subscription yet."}
          </p>
        ) : (
          <>
            <ul className="space-y-2" data-testid="list-subscription-history">
              {combinedRows.map((a) => {
                const actor = a.actor_name
                  ?? (a.actor_user_id != null
                    ? `User #${a.actor_user_id}`
                    : "system");
                const urlChanged =
                  a.previous_url !== null &&
                  a.new_url !== null &&
                  a.previous_url !== a.new_url;
                const prevEvents = a.previous_event_types ?? [];
                const newEvents = a.new_event_types ?? [];
                const eventsChanged =
                  prevEvents.length !== newEvents.length ||
                  prevEvents.some((e, i) => e !== newEvents[i]);
                const activeChanged =
                  a.previous_active !== null &&
                  a.new_active !== null &&
                  a.previous_active !== a.new_active;
                return (
                  <li
                    key={a.id}
                    className="rounded-md border bg-muted/30 p-2 text-xs"
                    data-testid={`row-subscription-history-${a.id}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="secondary" className="text-[10px]">
                        Edited
                      </Badge>
                      <span className="text-[10px] text-muted-foreground tabular-nums">
                        {new Date(a.created_at).toLocaleString()}
                      </span>
                    </div>
                    <div className="mt-1 text-muted-foreground">
                      by{" "}
                      <span
                        className="font-medium text-foreground"
                        data-testid={`text-subscription-history-actor-${a.id}`}
                      >
                        {actor}
                      </span>
                    </div>
                    {urlChanged ? (
                      <div
                        className="mt-1.5"
                        data-testid={`row-subscription-history-url-${a.id}`}
                      >
                        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          URL
                        </div>
                        <div className="font-mono break-all line-through text-muted-foreground">
                          {a.previous_url}
                        </div>
                        <div className="font-mono break-all text-foreground">
                          {a.new_url}
                        </div>
                      </div>
                    ) : null}
                    {eventsChanged ? (
                      <div
                        className="mt-1.5"
                        data-testid={`row-subscription-history-events-${a.id}`}
                      >
                        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          Event types
                        </div>
                        <div className="flex flex-wrap gap-1 mt-0.5">
                          {prevEvents.map((e) => (
                            <Badge
                              key={`p-${e}`}
                              variant="outline"
                              className="text-[10px] line-through text-muted-foreground"
                            >
                              {e}
                            </Badge>
                          ))}
                        </div>
                        <div className="flex flex-wrap gap-1 mt-1">
                          {newEvents.map((e) => (
                            <Badge
                              key={`n-${e}`}
                              variant="outline"
                              className="text-[10px]"
                            >
                              {e}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {activeChanged ? (
                      <div
                        className="mt-1.5"
                        data-testid={`row-subscription-history-active-${a.id}`}
                      >
                        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          Active
                        </div>
                        <div className="font-mono">
                          <span className="line-through text-muted-foreground">
                            {a.previous_active ? "true" : "false"}
                          </span>
                          {" → "}
                          <span className="text-foreground">
                            {a.new_active ? "true" : "false"}
                          </span>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {hasMoreOlder ? (
              <div className="mt-3 flex justify-center">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-3 text-[11px]"
                  disabled={loadingOlder}
                  data-testid="button-history-load-older"
                  onClick={loadOlder}
                >
                  {loadingOlder ? "Loading…" : "Load older"}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>

      <DialogFooter>
        <Button
          variant="ghost"
          onClick={onClose}
          data-testid="button-close-subscription-history"
        >
          Close
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

export function SubscriptionHistoryDialog({ target, onClose }: Props) {
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {target ? (
        <SubscriptionHistoryBody
          key={target.id}
          target={target}
          onClose={onClose}
        />
      ) : null}
    </Dialog>
  );
}
