// /crm/reports — lists the canonical CRM report endpoints and runs a
// /forecast query in a side panel for the selected period. Org admins
// also see a small "Customer success admin" panel that can force a
// fresh AI health-score recompute across every account in the org.
import { useState } from "react";
import { BarChart3, Brain, ExternalLink, HeartPulse, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useForecast, useRecomputeAllAccountHealth } from "@/lib/crm/hooks";
import { STATIC_REPORT_CATALOG } from "@/lib/crm/api";
import { usePermission } from "@/hooks/usePermission";
import { useToast } from "@/hooks/use-toast";
import { Loading, PageBody, PageHeader, formatMoney, apiErrorMessage } from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";

const PERIODS = ["this_quarter", "next_quarter", "this_year"];

export default function CrmReports() {
  const [period, setPeriod] = useState("this_quarter");
  const forecast = useForecast({ period });
  const { isAdmin } = usePermission();
  const { toast } = useToast();
  // Admin-only bulk recompute: server enforces role + a 30-min-per-org rate
  // limit, so the UI just surfaces the tally / error and lets the rest of
  // the app re-fetch via the hook's invalidations.
  const recomputeAll = useRecomputeAllAccountHealth({
    onSuccess: (data) => {
      toast({
        title: "Health scores refreshed",
        description:
          data.total === 0
            ? "No customer accounts are linked to an HMIS org yet — nothing to recompute."
            : data.failed === 0
            ? `Recomputed ${data.ok} of ${data.total} account${data.total === 1 ? "" : "s"}.`
            : `Recomputed ${data.ok} of ${data.total} account${data.total === 1 ? "" : "s"} — ${data.failed} failed.`,
      });
    },
    onError: (err) => {
      toast({
        variant: "destructive",
        title: "Couldn't recompute health scores",
        description: err.body?.error ?? err.message,
      });
    },
  });

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Reports"
        description="Sales analytics and AI-powered revenue forecasting."
      />
      <CrmSubNav />
      <PageBody>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
            {STATIC_REPORT_CATALOG.map(report => {
              const apiHref = `/api/crm${report.path}`;
              return (
                <Card key={report.key} data-testid={`card-report-${report.key}`}>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center gap-2">
                      <BarChart3 className="h-4 w-4 text-muted-foreground" />
                      {report.label}
                    </CardTitle>
                    <CardDescription className="text-xs">{report.description}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    <code
                      className="block text-[11px] text-muted-foreground bg-muted/40 rounded px-2 py-1"
                      data-testid={`endpoint-${report.key}`}
                    >
                      GET {apiHref}
                    </code>
                    <a
                      href={apiHref}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center text-xs text-primary hover:underline"
                      data-testid={`link-report-${report.key}`}
                    >
                      Open endpoint <ExternalLink className="h-3 w-3 ml-1" />
                    </a>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Brain className="h-4 w-4 text-violet-500" />
                Revenue forecast
              </CardTitle>
              <CardDescription>AI-augmented projection for the selected period.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex items-center gap-2 mb-3">
                <Select value={period} onValueChange={setPeriod}>
                  <SelectTrigger className="flex-1" data-testid="select-forecast-period">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PERIODS.map(p => (
                      <SelectItem key={p} value={p}>{p.replace(/_/g, " ")}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button size="sm" variant="ghost" onClick={() => forecast.refetch()} data-testid="button-refresh-forecast">
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>
              {forecast.isLoading ? <Loading /> : (() => {
                // Spec rule 5: when AI is disabled or the forecast endpoint
                // is unavailable, surface the rule-based fallback (zero
                // values + a note) instead of an error state — operators
                // still need to see the layout so they know it's wired up.
                const data = forecast.data;
                const aiOff = forecast.isError || !data;
                return (
                  <div className="space-y-3">
                    <Stat label="Pipeline value" value={formatMoney(data?.pipelineValue ?? 0)} />
                    <Stat label="Weighted forecast" value={formatMoney(data?.weightedForecast ?? 0)} />
                    <Stat label="AI forecast" value={formatMoney(data?.aiForecast ?? 0)} />
                    <Stat label="Commit" value={formatMoney(data?.commitForecast ?? 0)} />
                    <Stat label="Best case" value={formatMoney(data?.bestCaseForecast ?? 0)} />
                    {data?.aiInsight && !aiOff && (
                      <p className="text-xs text-muted-foreground border-t border-border pt-2 mt-2">
                        {data.aiInsight}
                      </p>
                    )}
                    {aiOff && (
                      <p className="text-xs text-muted-foreground border-t border-border pt-2 mt-2" data-testid="forecast-fallback-note">
                        AI forecast unavailable — showing zero baseline. {forecast.isError ? apiErrorMessage(forecast.error, "") : ""}
                      </p>
                    )}
                  </div>
                );
              })()}
            </CardContent>
          </Card>

          {isAdmin && (
            <Card data-testid="card-health-recompute-all">
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <HeartPulse className="h-4 w-4 text-rose-500" />
                  Customer success admin
                </CardTitle>
                <CardDescription>
                  Force a fresh AI health-score recompute for every customer
                  account in your org. Limited to once every 30 minutes.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => recomputeAll.mutate()}
                  disabled={recomputeAll.isPending}
                  data-testid="button-recompute-all-health"
                  title="Trigger the same job the nightly scheduler runs"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 mr-2 ${recomputeAll.isPending ? "animate-spin" : ""}`}
                  />
                  {recomputeAll.isPending ? "Recomputing…" : "Recompute all health scores"}
                </Button>
                <p className="text-xs text-muted-foreground">
                  Use after an AI service outage or a pricing change that
                  invalidates engagement signals.
                </p>
              </CardContent>
            </Card>
          )}
          </div>
        </div>
      </PageBody>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-semibold tabular-nums">{value}</span>
    </div>
  );
}
