import { useMemo, useState } from "react";
import { useParams, Link } from "wouter";
import { useQuery, useMutation, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Webhook, ArrowLeft, RefreshCw, GitBranch, Globe, RotateCw, X, FileJson, Download, Copy, Terminal, ArrowUpDown, ArrowUp, ArrowDown, AlertTriangle, Clock, CheckCircle2, AlertCircle, Loader2 } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

interface Subscription {
  id: number;
  url: string;
  branch_id: number | null;
  event_types: string[];
  active: boolean;
  created_at: string;
}

interface Delivery {
  id: number;
  subscription_id: number;
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  response_code: number | null;
  last_error: string | null;
  next_attempt_at: string | null;
  delivered_at: string | null;
  created_at: string;
  request_body_bytes?: number | null;
}

interface DeliveryDetail {
  row: Delivery & {
    payload: unknown;
    request_body: string | null;
    request_body_bytes?: number | null;
    response_body: string | null;
    response_headers: Record<string, string> | null;
  };
  requestHeaders: Record<string, string>;
  requestBody: string;
  replayable: boolean;
  requestBodyTooLarge?: boolean;
  // Captured-at-write-time byte size of the outbound JSON envelope.
  // Surfaced on the headers note when the body was too large to
  // store so admins see "Body too large to replay (87 KB, cap 64 KB)"
  // instead of a generic "exceeded the configured cap" message.
  requestBodyBytes?: number | null;
  signedAtTs: number | null;
  // True when the served signedAtTs was reconstructed by the one-off
  // backfill (e.g. for rows that pre-date the signed_at_ts column)
  // rather than recorded at original send time. Body bytes are still
  // the original ones; only the `t=` component of the signature is
  // best-effort.
  signedAtTsBackfilled?: boolean;
  // Most recent per-attempt audit row, when one exists (null for
  // legacy deliveries with no recorded attempts). Carries the EXACT
  // headers + body sent on the latest manual replay/retry — which may
  // differ from the original signed bytes above when the attempt was
  // re-signed at a fresh timestamp. The drawer uses this to offer a
  // second "Copy as curl (latest attempt)" affordance.
  latestAttempt?: {
    request_headers: Record<string, string>;
    request_body: string | null;
  } | null;
}

// One row in the "Recent exports" panel — a background CSV export job.
// The list endpoint never returns the signed URL itself (the Download
// button mints a fresh one on demand), so we only track presence here.
interface ExportJob {
  id: number;
  status: "queued" | "running" | "ready" | "failed" | "expired";
  rowCount: number | null;
  byteSize: number | null;
  errorMessage: string | null;
  expiresAt: string | null;
  createdAt: string;
  hasFile: boolean;
}

// 1024-based human byte formatter; mirrors the helper used on the
// Webhooks index page so the size suffix here reads identically to
// the retention card and the bytes-held warning.
function formatBytes(n: number | null | undefined): string {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let x = v;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i++;
  }
  const decimals = i === 0 || x >= 100 ? 0 : x >= 10 ? 1 : 2;
  return `${x.toFixed(decimals)} ${units[i]}`;
}

// Build the headers-note suffix shown when the outbound body
// exceeded the configured cap. Reads the actual byte size from
// `requestBodyBytes` (new column) and the configured cap from the
// retention-stats endpoint; both are optional so the message
// degrades gracefully on legacy rows or when the stats query
// hasn't loaded yet.
function tooLargeHeadersNote(
  detail: { requestBodyBytes?: number | null } | undefined | null,
  capBytes: number | null | undefined,
): string {
  const size = detail && typeof detail.requestBodyBytes === "number" && detail.requestBodyBytes > 0
    ? formatBytes(detail.requestBodyBytes)
    : null;
  const cap = typeof capBytes === "number" && capBytes > 0
    ? formatBytes(capBytes)
    : null;
  let suffix = "";
  if (size && cap) suffix = ` (${size}, cap ${cap})`;
  else if (size) suffix = ` (${size})`;
  else if (cap) suffix = ` (cap ${cap})`;
  return `Body too large to replay${suffix} — outbound body exceeded the configured cap and wasn't stored. These headers are a fresh sample.`;
}

// UTF-8 byte length of a string, used to report the size of the
// stored outbound body when the server didn't record a byte count
// (legacy rows). Falls back to char length if TextEncoder is absent.
function utf8ByteLength(s: string): number {
  if (typeof TextEncoder !== "undefined") {
    try { return new TextEncoder().encode(s).length; } catch { /* fall through */ }
  }
  return s.length;
}

// Human-readable label for the "Payload size" metadata row in the
// delivery drawer. Prefers the server-recorded captured-at-write-time
// byte count (`requestBodyBytes`); calls out the over-cap case; falls
// back to measuring the (possibly redacted) stored body; and reports
// "Not stored" when neither a byte count nor a body is available.
function payloadSizeLabel(data: {
  requestBodyBytes?: number | null;
  requestBodyTooLarge?: boolean;
  requestBody?: string | null;
}): string {
  if (data.requestBodyTooLarge) {
    const size = typeof data.requestBodyBytes === "number" && data.requestBodyBytes > 0
      ? formatBytes(data.requestBodyBytes)
      : null;
    return size ? `Exceeded cap (${size})` : "Exceeded cap (not stored)";
  }
  if (typeof data.requestBodyBytes === "number") {
    return formatBytes(data.requestBodyBytes);
  }
  if (data.requestBody && data.requestBody.length > 0) {
    return `${formatBytes(utf8ByteLength(data.requestBody))} (approx)`;
  }
  return "Not stored";
}

// UTC ISO-8601 rendering of the epoch-second signing timestamp used as
// the `t=` component of the webhook signature. Null when the row never
// recorded one.
function signedAtUtc(signedAtTs: number | null | undefined): string | null {
  if (signedAtTs == null || !Number.isFinite(signedAtTs)) return null;
  try { return new Date(signedAtTs * 1000).toISOString(); } catch { return null; }
}

// Shell-comment prefix lines carrying the signing timestamp and
// payload size, prepended to the copy-headers / copy-curl output so an
// admin pasting either into a partner-debugging session keeps the two
// numbers they're most often asked about. `#` is a valid comment in a
// shell, so the curl command still runs verbatim.
function metadataCommentLines(signedAtTs: number | null | undefined, sizeLabel: string): string[] {
  const lines: string[] = [];
  const utc = signedAtUtc(signedAtTs);
  if (utc != null) lines.push(`# Signed at: ${utc} (t=${signedAtTs})`);
  if (sizeLabel) lines.push(`# Payload size: ${sizeLabel}`);
  return lines;
}

