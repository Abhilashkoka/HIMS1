/**
 * /crm/pipelines — view existing pipelines, create new ones, and add
 * stages with the spec's metadata (probability, color, expected
 * duration, auto-task flag).
 */
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Plus, Trello } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useCreatePipeline, useCreatePipelineStage, usePipelines } from "@/lib/crm/hooks";
import {
  EmptyState, ErrorState, FieldError, Loading, PageBody, PageHeader,
  apiErrorMessage, apiFieldErrors,
} from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";
import type { CrmPipeline } from "@/lib/crm/api";

export default function CrmPipelines() {
  const query = usePipelines();
  const [openPipeline, setOpenPipeline] = useState(false);
  const [stageFor, setStageFor] = useState<CrmPipeline | null>(null);
  const pipelines = query.data?.rows ?? [];

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Pipelines"
        description="Configure the deal stages your sales team moves work through."
        actions={
          <Button onClick={() => setOpenPipeline(true)} data-testid="button-new-pipeline">
            <Plus className="h-4 w-4 mr-1.5" /> New pipeline
          </Button>
        }
      />
      <CrmSubNav />
      <PageBody>
        {query.isLoading ? <Loading /> :
         query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
         pipelines.length === 0 ? (
           <EmptyState
             title="No pipelines configured"
             description="Pipelines define the stages your deals move through. Create one to get started."
             action={<Button onClick={() => setOpenPipeline(true)} size="sm"><Plus className="h-4 w-4 mr-1.5" /> New pipeline</Button>}
           />
         ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {pipelines.map((p) => (
              <Card key={p.id} data-testid={`card-pipeline-${p.id}`}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between">
                    <div>
                      <CardTitle className="text-base flex items-center gap-2">
                        <Trello className="h-4 w-4 text-muted-foreground" />
                        {p.pipelineName}
                        {p.isDefault && <Badge variant="secondary">Default</Badge>}
                        {p.isActive === false && <Badge variant="outline">Inactive</Badge>}
                      </CardTitle>
                      <CardDescription>{p.pipelineType || "Sales pipeline"}</CardDescription>
                    </div>
                    <div className="flex gap-1.5">
                      <Link
                        href={`/crm/deals?pipelineId=${p.id}`}
                        className="text-xs text-primary hover:underline px-2 py-1 border border-border rounded-md"
                      >
                        Open kanban
                      </Link>
                      <Button size="sm" variant="outline" onClick={() => setStageFor(p)} data-testid={`button-add-stage-${p.id}`}>
                        <Plus className="h-3.5 w-3.5 mr-1" /> Stage
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  {p.stages?.length ? (
                    <div className="flex flex-wrap gap-2">
                      {p.stages
                        .slice()
                        .sort((a, b) => (a.displayOrder ?? a.stageOrder ?? 0) - (b.displayOrder ?? b.stageOrder ?? 0))
                        .map(s => {
                          const prob = s.probabilityPct ?? s.probability;
                          const won = s.isWon || s.stageType === "won";
                          const lost = s.isLost || s.stageType === "lost";
                          return (
                            <div
                              key={s.id}
                              className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-xs"
                            >
                              <span className="h-2 w-2 rounded-full" style={{ background: s.color || "#94a3b8" }} />
                              <span className="font-medium">{s.stageName}</span>
                              {prob != null && (
                                <span className="text-muted-foreground">{prob}%</span>
                              )}
                              {won && <Badge variant="secondary" className="bg-emerald-100 text-emerald-700 px-1 py-0 text-[10px]">Won</Badge>}
                              {lost && <Badge variant="secondary" className="bg-rose-100 text-rose-700 px-1 py-0 text-[10px]">Lost</Badge>}
                              {s.autoCreateTask && <span className="text-muted-foreground" title="Auto-creates a task on entry">⚙</span>}
                            </div>
                          );
                        })}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">No stages yet — add the first stage to start using this pipeline.</p>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </PageBody>

      <NewPipelineDialog open={openPipeline} onOpenChange={setOpenPipeline} />
      <NewStageDialog pipeline={stageFor} onClose={() => setStageFor(null)} />
    </div>
  );
}

const pipelineSchema = z.object({
  pipelineName: z.string().min(1, "Pipeline name is required"),
  pipelineType: z.string().min(1),
  isDefault: z.boolean(),
});
type PipelineFormValues = z.infer<typeof pipelineSchema>;

function NewPipelineDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (n: boolean) => void }) {
  const form = useForm<PipelineFormValues>({
    resolver: zodResolver(pipelineSchema),
    defaultValues: { pipelineName: "", pipelineType: "sales", isDefault: false },
  });
  const create = useCreatePipeline({
    onSuccess: () => { onOpenChange(false); form.reset(); },
  });
  useEffect(() => { if (!open) form.reset(); }, [open, form]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>New pipeline</DialogTitle></DialogHeader>
        <form onSubmit={form.handleSubmit(v => create.mutate(v))} className="grid gap-3">
          <div>
            <Label>Name *</Label>
            <Input {...form.register("pipelineName")} data-testid="input-pipeline-name" />
            {form.formState.errors.pipelineName && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.pipelineName.message}</p>
            )}
            <FieldError name="pipelineName" error={create.error} />
          </div>
          <div>
            <Label>Type</Label>
            <Input {...form.register("pipelineType")} placeholder="sales / partner / renewals" />
          </div>
          <div className="flex items-center gap-3">
            <Switch
              checked={form.watch("isDefault")}
              onCheckedChange={(v) => form.setValue("isDefault", v)}
              id="isDefault"
            />
            <Label htmlFor="isDefault">Make this the default pipeline</Label>
          </div>
          {create.error && !apiFieldErrors(create.error) && (
            <p className="text-xs text-destructive">{apiErrorMessage(create.error)}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button
              type="submit"
              disabled={create.isPending}
              data-testid="button-save-pipeline"
            >
              {create.isPending ? "Saving…" : "Create pipeline"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const stageSchema = z.object({
  stageName: z.string().min(1, "Stage name is required"),
  probabilityPct: z.coerce.number().int().min(0).max(100),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Invalid hex color"),
  expectedDurationDays: z.coerce.number().int().min(0),
  autoCreateTask: z.boolean(),
  stageType: z.enum(["open", "won", "lost"]),
});
type StageFormValues = z.infer<typeof stageSchema>;

function NewStageDialog({ pipeline, onClose }: { pipeline: CrmPipeline | null; onClose: () => void }) {
  const form = useForm<StageFormValues>({
    resolver: zodResolver(stageSchema),
    defaultValues: {
      stageName: "", probabilityPct: 20, color: "#3b82f6",
      expectedDurationDays: 7, autoCreateTask: false, stageType: "open",
    },
  });
  const create = useCreatePipelineStage({
    onSuccess: () => { onClose(); form.reset(); },
  });

  useEffect(() => { if (!pipeline) form.reset(); }, [pipeline, form]);

  if (!pipeline) return null;
  const stageType = form.watch("stageType");

  return (
    <Dialog open={!!pipeline} onOpenChange={(n) => { if (!n) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Add stage to {pipeline.pipelineName}</DialogTitle></DialogHeader>
        <form
          onSubmit={form.handleSubmit(v => create.mutate({ pipelineId: pipeline.id, body: v }))}
          className="grid grid-cols-2 gap-3"
        >
          <div className="col-span-2">
            <Label>Stage name *</Label>
            <Input {...form.register("stageName")} data-testid="input-stage-name" />
            {form.formState.errors.stageName && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.stageName.message}</p>
            )}
          </div>
          <div>
            <Label>Probability (%)</Label>
            <Input type="number" min="0" max="100" {...form.register("probabilityPct")} />
          </div>
          <div>
            <Label>Expected duration (days)</Label>
            <Input type="number" min="0" {...form.register("expectedDurationDays")} />
          </div>
          <div>
            <Label>Color</Label>
            <Input type="color" {...form.register("color")} />
          </div>
          <div className="col-span-2 flex items-center gap-3">
            <Switch
              checked={form.watch("autoCreateTask")}
              onCheckedChange={(v) => form.setValue("autoCreateTask", v)}
              id="autoTask"
            />
            <Label htmlFor="autoTask">Auto-create follow-up task on entry</Label>
          </div>
          <div className="flex items-center gap-3">
            <Switch
              checked={stageType === "won"}
              onCheckedChange={(v) => form.setValue("stageType", v ? "won" : "open")}
              id="isWon"
            />
            <Label htmlFor="isWon">Marks deal won</Label>
          </div>
          <div className="flex items-center gap-3">
            <Switch
              checked={stageType === "lost"}
              onCheckedChange={(v) => form.setValue("stageType", v ? "lost" : "open")}
              id="isLost"
            />
            <Label htmlFor="isLost">Marks deal lost</Label>
          </div>
          {create.error && !apiFieldErrors(create.error) && (
            <p className="col-span-2 text-xs text-destructive">{apiErrorMessage(create.error)}</p>
          )}
          <DialogFooter className="col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button
              type="submit"
              disabled={create.isPending}
              data-testid="button-save-stage"
            >
              {create.isPending ? "Saving…" : "Add stage"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
