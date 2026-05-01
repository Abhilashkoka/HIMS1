import { useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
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
  Tags,
  Plus,
  Trash2,
  Pencil,
  Check,
  X,
  Download,
  Upload,
  ClipboardPaste,
  Inbox,
  ArrowRight,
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

interface UnmappedReason {
  reason: string;
  count: number;
  lastSeenAt: string;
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

  // Task #258 — per-mapping usage counts over the trailing window.
  // Merged into the Active mappings table by id; mappings absent from
  // the response render as 0 so admins can spot dead rows to prune.
  const usageQuery = useQuery<MappingUsageResponse>({
    queryKey: ["cancellation-mappings", "usage"],
    queryFn: () =>
      jsonFetch<MappingUsageResponse>("/public-api/cancellation-mappings/usage"),
  });

  const [phrase, setPhrase] = useState("");
  const [category, setCategory] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [editPhrase, setEditPhrase] = useState("");
  const [editCategory, setEditCategory] = useState("");

  // Used by the "Map this" buttons in the unmapped-reasons card to scroll
  // back up to the create form and focus the category input — the phrase
  // is pre-filled, the admin just needs to pick a category.
  const phraseInputRef = useRef<HTMLInputElement | null>(null);
  const categoryInputRef = useRef<HTMLInputElement | null>(null);

  function startMapping(reason: string) {
    setPhrase(reason);
    setCategory("");
    // Defer focus until the state update has flushed.
    setTimeout(() => {
      categoryInputRef.current?.focus();
      phraseInputRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }, 0);
  }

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

  const create = useMutation({
    mutationFn: () =>
      jsonFetch<Mapping>("/public-api/cancellation-mappings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phrase, category }),
      }),
    onSuccess: () => {
      toast({ title: "Mapping added" });
      setPhrase("");
      setCategory("");
      // Invalidate the list AND the unmapped suggestions: the new mapping
      // may now match one of the rows we were just suggesting, so the
      // suggestions list should shrink accordingly.
      qc.invalidateQueries({ queryKey: ["cancellation-mappings"] });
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
      importCsv.mutate(text);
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
  const usageWindowDays = usageQuery.data?.days ?? 30;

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
            then upload the file — or paste the rows directly below — to
            apply the changes. Existing phrases are updated, new ones are
            inserted, and bad rows are reported below without stopping the
            rest of the import. Header row is{" "}
            <code>phrase,category</code> (also accepts tab-separated rows
            copied straight from a spreadsheet).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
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
              disabled={importCsv.isPending}
              data-testid="button-import-mappings-csv"
            >
              <Upload className="h-4 w-4 mr-1" />
              {importCsv.isPending ? "Importing…" : "Import CSV"}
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
              onChange={(e) => setPastedCsv(e.target.value)}
              placeholder={
                "phrase,category\nre-billed,re_billed\nPT walked out,walked_out"
              }
              rows={5}
              className="font-mono text-xs"
              data-testid="textarea-paste-mappings-csv"
            />
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                onClick={() => importCsv.mutate(normalisePastedCsv(pastedCsv))}
                disabled={importCsv.isPending || !pastedCsv.trim()}
                data-testid="button-import-pasted-csv"
              >
                <ClipboardPaste className="h-4 w-4 mr-1" />
                {importCsv.isPending ? "Importing…" : "Import pasted rows"}
              </Button>
              {pastedCsv.trim() && (
                <Button
                  variant="ghost"
                  onClick={() => setPastedCsv("")}
                  disabled={importCsv.isPending}
                  data-testid="button-clear-pasted-csv"
                >
                  Clear
                </Button>
              )}
            </div>
          </div>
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
                onChange={(e) => setPhrase(e.target.value)}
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
          <Button
            onClick={() => create.mutate()}
            disabled={create.isPending || !phrase.trim() || !category.trim()}
            data-testid="button-add-mapping"
          >
            <Plus className="h-4 w-4 mr-1" />
            {create.isPending ? "Adding…" : "Add mapping"}
          </Button>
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

      <Card data-testid="card-unmapped-reasons">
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
                          onClick={() => startMapping(u.reason)}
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
                    return (
                      <tr
                        key={m.id}
                        className="border-t"
                        data-testid={`row-mapping-${m.id}`}
                      >
                        <td className="px-4 py-2">
                          {editing ? (
                            <Input
                              value={editPhrase}
                              onChange={(e) => setEditPhrase(e.target.value)}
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
                          ) : usageCount > 0 ? (
                            <Badge
                              variant="secondary"
                              data-testid={`mapping-usage-${m.id}`}
                            >
                              {usageCount}
                            </Badge>
                          ) : (
                            <span
                              className="text-xs text-muted-foreground"
                              title="No cancellations matched this mapping in the window — consider removing it."
                              data-testid={`mapping-usage-${m.id}`}
                            >
                              0
                            </span>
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
                                onClick={() => setEditId(null)}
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
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