function formatJson(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") {
    try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; }
  }
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

interface Branch { id: number; name: string }

// One row per saved edit, surfaced in the inline Edit history card.
// previous_*/new_* are populated by the server even for fields that
// didn't change so the diff renderer can show context. Mirrors the
// shape served by GET /public-api/webhooks/:id/audit and the
// per-subscription History dialog on the list page.
interface SubscriptionAuditRow {
  id: number;
  action: string;
  previous_url: string | null;
  new_url: string | null;
  previous_event_types: string[] | null;
  new_event_types: string[] | null;
  previous_active: boolean | null;
  new_active: boolean | null;
  actor_user_id: number | null;
  actor_name: string | null;
  created_at: string;
}

const STATUS_OPTIONS = ["pending", "retry", "failed", "delivered"] as const;

// Mirrors the backend `ALLOWED_DELIVERY_DATE_FIELDS` allow-list on
// GET /public-api/webhooks/:id/deliveries (and its count/.csv
// siblings). Controls which column the From/Until bounds are applied
// against: `created_at` ("when was it queued") vs `effective`
// ("when did it actually land"). `created_at` is the server default,
// so it is treated as the no-op value and not counted as an active
// filter or sent as an explicit param.
const DATE_FIELD_OPTIONS = [
  { value: "created_at", label: "Created at" },
  { value: "effective", label: "Effective" },
] as const;
type DateFieldOption = (typeof DATE_FIELD_OPTIONS)[number]["value"];
const DEFAULT_DATE_FIELD: DateFieldOption = "created_at";

// Sortable deliveries-table columns and the `sort` query values they
// map to. Each column cycles desc -> asc -> unsorted; only one column
// sorts at a time. "" is the server default (newest-first). Mirrors
// the backend ALLOWED_DELIVERY_SORTS allow-list in
// services/public-api/webhooks.ts — keep the two in sync.
type DeliverySortColumn = "date" | "event" | "status" | "size";
type DeliverySort =
  | ""
  | "date_asc" | "date_desc"
  | "event_asc" | "event_desc"
  | "status_asc" | "status_desc"
  | "size_asc" | "size_desc";

const PAGE_SIZE = 50;
// Above this many matching rows, the Download CSV button warns the
// admin (icon + tooltip) that the export may take a while to stream.
const LARGE_EXPORT_THRESHOLD = 50_000;

