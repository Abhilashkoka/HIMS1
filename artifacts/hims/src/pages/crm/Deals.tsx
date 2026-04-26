/**
 * /crm/deals — Kanban board (default) and flat-list view of deals,
 * with pipeline switcher, search, and a New Deal action.  The kanban
 * uses dnd-kit and the dedicated `PUT /deals/:id/stage` endpoint via
 * `useChangeDealStage`.
 */
import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { Plus, RefreshCw, Search, LayoutGrid, List as ListIcon, ArrowRightCircle, Trophy, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import {
  useDealKanban, useDeals, useMarkDealLost, useMarkDealWon, usePipelines,
} from "@/lib/crm/hooks";
import type { CrmDeal } from "@/lib/crm/api";
import {
  EmptyState, ErrorState, Loading, PageBody, PageHeader, StatusBadge,
  formatDate, formatMoney,
} from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";
import { KanbanBoard } from "./components/KanbanBoard";
import { DealDialog } from "./components/DealDialog";
import { MarkDealOutcomeDialog } from "./components/MarkDealOutcomeDialog";

export default function CrmDeals() {
  const [location] = useLocation();
  const initialPipelineId = useMemo(() => {
    const m = location.match(/pipelineId=(\d+)/);
    return m ? Number(m[1]) : null;
  }, [location]);

  const pipelines = usePipelines();
  const [pipelineId, setPipelineId] = useState<number | null>(initialPipelineId);
  const [view, setView] = useState<"kanban" | "list">("kanban");
  const handleViewChange = (next: string) => {
    if (next === "kanban" || next === "list") setView(next);
  };
  const [search, setSearch] = useState("");
  const [openCreate, setOpenCreate] = useState(false);
  const [editDeal, setEditDeal] = useState<CrmDeal | null>(null);
  const [outcomeDeal, setOutcomeDeal] = useState<{ deal: CrmDeal; mode: "won" | "lost" } | null>(null);

  // Default to first pipeline (or default) once loaded.
  useEffect(() => {
    if (pipelineId == null && pipelines.data?.rows.length) {
      const def = pipelines.data.rows.find(p => p.isDefault) ?? pipelines.data.rows[0];
      setPipelineId(def.id);
    }
  }, [pipelines.data, pipelineId]);

  const kanban = useDealKanban(pipelineId, { enabled: view === "kanban" && pipelineId != null });
  const list = useDeals(
    {
      pipelineId: pipelineId ?? undefined,
      q: search || undefined,
    },
    { enabled: view === "list" && pipelineId != null },
  );

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Deals"
        description="Track active opportunities by stage and value."
        actions={
          <>
            <Button variant="outline" onClick={() => view === "kanban" ? kanban.refetch() : list.refetch()} data-testid="button-refresh-deals">
              <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh
            </Button>
            <Button onClick={() => { setEditDeal(null); setOpenCreate(true); }} data-testid="button-new-deal">
              <Plus className="h-4 w-4 mr-1.5" /> New deal
            </Button>
          </>
        }
      />
      <CrmSubNav />
      <PageBody>
        <Card className="mb-4">
          <CardContent className="flex flex-wrap items-center gap-3 p-3">
            <Select
              value={pipelineId ? String(pipelineId) : ""}
              onValueChange={(v) => setPipelineId(Number(v))}
            >
              <SelectTrigger className="w-[220px]" data-testid="select-pipeline">
                <SelectValue placeholder="Choose pipeline" />
              </SelectTrigger>
              <SelectContent>
                {pipelines.data?.rows.map(p => (
                  <SelectItem key={p.id} value={String(p.id)}>{p.pipelineName}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {view === "list" && (
              <div className="relative min-w-[220px] flex-1">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search deals…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-8"
                  data-testid="input-search-deals"
                />
              </div>
            )}
            <Tabs value={view} onValueChange={handleViewChange} className="ml-auto">
              <TabsList>
                <TabsTrigger value="kanban" data-testid="tab-kanban">
                  <LayoutGrid className="h-3.5 w-3.5 mr-1.5" /> Kanban
                </TabsTrigger>
                <TabsTrigger value="list" data-testid="tab-list">
                  <ListIcon className="h-3.5 w-3.5 mr-1.5" /> List
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </CardContent>
        </Card>

        {!pipelineId ? (
          pipelines.isLoading ? <Loading /> :
          <EmptyState
            title="No pipelines configured"
            description="Add a pipeline first so you can start tracking deals."
          />
        ) : (
          <Tabs value={view} className="h-full">
            <TabsContent value="kanban" className="mt-0">
              <KanbanBoard
                data={kanban.data}
                isLoading={kanban.isLoading}
                isError={kanban.isError}
                error={kanban.error}
                refetch={kanban.refetch}
                onCardClick={(d) => setEditDeal(d)}
              />
            </TabsContent>

            <TabsContent value="list" className="mt-0">
              {list.isLoading ? <Loading /> :
               list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> :
               (list.data?.rows.length ?? 0) === 0 ? (
                 <EmptyState title="No deals" description="Create one with the New deal button." />
               ) : (
                <Card>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Deal #</TableHead>
                        <TableHead>Name</TableHead>
                        <TableHead>Account</TableHead>
                        <TableHead>Stage</TableHead>
                        <TableHead className="text-right">Value</TableHead>
                        <TableHead className="text-right">Weighted</TableHead>
                        <TableHead>AI win %</TableHead>
                        <TableHead>Close date</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {list.data?.rows.map(d => (
                        <TableRow key={d.id} data-testid={`row-deal-${d.id}`}>
                          <TableCell className="font-mono text-xs">{d.dealNumber || `#${d.id}`}</TableCell>
                          <TableCell className="font-medium">{d.dealName}</TableCell>
                          <TableCell className="text-sm">{d.accountName || (d.accountId ? `Account #${d.accountId}` : "—")}</TableCell>
                          <TableCell>
                            <span className="inline-flex items-center gap-1.5 text-sm">
                              {d.stageColor && <span className="h-2 w-2 rounded-full" style={{ background: d.stageColor }} />}
                              {d.stageName || `Stage ${d.stageId}`}
                            </span>
                          </TableCell>
                          <TableCell className="text-right">{formatMoney(d.estimatedValue)}</TableCell>
                          <TableCell className="text-right">{formatMoney(d.weightedValue)}</TableCell>
                          <TableCell>
                            {d.aiWinProbability != null
                              ? <Badge variant="outline">{d.aiWinProbability}%</Badge>
                              : <span className="text-xs text-muted-foreground">{d.stageProbability != null ? `${d.stageProbability}%` : "—"}</span>}
                          </TableCell>
                          <TableCell className="text-sm">{formatDate(d.expectedCloseDate)}</TableCell>
                          <TableCell><StatusBadge value={d.status} /></TableCell>
                          <TableCell>
                            <div className="flex justify-end gap-1">
                              {(d.dealStatus ?? d.status) === "open" && (
                                <>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    title="Mark as won"
                                    onClick={() => setOutcomeDeal({ deal: d, mode: "won" })}
                                    data-testid={`button-mark-won-${d.id}`}
                                  >
                                    <Trophy className="h-4 w-4 text-emerald-600" />
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    title="Mark as lost"
                                    onClick={() => setOutcomeDeal({ deal: d, mode: "lost" })}
                                    data-testid={`button-mark-lost-${d.id}`}
                                  >
                                    <XCircle className="h-4 w-4 text-rose-600" />
                                  </Button>
                                </>
                              )}
                              <Button size="sm" variant="ghost" onClick={() => setEditDeal(d)} data-testid={`button-edit-deal-${d.id}`}>
                                <ArrowRightCircle className="h-4 w-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Card>
              )}
            </TabsContent>
          </Tabs>
        )}
      </PageBody>

      {(openCreate || editDeal) && (
        <DealDialog
          open={openCreate || !!editDeal}
          onOpenChange={(next) => { if (!next) { setOpenCreate(false); setEditDeal(null); } }}
          deal={editDeal}
          defaultPipelineId={pipelineId ?? undefined}
        />
      )}

      <MarkDealOutcomeDialog
        open={!!outcomeDeal}
        mode={outcomeDeal?.mode ?? "won"}
        deal={outcomeDeal?.deal ?? null}
        onOpenChange={(next) => { if (!next) setOutcomeDeal(null); }}
        onSuccess={() => { kanban.refetch(); list.refetch(); }}
      />
    </div>
  );
}
