// Kanban board for /crm/deals. Uses @dnd-kit/core for the drag context and
// @dnd-kit/sortable for the per-stage card lists, so within-column ordering
// uses real sortable semantics. Stage transitions are wired through the
// dedicated PUT /deals/:id/stage endpoint via useChangeDealStage with an
// optimistic local mirror that reverts on failure.
import { useEffect, useMemo, useState } from "react";
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  useDroppable,
  closestCorners,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useChangeDealStage } from "@/lib/crm/hooks";
import type { CrmDeal, CrmPipelineStage } from "@/lib/crm/api";
import { useToast } from "@/hooks/use-toast";
import { formatMoney, Loading, ErrorState, apiErrorMessage } from "./shared";

type StageWithDeals = CrmPipelineStage & { deals: CrmDeal[] };

const dealDragId = (id: number) => `deal-${id}`;
const stageDropId = (id: number) => `stage-${id}`;
const parseDealId = (raw: string) => Number(raw.replace(/^deal-/, ""));
const parseStageId = (raw: string) => Number(raw.replace(/^stage-/, ""));

// API may emit either the canonical column name (`displayOrder`,
// `probabilityPct`) or the legacy aliases (`stageOrder`, `probability`).
// Use the canonical name first and only fall back to the alias.
const stageOrderOf = (s: CrmPipelineStage) => s.displayOrder ?? s.stageOrder ?? 0;
const stageProbabilityOf = (s: CrmPipelineStage) => s.probabilityPct ?? s.probability ?? null;

export function KanbanBoard({
  data,
  isLoading,
  isError,
  error,
  refetch,
  onCardClick,
}: {
  data: { stages: StageWithDeals[] } | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  onCardClick?: (deal: CrmDeal) => void;
}) {
  const { toast } = useToast();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const [boardState, setBoardState] = useState<StageWithDeals[]>([]);

  useEffect(() => {
    if (!data?.stages) return;
    const sorted = data.stages
      .slice()
      .sort((a, b) => stageOrderOf(a) - stageOrderOf(b));
    setBoardState(sorted);
  }, [data]);

  const changeStage = useChangeDealStage({
    onSettled: () => refetch(),
  });

  const submitMove = (dealId: number, targetStageId: number) => {
    const previous = boardState;
    let currentStageId: number | null = null;
    let movedDeal: CrmDeal | null = null;
    for (const s of previous) {
      const found = s.deals.find(d => d.id === dealId);
      if (found) { currentStageId = s.id; movedDeal = found; break; }
    }
    if (!movedDeal || currentStageId === targetStageId) return;
    if (!previous.find(s => s.id === targetStageId)) return;

    setBoardState(prev =>
      prev.map(s => {
        if (s.id === currentStageId) {
          return { ...s, deals: s.deals.filter(d => d.id !== dealId) };
        }
        if (s.id === targetStageId) {
          return {
            ...s,
            deals: [
              { ...movedDeal!, stageId: targetStageId, stageName: s.stageName, stageColor: s.color, stageProbability: stageProbabilityOf(s) ?? undefined },
              ...s.deals,
            ],
          };
        }
        return s;
      }),
    );

    changeStage.mutate(
      { id: dealId, stageId: targetStageId },
      {
        onError: (err) => {
          setBoardState(previous);
          toast({
            title: "Stage change failed",
            description: apiErrorMessage(err, "Could not move deal — reverted."),
            variant: "destructive",
          });
        },
      },
    );
  };

  const findStageByDealId = (dealId: number): number | null => {
    for (const s of boardState) {
      if (s.deals.some(d => d.id === dealId)) return s.id;
    }
    return null;
  };

  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over) return;
    const dealId = parseDealId(String(active.id));
    if (!dealId) return;
    const overId = String(over.id);
    // `over.id` may be a stage column (empty drop zone) or another deal card
    // (when dropping on top of an existing card inside a column).
    let targetStageId: number | null = null;
    if (overId.startsWith("stage-")) {
      targetStageId = parseStageId(overId);
    } else if (overId.startsWith("deal-")) {
      targetStageId = findStageByDealId(parseDealId(overId));
    }
    if (!targetStageId) return;
    submitMove(dealId, targetStageId);
  };

  const totalsByStage = useMemo(() => {
    const map: Record<number, { count: number; value: number }> = {};
    for (const s of boardState) {
      map[s.id] = {
        count: s.deals.length,
        value: s.deals.reduce((acc, d) => acc + (Number(d.estimatedValue) || 0), 0),
      };
    }
    return map;
  }, [boardState]);

  if (isLoading) return <Loading />;
  if (isError) return <ErrorState error={error} onRetry={refetch} />;
  if (!boardState.length) {
    return (
      <div className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        This pipeline has no stages yet. Add stages from the Pipelines page first.
      </div>
    );
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCorners} onDragEnd={onDragEnd}>
      <div className="flex gap-3 overflow-x-auto pb-2" data-testid="kanban-board">
        {boardState.map((stage) => (
          <StageColumn
            key={stage.id}
            stage={stage}
            totals={totalsByStage[stage.id]}
            onCardClick={onCardClick}
          />
        ))}
      </div>
      {changeStage.isPending && (
        <div className="fixed bottom-4 right-4 flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs shadow">
          <Loader2 className="h-3 w-3 animate-spin" /> Saving stage change…
        </div>
      )}
    </DndContext>
  );
}

