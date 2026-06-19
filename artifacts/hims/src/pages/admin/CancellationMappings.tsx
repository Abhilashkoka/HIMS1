import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useQuery,
  useMutation,
  useQueryClient,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import { authFetch } from "@/lib/authFetch";
import { useToast } from "@/hooks/use-toast";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Tags,
  Plus,
  Trash2,
  Pencil,
  Check,
  X,
  Download,
  Upload,
  ClipboardPaste,
  ClipboardCopy,
  Inbox,
  ArrowRight,
  ListChecks,
  FileText,
  Lightbulb,
} from "lucide-react";
import { Link } from "wouter";

const API = import.meta.env.VITE_API_URL || "/api";

interface Mapping {
  id: number;
  org_id: number;
  phrase: string;
  category: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

interface ListResponse {
  rows: Mapping[];
  builtinCategories: readonly string[];
}

interface UnmappedReasonHint {
  kind: "mapping" | "builtin";
  phrase: string;
  category: string;
  distance: number;
  mappingId?: number;
}

interface UnmappedReason {
  reason: string;
  count: number;
  lastSeenAt: string;
  hint?: UnmappedReasonHint;
}

interface UnmappedResponse {
  rows: UnmappedReason[];
  days: number;
  limit: number;
}

interface MappingUsageStat {
  mappingId: number;
  count: number;
  lastMatchedAt: string | null;
}

interface MappingUsageResponse {
  rows: MappingUsageStat[];
  days: number;
}

// Task #878 — drill-down behind the Usage badge in the Active mappings
// table. Mirrors the API shape returned by
// `GET /public-api/cancellation-mappings/:id/matched-bills`.
interface MatchedBillRow {
  id: number;
  billNumber: string | null;
  patientId: number | null;
  patientName: string | null;
  patientMrn: string | null;
  branchId: number | null;
  branchName: string | null;
  netAmount: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
}

interface MatchedBillsResponse {
  mapping: { id: number; phrase: string; category: string };
  rows: MatchedBillRow[];
  // Task #928 — only populated on the first page; null on
  // subsequent "Load more" pages so we don't pay for a redundant
  // COUNT every time. The UI keeps the value from the first page.
  totalCount: number | null;
  // Task #928 — opaque cursor for the next page, null when the
  // current page is the last one. Pass back verbatim.
  nextCursor: string | null;
  days: number;
  limit: number;
}

function formatBillDate(iso: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Date(t).toLocaleString();
}

function formatAmount(raw: string | null): string {
  if (raw == null || raw === "") return "—";
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  // Indian Rupee — same locale used elsewhere in the admin pages; we
  // intentionally don't pull in a heavyweight i18n dep just for this.
  return n.toLocaleString("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  });
}

function formatLastSeen(iso: string): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const now = Date.now();
  const diffMs = Math.max(0, now - t);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(t).toLocaleDateString();
}

// Spreadsheet apps (Excel, Google Sheets, Numbers) put TAB-separated
// data on the clipboard by default, not commas — so a literal "Copy /
// Paste from Excel" would otherwise hit the server as a single-column
// CSV ("phrase\tcategory") and every row would fail with "category
// required". If the pasted body looks tab-separated (has tabs and no
// commas outside quotes on the first non-blank line) we swap tabs for
// commas before submitting. Real CSVs and quoted cells are passed
// through unchanged.
//
// Exported for direct unit testing — the heuristic is fiddly enough
// that pinning its behaviour with focused tests is cheaper than only
// reaching it through a full render.
export function normalisePastedCsv(raw: string): string {
  if (!raw.includes("\t")) return raw;
  const firstLine = raw.split(/\r?\n/).find((l) => l.trim().length > 0);
  if (!firstLine) return raw;
  let inQuotes = false;
  let hasCommaOutsideQuotes = false;
  let hasTabOutsideQuotes = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      if (inQuotes && firstLine[i + 1] === '"') {
        i++;
        continue;
      }
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (ch === ",") hasCommaOutsideQuotes = true;
    else if (ch === "\t") hasTabOutsideQuotes = true;
  }
  if (!hasTabOutsideQuotes || hasCommaOutsideQuotes) return raw;
  // Walk the whole body and only swap tabs that sit outside quoted
  // cells. Rows themselves stay as-is.
  let out = "";
  inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      if (inQuotes && raw[i + 1] === '"') {
        out += '""';
        i++;
        continue;
      }
      inQuotes = !inQuotes;
      out += ch;
      continue;
    }
    if (!inQuotes && ch === "\t") {
      out += ",";
      continue;
    }
    out += ch;
  }
  return out;
}