function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  return authFetch(`${API}${url}`, init).then(async (r) => {
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${r.status})`);
    }
    return r.json();
  });
}

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "delivered") return "default";
  if (status === "failed") return "destructive";
  if (status === "retry") return "outline";
  return "secondary";
}

function fmtTs(ts: string | null | undefined): string {
  if (!ts) return "—";
  try { return new Date(ts).toLocaleString(); } catch { return String(ts); }
}

// Colour-coded status pill for a background export job. Each state pairs
// a lucide icon with a tone so the panel reads at a glance.
function ExportStatusBadge({ status }: { status: ExportJob["status"] }) {
  const map: Record<
    ExportJob["status"],
    { label: string; className: string; Icon: typeof Clock }
  > = {
    queued: {
      label: "Queued",
      className: "bg-amber-100 text-amber-800 hover:bg-amber-100",
      Icon: Clock,
    },
    running: {
      label: "Running",
      className: "bg-blue-100 text-blue-800 hover:bg-blue-100",
      Icon: Loader2,
    },
    ready: {
      label: "Ready",
      className: "bg-emerald-100 text-emerald-800 hover:bg-emerald-100",
      Icon: CheckCircle2,
    },
    failed: {
      label: "Failed",
      className: "bg-red-100 text-red-800 hover:bg-red-100",
      Icon: AlertCircle,
    },
    expired: {
      label: "Expired",
      className: "bg-muted text-muted-foreground hover:bg-muted",
      Icon: Clock,
    },
  };
  const { label, className, Icon } = map[status];
  return (
    <Badge variant="secondary" className={className} data-testid={`badge-export-status-${status}`}>
      <Icon className={`h-3 w-3 mr-1 ${status === "running" ? "animate-spin" : ""}`} />
      {label}
    </Badge>
  );
}

// Falls back to execCommand('copy') when navigator.clipboard isn't
// available (insecure contexts, older webviews). Throws on failure.
async function writeToClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  if (typeof document === "undefined") {
    throw new Error("Clipboard not available");
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "absolute";
  ta.style.left = "-9999px";
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(ta);
  if (!ok) throw new Error("Clipboard copy was rejected");
}

// POSIX-shell single-quote escape: wraps the value in single quotes
// and replaces any embedded single quote with the standard `'\''`
// idiom, so the result is safe to splice into a curl command line.
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// Builds a copy-pasteable curl command that reproduces the original
// outbound webhook request byte-for-byte: same URL, same headers
// (including `x-hims-signature`), same body. Intended for admins
// debugging on a call with a partner — pasting this hits the partner
// exactly as our delivery agent did, without going through the
// internal replay machinery.
function buildCurlCommand(
  url: string,
  headers: Record<string, string>,
  body: string,
): string {
  const lines = [`curl -X POST ${shellQuote(url)}`];
  for (const [k, v] of Object.entries(headers)) {
    lines.push(`  -H ${shellQuote(`${k}: ${v}`)}`);
  }
  if (body.length > 0) {
    lines.push(`  --data-binary ${shellQuote(body)}`);
  }
  return lines.join(" \\\n");
}

// Convert a `<input type="datetime-local">` value (local time, no
// timezone) to an ISO string the server can parse. Returns "" if blank.
function localToIso(local: string): string {
  if (!local) return "";
  const d = new Date(local);
  return Number.isFinite(d.getTime()) ? d.toISOString() : "";
}

export default function WebhookSubscriptionDetail() {
  const { id } = useParams<{ id: string }>();
  const subId = Number(id);
  const { user, hasRole } = useAuth();
  const isOrgAdmin = hasRole("org_admin", "super_admin");
  const { toast } = useToast();
  const qc = useQueryClient();
  // Holds the list-row context for the inline preview drawer; the
  // full delivery (headers, payload, response) is lazy-fetched.
  const [previewFor, setPreviewFor] = useState<Delivery | null>(null);
  // In-flight gate for the Download CSV button; cleared in `finally`
  // so a failed download still re-enables the button.
  const [downloadingCsv, setDownloadingCsv] = useState(false);
  // When on, the Download CSV button queues a background export job
  // (rendered to App Storage + emailed link) instead of streaming the
  // file inline. Heavy tenants use this to dodge the proxy timeout.
  const [backgroundMode, setBackgroundMode] = useState(false);
  // Per-job in-flight gate for the Recent-exports Download buttons.
  const [downloadingJobId, setDownloadingJobId] = useState<number | null>(null);

  // Active filter state (what's actually applied to the query)
  const [status, setStatus] = useState<string>("");
  const [eventType, setEventType] = useState<string>("");
  const [since, setSince] = useState<string>("");
  const [until, setUntil] = useState<string>("");
  // Which timestamp column the From/Until bounds are applied against.
  // Defaults to the server's `created_at`; switching to `effective`
  // asks "which deliveries actually landed in this window".
  const [dateField, setDateField] = useState<DateFieldOption>(DEFAULT_DATE_FIELD);

  // Server-side sort for the deliveries table. "" is the default
  // (newest-first, id-keyset paginated). Every other value is an
  // explicit column sort that the backend serves with OFFSET paging.
  // Only one column sorts at a time; clicking a new column replaces
  // whatever was active.
  const [sort, setSort] = useState<DeliverySort>("");

  // Clicking a sortable header cycles that column desc -> asc ->
  // unsorted, and resets to page 1. Clicking a different column starts
  // it at desc (clearing the previous column's sort).
  const cycleSort = (col: DeliverySortColumn) => {
    setSort((prev) => {
      const desc = `${col}_desc` as DeliverySort;
      const asc = `${col}_asc` as DeliverySort;
      return prev === desc ? asc : prev === asc ? "" : desc;
    });
    resetPaging();
  };

  // Direction arrow for a sortable column header: filled down/up when
  // this column is the active sort, faint two-way arrow otherwise.
  const sortIndicator = (col: DeliverySortColumn) =>
    sort === `${col}_desc` ? (
      <ArrowDown className="h-3 w-3" />
    ) : sort === `${col}_asc` ? (
      <ArrowUp className="h-3 w-3" />
    ) : (
      <ArrowUpDown className="h-3 w-3 opacity-40" />
    );

  // Cursor stack — push the current page's nextCursor when paging forward,
  // pop when going back. Bottom of the stack (cursor=undefined) is page 1.
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const cursor = cursors[cursors.length - 1];

  // Filter-only params shared between the JSON list query and the
  // Download CSV button — keeps the export honouring exactly what the
  // admin is currently viewing (status / event type / date range).
  // Pagination params (limit / cursor) are deliberately NOT included
  // here: the CSV streams the entire filtered set, not just one page.
  const filterParams = useMemo(() => {
    const p = new URLSearchParams();
    if (status) p.set("status", status);
    if (eventType.trim()) p.set("eventType", eventType.trim());
    const sinceIso = localToIso(since);
    const untilIso = localToIso(until);
    if (sinceIso) p.set("since", sinceIso);
    if (untilIso) p.set("until", untilIso);
    // Only send the toggle when it differs from the server default so
    // the CSV link, count, and list query all carry the same value.
    if (dateField !== DEFAULT_DATE_FIELD) p.set("dateField", dateField);
    return p.toString();
  }, [status, eventType, since, until, dateField]);

  const queryParams = useMemo(() => {
    const p = new URLSearchParams(filterParams);
    p.set("limit", String(PAGE_SIZE));
    if (sort) {
      p.set("sort", sort);
      const offset = (cursors.length - 1) * PAGE_SIZE;
      if (offset > 0) p.set("offset", String(offset));
    } else {
      if (cursor != null) p.set("cursor", String(cursor));
    }
    return p.toString();
  }, [filterParams, cursor, sort, cursors.length]);

  const detail = useQuery<{
    subscription: Subscription; rows: Delivery[]; nextCursor: number | null;
  }>({
    queryKey: ["public-api-webhook-detail", subId, queryParams],
    queryFn: () => jsonFetch(`/public-api/webhooks/${subId}/deliveries?${queryParams}`),
    enabled: Number.isInteger(subId) && subId > 0,
    // Live feel: poll every 5s on the first page only — older pages
    // are static enough that polling them just wastes round trips and
    // would also reset the page if rows shifted.
    refetchInterval: cursor == null ? 5_000 : false,
    placeholderData: keepPreviousData,
  });

  // Cheap COUNT(*) of the rows the Download CSV button would export,
  // sharing the exact filterParams so it tracks status / event type /
  // date-range changes. Lets admins see "(~1,247 rows)" before
  // committing to a potentially multi-minute export.
  const countQuery = useQuery<{ count: number }>({
    queryKey: ["public-api-webhook-deliveries-count", subId, filterParams],
    queryFn: () => jsonFetch<{ count: number }>(
      `/public-api/webhooks/${subId}/deliveries/count${filterParams ? `?${filterParams}` : ""}`,
    ),
    enabled: Number.isInteger(subId) && subId > 0,
    placeholderData: keepPreviousData,
  });
  const matchingCount = countQuery.data?.count;

  const branchesQuery = useQuery<Branch[]>({
    queryKey: ["admin-branches"],
    queryFn: () => jsonFetch<Branch[]>("/admin/branches"),
    enabled: isOrgAdmin,
  });

  const branches = useMemo<Branch[]>(() => {
    if (isOrgAdmin) return branchesQuery.data ?? [];
    if (user?.branchId != null) return [{ id: user.branchId, name: user.branchName ?? `Branch #${user.branchId}` }];
    return [];
  }, [isOrgAdmin, branchesQuery.data, user?.branchId, user?.branchName]);

  // Fetches the heavy per-delivery data on demand when the drawer opens.
  const detailQuery = useQuery<DeliveryDetail>({
    queryKey: ["public-api-webhook-delivery", previewFor?.id ?? null],
    queryFn: () => jsonFetch<DeliveryDetail>(
      `/public-api/webhooks/deliveries/${previewFor!.id}`,
    ),
    enabled: previewFor !== null && Number.isInteger(previewFor.id) && previewFor.id > 0,
  });

  // Per-edit audit trail for this subscription so an admin reviewing
  // a single webhook in detail can see who changed its URL, event
  // types, or active flag — without bouncing back to the list page's
  // History dialog. RBAC matches GET /webhooks/:id; the endpoint
  // 404s out-of-scope subscriptions just like the detail query above.
  const auditQuery = useQuery<{ rows: SubscriptionAuditRow[] }>({
    queryKey: ["public-api-webhook-subscription-audit", subId],
    queryFn: () => jsonFetch<{ rows: SubscriptionAuditRow[] }>(
      `/public-api/webhooks/${subId}/audit`,
    ),
    enabled: Number.isInteger(subId) && subId > 0,
  });

  // Pulls the configured outbound-body cap so the drawer can render
  // "Body too large to replay (87 KB, cap 64 KB)" without hard-coding
  // the cap. Org-scoped & cheap; only the requestBodyMaxBytes field
  // is consumed here.
  const retentionStatsQuery = useQuery<{ requestBodyMaxBytes?: number }>({
    queryKey: ["public-api-webhook-retention-stats"],
    queryFn: () => jsonFetch("/public-api/webhooks/retention-stats"),
    staleTime: 60_000,
  });

  // Triggers a browser download of the filtered delivery feed using
  // the same filterParams as the JSON list query.
  async function downloadCsv(): Promise<void> {
    if (downloadingCsv) return;
    setDownloadingCsv(true);
    try {
      const path = `/public-api/webhooks/${subId}/deliveries.csv${
        filterParams ? `?${filterParams}` : ""
      }`;
      const r = await authFetch(`${API}${path}`);
      if (!r.ok) {
        let msg: string;
        try {
          const body = await r.json();
          msg = body?.error || `Request failed (${r.status})`;
        } catch {
          msg = `Request failed (${r.status})`;
        }
        throw new Error(msg);
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const stamp = new Date().toISOString().slice(0, 10);
      a.download = `webhook-${subId}-deliveries-${stamp}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast({
        title: "Failed to export CSV",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setDownloadingCsv(false);
    }
  }

  // Recent background export jobs for this subscription. Polls while any
  // job is still queued/running so the panel flips to "ready" without a
  // manual refresh; goes quiet once everything has settled.
  const exportJobsQuery = useQuery<{ jobs: ExportJob[] }, Error, { jobs: ExportJob[] }>({
    queryKey: ["public-api-webhook-exports", subId],
    queryFn: () => jsonFetch<{ jobs: ExportJob[] }>(
      `/public-api/webhooks/${subId}/exports`,
    ),
    // Normalise any unexpected shape to a guaranteed { jobs: [] } so the
    // panel never crashes on a malformed / empty response.
    select: (raw) => ({ jobs: Array.isArray(raw?.jobs) ? raw.jobs : [] }),
    enabled: Number.isInteger(subId) && subId > 0,
    refetchInterval: (q) => {
      const jobs = q.state.data?.jobs ?? [];
      return jobs.some((j) => j.status === "queued" || j.status === "running")
        ? 4_000
        : false;
    },
  });

  // Queues a background CSV export honouring the current filters, then
  // optimistically refreshes the Recent-exports panel.
  const createExportMutation = useMutation({
    mutationFn: () => jsonFetch<{ job: ExportJob }>(
      `/public-api/webhooks/${subId}/exports${filterParams ? `?${filterParams}` : ""}`,
      { method: "POST" },
    ),
    onSuccess: () => {
      toast({
        title: "Export queued",
        description:
          "We're building your CSV in the background. You'll get an email with a download link when it's ready, and it'll appear in Recent exports below.",
      });
      void qc.invalidateQueries({ queryKey: ["public-api-webhook-exports", subId] });
    },
    onError: (e) => {
      toast({
        title: "Couldn't queue export",
        description: (e as Error).message,
        variant: "destructive",
      });
    },
  });

  // Click handler for the Download CSV button — routes to either the
  // inline stream or the background queue depending on the toggle.
  function handleDownloadClick(): void {
    if (backgroundMode) {
      if (!createExportMutation.isPending) createExportMutation.mutate();
    } else {
      void downloadCsv();
    }
  }

  // Mints a fresh signed URL for a ready job and opens it in a new tab.
  async function downloadExportJob(jobId: number): Promise<void> {
    if (downloadingJobId != null) return;
    setDownloadingJobId(jobId);
    try {
      const r = await jsonFetch<{ url: string }>(
        `/public-api/webhooks/${subId}/exports/${jobId}/download`,
      );
      if (!r?.url) throw new Error("No download URL returned");
      window.open(r.url, "_blank", "noopener,noreferrer");
    } catch (e) {
      toast({
        title: "Couldn't get download link",
        description: (e as Error).message,
        variant: "destructive",
      });
      void qc.invalidateQueries({ queryKey: ["public-api-webhook-exports", subId] });
    } finally {
      setDownloadingJobId(null);
    }
  }

  function copyBlock(label: string, text: string) {
    void (async () => {
      try {
        await writeToClipboard(text);
        toast({ title: `${label} copied to clipboard` });
      } catch (e) {
        toast({
          title: `Couldn't copy ${label.toLowerCase()}`,
          description: e instanceof Error ? e.message : "Clipboard unavailable in this browser.",
          variant: "destructive",
        });
      }
    })();
  }

  const redeliver = useMutation({
    mutationFn: (deliveryId: number) =>
      jsonFetch<{ ok: true }>(`/public-api/webhooks/deliveries/${deliveryId}/redeliver`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["public-api-webhook-detail", subId] });
      qc.invalidateQueries({ queryKey: ["public-api-webhook-deliveries"] });
      toast({ title: "Re-queued for delivery" });
    },
    onError: (e: Error) => toast({ title: "Failed to re-queue", description: e.message, variant: "destructive" }),
  });

  // Reset to page 1 whenever a filter changes.
  function resetPaging() {
    setCursors([undefined]);
  }

  function clearAllFilters() {
    setStatus("");
    setEventType("");
    setSince("");
    setUntil("");
    setDateField(DEFAULT_DATE_FIELD);
    setSort("");
    resetPaging();
  }

  const hasActiveFilters = !!(
    status || eventType.trim() || since || until ||
    dateField !== DEFAULT_DATE_FIELD || sort
  );
  const pageNumber = cursors.length;

  if (detail.isLoading && !detail.data) {
    return <div className="p-8 text-sm text-muted-foreground">Loading subscription…</div>;
  }
  if (detail.isError && !detail.data) {
    return (
      <div className="p-8 max-w-3xl space-y-4">
        <Link href="/admin/webhooks" className="text-sm text-muted-foreground inline-flex items-center gap-1" data-testid="link-back-webhooks">
          <ArrowLeft className="h-4 w-4" /> Back to subscriptions
        </Link>
        <p className="text-sm text-destructive" data-testid="text-detail-error">
          {(detail.error as Error)?.message ?? "Subscription not found."}
        </p>
      </div>
    );
  }

  const sub = detail.data!.subscription;
  const deliveries = detail.data!.rows;
  const nextCursor = detail.data!.nextCursor;
  const branchName = sub.branch_id == null
    ? null
    : (branches.find((b) => b.id === sub.branch_id)?.name ?? `Branch #${sub.branch_id}`);

  return (
    <div className="p-8 max-w-6xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <Link href="/admin/webhooks" className="text-sm text-muted-foreground inline-flex items-center gap-1" data-testid="link-back-webhooks">
            <ArrowLeft className="h-4 w-4" /> Back to subscriptions
          </Link>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2 mt-2">
            <Webhook className="h-6 w-6" /> Subscription #{sub.id}
          </h1>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => detail.refetch()}
          disabled={detail.isFetching}
          data-testid="button-refresh-deliveries"
        >
          <RefreshCw className={`h-4 w-4 mr-1 ${detail.isFetching ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <div>
            <div className="text-xs uppercase text-muted-foreground">URL</div>
            <div className="font-mono text-xs break-all" data-testid="text-sub-url">{sub.url}</div>
          </div>
          <div>
            <div className="text-xs uppercase text-muted-foreground">Scope</div>
            <div data-testid="text-sub-branch">
              {branchName == null ? (
                <Badge variant="secondary" className="gap-1"><Globe className="h-3 w-3" /> All branches</Badge>
              ) : (
                <Badge variant="outline" className="gap-1"><GitBranch className="h-3 w-3" /> {branchName}</Badge>
              )}
            </div>
          </div>
          <div>
            <div className="text-xs uppercase text-muted-foreground">Status</div>
            <Badge variant={sub.active ? "default" : "secondary"} data-testid="badge-sub-status">
              {sub.active ? "active" : "inactive"}
            </Badge>
          </div>
          <div>
            <div className="text-xs uppercase text-muted-foreground">Created</div>
            <div>{fmtTs(sub.created_at)}</div>
          </div>
          <div className="md:col-span-2">
            <div className="text-xs uppercase text-muted-foreground">Subscribed events</div>
            <div className="flex flex-wrap gap-1 mt-1">
              {(sub.event_types ?? []).map((e) => (
                <Badge key={e} variant="outline" className="text-xs">{e}</Badge>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Edit history</CardTitle>
          <CardDescription>
            Every saved change to this subscription's URL, event types, or active flag.
            Newest first. Up to the last 200 edits.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {auditQuery.isLoading ? (
            <p
              className="text-xs text-muted-foreground"
              data-testid="text-subscription-history-loading"
            >
              Loading history…
            </p>
          ) : auditQuery.error ? (
            <p
              className="text-xs text-destructive"
              data-testid="text-subscription-history-error"
            >
              {(auditQuery.error as Error).message}
            </p>
          ) : (auditQuery.data?.rows?.length ?? 0) === 0 ? (
            <p
              className="text-xs text-muted-foreground"
              data-testid="text-subscription-history-empty"
            >
              No edits recorded for this subscription yet.
            </p>
          ) : (
            <ul
              className="space-y-2 max-h-[60vh] overflow-y-auto pr-1"
              data-testid="list-subscription-history"
            >
              {auditQuery.data!.rows.map((a) => {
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
                        {fmtTs(a.created_at)}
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
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Deliveries</CardTitle>
          <CardDescription>
            Filter by status, event type, or date range. Failed deliveries can be re-queued for another attempt.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Filter controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="space-y-1">
              <Label htmlFor="filter-status" className="text-xs">Status</Label>
              <Select
                value={status || "__all__"}
                onValueChange={(v) => { setStatus(v === "__all__" ? "" : v); resetPaging(); }}
              >
                <SelectTrigger id="filter-status" data-testid="select-filter-status">
                  <SelectValue placeholder="All statuses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All statuses</SelectItem>
                  {STATUS_OPTIONS.map((s) => (
                    <SelectItem key={s} value={s} data-testid={`option-status-${s}`}>{s}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="filter-event-type" className="text-xs">Event type contains</Label>
              <Input
                id="filter-event-type"
                value={eventType}
                onChange={(e) => { setEventType(e.target.value); resetPaging(); }}
                placeholder="e.g. patient."
                data-testid="input-filter-event-type"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="filter-since" className="text-xs">From</Label>
              <Input
                id="filter-since"
                type="datetime-local"
                value={since}
                onChange={(e) => { setSince(e.target.value); resetPaging(); }}
                data-testid="input-filter-since"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="filter-until" className="text-xs">To</Label>
              <Input
                id="filter-until"
                type="datetime-local"
                value={until}
                onChange={(e) => { setUntil(e.target.value); resetPaging(); }}
                data-testid="input-filter-until"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="filter-date-field" className="text-xs">Bucket by</Label>
              <Select
                value={dateField}
                onValueChange={(v) => { setDateField(v as DateFieldOption); resetPaging(); }}
              >
                <SelectTrigger id="filter-date-field" data-testid="select-filter-date-field">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DATE_FIELD_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value} data-testid={`option-date-field-${o.value}`}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={clearAllFilters}
                disabled={!hasActiveFilters}
                data-testid="button-clear-filters"
              >
                <X className="h-4 w-4 mr-1" />
                Clear
              </Button>
              <div className="flex items-center gap-2 px-2" title="Build the CSV in the background and email a download link — best for very large exports that would otherwise time out.">
                <Switch
                  id="export-background-mode"
                  checked={backgroundMode}
                  onCheckedChange={setBackgroundMode}
                  data-testid="switch-export-background"
                />
                <Label htmlFor="export-background-mode" className="text-xs whitespace-nowrap cursor-pointer">
                  Run as background job
                </Label>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={handleDownloadClick}
                disabled={backgroundMode ? createExportMutation.isPending : downloadingCsv}
                title={
                  backgroundMode
                    ? "Queue a background export and email a download link when it's ready"
                    : matchingCount != null && matchingCount > LARGE_EXPORT_THRESHOLD
                      ? `This export has ~${matchingCount.toLocaleString()} rows and may take a while to download.`
                      : hasActiveFilters
                        ? "Export the currently-filtered deliveries as CSV"
                        : "Export every delivery for this subscription as CSV"
                }
                data-testid="button-download-deliveries-csv"
              >
                <Download className="h-4 w-4 mr-1" />
                {backgroundMode
                  ? (createExportMutation.isPending ? "Queuing…" : "Queue export")
                  : downloadingCsv
                    ? "Downloading…"
                    : matchingCount != null
                      ? `Download CSV (~${matchingCount.toLocaleString()} ${matchingCount === 1 ? "row" : "rows"})`
                      : "Download CSV"}
                {!backgroundMode && matchingCount != null && matchingCount > LARGE_EXPORT_THRESHOLD ? (
                  <span
                    className="ml-1 inline-flex items-center text-amber-600"
                    data-testid="text-large-export-warning"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                  </span>
                ) : null}
              </Button>
            </div>
          </div>

          {deliveries.length === 0 ? (
            <>
              <p className="text-sm text-muted-foreground text-center py-8" data-testid="text-no-deliveries">
                {hasActiveFilters
                  ? "No deliveries match these filters."
                  : pageNumber > 1
                    ? "No more deliveries on this page."
                    : "No deliveries recorded for this subscription yet."}
              </p>
              {/* Always offer a way back to newer pages, even when the
                  current cursor lands on an empty page (can happen if
                  rows older than the cursor were filtered out). */}
              {pageNumber > 1 ? (
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCursors((c) => (c.length > 1 ? c.slice(0, -1) : c))}
                    disabled={detail.isFetching}
                    data-testid="button-prev-page"
                  >
                    Newer
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <div className="overflow-x-auto -mx-6">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                    <tr>
                      <th
                        className="text-left font-medium px-4 py-2 cursor-pointer select-none hover:text-foreground"
                        onClick={() => cycleSort("date")}
                        data-testid="th-when"
                      >
                        <span className="inline-flex items-center gap-1">
                          When
                          {sortIndicator("date")}
                        </span>
                      </th>
                      <th
                        className="text-left font-medium px-4 py-2 cursor-pointer select-none hover:text-foreground"
                        onClick={() => cycleSort("event")}
                        data-testid="th-event-type"
                      >
                        <span className="inline-flex items-center gap-1">
                          Event type
                          {sortIndicator("event")}
                        </span>
                      </th>
                      <th className="text-left font-medium px-4 py-2">Event id</th>
                      <th
                        className="text-left font-medium px-4 py-2 cursor-pointer select-none hover:text-foreground"
                        onClick={() => cycleSort("status")}
                        data-testid="th-status"
                      >
                        <span className="inline-flex items-center gap-1">
                          Status
                          {sortIndicator("status")}
                        </span>
                      </th>
                      <th className="text-right font-medium px-4 py-2">Attempts</th>
                      <th className="text-right font-medium px-4 py-2">HTTP</th>
                      <th
                        className="text-right font-medium px-4 py-2 cursor-pointer select-none hover:text-foreground"
                        onClick={() => cycleSort("size")}
                        data-testid="th-payload-size"
                      >
                        <span className="inline-flex items-center gap-1 justify-end">
                          Payload size
                          {sortIndicator("size")}
                        </span>
                      </th>
                      <th className="text-left font-medium px-4 py-2">Next attempt</th>
                      <th className="text-left font-medium px-4 py-2">Last error</th>
                      <th className="text-right font-medium px-4 py-2"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {deliveries.map((d) => {
                      const canRedeliver = sub.active && d.status === "failed";
                      return (
                        <tr
                          key={d.id}
                          className="border-t align-top cursor-pointer hover:bg-muted/40"
                          onClick={() => setPreviewFor(d)}
                          data-testid={`row-delivery-${d.id}`}
                        >
                          <td className="px-4 py-2 text-xs text-muted-foreground whitespace-nowrap">
                            {fmtTs(d.created_at)}
                          </td>
                          <td className="px-4 py-2 font-mono text-xs">{d.event_type}</td>
                          <td className="px-4 py-2 font-mono text-xs break-all">{d.event_id}</td>
                          <td className="px-4 py-2">
                            <Badge variant={statusVariant(d.status)} className="text-xs" data-testid={`badge-status-${d.id}`}>
                              {d.status}
                            </Badge>
                          </td>
                          <td className="px-4 py-2 text-right" data-testid={`cell-attempts-${d.id}`}>{d.attempts}</td>
                          <td className="px-4 py-2 text-right text-xs" data-testid={`cell-response-${d.id}`}>
                            {d.response_code ?? "—"}
                          </td>
                          <td className="px-4 py-2 text-right text-xs font-mono whitespace-nowrap" data-testid={`cell-payload-size-${d.id}`}>
                            {formatBytes(d.request_body_bytes)}
                          </td>
                          <td className="px-4 py-2 text-xs text-muted-foreground whitespace-nowrap">
                            {fmtTs(d.next_attempt_at)}
                          </td>
                          <td className="px-4 py-2 text-xs text-destructive max-w-[24rem] break-words" data-testid={`cell-error-${d.id}`}>
                            {d.last_error ?? "—"}
                          </td>
                          <td className="px-4 py-2 text-right">
                            <div className="flex items-center justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setPreviewFor(d)}
                                data-testid={`button-view-payload-${d.id}`}
                              >
                                <FileJson className="h-3.5 w-3.5 mr-1" />
                                View payload
                              </Button>
                              {canRedeliver ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => redeliver.mutate(d.id)}
                                  disabled={redeliver.isPending}
                                  data-testid={`button-redeliver-${d.id}`}
                                >
                                  <RotateCw className="h-3.5 w-3.5 mr-1" />
                                  Redeliver
                                </Button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between pt-2">
                <p className="text-xs text-muted-foreground" data-testid="text-page-info">
                  Page {pageNumber} · Showing {deliveries.length} {deliveries.length === 1 ? "delivery" : "deliveries"}
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCursors((c) => (c.length > 1 ? c.slice(0, -1) : c))}
                    disabled={pageNumber === 1 || detail.isFetching}
                    data-testid="button-prev-page"
                  >
                    Newer
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (nextCursor != null) setCursors((c) => [...c, nextCursor]);
                    }}
                    disabled={nextCursor == null || detail.isFetching}
                    data-testid="button-next-page"
                  >
                    Older
                  </Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card data-testid="card-recent-exports">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Download className="h-5 w-5" />
                Recent exports
              </CardTitle>
              <CardDescription>
                Background CSV exports you've queued for this subscription.
                Ready files stay downloadable until they expire.
              </CardDescription>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void exportJobsQuery.refetch()}
              disabled={exportJobsQuery.isFetching}
              data-testid="button-refresh-exports"
            >
              <RefreshCw className={`h-4 w-4 mr-1 ${exportJobsQuery.isFetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {exportJobsQuery.isLoading ? (
            <p className="text-xs text-muted-foreground py-4" data-testid="text-exports-loading">
              Loading exports…
            </p>
          ) : exportJobsQuery.isError ? (
            <p className="text-xs text-destructive py-4" data-testid="text-exports-error">
              Couldn't load exports: {(exportJobsQuery.error as Error)?.message ?? "unknown error"}
            </p>
          ) : (exportJobsQuery.data?.jobs.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8" data-testid="text-no-exports">
              No background exports yet. Turn on "Run as background job" above and queue one.
            </p>
          ) : (
            <ul className="divide-y" data-testid="list-recent-exports">
              {exportJobsQuery.data!.jobs.map((job) => (
                <li
                  key={job.id}
                  className="flex items-center justify-between gap-3 py-3"
                  data-testid={`row-export-${job.id}`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <ExportStatusBadge status={job.status} />
                      <span className="text-xs text-muted-foreground">
                        {fmtTs(job.createdAt)}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground truncate">
                      {job.status === "ready" || job.status === "expired" ? (
                        <>
                          {job.rowCount != null ? `${job.rowCount.toLocaleString()} rows` : "—"}
                          {job.byteSize != null ? ` · ${formatBytes(job.byteSize)}` : ""}
                          {job.status === "ready" && job.expiresAt
                            ? ` · expires ${fmtTs(job.expiresAt)}`
                            : job.status === "expired"
                              ? " · link expired"
                              : ""}
                        </>
                      ) : job.status === "failed" ? (
                        <span className="text-destructive">
                          {job.errorMessage ?? "Export failed"}
                        </span>
                      ) : (
                        "Working on it…"
                      )}
                    </div>
                  </div>
                  {job.status === "ready" && job.hasFile ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void downloadExportJob(job.id)}
                      disabled={downloadingJobId === job.id}
                      data-testid={`button-download-export-${job.id}`}
                    >
                      <Download className="h-4 w-4 mr-1" />
                      {downloadingJobId === job.id ? "Opening…" : "Download"}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Sheet open={previewFor != null} onOpenChange={(open) => { if (!open) setPreviewFor(null); }}>
        <SheetContent side="right" className="w-full sm:max-w-2xl overflow-y-auto">
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2">
              <FileJson className="h-5 w-5" />
              Delivery payload
            </SheetTitle>
            <SheetDescription>
              {previewFor ? (
                <>
                  <span className="font-mono text-xs break-all">{previewFor.event_id}</span>
                  {" · "}
                  <span className="font-mono text-xs">{previewFor.event_type}</span>
                </>
              ) : null}
            </SheetDescription>
          </SheetHeader>
          {previewFor ? (
            <div className="mt-6 space-y-6">
              {detailQuery.isLoading && !detailQuery.data ? (
                <p className="text-xs text-muted-foreground" data-testid="text-detail-loading">
                  Loading delivery…
                </p>
              ) : detailQuery.isError && !detailQuery.data ? (
                <p className="text-xs text-destructive" data-testid="text-detail-error">
                  Couldn't load this delivery: {(detailQuery.error as Error)?.message ?? "unknown error"}
                </p>
              ) : detailQuery.data ? (() => {
                const data = detailQuery.data;
                const payloadText = formatJson(data.row.payload);
                const headersText = Object.entries(data.requestHeaders)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join("\n");
                const requestBodyText = data.requestBody && data.requestBody.length > 0
                  ? (formatJson(data.requestBody) || data.requestBody)
                  : "";
                const responseBodyText = data.row.response_body && data.row.response_body.length > 0
                  ? (formatJson(data.row.response_body) || data.row.response_body)
                  : "";
                const responseHeadersText = data.row.response_headers
                  ? Object.entries(data.row.response_headers)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join("\n")
                  : "";
                const sizeLabel = payloadSizeLabel(data);
                const signedAtIso = signedAtUtc(data.signedAtTs);
                const metaComments = metadataCommentLines(data.signedAtTs, sizeLabel);
                return (
                <>
                  <div
                    className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-md border bg-muted/30 p-3 text-xs"
                    data-testid={`metadata-strip-${previewFor.id}`}
                  >
                    <div>
                      <div className="text-xs uppercase text-muted-foreground">Signed at</div>
                      {signedAtIso != null ? (
                        <div data-testid={`text-signed-at-${previewFor.id}`}>
                          <span className="font-mono break-all">{signedAtIso}</span>
                          <span className="text-muted-foreground"> · t={data.signedAtTs}</span>
                          {data.signedAtTsBackfilled ? (
                            <span className="text-muted-foreground"> (reconstructed)</span>
                          ) : null}
                        </div>
                      ) : (
                        <div className="text-muted-foreground" data-testid={`text-signed-at-${previewFor.id}`}>
                          Not recorded
                        </div>
                      )}
                    </div>
                    <div>
                      <div className="text-xs uppercase text-muted-foreground">Payload size</div>
                      <div className="font-mono" data-testid={`text-payload-size-${previewFor.id}`}>
                        {sizeLabel}
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-2 gap-2">
                      <div className="text-xs uppercase text-muted-foreground">
                        Event payload
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => copyBlock("Event payload", payloadText)}
                        disabled={!payloadText}
                        data-testid={`button-copy-event-payload-${previewFor.id}`}
                      >
                        <Copy className="h-3 w-3 mr-1" />
                        Copy
                      </Button>
                    </div>
                    <pre
                      className="text-xs bg-muted/50 rounded-md p-3 overflow-auto max-h-[40vh] font-mono whitespace-pre-wrap break-all"
                      data-testid={`pre-event-payload-${previewFor.id}`}
                    >
                      {payloadText || "—"}
                    </pre>
                    <p className="text-[10px] text-muted-foreground mt-1">
                      Sensitive field values (e.g. <code>password</code>, <code>token</code>, <code>apiKey</code>) are replaced with <code>[redacted]</code> before display.
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-2 gap-2">
                      <div className="text-xs uppercase text-muted-foreground">
                        Request headers {data.replayable ? "(original)" : "(sample)"}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => copyBlock(
                          "Request headers",
                          metaComments.length ? [...metaComments, headersText].join("\n") : headersText,
                        )}
                        disabled={!headersText}
                        data-testid={`button-copy-request-headers-${previewFor.id}`}
                      >
                        <Copy className="h-3 w-3 mr-1" />
                        Copy
                      </Button>
                    </div>
                    <pre
                      className="text-xs bg-muted/50 rounded-md p-3 overflow-auto max-h-48 font-mono whitespace-pre-wrap break-all"
                      data-testid={`pre-request-headers-${previewFor.id}`}
                    >
{headersText}
                    </pre>
                    <p className="text-[10px] text-muted-foreground mt-1">
                      {data.replayable && data.signedAtTs != null
                        ? data.signedAtTsBackfilled
                          ? `Reconstructed signature — the t=${data.signedAtTs} value was recovered from this row's delivery / created timestamp because the delivery pre-dates the signed_at_ts column. Body bytes are the original.`
                          : `Original signature, recomputed from t=${data.signedAtTs}.`
                        : data.requestBodyTooLarge
                          ? tooLargeHeadersNote(data, retentionStatsQuery.data?.requestBodyMaxBytes)
                          : "No original signed bytes on file — these headers are a fresh sample."}
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
                      <div className="text-xs uppercase text-muted-foreground">
                        Outbound request body {data.replayable ? "(original)" : ""}
                      </div>
                      <div className="flex items-center gap-2">
                        {data.replayable ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            onClick={() => copyBlock(
                              "curl command",
                              [
                                ...metaComments,
                                buildCurlCommand(sub.url, data.requestHeaders, data.requestBody),
                              ].join("\n"),
                            )}
                            data-testid={`button-copy-as-curl-${previewFor.id}`}
                            title="Copy a curl command that reproduces the original signed request byte-for-byte"
                          >
                            <Terminal className="h-3 w-3 mr-1" />
                            Copy as curl
                          </Button>
                        ) : null}
                        {data.latestAttempt &&
                        Object.keys(data.latestAttempt.request_headers).length > 0 ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            onClick={() => copyBlock(
                              "curl command",
                              buildCurlCommand(
                                sub.url,
                                data.latestAttempt!.request_headers,
                                data.latestAttempt!.request_body ?? "",
                              ),
                            )}
                            data-testid={`button-copy-as-curl-latest-attempt-${previewFor.id}`}
                            title="Copy a curl command using the headers actually sent on the most recent replay attempt (re-signed at a fresh timestamp), not the original signed bytes"
                          >
                            <Terminal className="h-3 w-3 mr-1" />
                            Copy as curl (latest attempt)
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          onClick={() => copyBlock("Request body", requestBodyText)}
                          disabled={!requestBodyText}
                          data-testid={`button-copy-request-body-${previewFor.id}`}
                        >
                          <Copy className="h-3 w-3 mr-1" />
                          Copy
                        </Button>
                      </div>
                    </div>
                    {data.replayable ? (
                      <>
                        {requestBodyText ? (
                          <pre
                            className="text-xs bg-muted/50 rounded-md p-3 overflow-auto max-h-48 font-mono whitespace-pre-wrap break-all"
                            data-testid={`pre-request-body-${previewFor.id}`}
                          >
                            {requestBodyText}
                          </pre>
                        ) : (
                          <p
                            className="text-xs text-muted-foreground italic"
                            data-testid={`text-empty-request-body-${previewFor.id}`}
                          >
                            Original request body was captured but empty (zero bytes).
                            The curl command above reproduces the request without a body.
                          </p>
                        )}
                        <p className="text-[10px] text-muted-foreground mt-1">
                          The exact bytes we POSTed to the partner. Sensitive field
                          values are redacted before display, but the
                          {" "}<em>signature</em> in the headers is recomputed against
                          the un-redacted bytes the partner actually saw.
                        </p>
                      </>
                    ) : (
                      <p
                        className="text-xs text-muted-foreground italic"
                        data-testid={`text-original-bytes-unavailable-${previewFor.id}`}
                      >
                        {data.requestBodyTooLarge
                          ? "Original request bytes not available — this delivery's outbound body exceeded the configured cap and was not stored."
                          : "Original request bytes not available — this is a legacy delivery from before byte-exact storage was enabled, so it can't be reproduced exactly."}
                      </p>
                    )}
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-2 gap-2">
                      <div className="text-xs uppercase text-muted-foreground">
                        Last response
                        {data.row.response_code != null ? (
                          <span className="ml-2 font-mono normal-case text-foreground" data-testid={`text-response-code-${previewFor.id}`}>
                            HTTP {data.row.response_code}
                          </span>
                        ) : null}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => copyBlock("Response body", responseBodyText)}
                        disabled={!responseBodyText}
                        data-testid={`button-copy-response-${previewFor.id}`}
                      >
                        <Copy className="h-3 w-3 mr-1" />
                        Copy
                      </Button>
                    </div>
                    {responseBodyText ? (
                      <pre
                        className="text-xs bg-muted/50 rounded-md p-3 overflow-auto max-h-[40vh] font-mono whitespace-pre-wrap break-all"
                        data-testid={`pre-response-${previewFor.id}`}
                      >
                        {responseBodyText}
                      </pre>
                    ) : (
                      <p className="text-xs text-muted-foreground" data-testid={`text-no-response-${previewFor.id}`}>
                        No response body recorded for this attempt.
                      </p>
                    )}
                    {responseHeadersText ? (
                      <details className="mt-2" data-testid={`details-response-headers-${previewFor.id}`}>
                        <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                          Show {Object.keys(data.row.response_headers!).length} response header{Object.keys(data.row.response_headers!).length === 1 ? "" : "s"}
                        </summary>
                        <div className="mt-1 flex justify-end">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            onClick={() => copyBlock("Response headers", responseHeadersText)}
                            data-testid={`button-copy-response-headers-${previewFor.id}`}
                          >
                            <Copy className="h-3 w-3 mr-1" />
                            Copy
                          </Button>
                        </div>
                        <pre className="mt-1 text-xs bg-muted/50 rounded-md p-3 overflow-auto max-h-40 font-mono whitespace-pre-wrap break-all">
                          {responseHeadersText}
                        </pre>
                      </details>
                    ) : null}
                    {data.row.last_error ? (
                      <div className="mt-3">
                        <div className="text-xs uppercase text-muted-foreground mb-1">Last error</div>
                        <p className="text-xs text-destructive break-words" data-testid={`text-drawer-error-${previewFor.id}`}>
                          {data.row.last_error}
                        </p>
                      </div>
                    ) : null}
                  </div>
                </>
                );
              })() : null}
            </div>
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}