function StageColumn({
  stage,
  totals,
  onCardClick,
}: {
  stage: StageWithDeals;
  totals?: { count: number; value: number };
  onCardClick?: (deal: CrmDeal) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stageDropId(stage.id) });
  const items = useMemo(() => stage.deals.map(d => dealDragId(d.id)), [stage.deals]);
  return (
    <div
      ref={setNodeRef}
      data-testid={`stage-column-${stage.id}`}
      className={`flex w-72 flex-shrink-0 flex-col rounded-md border ${
        isOver ? "border-primary/60 bg-primary/5" : "border-border bg-muted/40"
      }`}
    >
      <div className="border-b border-border px-3 py-2">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2 text-sm font-semibold">
            <span className="h-2 w-2 rounded-full" style={{ background: stage.color || "#94a3b8" }} />
            {stage.stageName}
          </span>
          <Badge variant="outline" className="text-[10px]">
            {totals?.count ?? stage.deals.length}
          </Badge>
        </div>
        <p className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground">
          {stageProbabilityOf(stage) != null ? `${stageProbabilityOf(stage)}% • ` : ""}
          {formatMoney(totals?.value ?? 0)}
        </p>
      </div>
      <SortableContext items={items} strategy={verticalListSortingStrategy}>
        <div className="flex flex-1 flex-col gap-2 p-2 min-h-[80px]">
          {stage.deals.length === 0 ? (
            <p className="text-center text-[11px] text-muted-foreground py-4">No deals</p>
          ) : stage.deals.map(d => (
            <DealCard key={d.id} deal={d} onClick={() => onCardClick?.(d)} />
          ))}
        </div>
      </SortableContext>
    </div>
  );
}

function DealCard({ deal, onClick }: { deal: CrmDeal; onClick?: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: dealDragId(deal.id),
  });
  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    zIndex: isDragging ? 50 : undefined,
  };
  return (
    <Card
      ref={setNodeRef}
      style={style}
      {...listeners}
      {...attributes}
      data-testid={`deal-card-${deal.id}`}
      className={`cursor-grab ${isDragging ? "opacity-60 cursor-grabbing" : ""}`}
      onClick={() => {
        if (!isDragging && onClick) onClick();
      }}
    >
      <CardContent className="p-2.5">
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-medium leading-snug">{deal.dealName}</p>
          <span className="text-xs text-muted-foreground">{deal.dealNumber || `#${deal.id}`}</span>
        </div>
        {deal.accountName && <p className="text-xs text-muted-foreground mt-0.5">{deal.accountName}</p>}
        <div className="mt-1.5 flex items-center justify-between text-xs">
          <span className="font-medium">{formatMoney(deal.estimatedValue)}</span>
          {deal.aiWinProbability != null && (
            <Badge variant="outline" className="text-[10px]">{deal.aiWinProbability}% win</Badge>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