function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  return authFetch(`${API}${url}`, init).then(async (r) => {
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${r.status})`);
    }
    return r.json();
  });
}

export default function CancellationMappings() {
  const { toast } = useToast();
  const qc = useQueryClient();

  const listQuery = useQuery<ListResponse>({
    queryKey: ["cancellation-mappings"],
    queryFn: () => jsonFetch<ListResponse>("/public-api/cancellation-mappings"),
  });

  const unmappedQuery = useQuery<UnmappedResponse>({
    queryKey: ["cancellation-mappings", "unmapped"],
    queryFn: () =>
      jsonFetch<UnmappedResponse>(
        "/public-api/cancellation-mappings/unmapped",
      ),
  });

  // Task #879 — admin-selectable trailing window for the per-mapping
  // usage stats. The backend accepts any 1–365 day window; the
  // dropdown surfaces a small canonical set (7/30/90) for quick
  // glance-and-pick use, plus a "Custom…" entry (Task #932) that
  // reveals an inline number input so admins doing quarterly reviews
  // ("last 180 days") or post-launch tuning ("just yesterday and
  // today") aren't forced to edit the URL by hand. Stored in the URL
  // (`?usageDays=…`) so a chosen window survives reloads and can be
  // shared via copy-link, with localStorage as a fallback so the
  // *next* visit (bare URL) opens on the previously-picked window.
  const USAGE_WINDOW_PRESETS = [7, 30, 90] as const;
  const MIN_USAGE_DAYS = 1;
  const MAX_USAGE_DAYS = 365;
  const DEFAULT_USAGE_WINDOW_DAYS = 30;
  const USAGE_WINDOW_LS_KEY = "hims.cancellationMappings.usageDays";
  function isValidUsageDays(n: number): boolean {
    return (
      Number.isInteger(n) && n >= MIN_USAGE_DAYS && n <= MAX_USAGE_DAYS
    );
  }
  const search = useSearch();
  const [, navigate] = useLocation();
  const usageDays = useMemo<number>(() => {
    const fromUrl = Number(new URLSearchParams(search).get("usageDays"));
    if (isValidUsageDays(fromUrl)) return fromUrl;
    if (typeof window !== "undefined") {
      try {
        const ls = Number(window.localStorage.getItem(USAGE_WINDOW_LS_KEY));
        if (isValidUsageDays(ls)) return ls;
      } catch {
        /* localStorage disabled — fall through to default */
      }
    }
    return DEFAULT_USAGE_WINDOW_DAYS;
  }, [search]);
  function setUsageDays(next: number) {
    if (!isValidUsageDays(next)) return;
    // Mirror to localStorage immediately so a bare next-visit honours
    // the picked window. URL stays the source of truth for the current
    // tab (shareable, survives back/forward).
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(USAGE_WINDOW_LS_KEY, String(next));
      } catch {
        /* quota / disabled — fall back to URL-only persistence */
      }
    }
    const params = new URLSearchParams(window.location.search);
    if (next === DEFAULT_USAGE_WINDOW_DAYS) {
      params.delete("usageDays");
    } else {
      params.set("usageDays", String(next));
    }
    const qs = params.toString();
    navigate(qs ? `${window.location.pathname}?${qs}` : window.location.pathname, {
      replace: true,
    });
  }
  const isPresetUsageDays = (
    USAGE_WINDOW_PRESETS as readonly number[]
  ).includes(usageDays);
  // `customMode` lets the admin reveal the inline input even when the
  // current window happens to land on a preset (e.g. they had picked
  // 30 and now want to type 45). Whenever the current window isn't a
  // preset the input is shown unconditionally so the typed value is
  // visible at a glance.
  const [customUsageMode, setCustomUsageMode] = useState(
    () => !isPresetUsageDays,
  );
  const [customUsageInput, setCustomUsageInput] = useState(() =>
    String(usageDays),
  );
  const [customUsageError, setCustomUsageError] = useState<string | null>(
    null,
  );
  const showCustomUsageInput = customUsageMode || !isPresetUsageDays;
  function applyCustomUsageDays() {
    const trimmed = customUsageInput.trim();
    if (trimmed === "") {
      setCustomUsageError(
        `Enter a number between ${MIN_USAGE_DAYS} and ${MAX_USAGE_DAYS}.`,
      );
      return;
    }
    // Reject anything that isn't a clean integer literal — `Number`
    // happily turns "30.5", "1e2", or " 30 " into a number, but the
    // backend expects whole days and the task spec calls out
    // non-integer input as invalid.
    if (!/^-?\d+$/.test(trimmed)) {
      setCustomUsageError("Enter a whole number (no decimals).");
      return;
    }
    const n = Number(trimmed);
    if (!isValidUsageDays(n)) {
      setCustomUsageError(
        `Window must be between ${MIN_USAGE_DAYS} and ${MAX_USAGE_DAYS} days.`,
      );
      return;
    }
    setCustomUsageError(null);
    setUsageDays(n);
    if ((USAGE_WINDOW_PRESETS as readonly number[]).includes(n)) {
      setCustomUsageMode(false);
    }
  }

  // Task #258 — per-mapping usage counts over the trailing window.
  // Merged into the Active mappings table by id; mappings absent from
  // the response render as 0 so admins can spot dead rows to prune.
  // Task #879 — `days` is part of the queryKey so changing the window
  // refetches (and caches) per-window separately.
  const usageQuery = useQuery<MappingUsageResponse>({
    queryKey: ["cancellation-mappings", "usage", usageDays],
    queryFn: () =>
      jsonFetch<MappingUsageResponse>(
        `/public-api/cancellation-mappings/usage?days=${usageDays}`,
      ),
  });

  const [phrase, setPhrase] = useState("");
  const [category, setCategory] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [editPhrase, setEditPhrase] = useState("");
  const [editCategory, setEditCategory] = useState("");

  // Task #878 — id of the mapping whose drill-down dialog is open. Null
  // means closed; the matched-bills query is gated on this so we don't
  // pre-fetch every drill-down up-front. Cleared by the Dialog's
  // `onOpenChange` callback when the admin closes it.
  const [matchedBillsMappingId, setMatchedBillsMappingId] = useState<
    number | null
  >(null);
  // Task #933 — pass the chosen Usage window to the drill-down so the
  // bills shown agree with the badge count. `usageDays` is part of the
  // queryKey so flipping the window while the dialog is open refetches.
  // Task #928 — use an infinite query so admins can page through long
  // match lists with a "Load more" button instead of being capped at
  // the first 100/500. Each page request passes the previous page's
  // `nextCursor`; `totalCount` only comes back on the first page.
  const matchedBillsQuery = useInfiniteQuery({
    queryKey: [
      "cancellation-mappings",
      "matched-bills",
      matchedBillsMappingId,
      usageDays,
    ],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }: { pageParam: string | null }) => {
      const params = new URLSearchParams({ days: String(usageDays) });
      if (pageParam) params.set("cursor", pageParam);
      return jsonFetch<MatchedBillsResponse>(
        `/public-api/cancellation-mappings/${matchedBillsMappingId}/matched-bills?${params.toString()}`,
      );
    },
    getNextPageParam: (lastPage: MatchedBillsResponse) =>
      lastPage.nextCursor ?? undefined,
    enabled: matchedBillsMappingId != null,
  });

  // Flatten all loaded pages into a single rendered list. The first
  // page carries `totalCount` and `mapping` / `days` for the header;
  // subsequent pages just append rows. Memoised so the table only
  // re-renders when a new page lands.
  const matchedBillsPages = matchedBillsQuery.data?.pages;
  const matchedBillsFirstPage = matchedBillsPages?.[0];
  const matchedBillsAllRows = useMemo<MatchedBillRow[]>(
    () => matchedBillsPages?.flatMap((p) => p.rows) ?? [],
    [matchedBillsPages],
  );

  // Used by the "Map this" buttons in the unmapped-reasons card to scroll
  // back up to the create form and focus the category input — the phrase
  // is pre-filled, the admin just needs to pick a category.
  const phraseInputRef = useRef<HTMLInputElement | null>(null);
  const categoryInputRef = useRef<HTMLInputElement | null>(null);

  const pendingScrollRowRef = useRef<number | null>(null);
  const [highlightedRow, setHighlightedRow] = useState<number | null>(null);

  // Task #991 — same scroll-back + visual-cue round-trip for the
  // unmapped-reasons card. When "Map this" is clicked there we remember the
  // reason so that the *mapping-creation success* handler (not an unrelated
  // refetch) can scroll the admin back to the card and flash a cue showing
  // the reason dropped off the list. Consuming this only inside
  // `create.onSuccess` avoids races with focus/reconnect refetches.
  const unmappedCardRef = useRef<HTMLDivElement | null>(null);
  const pendingUnmappedReasonRef = useRef<string | null>(null);
  const [unmappedCue, setUnmappedCue] = useState<{
    reason: string;
    removed: boolean;
  } | null>(null);

  function startMapping(
    reason: string,
    bulkPreviewRowNumber?: number,
    fromUnmapped?: boolean,
  ) {
    setPhrase(reason);
    setCategory("");
    if (bulkPreviewRowNumber != null) {
      pendingScrollRowRef.current = bulkPreviewRowNumber;
    }
    if (fromUnmapped) {
      pendingUnmappedReasonRef.current = reason;
    }
    setTimeout(() => {
      categoryInputRef.current?.focus();
      phraseInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }, 0);
  }

  // Task #814 — jump straight to editing an existing mapping when an
  // unmapped reason's "Closest mapping" hint is clicked. Opens the inline
  // editor for that row, pre-fills its current phrase/category, and
  // scrolls it into view + highlights it so the admin can fix the typo
  // (e.g. broaden "re-billed" to also catch "re-billd").
  function startEditMapping(mappingId: number) {
    const target = rows.find((m) => m.id === mappingId);
    if (!target) return;
    setEditId(mappingId);
    setEditPhrase(target.phrase);
    setEditCategory(target.category);
    setEditPreview(null);
    requestAnimationFrame(() => {
      const el = document.querySelector(
        `[data-testid="row-mapping-${mappingId}"]`,
      );
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
  }

  const scrollToRowAfterRerun = useCallback(() => {
    const targetRow = pendingScrollRowRef.current;
    if (targetRow == null) return;
    pendingScrollRowRef.current = null;
    requestAnimationFrame(() => {
      const el = document.querySelector(
        `[data-testid="bulk-preview-row-${targetRow}"]`,
      );
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        setHighlightedRow(targetRow);
      }
    });
  }, []);

  useEffect(() => {
    if (highlightedRow == null) return;
    const timer = setTimeout(() => setHighlightedRow(null), 2000);
    return () => clearTimeout(timer);
  }, [highlightedRow]);

  useEffect(() => {
    if (unmappedCue == null) return;
    const timer = setTimeout(() => setUnmappedCue(null), 4000);
    return () => clearTimeout(timer);
  }, [unmappedCue]);

  // "Preview matches" affordance on the Add mapping form: replays the
  // candidate phrase against the org's recent cancellation history so the
  // admin can spot a too-broad phrase BEFORE saving the mapping. Result
  // is keyed to the exact phrase that was previewed so the count never
  // drifts from what the input box currently shows — if the admin keeps
  // typing after a preview, the stale result is hidden.
  interface PreviewMatchSample {
    reason: string;
    count: number;
    lastSeenAt: string;
  }
  interface PreviewMatchesResult {
    phrase: string;
    matchCount: number;
    distinctReasonCount: number;
    sample: PreviewMatchSample[];
    days: number;
    sampleLimit: number;
  }
  const [previewMatches, setPreviewMatches] =
    useState<PreviewMatchesResult | null>(null);
  const previewMatchesMutation = useMutation({
    mutationFn: (p: string) =>
      jsonFetch<PreviewMatchesResult>(
        "/public-api/cancellation-mappings/preview-matches",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phrase: p }),
        },
      ),
    onSuccess: (r) => setPreviewMatches(r),
    onError: (e: Error) => {
      setPreviewMatches(null);
      toast({
        title: "Could not preview matches",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  // Task #885 — per-row "before vs after" preview when editing an
  // existing mapping's phrase. Tightening a phrase (e.g. "walked out" →
  // "PT walked out") can silently strip the category off dozens of past
  // cancellations, so we replay BOTH the *currently saved* phrase and
  // the *in-progress edited* phrase against recent cancellation history
  // and show the two counts side-by-side before the admin commits the
  // save. Read-only: this never writes the edit. Reuses the exact same
  // /preview-matches endpoint and wording as the Add-mapping preview so
  // the UX stays consistent. Keyed to the mapping id + both previewed
  // phrases so the result is hidden the moment the admin keeps typing
  // (the count would otherwise drift from what the input shows).
  interface EditPreviewComparison {
    mappingId: number;
    currentPhrase: string;
    nextPhrase: string;
    current: PreviewMatchesResult;
    next: PreviewMatchesResult;
  }
  const [editPreview, setEditPreview] = useState<EditPreviewComparison | null>(
    null,
  );
  const editPreviewMutation = useMutation({
    mutationFn: async (vars: {
      mappingId: number;
      currentPhrase: string;
      nextPhrase: string;
    }) => {
      const run = (p: string) =>
        jsonFetch<PreviewMatchesResult>(
          "/public-api/cancellation-mappings/preview-matches",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phrase: p }),
          },
        );
      const [current, next] = await Promise.all([
        run(vars.currentPhrase),
        run(vars.nextPhrase),
      ]);
      return {
        mappingId: vars.mappingId,
        currentPhrase: vars.currentPhrase,
        nextPhrase: vars.nextPhrase,
        current,
        next,
      };
    },
    onSuccess: (r) => setEditPreview(r),
    onError: (e: Error) => {
      setEditPreview(null);
      toast({
        title: "Could not preview matches",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  const [previewReason, setPreviewReason] = useState("");
  const [previewResult, setPreviewResult] = useState<
    | { source: "mapping"; matchedPhrase: string; category: string }
    | { source: "builtin"; category: string }
    | null
  >(null);
  const preview = useMutation({
    mutationFn: (reason: string) =>
      jsonFetch<
        | { source: "mapping"; matchedPhrase: string; category: string }
        | { source: "builtin"; category: string }
      >("/public-api/cancellation-mappings/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      }),
    onSuccess: (r) => setPreviewResult(r),
    onError: (e: Error) => {
      setPreviewResult(null);
      toast({
        title: "Could not preview",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  // Task #257 — bulk preview. Admins paste yesterday's actual cancel
  // reasons (one per line) or upload a CSV; the server runs the *exact*
  // same matcher as the live webhook for each row in a single round
  // trip. Lets admins spot which operator vocabulary still falls into
  // the catch-all `other` bucket and needs a new mapping.
  type BulkPreviewRow =
    | { row: number; reason: string; source: "mapping"; matchedPhrase: string; category: string }
    | { row: number; reason: string; source: "builtin"; category: string }
    | { row: number; reason: string; source: "empty" };
  interface BulkPreviewSummary {
    rows: BulkPreviewRow[];
    total: number;
    otherCount: number;
    mappingCount: number;
    builtinCount: number;
    emptyCount: number;
  }
  const BULK_PREVIEW_MAX_ROWS = 1000;
  const [bulkInput, setBulkInput] = useState("");
  const [bulkResult, setBulkResult] = useState<BulkPreviewSummary | null>(null);
  const bulkFileInputRef = useRef<HTMLInputElement | null>(null);

  // Textarea parser: one reason per line, including any commas the
  // line happens to contain (operator vocabulary like "Patient walked
  // out, refused billing" must survive intact). Blank lines in the
  // *middle* of the paste are kept as-is so the server can flag them
  // with `source: "empty"` — that's the UX signal that a stray blank
  // was noticed and skipped on purpose. Trailing blank lines are
  // trimmed so a paste that just happens to end with "\n" doesn't
  // show "1 blank row skipped" for the trailing newline.
  function parseTextareaReasons(text: string): string[] {
    if (!text) return [];
    // Strip a UTF-8 BOM exported by Excel/Sheets.
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const lines = text.split(/\r\n|\r|\n/);
    while (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() === "") {
      lines.pop();
    }
    if (
      lines.length > 0 &&
      (lines[0] ?? "").trim().toLowerCase() === "reason"
    ) {
      lines.shift();
    }
    return lines.map((l) => l ?? "");
  }

  // CSV parser used by the file-upload path. Takes the first column of
  // each row so an admin can re-upload e.g. an exported "unmapped
  // reasons" CSV (whose first column is the reason and the rest are
  // count / last-seen-at) without trimming columns first. Tolerates
  // CRLF, BOM, quoted cells, and skips a literal `reason` header.
  // Result is then fed into the textarea so the admin can edit before
  // (or instead of) running the preview.
  function parseCsvReasons(text: string): string[] {
    if (!text) return [];
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const lines = text.split(/\r\n|\r|\n/);
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      let cell: string;
      const commaIdx = line.indexOf(",");
      if (commaIdx === -1) {
        cell = line;
      } else if (line.startsWith('"')) {
        const closeIdx = line.indexOf('"', 1);
        cell = closeIdx === -1 ? line.slice(1) : line.slice(1, closeIdx);
      } else {
        cell = line.slice(0, commaIdx);
      }
      cell = cell.trim();
      if (cell.startsWith('"') && cell.endsWith('"') && cell.length >= 2) {
        cell = cell.slice(1, -1).replace(/""/g, '"');
      }
      if (
        i === 0 &&
        out.length === 0 &&
        cell.toLowerCase() === "reason"
      ) {
        continue;
      }
      out.push(cell);
    }
    while (out.length > 0 && out[out.length - 1] === "") out.pop();
    return out;
  }

  const bulkPreview = useMutation({
    mutationFn: (reasons: string[]) =>
      jsonFetch<BulkPreviewSummary>(
        "/public-api/cancellation-mappings/preview-bulk",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reasons }),
        },
      ),
    onSuccess: (s) => {
      setBulkResult(s);
      scrollToRowAfterRerun();
    },
    onError: (e: Error) => {
      setBulkResult(null);
      toast({
        title: "Could not preview",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  function runBulkPreview(text: string) {
    const reasons = parseTextareaReasons(text);
    // `reasons` may contain blank middle entries on purpose — the
    // server reports them as `source: "empty"`. Only complain when
    // there's *nothing at all* to send.
    if (reasons.length === 0) {
      toast({
        title: "Nothing to preview",
        description: "Paste at least one reason, or upload a non-empty file.",
        variant: "destructive",
      });
      return;
    }
    if (reasons.length > BULK_PREVIEW_MAX_ROWS) {
      toast({
        title: "Too many rows",
        description: `Maximum ${BULK_PREVIEW_MAX_ROWS} per preview (got ${reasons.length}).`,
        variant: "destructive",
      });
      return;
    }
    // A prior "Map this" click may have stashed a row number in
    // pendingScrollRowRef to scroll back after a create-mutation-driven
    // re-run. If the admin instead manually re-runs the preview (edits the
    // textarea and clicks "Preview all"), that stale ref would trigger a
    // spurious scroll-back. Clear it so scroll-back only fires after a
    // create-mutation-triggered re-run.
    pendingScrollRowRef.current = null;
    bulkPreview.mutate(reasons);
  }

  // Task #864 — admins batch-test 200+ reasons and want to share or
  // filter the on-screen results offline. Build the CSV client-side
  // straight off `bulkResult` so the export matches exactly what the
  // admin is looking at (same row order, same matcher decisions) with
  // no extra round trip. Columns are intentionally fixed and
  // snake_case to match the rest of the mappings CSV exports so a
  // spreadsheet recipient sees a familiar shape.
  // Neutralise spreadsheet formula injection (CWE-1236). Cancel
  // reasons are typed by external billing operators and could start
  // with `=`, `+`, `-`, `@` (or `\t`/`\r` after which Excel still
  // treats the cell as a formula); opening the export in Excel /
  // Sheets / Numbers would then evaluate them. Prefixing with a
  // single quote tells the spreadsheet to render the cell verbatim
  // and the leading quote itself is hidden in the on-screen value.
  function neutraliseFormula(value: string): string {
    if (/^[\s]*[=+\-@\t\r]/.test(value)) return "'" + value;
    return value;
  }
  function escapeCsvCell(value: string): string {
    // RFC 4180-ish: wrap in quotes when the cell contains a comma,
    // quote, CR, or LF; double any embedded quotes. Excel and Sheets
    // both parse this cleanly. Formula-neutralise *before* quoting
    // so the leading `'` lives inside the quoted string.
    const safe = neutraliseFormula(value);
    if (/[",\r\n]/.test(safe)) {
      return `"${safe.replace(/"/g, '""')}"`;
    }
    return safe;
  }
  function downloadBulkPreviewCsv() {
    if (!bulkResult) return;
    const header = ["row", "reason", "source", "matched_phrase", "category"];
    const lines = [header.join(",")];
    for (const r of bulkResult.rows) {
      const reason = r.source === "empty" ? "" : r.reason;
      const matchedPhrase = r.source === "mapping" ? r.matchedPhrase : "";
      const category = r.source === "empty" ? "" : r.category;
      lines.push(
        [
          String(r.row),
          escapeCsvCell(reason),
          r.source,
          escapeCsvCell(matchedPhrase),
          escapeCsvCell(category),
        ].join(","),
      );
    }
    // CRLF line endings + UTF-8 BOM so Excel on Windows opens
    // unicode reasons (and any future emoji in operator vocab)
    // without mojibake.
    const csv = "\ufeff" + lines.join("\r\n") + "\r\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const stamp = new Date().toISOString().slice(0, 10);
    a.download = `cancel-reason-preview-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // Follow-up to Task #864 — admins who just want to forward the
  // report into Slack, an email, or a single spreadsheet cell don't
  // want the file detour at all. Build a TSV with the same five
  // columns and shove it onto the clipboard so a single Cmd/Ctrl-V
  // into Excel/Sheets fans the rows out into proper cells.
  function escapeTsvCell(value: string): string {
    // TSV has no formal escape, but Excel and Sheets both honour
    // RFC 4180-style quoting when they see a quote at the start of a
    // cell — we apply the same rule whenever the content contains a
    // tab, quote, CR, or LF so the paste round-trips without
    // collapsing rows. Same formula-injection neutralisation as the
    // CSV path so the clipboard route is no less safe than the file
    // download.
    const safe = neutraliseFormula(value);
    if (/[\t",\r\n]/.test(safe)) {
      return `"${safe.replace(/"/g, '""')}"`;
    }
    return safe;
  }
  function buildBulkPreviewTsv(): string {
    if (!bulkResult) return "";
    const header = ["row", "reason", "source", "matched_phrase", "category"];
    const lines = [header.join("\t")];
    for (const r of bulkResult.rows) {
      const reason = r.source === "empty" ? "" : r.reason;
      const matchedPhrase = r.source === "mapping" ? r.matchedPhrase : "";
      const category = r.source === "empty" ? "" : r.category;
      lines.push(
        [
          String(r.row),
          escapeTsvCell(reason),
          r.source,
          escapeTsvCell(matchedPhrase),
          escapeTsvCell(category),
        ].join("\t"),
      );
    }
    // No BOM, no trailing newline — pasting into a single
    // spreadsheet cell shouldn't leave a blank row beneath the data.
    return lines.join("\n");
  }
  async function copyBulkPreviewTsv() {
    if (!bulkResult) return;
    const text = buildBulkPreviewTsv();
    try {
      // Modern path. Same fallback shape as `copyDefaultViewShareLink`
      // in WebhookSubscriptions so corp browsers without the async
      // Clipboard API (older Safari, locked-down kiosks) still work.
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "absolute";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      toast({
        title: "Results copied",
        description:
          `${bulkResult.rows.length} row${bulkResult.rows.length === 1 ? "" : "s"} on the clipboard — paste into a spreadsheet cell to fan them out into columns.`,
      });
    } catch (e) {
      toast({
        title: "Could not copy results",
        description:
          (e as Error)?.message ||
          "Clipboard access was denied — try the Download CSV button instead.",
        variant: "destructive",
      });
    }
  }

  const onPickBulkFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast({
        title: "File too large",
        description: "Maximum 2MB.",
        variant: "destructive",
      });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? "");
      // Parse the CSV into a flat list of reasons (first column of
      // each row), then write them back into the textarea one per
      // line so the admin can review/edit before re-running. The
      // "Preview all" button (or this auto-run) then uses the same
      // textarea code path as a hand-pasted list — keeping the two
      // entry points behaviourally identical.
      const reasons = parseCsvReasons(text);
      const joined = reasons.join("\n");
      setBulkInput(joined);
      runBulkPreview(joined);
    };
    reader.onerror = () =>
      toast({
        title: "Could not read file",
        description: reader.error?.message || "unknown error",
        variant: "destructive",
      });
    reader.readAsText(file);
  };

  const create = useMutation({
    mutationFn: () =>
      jsonFetch<Mapping>("/public-api/cancellation-mappings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phrase, category }),
      }),
    onSuccess: async () => {
      toast({ title: "Mapping added" });
      setPhrase("");
      setCategory("");
      setPreviewMatches(null);
      // Task #991 — if the admin reached the Add form via "Map this" on the
      // unmapped-reasons card, remember the reason + the list size *before*
      // we refetch, so we can scroll back and flash a cue afterwards. We
      // consume the pending ref here (on mapping-creation success) rather
      // than off a raw query refetch, so unrelated focus/reconnect refetches
      // can't fire the cue at the wrong time.
      const unmappedReason = pendingUnmappedReasonRef.current;
      pendingUnmappedReasonRef.current = null;
      const prevUnmappedCount =
        qc.getQueryData<UnmappedResponse>([
          "cancellation-mappings",
          "unmapped",
        ])?.rows.length ?? 0;
      // Task #865 — if the admin reached the Add form via "Map this"
      // on a bulk-preview row, the table is still on screen showing
      // the old `other` fallback. Re-run the same batch automatically
      // so the row they just fixed flips to a mapping hit without
      // them having to scroll back down and click "Preview all" again.
      if (bulkResult) {
        const reasons = parseTextareaReasons(bulkInput);
        if (reasons.length > 0 && reasons.length <= BULK_PREVIEW_MAX_ROWS) {
          bulkPreview.mutate(reasons);
        }
      }
      // Invalidate the list AND the unmapped suggestions: the new mapping
      // may now match one of the rows we were just suggesting, so the
      // suggestions list should shrink accordingly. Awaiting lets us read
      // the freshly-refetched unmapped count for the cue below.
      await qc.invalidateQueries({ queryKey: ["cancellation-mappings"] });
      if (unmappedReason != null) {
        const newCount =
          qc.getQueryData<UnmappedResponse>([
            "cancellation-mappings",
            "unmapped",
          ])?.rows.length ?? 0;
        const removed = newCount < prevUnmappedCount;
        setUnmappedCue({ reason: unmappedReason, removed });
        requestAnimationFrame(() => {
          unmappedCardRef.current?.scrollIntoView({
            behavior: "smooth",
            block: "start",
          });
        });
      }
    },
    onError: (e: Error) =>
      toast({ title: "Could not add", description: e.message, variant: "destructive" }),
  });

  const update = useMutation({
    mutationFn: (vars: { id: number; phrase: string; category: string }) =>
      jsonFetch<Mapping>(`/public-api/cancellation-mappings/${vars.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phrase: vars.phrase, category: vars.category }),
      }),
    onSuccess: () => {
      toast({ title: "Mapping updated" });
      setEditId(null);
      setEditPreview(null);
      qc.invalidateQueries({ queryKey: ["cancellation-mappings"] });
    },
    onError: (e: Error) =>
      toast({ title: "Could not update", description: e.message, variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: (id: number) =>
      jsonFetch<{ ok: true }>(`/public-api/cancellation-mappings/${id}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      toast({ title: "Mapping removed" });
      qc.invalidateQueries({ queryKey: ["cancellation-mappings"] });
    },
    onError: (e: Error) =>
      toast({ title: "Could not remove", description: e.message, variant: "destructive" }),
  });

  // Task #210 — CSV import/export. Keep a per-row report on screen so
  // an admin who uploads a 200-row spreadsheet can see exactly which
  // lines failed, fix them in the source file, and re-upload.
  interface ImportRowResult {
    row: number;
    phrase: string;
    category: string;
    status: "inserted" | "updated" | "error";
    error?: string;
    /**
     * Task #939 — dry-run only: existing category that this row would
     * overwrite. Set on `status: "updated"` rows from the preview
     * endpoint so the UI can render an `oldCat -> newCat` diff and
     * flag no-ops (when previousCategory equals category) so admins
     * can spot accidental reclassifications from a stale spreadsheet.
     */
    previousCategory?: string;
  }
  interface ImportSummary {
    inserted: number;
    updated: number;
    errors: number;
    results: ImportRowResult[];
  }
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(
    null,
  );
  // Task #261 — admins onboarding from a spreadsheet often have the
  // phrase/category list already in the clipboard and don't want the
  // detour of "save as CSV → file picker". A textarea wired to the same
  // import endpoint lets them paste straight in.
  const [pastedCsv, setPastedCsv] = useState("");
  // Task #880 — preview / dry-run of the pasted CSV before committing.
  // Uses the live import endpoint with `?dryRun=1` so the validation,
  // duplicate-detection and insert-vs-update classification are
  // guaranteed to match the actual import. The UI relabels the
  // identical response as "would insert / would update / errors" so
  // admins can sanity-check a 200-row paste before clicking Apply.
  // The preview is cached against the exact CSV text it was generated
  // from so any edit hides the stale summary — admins should never
  // Apply a batch that doesn't match what they previewed.
  const [importPreview, setImportPreview] = useState<
    { csv: string; summary: ImportSummary } | null
  >(null);

  function downloadTemplateCsv() {
    // Static client-side template so first-time admins can discover the
    // expected CSV shape without first creating a mapping. The header row is
    // required; the example rows are commented out (leading #) so they are
    // skipped on import — admins delete the # and edit, or replace entirely.
    const template = [
      "phrase,category",
      "# duplicate bill,duplicate",
      "# patient asked to cancel,patient_request",
      "# billed to wrong department,wrong_dept",
    ].join("\n");
    const blob = new Blob([template], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "cancellation-mappings-template.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const exportCsv = useMutation({
    mutationFn: async () => {
      const r = await authFetch(`${API}/public-api/cancellation-mappings.csv`);
      if (!r.ok) {
        let msg = `Request failed (${r.status})`;
        try {
          const body = await r.json();
          msg = body?.error || msg;
        } catch {
          /* non-JSON error; keep default */
        }
        throw new Error(msg);
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const stamp = new Date().toISOString().slice(0, 10);
      a.download = `cancellation-mappings-${stamp}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    onError: (e: Error) =>
      toast({
        title: "Could not export",
        description: e.message,
        variant: "destructive",
      }),
  });

  const importCsv = useMutation({
    mutationFn: (csv: string) =>
      jsonFetch<ImportSummary>("/public-api/cancellation-mappings/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csv }),
      }),
    onSuccess: (s) => {
      setImportSummary(s);
      // The preview (if any) belongs to the just-applied batch — drop
      // it so the admin doesn't see two summaries side-by-side.
      setImportPreview(null);
      const ok = s.inserted + s.updated;
      toast({
        title: s.errors > 0 ? "Import finished with errors" : "Import complete",
        description: `${ok} mapping${ok === 1 ? "" : "s"} saved` +
          (s.errors > 0 ? `, ${s.errors} row${s.errors === 1 ? "" : "s"} skipped` : ""),
        variant: s.errors > 0 && ok === 0 ? "destructive" : "default",
      });
      // Clear the textarea only when every row landed cleanly so the
      // admin doesn't accidentally re-submit the same batch. If any
      // rows errored we keep the original paste in place so they can
      // fix the bad lines and re-import without re-pasting.
      if (s.errors === 0) setPastedCsv("");
      qc.invalidateQueries({ queryKey: ["cancellation-mappings"] });
    },
    onError: (e: Error) => {
      setImportSummary(null);
      toast({
        title: "Could not import",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  // Task #880 — dry-run preview of the pasted CSV. Hits the same
  // import endpoint with `?dryRun=1` so the server runs the same
  // validation / dedup / insert-vs-update classification without
  // writing. The response shape is identical to the live import so
  // the preview table can use the same rendering code.
  const previewImportCsv = useMutation({
    mutationFn: (csv: string) =>
      jsonFetch<ImportSummary>(
        "/public-api/cancellation-mappings/import?dryRun=1",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ csv }),
        },
      ),
    onSuccess: (s, csv) => {
      setImportPreview({ csv, summary: s });
      // Clear any stale committed-import summary so the two panels
      // don't fight for the admin's attention.
      setImportSummary(null);
    },
    onError: (e: Error) => {
      setImportPreview(null);
      toast({
        title: "Could not preview import",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  const onPickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset the input so picking the *same* file twice in a row still
    // fires the change event — useful when an admin fixes errors and
    // re-uploads the same filename.
    e.target.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast({
        title: "File too large",
        description: "Maximum 2MB.",
        variant: "destructive",
      });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? "");
      // Task #816 — route file uploads through the same dry-run preview
      // as the paste flow instead of committing immediately. Load the
      // file contents into the textarea (so the admin can review/edit
      // and the preview-gating `importPreview.csv === pastedCsv` check
      // holds), then run a dry-run preview the admin must explicitly
      // Apply. Nothing is written until they click "Apply previewed
      // batch".
      const normalised = normalisePastedCsv(text);
      setPastedCsv(text);
      if (!normalised.trim()) {
        toast({
          title: "Empty file",
          description: "The selected file has no rows to import.",
          variant: "destructive",
        });
        return;
      }
      previewImportCsv.mutate(normalised);
    };
    reader.onerror = () =>
      toast({
        title: "Could not read file",
        description: reader.error?.message || "unknown error",
        variant: "destructive",
      });
    reader.readAsText(file);
  };

  const rows = listQuery.data?.rows ?? [];
  const builtins = listQuery.data?.builtinCategories ?? [];
  // Index usage stats by mapping id so the table can render "0" for
  // mappings the backend omitted (which signals zero matches in window).
  const usageById = new Map<number, MappingUsageStat>(
    (usageQuery.data?.rows ?? []).map((u) => [u.mappingId, u]),
  );
  // Prefer the chosen window for the labels — `usageQuery.data?.days`
  // would lag behind by one fetch on every change and flicker the
  // header back to the previous value. Fall back to the chosen value
  // before the first response lands.
  const usageWindowDays = usageQuery.data?.days ?? usageDays;

  return (
    <div className="p-8 max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <Tags className="h-6 w-6" /> Cancellation phrase mappings
        </h1>
        <p className="text-muted-foreground">
          Map operator phrases used in bill cancellation reasons to friendlier
          categories. The category is sent on the{" "}
          <code>billing.cancelled</code> webhook payload as{" "}
          <code>cancellationCategory</code>. Changes take effect on the next
          cancellation — no deploy needed.
        </p>
        <p className="text-xs text-muted-foreground mt-2">
          See also:{" "}
          <Link href="/admin/webhooks" className="underline">
            Webhook subscriptions
          </Link>
          .
        </p>
      </div>

      <Card data-testid="card-import-export">
        <CardHeader>
          <CardTitle>Bulk import / export</CardTitle>
          <CardDescription>
            Download all current mappings as CSV, edit them in a spreadsheet,
            then upload the file — or paste the rows directly below. You'll
            first see a dry-run preview of exactly what would change (inserts,
            updates and errors) and nothing is saved until you click{" "}
            <strong>Apply previewed batch</strong>. Existing phrases are
            updated, new ones are inserted, and bad rows are reported without
            stopping the rest of the import. Header row is{" "}
            <code>phrase,category</code> (also accepts tab-separated rows
            copied straight from a spreadsheet).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              onClick={downloadTemplateCsv}
              data-testid="button-download-mappings-template"
              title="Download a blank CSV with the header row and a few commented-out example rows to get started."
            >
              <FileText className="h-4 w-4 mr-1" />
              Download template
            </Button>
            <Button
              variant="outline"
              onClick={() => exportCsv.mutate()}
              disabled={exportCsv.isPending}
              data-testid="button-export-mappings-csv"
            >
              <Download className="h-4 w-4 mr-1" />
              {exportCsv.isPending ? "Exporting…" : "Export CSV"}
            </Button>
            <Button
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={importCsv.isPending || previewImportCsv.isPending}
              data-testid="button-import-mappings-csv"
              title="Pick a CSV file — you'll see a dry-run preview of what would change before anything is saved."
            >
              <Upload className="h-4 w-4 mr-1" />
              {previewImportCsv.isPending ? "Reading…" : "Import CSV"}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={onPickFile}
              data-testid="input-import-mappings-file"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="textarea-paste-csv">
              …or paste rows from a spreadsheet
            </Label>
            <Textarea
              id="textarea-paste-csv"
              value={pastedCsv}
              onChange={(e) => {
                setPastedCsv(e.target.value);
                // Task #880 — any keystroke in the textarea invalidates
                // a previously-generated preview so the admin can never
                // Apply a batch that doesn't match what they previewed.
                if (importPreview) setImportPreview(null);
              }}
              placeholder={
                "phrase,category\nre-billed,re_billed\nPT walked out,walked_out"
              }
              rows={5}
              className="font-mono text-xs"
              data-testid="textarea-paste-mappings-csv"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                onClick={() =>
                  previewImportCsv.mutate(normalisePastedCsv(pastedCsv))
                }
                disabled={
                  previewImportCsv.isPending ||
                  importCsv.isPending ||
                  !pastedCsv.trim()
                }
                data-testid="button-preview-pasted-csv"
                title="Run the same validation and dedup as a real import without writing anything — see what would change before committing."
              >
                <ListChecks className="h-4 w-4 mr-1" />
                {previewImportCsv.isPending ? "Previewing…" : "Preview"}
              </Button>
              <Button
                variant="outline"
                onClick={() => importCsv.mutate(normalisePastedCsv(pastedCsv))}
                disabled={
                  importCsv.isPending ||
                  previewImportCsv.isPending ||
                  !pastedCsv.trim()
                }
                data-testid="button-import-pasted-csv"
              >
                <ClipboardPaste className="h-4 w-4 mr-1" />
                {importCsv.isPending ? "Importing…" : "Import pasted rows"}
              </Button>
              {pastedCsv.trim() && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setPastedCsv("");
                    setImportPreview(null);
                  }}
                  disabled={importCsv.isPending || previewImportCsv.isPending}
                  data-testid="button-clear-pasted-csv"
                >
                  Clear
                </Button>
              )}
            </div>
          </div>
          {importPreview &&
            importPreview.csv === normalisePastedCsv(pastedCsv) && (
              <div
                className="rounded-md border border-dashed p-3 text-sm space-y-2"
                data-testid="import-preview"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="uppercase text-xs">
                    Preview
                  </Badge>
                  <Badge
                    variant="secondary"
                    data-testid="import-preview-would-insert"
                  >
                    {importPreview.summary.inserted} would insert
                  </Badge>
                  <Badge
                    variant="secondary"
                    data-testid="import-preview-would-update"
                  >
                    {importPreview.summary.updated} would update
                  </Badge>
                  <Badge
                    variant={
                      importPreview.summary.errors > 0
                        ? "destructive"
                        : "secondary"
                    }
                    data-testid="import-preview-errors"
                  >
                    {importPreview.summary.errors} error
                    {importPreview.summary.errors === 1 ? "" : "s"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Nothing has been saved yet. Review the rows below, then
                  click <strong>Apply previewed batch</strong> to commit.
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-muted-foreground">
                      <tr>
                        <th className="text-left font-medium px-2 py-1 w-10">
                          Row
                        </th>
                        <th className="text-left font-medium px-2 py-1">
                          Phrase
                        </th>
                        <th className="text-left font-medium px-2 py-1">
                          Category
                        </th>
                        <th className="text-left font-medium px-2 py-1">
                          Outcome
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {importPreview.summary.results.map((r) => (
                        <tr
                          key={r.row}
                          className="border-t"
                          data-testid={`import-preview-row-${r.row}`}
                        >
                          <td className="px-2 py-1 font-mono text-muted-foreground">
                            {r.row}
                          </td>
                          <td className="px-2 py-1 font-mono break-words max-w-md">
                            {r.phrase || (
                              <span className="text-muted-foreground italic">
                                (blank)
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-1 font-mono">
                            {r.category || (
                              <span className="text-muted-foreground italic">
                                (blank)
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-1">
                            {r.status === "inserted" ? (
                              <Badge
                                variant="default"
                                data-testid={`import-preview-status-${r.row}`}
                              >
                                would insert
                              </Badge>
                            ) : r.status === "updated" ? (
                              // Task #939 — for "would update" rows, show
                              // the previousCategory → category diff so
                              // admins can sanity-check that they're not
                              // silently reclassifying a phrase they
                              // didn't mean to touch (a common pitfall
                              // when re-uploading an old export). When
                              // the category is unchanged we mark it as
                              // "(no change)" so admins can scan past
                              // benign rows.
                              <div
                                className="flex items-center gap-1 flex-wrap"
                                data-testid={`import-preview-status-${r.row}`}
                              >
                                <Badge variant="secondary">
                                  would update
                                </Badge>
                                {r.previousCategory !== undefined &&
                                  (r.previousCategory === r.category ? (
                                    <span
                                      className="text-xs text-muted-foreground"
                                      data-testid={`import-preview-noop-${r.row}`}
                                    >
                                      (no change)
                                    </span>
                                  ) : (
                                    <span
                                      className="text-xs font-mono text-muted-foreground"
                                      data-testid={`import-preview-diff-${r.row}`}
                                    >
                                      <span className="line-through">
                                        {r.previousCategory}
                                      </span>{" "}
                                      <ArrowRight className="inline h-3 w-3 align-text-bottom" />{" "}
                                      <span className="text-foreground">
                                        {r.category}
                                      </span>
                                    </span>
                                  ))}
                              </div>
                            ) : (
                              <span
                                className="text-destructive"
                                data-testid={`import-preview-status-${r.row}`}
                              >
                                {r.error || "error"}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    onClick={() => importCsv.mutate(importPreview.csv)}
                    disabled={
                      importCsv.isPending ||
                      previewImportCsv.isPending ||
                      // Block Apply when literally every row would
                      // error — there's nothing to commit and the
                      // toast would be misleading. Mixed batches are
                      // still allowed (live import already reports
                      // per-row errors without aborting).
                      importPreview.summary.inserted +
                        importPreview.summary.updated ===
                        0
                    }
                    data-testid="button-apply-previewed-import"
                  >
                    <Check className="h-4 w-4 mr-1" />
                    {importCsv.isPending
                      ? "Applying…"
                      : "Apply previewed batch"}
                  </Button>
                  {importPreview.summary.errors > 0 &&
                    importPreview.summary.inserted +
                      importPreview.summary.updated >
                      0 && (
                      // Task #940 — when some rows would error, give the
                      // admin an explicit "skip the bad ones" button.
                      // The live import also reports per-row errors
                      // without aborting, so DB state is the same as
                      // clicking "Apply previewed batch", but the
                      // resulting summary panel only shows the rows
                      // they actually wanted to commit (no destructive
                      // "X errors" badge). Rebuilds the CSV from the
                      // preview's non-error rows so server-side
                      // validation reruns on the trimmed batch.
                      <Button
                        variant="secondary"
                        onClick={() => {
                          const validRows =
                            importPreview.summary.results.filter(
                              (r) => r.status !== "error",
                            );
                          if (validRows.length === 0) return;
                          const lines = ["phrase,category"];
                          for (const r of validRows) {
                            lines.push(
                              `${escapeCsvCell(r.phrase)},${escapeCsvCell(r.category)}`,
                            );
                          }
                          importCsv.mutate(lines.join("\n") + "\n");
                        }}
                        disabled={
                          importCsv.isPending || previewImportCsv.isPending
                        }
                        data-testid="button-apply-valid-rows-only"
                        title="Skip the rows that would error and commit only the would-insert / would-update rows."
                      >
                        Apply valid rows only (
                        {importPreview.summary.inserted +
                          importPreview.summary.updated}
                        )
                      </Button>
                    )}
                  <Button
                    variant="ghost"
                    onClick={() => setImportPreview(null)}
                    disabled={importCsv.isPending}
                    data-testid="button-discard-import-preview"
                  >
                    Discard preview
                  </Button>
                </div>
              </div>
            )}
          {importSummary && (
            <div
              className="rounded-md border p-3 text-sm space-y-2"
              data-testid="import-summary"
            >
              <div className="flex flex-wrap gap-2">
                <Badge variant="secondary" data-testid="import-summary-inserted">
                  {importSummary.inserted} inserted
                </Badge>
                <Badge variant="secondary" data-testid="import-summary-updated">
                  {importSummary.updated} updated
                </Badge>
                <Badge
                  variant={importSummary.errors > 0 ? "destructive" : "secondary"}
                  data-testid="import-summary-errors"
                >
                  {importSummary.errors} error{importSummary.errors === 1 ? "" : "s"}
                </Badge>
              </div>
              {importSummary.errors > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-muted-foreground">
                      <tr>
                        <th className="text-left font-medium px-2 py-1">Row</th>
                        <th className="text-left font-medium px-2 py-1">Phrase</th>
                        <th className="text-left font-medium px-2 py-1">Category</th>
                        <th className="text-left font-medium px-2 py-1">Error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {importSummary.results
                        .filter((r) => r.status === "error")
                        .map((r) => (
                          <tr
                            key={r.row}
                            className="border-t"
                            data-testid={`import-error-row-${r.row}`}
                          >
                            <td className="px-2 py-1 font-mono">{r.row}</td>
                            <td className="px-2 py-1 font-mono">{r.phrase}</td>
                            <td className="px-2 py-1 font-mono">{r.category}</td>
                            <td className="px-2 py-1 text-destructive">
                              {r.error}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Built-in categories</CardTitle>
          <CardDescription>
            These are always available as a fallback when no phrase mapping
            matches. Custom categories you invent below are also accepted.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-1">
            {builtins.map((c) => (
              <Badge key={c} variant="secondary" className="text-xs">
                {c}
              </Badge>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Add mapping</CardTitle>
          <CardDescription>
            Phrase is matched as a case-insensitive substring of the cancel
            reason. Longer phrases win over shorter ones. Category must be
            lowercase letters, digits, <code>_</code> or <code>-</code> (e.g.{" "}
            <code>re_billed</code>, <code>wrong_dept</code>).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Operator phrase</Label>
              <Input
                ref={phraseInputRef}
                value={phrase}
                onChange={(e) => {
                  setPhrase(e.target.value);
                  // Hide a stale preview as soon as the phrase changes
                  // so the count never disagrees with what's currently
                  // in the input.
                  if (previewMatches) setPreviewMatches(null);
                }}
                placeholder='e.g. "re-billed" or "PT walked out"'
                data-testid="input-mapping-phrase"
              />
            </div>
            <div className="space-y-2">
              <Label>Category</Label>
              <Input
                ref={categoryInputRef}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="e.g. re_billed"
                data-testid="input-mapping-category"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => create.mutate()}
              disabled={create.isPending || !phrase.trim() || !category.trim()}
              data-testid="button-add-mapping"
            >
              <Plus className="h-4 w-4 mr-1" />
              {create.isPending ? "Adding…" : "Add mapping"}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => previewMatchesMutation.mutate(phrase)}
              disabled={previewMatchesMutation.isPending || !phrase.trim()}
              data-testid="button-preview-matches"
              title="Replay this phrase against your recent cancellation history without saving the mapping"
            >
              {previewMatchesMutation.isPending
                ? "Checking matches…"
                : "Preview matches"}
            </Button>
          </div>
          {previewMatches && previewMatches.phrase === phrase.trim() && (
            <div
              className="rounded-md border p-3 text-sm space-y-2"
              data-testid="preview-matches-result"
            >
              {previewMatches.matchCount === 0 ? (
                <p data-testid="preview-matches-empty">
                  No cancellations in the last {previewMatches.days} days
                  contain{" "}
                  <span className="font-mono text-xs bg-muted px-1 py-0.5 rounded">
                    {previewMatches.phrase}
                  </span>
                  . Saving this mapping won't change any past categorisations,
                  but it'll catch future ones.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant="default"
                      data-testid="preview-matches-count"
                    >
                      {previewMatches.matchCount} cancellation
                      {previewMatches.matchCount === 1 ? "" : "s"}
                    </Badge>
                    <span className="text-muted-foreground">
                      across{" "}
                      <span data-testid="preview-matches-distinct">
                        {previewMatches.distinctReasonCount}
                      </span>{" "}
                      distinct reason
                      {previewMatches.distinctReasonCount === 1 ? "" : "s"} in
                      the last {previewMatches.days} days would have matched{" "}
                      <span className="font-mono text-xs bg-muted px-1 py-0.5 rounded">
                        {previewMatches.phrase}
                      </span>
                      .
                    </span>
                  </div>
                  {previewMatches.sample.length > 0 && (
                    <div className="space-y-1">
                      <p className="text-xs uppercase tracking-wide text-muted-foreground">
                        Sample reasons
                      </p>
                      <ul className="space-y-1">
                        {previewMatches.sample.map((s, idx) => (
                          <li
                            key={`${s.reason}-${idx}`}
                            className="flex items-start gap-2"
                            data-testid={`preview-matches-sample-${idx}`}
                          >
                            <Badge
                              variant="secondary"
                              className="shrink-0"
                              data-testid={`preview-matches-sample-count-${idx}`}
                            >
                              ×{s.count}
                            </Badge>
                            <span className="font-mono text-xs break-words">
                              {s.reason}
                            </span>
                            <span className="ml-auto text-xs text-muted-foreground whitespace-nowrap">
                              {formatLastSeen(s.lastSeenAt)}
                            </span>
                          </li>
                        ))}
                      </ul>
                      {previewMatches.distinctReasonCount >
                        previewMatches.sample.length && (
                        <p className="text-xs text-muted-foreground">
                          …and{" "}
                          {previewMatches.distinctReasonCount -
                            previewMatches.sample.length}{" "}
                          more distinct reason
                          {previewMatches.distinctReasonCount -
                            previewMatches.sample.length ===
                          1
                            ? ""
                            : "s"}{" "}
                          not shown.
                        </p>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      Preview only — no mapping has been saved yet.
                    </p>
                    {/* Task #884 — drill into the actual bills behind the
                        count. Deep-linkable standalone route so the list
                        view can be shared with a colleague. Opens in a new
                        tab so the half-filled Add form stays put. */}
                    <a
                      href={`/admin/webhooks/cancellation-mappings/preview-matches?phrase=${encodeURIComponent(
                        previewMatches.phrase,
                      )}&days=${previewMatches.days}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-primary underline underline-offset-2 hover:text-primary/80 whitespace-nowrap"
                      data-testid="link-view-matching-cancellations"
                      title="Open the list of actual cancelled bills whose reason matches this phrase"
                    >
                      View matching cancellations →
                    </a>
                  </div>
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Test a reason</CardTitle>
          <CardDescription>
            Paste a real cancel reason to see which mapping (or built-in
            fallback) would win. Uses the exact same matching as the live
            <code> billing.cancelled</code> webhook.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label>Cancel reason</Label>
            <Input
              value={previewReason}
              onChange={(e) => setPreviewReason(e.target.value)}
              placeholder='e.g. "Patient walked out before billing"'
              data-testid="input-preview-reason"
              onKeyDown={(e) => {
                if (e.key === "Enter" && previewReason.trim()) {
                  preview.mutate(previewReason);
                }
              }}
            />
          </div>
          <Button
            onClick={() => preview.mutate(previewReason)}
            disabled={preview.isPending || !previewReason.trim()}
            data-testid="button-preview-mapping"
          >
            {preview.isPending ? "Checking…" : "Preview category"}
          </Button>
          {previewResult && (
            <div
              className="rounded-md border p-3 text-sm space-y-1"
              data-testid="preview-result"
            >
              {previewResult.source === "mapping" ? (
                <>
                  <div>
                    Matched mapping phrase{" "}
                    <span className="font-mono text-xs bg-muted px-1 py-0.5 rounded">
                      {previewResult.matchedPhrase}
                    </span>
                  </div>
                  <div>
                    Webhook would send category{" "}
                    <Badge variant="default" data-testid="preview-category">
                      {previewResult.category}
                    </Badge>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    No mapping matched — would fall back to the built-in
                    keyword categoriser.
                  </div>
                  <div>
                    Webhook would send category{" "}
                    <Badge variant="secondary" data-testid="preview-category">
                      {previewResult.category}
                    </Badge>
                  </div>
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card data-testid="card-bulk-preview">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ListChecks className="h-5 w-5" /> Test a list of reasons
          </CardTitle>
          <CardDescription>
            Paste a batch of cancel reasons (one per line) or upload a CSV to
            see, row by row, which mapping (or built-in fallback) would win
            for each. Uses the exact same matching as the live{" "}
            <code>billing.cancelled</code> webhook. CSV uploads use the first
            column of each row; an optional <code>reason</code> header is
            skipped automatically. Up to {BULK_PREVIEW_MAX_ROWS} rows per
            run.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="bulk-preview-input">Cancel reasons</Label>
            <Textarea
              id="bulk-preview-input"
              value={bulkInput}
              onChange={(e) => setBulkInput(e.target.value)}
              placeholder={
                "Paste one reason per line, e.g.\n" +
                "Patient walked out\n" +
                "Re-billed\n" +
                "Wrong dept billing"
              }
              rows={6}
              data-testid="textarea-bulk-preview"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => runBulkPreview(bulkInput)}
              disabled={bulkPreview.isPending || !bulkInput.trim()}
              data-testid="button-bulk-preview"
            >
              {bulkPreview.isPending ? "Checking…" : "Preview all"}
            </Button>
            <Button
              variant="outline"
              onClick={() => bulkFileInputRef.current?.click()}
              disabled={bulkPreview.isPending}
              data-testid="button-bulk-preview-upload"
            >
              <Upload className="h-4 w-4 mr-1" />
              Upload CSV
            </Button>
            {(bulkInput || bulkResult) && (
              <Button
                variant="ghost"
                onClick={() => {
                  setBulkInput("");
                  setBulkResult(null);
                }}
                disabled={bulkPreview.isPending}
                data-testid="button-bulk-preview-clear"
              >
                Clear
              </Button>
            )}
            <input
              ref={bulkFileInputRef}
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              className="hidden"
              onChange={onPickBulkFile}
              data-testid="input-bulk-preview-file"
            />
          </div>
          {bulkResult && (
            <div
              className="rounded-md border p-3 text-sm space-y-3"
              data-testid="bulk-preview-result"
            >
              <div className="flex flex-wrap gap-2">
                <Badge variant="secondary" data-testid="bulk-preview-total">
                  {bulkResult.total} row
                  {bulkResult.total === 1 ? "" : "s"}
                </Badge>
                <Badge
                  variant="default"
                  data-testid="bulk-preview-mapping-count"
                >
                  {bulkResult.mappingCount} matched a mapping
                </Badge>
                <Badge
                  variant="secondary"
                  data-testid="bulk-preview-builtin-count"
                >
                  {bulkResult.builtinCount} matched a built-in
                </Badge>
                <Badge
                  variant={bulkResult.otherCount > 0 ? "destructive" : "secondary"}
                  data-testid="bulk-preview-other-count"
                >
                  {bulkResult.otherCount} fell back to{" "}
                  <code className="ml-1">other</code>
                </Badge>
                {bulkResult.emptyCount > 0 && (
                  <Badge
                    variant="outline"
                    data-testid="bulk-preview-empty-count"
                  >
                    {bulkResult.emptyCount} blank row
                    {bulkResult.emptyCount === 1 ? "" : "s"} skipped
                  </Badge>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  onClick={copyBulkPreviewTsv}
                  data-testid="button-bulk-preview-copy-tsv"
                >
                  <ClipboardCopy className="h-4 w-4 mr-1" />
                  Copy as TSV
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={downloadBulkPreviewCsv}
                  data-testid="button-bulk-preview-download-csv"
                >
                  <Download className="h-4 w-4 mr-1" />
                  Download results as CSV
                </Button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-muted-foreground">
                    <tr>
                      <th className="text-left font-medium px-2 py-1 w-10">
                        #
                      </th>
                      <th className="text-left font-medium px-2 py-1">
                        Reason
                      </th>
                      <th className="text-left font-medium px-2 py-1">
                        Source
                      </th>
                      <th className="text-left font-medium px-2 py-1">
                        Matched phrase
                      </th>
                      <th className="text-left font-medium px-2 py-1">
                        Category
                      </th>
                      <th
                        className="text-right font-medium px-2 py-1 w-px"
                        aria-label="Action"
                      ></th>
                    </tr>
                  </thead>
                  <tbody>
                    {bulkResult.rows.map((r) => {
                      const isOther =
                        r.source === "builtin" && r.category === "other";
                      return (
                        <tr
                          key={r.row}
                          className={
                            "border-t transition-colors duration-700 " +
                            (highlightedRow === r.row
                              ? "animate-row-flash "
                              : "") +
                            (isOther ? "bg-destructive/5" : "")
                          }
                          data-testid={`bulk-preview-row-${r.row}`}
                        >
                          <td className="px-2 py-1 font-mono text-muted-foreground">
                            {r.row}
                          </td>
                          <td className="px-2 py-1 font-mono break-words max-w-md">
                            {r.source === "empty" ? (
                              <span className="text-muted-foreground italic">
                                (blank)
                              </span>
                            ) : (
                              r.reason
                            )}
                          </td>
                          <td className="px-2 py-1">
                            {r.source === "mapping" ? (
                              <Badge variant="default">mapping</Badge>
                            ) : r.source === "builtin" ? (
                              <Badge variant="secondary">built-in</Badge>
                            ) : (
                              <Badge variant="outline">skipped</Badge>
                            )}
                          </td>
                          <td className="px-2 py-1 font-mono">
                            {r.source === "mapping" ? (
                              <span
                                data-testid={`bulk-preview-matched-${r.row}`}
                              >
                                {r.matchedPhrase}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="px-2 py-1">
                            {r.source === "empty" ? (
                              <span className="text-muted-foreground">—</span>
                            ) : (
                              <Badge
                                variant={isOther ? "destructive" : "outline"}
                                data-testid={`bulk-preview-category-${r.row}`}
                              >
                                {r.category}
                              </Badge>
                            )}
                          </td>
                          <td className="px-2 py-1 text-right whitespace-nowrap">
                            {/* Task #865 — only the `other` fallback rows
                                get a one-click jump back to the Add form;
                                rows that already matched a mapping or
                                built-in keyword don't need re-mapping and
                                we keep the action column quiet for them.
                                `isOther` already implies source === "builtin"
                                so r.reason is guaranteed defined here. */}
                            {isOther ? (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => startMapping(r.reason, r.row)}
                                data-testid={`button-map-bulk-preview-${r.row}`}
                              >
                                Map this
                                <ArrowRight className="h-4 w-4 ml-1" />
                              </Button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card ref={unmappedCardRef} data-testid="card-unmapped-reasons">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Inbox className="h-5 w-5" /> Recent reasons still unmapped
          </CardTitle>
          <CardDescription>
            The most-frequent free-text cancel reasons from the last{" "}
            {unmappedQuery.data?.days ?? 30} days that no mapping or built-in
            keyword would catch — they currently bucket as <code>other</code>{" "}
            on the <code>billing.cancelled</code> webhook. Click{" "}
            <strong>Map this</strong> to pre-fill the form above and pick a
            category.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {unmappedCue && (
            <div
              key={`${unmappedCue.reason}-${unmappedCue.removed}`}
              className={
                "animate-row-flash m-4 mb-0 rounded-md border px-3 py-2 text-sm " +
                (unmappedCue.removed
                  ? "border-emerald-500/40 text-emerald-700 dark:text-emerald-400"
                  : "border-amber-500/40 text-amber-700 dark:text-amber-500")
              }
              role="status"
              aria-live="polite"
              data-testid="unmapped-map-cue"
            >
              {unmappedCue.removed ? (
                <>
                  Mapped —{" "}
                  <code className="font-mono">{unmappedCue.reason}</code> is no
                  longer in the unmapped list.
                </>
              ) : (
                <>
                  Mapping added, but{" "}
                  <code className="font-mono">{unmappedCue.reason}</code> is
                  still unmapped — the new phrase didn’t catch it.
                </>
              )}
            </div>
          )}
          {unmappedQuery.isLoading ? (
            <p className="text-sm text-muted-foreground text-center py-8">
              Loading…
            </p>
          ) : unmappedQuery.isError ? (
            <p
              className="text-sm text-destructive text-center py-8"
              data-testid="unmapped-error"
            >
              Could not load suggestions:{" "}
              {(unmappedQuery.error as Error).message}
            </p>
          ) : (unmappedQuery.data?.rows.length ?? 0) === 0 ? (
            <p
              className="text-sm text-muted-foreground text-center py-8"
              data-testid="unmapped-empty"
            >
              Nothing falls into the <code>other</code> bucket right now —
              every recent reason is either mapped or matched by a built-in
              keyword.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">
                      Reason
                    </th>
                    <th className="text-right font-medium px-4 py-2">
                      Times seen
                    </th>
                    <th className="text-left font-medium px-4 py-2">
                      Last seen
                    </th>
                    <th className="text-right font-medium px-4 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {unmappedQuery.data!.rows.map((u, idx) => (
                    <tr
                      key={`${u.reason}-${idx}`}
                      className="border-t"
                      data-testid={`row-unmapped-${idx}`}
                    >
                      <td className="px-4 py-2 max-w-md">
                        <span
                          className="font-mono text-xs break-words"
                          data-testid={`unmapped-reason-${idx}`}
                        >
                          {u.reason}
                        </span>
                        {u.hint &&
                          (u.hint.kind === "mapping" &&
                          u.hint.mappingId != null ? (
                            <button
                              type="button"
                              onClick={() =>
                                startEditMapping(u.hint!.mappingId!)
                              }
                              className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500 hover:underline text-left"
                              title="Looks like a near-miss of an existing mapping. Click to edit that mapping instead of creating a duplicate."
                              data-testid={`unmapped-hint-${idx}`}
                            >
                              <Lightbulb className="h-3 w-3 shrink-0" />
                              <span>
                                Closest mapping:{" "}
                                <code className="font-mono">
                                  {u.hint.phrase}
                                </code>{" "}
                                → <code>{u.hint.category}</code>
                              </span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => startMapping(u.hint!.phrase)}
                              className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500 hover:underline text-left"
                              title="Almost matched a built-in keyword. Click to pre-fill that keyword as a new mapping phrase."
                              data-testid={`unmapped-hint-${idx}`}
                            >
                              <Lightbulb className="h-3 w-3 shrink-0" />
                              <span>
                                Almost matched built-in keyword{" "}
                                <code className="font-mono">
                                  {u.hint.phrase}
                                </code>
                              </span>
                            </button>
                          ))}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <Badge
                          variant="secondary"
                          data-testid={`unmapped-count-${idx}`}
                        >
                          {u.count}
                        </Badge>
                      </td>
                      <td className="px-4 py-2 text-xs text-muted-foreground whitespace-nowrap">
                        {formatLastSeen(u.lastSeenAt)}
                      </td>
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => startMapping(u.reason, undefined, true)}
                          data-testid={`button-map-unmapped-${idx}`}
                        >
                          Map this
                          <ArrowRight className="h-4 w-4 ml-1" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="space-y-1.5">
              <CardTitle>Active mappings</CardTitle>
              <CardDescription>
                {listQuery.isLoading
                  ? "Loading…"
                  : `${rows.length} mapping${rows.length === 1 ? "" : "s"}.`}{" "}
                <span className="text-xs">
                  Usage column shows how many cancellations in the last{" "}
                  {usageWindowDays} days each mapping matched — handy for
                  spotting mappings that are no longer pulling their weight.
                </span>
              </CardDescription>
            </div>
            {/* Task #879 — admin-selectable trailing window for the
                Usage column. Re-fetches `/usage?days=…` and updates the
                column header label. Selection mirrored to the URL +
                localStorage so it survives reloads and link-sharing. */}
            <div className="flex items-center gap-2 shrink-0">
              <Label
                htmlFor="select-usage-window"
                className="text-xs text-muted-foreground whitespace-nowrap"
              >
                Window
              </Label>
              <Select
                value={
                  showCustomUsageInput ? "custom" : String(usageDays)
                }
                onValueChange={(v) => {
                  if (v === "custom") {
                    setCustomUsageMode(true);
                    setCustomUsageInput(String(usageDays));
                    setCustomUsageError(null);
                    return;
                  }
                  const n = Number(v);
                  if (
                    (USAGE_WINDOW_PRESETS as readonly number[]).includes(n)
                  ) {
                    setCustomUsageMode(false);
                    setCustomUsageError(null);
                    setCustomUsageInput(String(n));
                    setUsageDays(n);
                  }
                }}
              >
                <SelectTrigger
                  id="select-usage-window"
                  className="h-8 w-[140px]"
                  data-testid="select-usage-window"
                  aria-label="Usage window in days"
                >
                  <SelectValue>
                    {showCustomUsageInput
                      ? `Custom (${usageDays}d)`
                      : `Last ${usageDays} days`}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {USAGE_WINDOW_PRESETS.map((d) => (
                    <SelectItem
                      key={d}
                      value={String(d)}
                      data-testid={`select-usage-window-option-${d}`}
                    >
                      Last {d} days
                    </SelectItem>
                  ))}
                  <SelectItem
                    value="custom"
                    data-testid="select-usage-window-option-custom"
                  >
                    Custom…
                  </SelectItem>
                </SelectContent>
              </Select>
              {showCustomUsageInput && (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-1">
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={MIN_USAGE_DAYS}
                      max={MAX_USAGE_DAYS}
                      step={1}
                      value={customUsageInput}
                      onChange={(e) => {
                        setCustomUsageInput(e.target.value);
                        if (customUsageError) setCustomUsageError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          applyCustomUsageDays();
                        }
                      }}
                      className="h-8 w-[80px]"
                      aria-label={`Custom usage window in days (${MIN_USAGE_DAYS}–${MAX_USAGE_DAYS})`}
                      aria-invalid={customUsageError != null}
                      data-testid="input-usage-window-custom"
                    />
                    <span className="text-xs text-muted-foreground">
                      days
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-8"
                      onClick={applyCustomUsageDays}
                      data-testid="button-usage-window-custom-apply"
                    >
                      Apply
                    </Button>
                  </div>
                  {customUsageError && (
                    <p
                      className="text-xs text-destructive"
                      data-testid="text-usage-window-custom-error"
                    >
                      {customUsageError}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {rows.length === 0 && !listQuery.isLoading ? (
            <p className="text-sm text-muted-foreground text-center py-8">
              No mappings yet. Cancel reasons fall back to the built-in
              keyword matcher.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">Phrase</th>
                    <th className="text-left font-medium px-4 py-2">Category</th>
                    <th
                      className="text-right font-medium px-4 py-2 whitespace-nowrap"
                      title={`Cancellations matched in the last ${usageWindowDays} days`}
                    >
                      Usage ({usageWindowDays}d)
                    </th>
                    <th className="text-left font-medium px-4 py-2 whitespace-nowrap">
                      Last match
                    </th>
                    <th className="text-right font-medium px-4 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => {
                    const editing = editId === m.id;
                    const usage = usageById.get(m.id);
                    const usageCount = usage?.count ?? 0;
                    const usageLoading = usageQuery.isLoading;
                    // Task #885 — only show the before/after preview for
                    // the row currently being edited, and only while the
                    // previewed phrases still match what's on screen (the
                    // saved phrase + the trimmed edit input). Keeps the
                    // counts honest if the admin keeps typing.
                    const showEditPreview =
                      editing &&
                      editPreview != null &&
                      editPreview.mappingId === m.id &&
                      editPreview.currentPhrase === m.phrase &&
                      editPreview.nextPhrase === editPhrase.trim();
                    return (
                      <Fragment key={m.id}>
                      <tr
                        className="border-t"
                        data-testid={`row-mapping-${m.id}`}
                      >
                        <td className="px-4 py-2">
                          {editing ? (
                            <Input
                              value={editPhrase}
                              onChange={(e) => {
                                setEditPhrase(e.target.value);
                                // Hide a stale before/after preview as
                                // soon as the phrase changes so the
                                // counts never disagree with the input.
                                if (editPreview) setEditPreview(null);
                              }}
                              data-testid={`input-edit-phrase-${m.id}`}
                            />
                          ) : (
                            <span className="font-mono text-xs">{m.phrase}</span>
                          )}
                        </td>
                        <td className="px-4 py-2">
                          {editing ? (
                            <Input
                              value={editCategory}
                              onChange={(e) => setEditCategory(e.target.value)}
                              data-testid={`input-edit-category-${m.id}`}
                            />
                          ) : (
                            <Badge variant="outline" className="text-xs">
                              {m.category}
                            </Badge>
                          )}
                        </td>
                        <td className="px-4 py-2 text-right whitespace-nowrap">
                          {usageLoading ? (
                            <span className="text-xs text-muted-foreground">
                              …
                            </span>
                          ) : (
                            // Task #878 — clickable for ALL mappings
                            // (including zero-usage). Zero-count rows
                            // open the drill-down too so admins see the
                            // empty state and can confirm the mapping
                            // is dead before pruning it.
                            <button
                              type="button"
                              onClick={() => setMatchedBillsMappingId(m.id)}
                              className="rounded-sm focus:outline-none focus:ring-2 focus:ring-ring"
                              title={
                                usageCount > 0
                                  ? "Show the cancelled bills credited to this mapping in the trailing window."
                                  : "No cancellations matched this mapping in the window — open to confirm or prune."
                              }
                              aria-label={
                                usageCount > 0
                                  ? `Show ${usageCount} matched bills for ${m.phrase}`
                                  : `Open empty match list for ${m.phrase}`
                              }
                              data-testid={`mapping-usage-${m.id}`}
                            >
                              {usageCount > 0 ? (
                                <Badge
                                  variant="secondary"
                                  className="cursor-pointer hover:bg-secondary/80"
                                >
                                  {usageCount}
                                </Badge>
                              ) : (
                                <span className="text-xs text-muted-foreground underline-offset-2 hover:underline">
                                  0
                                </span>
                              )}
                            </button>
                          )}
                        </td>
                        <td className="px-4 py-2 text-xs text-muted-foreground whitespace-nowrap">
                          {usageLoading
                            ? "…"
                            : usage?.lastMatchedAt
                              ? formatLastSeen(usage.lastMatchedAt)
                              : "—"}
                        </td>
                        <td className="px-4 py-2 text-right whitespace-nowrap">
                          {editing ? (
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  update.mutate({
                                    id: m.id,
                                    phrase: editPhrase,
                                    category: editCategory,
                                  })
                                }
                                disabled={update.isPending}
                                data-testid={`button-save-mapping-${m.id}`}
                              >
                                <Check className="h-4 w-4" />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  editPreviewMutation.mutate({
                                    mappingId: m.id,
                                    currentPhrase: m.phrase,
                                    nextPhrase: editPhrase.trim(),
                                  })
                                }
                                disabled={
                                  editPreviewMutation.isPending ||
                                  !editPhrase.trim()
                                }
                                title="Preview how many recent cancellations the new phrase would catch vs. the current one — without saving"
                                data-testid={`button-preview-edit-${m.id}`}
                              >
                                <Lightbulb className="h-4 w-4" />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setEditId(null);
                                  setEditPreview(null);
                                }}
                                data-testid={`button-cancel-mapping-${m.id}`}
                              >
                                <X className="h-4 w-4" />
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setEditId(m.id);
                                  setEditPhrase(m.phrase);
                                  setEditCategory(m.category);
                                  setEditPreview(null);
                                }}
                                data-testid={`button-edit-mapping-${m.id}`}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  if (
                                    window.confirm(
                                      `Remove mapping "${m.phrase}" → ${m.category}?`,
                                    )
                                  ) {
                                    remove.mutate(m.id);
                                  }
                                }}
                                disabled={remove.isPending}
                                data-testid={`button-delete-mapping-${m.id}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                      {showEditPreview && (
                        <tr
                          className="border-t bg-muted/20"
                          data-testid={`edit-preview-row-${m.id}`}
                        >
                          <td colSpan={5} className="px-4 py-3">
                            <div
                              className="rounded-md border bg-background p-3 text-sm space-y-2"
                              data-testid={`edit-preview-result-${m.id}`}
                            >
                              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                                Before vs. after — recent cancellations
                                matched (last {editPreview!.next.days} days)
                              </p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div className="space-y-1">
                                  <div className="flex items-center gap-2">
                                    <Badge variant="secondary">Current</Badge>
                                    <span
                                      className="font-mono text-xs bg-muted px-1 py-0.5 rounded break-words"
                                      data-testid={`edit-preview-current-phrase-${m.id}`}
                                    >
                                      {editPreview!.currentPhrase}
                                    </span>
                                  </div>
                                  <p className="text-muted-foreground">
                                    <span
                                      className="font-semibold text-foreground"
                                      data-testid={`edit-preview-current-count-${m.id}`}
                                    >
                                      {editPreview!.current.matchCount}
                                    </span>{" "}
                                    cancellation
                                    {editPreview!.current.matchCount === 1
                                      ? ""
                                      : "s"}{" "}
                                    across{" "}
                                    {editPreview!.current.distinctReasonCount}{" "}
                                    distinct reason
                                    {editPreview!.current
                                      .distinctReasonCount === 1
                                      ? ""
                                      : "s"}
                                    .
                                  </p>
                                </div>
                                <div className="space-y-1">
                                  <div className="flex items-center gap-2">
                                    <Badge variant="default">
                                      After save
                                    </Badge>
                                    <span
                                      className="font-mono text-xs bg-muted px-1 py-0.5 rounded break-words"
                                      data-testid={`edit-preview-next-phrase-${m.id}`}
                                    >
                                      {editPreview!.nextPhrase}
                                    </span>
                                  </div>
                                  <p className="text-muted-foreground">
                                    <span
                                      className="font-semibold text-foreground"
                                      data-testid={`edit-preview-next-count-${m.id}`}
                                    >
                                      {editPreview!.next.matchCount}
                                    </span>{" "}
                                    cancellation
                                    {editPreview!.next.matchCount === 1
                                      ? ""
                                      : "s"}{" "}
                                    across{" "}
                                    {editPreview!.next.distinctReasonCount}{" "}
                                    distinct reason
                                    {editPreview!.next.distinctReasonCount ===
                                    1
                                      ? ""
                                      : "s"}
                                    .
                                  </p>
                                </div>
                              </div>
                              {(() => {
                                const delta =
                                  editPreview!.next.matchCount -
                                  editPreview!.current.matchCount;
                                if (delta === 0) {
                                  return (
                                    <p
                                      className="text-xs text-muted-foreground"
                                      data-testid={`edit-preview-delta-${m.id}`}
                                    >
                                      No change — the new phrase matches the
                                      same number of recent cancellations.
                                    </p>
                                  );
                                }
                                const lost = delta < 0;
                                return (
                                  <p
                                    className={`text-xs ${lost ? "text-destructive" : "text-foreground"}`}
                                    data-testid={`edit-preview-delta-${m.id}`}
                                  >
                                    {lost ? (
                                      <>
                                        Tightening this phrase would{" "}
                                        <span className="font-semibold">
                                          drop {Math.abs(delta)} recent
                                          cancellation
                                          {Math.abs(delta) === 1 ? "" : "s"}
                                        </span>{" "}
                                        from this category.
                                      </>
                                    ) : (
                                      <>
                                        The new phrase would{" "}
                                        <span className="font-semibold">
                                          catch {delta} more recent
                                          cancellation
                                          {delta === 1 ? "" : "s"}
                                        </span>{" "}
                                        for this category.
                                      </>
                                    )}
                                  </p>
                                );
                              })()}
                              <p className="text-xs text-muted-foreground">
                                Preview only — your edit has not been saved
                                yet.
                              </p>
                            </div>
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Task #878 — drill-down dialog for the Usage badge. The query is
          gated on `matchedBillsMappingId` so this is a no-op until the
          admin actually clicks a badge. Closing the dialog clears the
          id, which both hides the modal and invalidates the gate so a
          subsequent open re-fetches (the mapping's match list could
          have changed in the interim). */}
      <Dialog
        open={matchedBillsMappingId != null}
        onOpenChange={(open) => {
          if (!open) setMatchedBillsMappingId(null);
        }}
      >
        <DialogContent
          className="max-w-3xl"
          data-testid="dialog-matched-bills"
        >
          <DialogHeader>
            <DialogTitle>Matched cancellations</DialogTitle>
            <DialogDescription>
              {matchedBillsFirstPage ? (
                <>
                  Cancelled bills credited to{" "}
                  <span className="font-mono">
                    {matchedBillsFirstPage.mapping.phrase}
                  </span>{" "}
                  →{" "}
                  <Badge variant="outline" className="text-xs">
                    {matchedBillsFirstPage.mapping.category}
                  </Badge>{" "}
                  in the last {matchedBillsFirstPage.days} days.
                </>
              ) : (
                "Cancelled bills credited to this mapping in the trailing window."
              )}
            </DialogDescription>
          </DialogHeader>

          {matchedBillsQuery.isLoading ? (
            <div
              className="py-8 text-center text-sm text-muted-foreground"
              data-testid="dialog-matched-bills-loading"
            >
              Loading matched bills…
            </div>
          ) : matchedBillsQuery.isError ? (
            <div
              className="py-8 text-center text-sm text-destructive"
              data-testid="dialog-matched-bills-error"
            >
              Could not load matched bills.{" "}
              {(matchedBillsQuery.error as Error | undefined)?.message ?? ""}
            </div>
          ) : matchedBillsAllRows.length === 0 && matchedBillsFirstPage ? (
            <div
              className="py-8 text-center text-sm text-muted-foreground"
              data-testid="dialog-matched-bills-empty"
            >
              No cancelled bills matched this mapping in the last{" "}
              {matchedBillsFirstPage.days} days. The mapping is still
              active but unused — consider removing it if this stays at
              zero.
            </div>
          ) : matchedBillsFirstPage ? (
            <div className="space-y-3">
              <div
                className="text-xs text-muted-foreground"
                data-testid="dialog-matched-bills-summary"
              >
                Showing {matchedBillsAllRows.length} of{" "}
                {matchedBillsFirstPage.totalCount ?? matchedBillsAllRows.length}{" "}
                match
                {(matchedBillsFirstPage.totalCount ??
                  matchedBillsAllRows.length) === 1
                  ? ""
                  : "es"}
                {(matchedBillsFirstPage.totalCount ?? 0) >
                matchedBillsAllRows.length
                  ? " (most recent first)"
                  : ""}
                .
              </div>
              <div className="overflow-x-auto border rounded-md">
                <table className="w-full text-sm">
                  <thead className="bg-muted">
                    <tr>
                      <th className="text-left font-medium px-3 py-2 whitespace-nowrap">
                        Cancelled
                      </th>
                      <th className="text-left font-medium px-3 py-2 whitespace-nowrap">
                        Patient
                      </th>
                      <th className="text-left font-medium px-3 py-2">
                        Reason
                      </th>
                      <th className="text-left font-medium px-3 py-2 whitespace-nowrap">
                        Branch
                      </th>
                      <th className="text-left font-medium px-3 py-2 whitespace-nowrap">
                        Bill #
                      </th>
                      <th className="text-right font-medium px-3 py-2 whitespace-nowrap">
                        Amount
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {matchedBillsAllRows.map((b) => (
                      <tr
                        key={b.id}
                        className="border-t align-top"
                        data-testid={`matched-bill-row-${b.id}`}
                      >
                        <td className="px-3 py-2 whitespace-nowrap text-xs text-muted-foreground">
                          {formatBillDate(b.cancelledAt)}
                        </td>
                        <td className="px-3 py-2 text-xs">
                          {b.patientName ?? "—"}
                          {b.patientMrn ? (
                            <span className="block font-mono text-[11px] text-muted-foreground">
                              {b.patientMrn}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2">
                          <span className="break-words">
                            {b.cancellationReason ?? "—"}
                          </span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-xs">
                          {b.branchName ??
                            (b.branchId != null
                              ? `Branch #${b.branchId}`
                              : "—")}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap font-mono text-xs">
                          {b.billNumber ? (
                            // Task #878 — bill # opens the Billing
                            // module in a new tab with the bill number
                            // pre-filled as a query param so the admin
                            // can land on the right context without
                            // losing the drill-down. Opens in a new
                            // tab so the modal stays put for further
                            // auditing.
                            <a
                              href={`/billing?bill=${encodeURIComponent(b.billNumber)}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-primary underline underline-offset-2 hover:text-primary/80"
                              title={`Open bill ${b.billNumber} in a new tab`}
                              data-testid={`matched-bill-link-${b.id}`}
                            >
                              {b.billNumber}
                            </a>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap font-mono text-xs">
                          {formatAmount(b.netAmount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {/* Task #928 — "Load more" pager. Visible whenever the
                  service reported a `nextCursor` on the most recent
                  page; clicking fetches the next page and appends it
                  to the table. Disabled while the request is in
                  flight so a double-click can't queue redundant
                  fetches. The button hides itself once we hit the
                  last page (no nextCursor). */}
              {matchedBillsQuery.hasNextPage ? (
                <div className="flex justify-center pt-1">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void matchedBillsQuery.fetchNextPage();
                    }}
                    disabled={matchedBillsQuery.isFetchingNextPage}
                    data-testid="dialog-matched-bills-load-more"
                  >
                    {matchedBillsQuery.isFetchingNextPage
                      ? "Loading…"
                      : "Load more"}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
