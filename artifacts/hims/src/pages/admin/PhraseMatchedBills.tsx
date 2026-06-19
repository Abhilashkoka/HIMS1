import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useSearch, Link } from "wouter";
import { authFetch } from "@/lib/authFetch";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

// Task #884 — drill-down list of the actual cancelled bills whose reason
// matches a candidate phrase from the "Preview matches" panel. Mirrors
// the API shape returned by
// `GET /public-api/cancellation-mappings/phrase-matched-bills`.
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

interface PhraseMatchedBillsResponse {
  phrase: string;
  rows: MatchedBillRow[];
  totalCount: number | null;
  nextCursor: string | null;
  days: number;
  limit: number;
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
  return n.toLocaleString("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  });
}

export default function PhraseMatchedBills() {
  const search = useSearch();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const phrase = (params.get("phrase") ?? "").trim();
  const daysParam = Number(params.get("days"));
  const days = Number.isFinite(daysParam) && daysParam > 0 ? daysParam : undefined;

  const query = useInfiniteQuery({
    queryKey: ["phrase-matched-bills", phrase, days],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }: { pageParam: string | null }) => {
      const qs = new URLSearchParams({ phrase });
      if (days != null) qs.set("days", String(days));
      if (pageParam) qs.set("cursor", pageParam);
      return jsonFetch<PhraseMatchedBillsResponse>(
        `/public-api/cancellation-mappings/phrase-matched-bills?${qs.toString()}`,
      );
    },
    getNextPageParam: (lastPage: PhraseMatchedBillsResponse) =>
      lastPage.nextCursor ?? undefined,
    enabled: phrase.length > 0,
  });

  const pages = query.data?.pages;
  const firstPage = pages?.[0];
  const allRows = useMemo<MatchedBillRow[]>(
    () => pages?.flatMap((p) => p.rows) ?? [],
    [pages],
  );

  return (
    <div className="space-y-4 p-4" data-testid="page-phrase-matched-bills">
      <div>
        <Link
          href="/admin/webhooks/cancellation-mappings"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          data-testid="link-back-to-mappings"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to cancellation phrase mappings
        </Link>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Matching cancellations</CardTitle>
          <CardDescription>
            {phrase ? (
              <>
                Cancelled bills whose reason contains{" "}
                <span className="font-mono text-xs bg-muted px-1 py-0.5 rounded">
                  {phrase}
                </span>
                {firstPage ? <> in the last {firstPage.days} days.</> : "."} This
                is a preview — no mapping has been saved.
              </>
            ) : (
              "No phrase supplied. Open this view from the Preview matches panel."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!phrase ? (
            <div
              className="py-8 text-center text-sm text-muted-foreground"
              data-testid="phrase-matched-bills-no-phrase"
            >
              Provide a <code>?phrase=</code> query parameter to list matching
              cancellations.
            </div>
          ) : query.isLoading ? (
            <div
              className="py-8 text-center text-sm text-muted-foreground"
              data-testid="phrase-matched-bills-loading"
            >
              Loading matching cancellations…
            </div>
          ) : query.isError ? (
            <div
              className="py-8 text-center text-sm text-destructive"
              data-testid="phrase-matched-bills-error"
            >
              Could not load matching cancellations.{" "}
              {(query.error as Error | undefined)?.message ?? ""}
            </div>
          ) : allRows.length === 0 && firstPage ? (
            <div
              className="py-8 text-center text-sm text-muted-foreground"
              data-testid="phrase-matched-bills-empty"
            >
              No cancelled bills in the last {firstPage.days} days contain this
              phrase. Saving a mapping for it won't change any past
              categorisations, but it'll catch future ones.
            </div>
          ) : firstPage ? (
            <div className="space-y-3">
              <div
                className="text-xs text-muted-foreground"
                data-testid="phrase-matched-bills-summary"
              >
                Showing {allRows.length} of{" "}
                {firstPage.totalCount ?? allRows.length} match
                {(firstPage.totalCount ?? allRows.length) === 1 ? "" : "es"}
                {(firstPage.totalCount ?? 0) > allRows.length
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
                      <th className="text-left font-medium px-3 py-2">Reason</th>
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
                    {allRows.map((b) => (
                      <tr
                        key={b.id}
                        className="border-t align-top"
                        data-testid={`phrase-matched-bill-row-${b.id}`}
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
                            <a
                              href={`/billing?bill=${encodeURIComponent(b.billNumber)}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-primary underline underline-offset-2 hover:text-primary/80"
                              title={`Open bill ${b.billNumber} in a new tab`}
                              data-testid={`phrase-matched-bill-link-${b.id}`}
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
              {query.hasNextPage ? (
                <div className="flex justify-center pt-1">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void query.fetchNextPage();
                    }}
                    disabled={query.isFetchingNextPage}
                    data-testid="phrase-matched-bills-load-more"
                  >
                    {query.isFetchingNextPage ? "Loading…" : "Load more"}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
