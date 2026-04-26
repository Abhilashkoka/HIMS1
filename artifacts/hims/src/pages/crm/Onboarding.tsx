/**
 * /crm/onboarding — implementation projects opened after a deal is
 * won.  Shows progress, current phase, and risk (delayed flag) plus a
 * tasks drilldown so operators can mark phases complete.
 */
import { useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw, Search, Rocket, AlertTriangle, ListChecks } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import {
  useAccounts, useCreateOnboarding, useOnboardings,
  useOnboardingTasks, useUpdateOnboardingTask,
} from "@/lib/crm/hooks";
import {
  EmptyState, ErrorState, FieldError, Loading, PageBody, PageHeader, StatusBadge,
  formatDate, apiErrorMessage, apiFieldErrors,
} from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";

const STATUS_OPTIONS = ["", "not_started", "in_progress", "on_hold", "completed", "cancelled"];

export default function CrmOnboarding() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [openCreate, setOpenCreate] = useState(false);
  const [tasksFor, setTasksFor] = useState<{ id: number; name: string } | null>(null);

  const params = useMemo(() => {
    const p: Record<string, unknown> = {};
    if (search) p.q = search;
    if (status) p.status = status;
    return p;
  }, [search, status]);

  const query = useOnboardings(params);
  const rows = query.data?.rows ?? [];

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Onboarding"
        description="Implementation projects spun up after a deal is closed-won."
        actions={
          <>
            <Button variant="outline" onClick={() => query.refetch()} data-testid="button-refresh-onboarding">
              <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh
            </Button>
            <Button onClick={() => setOpenCreate(true)} data-testid="button-new-onboarding">
              <Plus className="h-4 w-4 mr-1.5" /> New project
            </Button>
          </>
        }
      />
      <CrmSubNav />
      <PageBody>
        <Card className="mb-4">
          <CardContent className="flex flex-wrap gap-3 p-3">
            <div className="relative min-w-[260px] flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search projects…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
                data-testid="input-search-onboarding"
              />
            </div>
            <Select value={status || "__all"} onValueChange={(v) => setStatus(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-[180px]"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map(s => (
                  <SelectItem key={s || "__all"} value={s || "__all"}>{s ? s.replace(/_/g, " ") : "All statuses"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardContent>
        </Card>

        {query.isLoading ? <Loading /> :
         query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
         rows.length === 0 ? (
           <EmptyState
             title="No onboarding projects"
             description="They appear here once a deal is marked won."
           />
         ) : (
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Project #</TableHead>
                  <TableHead>Account</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Phase</TableHead>
                  <TableHead>Progress</TableHead>
                  <TableHead>Target go-live</TableHead>
                  <TableHead>Risk</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(p => {
                  const progress = p.overallProgressPct ?? p.progressPercent;
                  const goLive = p.targetGoliveDate ?? p.targetGoLive;
                  const projStatus = p.onboardingStatus ?? p.status;
                  const owner = p.assignedToName ?? p.ownerName;
                  return (
                    <TableRow key={p.id} data-testid={`row-onboarding-${p.id}`}>
                      <TableCell className="font-mono text-xs">{p.onboardingNumber || `#${p.id}`}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5 font-medium">
                          <Rocket className="h-3.5 w-3.5 text-muted-foreground" />
                          {p.accountName || (p.accountId ? `Account #${p.accountId}` : "—")}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">{owner || "—"}</TableCell>
                      <TableCell><StatusBadge value={projStatus} /></TableCell>
                      <TableCell className="text-sm capitalize">{p.currentPhase ? p.currentPhase.replace(/_/g, " ") : "—"}</TableCell>
                      <TableCell className="min-w-[140px]">
                        {progress != null ? (
                          <div className="flex items-center gap-2">
                            <Progress value={progress} className="h-1.5 w-24" />
                            <span className="text-xs text-muted-foreground">{progress}%</span>
                          </div>
                        ) : "—"}
                      </TableCell>
                      <TableCell className="text-sm">{formatDate(goLive)}</TableCell>
                      <TableCell>
                        {p.isDelayed ? (
                          <Badge variant="outline" className="border-rose-300 text-rose-700" title={p.delayReason ?? undefined}>
                            <AlertTriangle className="h-3 w-3 mr-1" />
                            Delayed
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="border-emerald-300 text-emerald-700">on track</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="sm" variant="ghost"
                          onClick={() => setTasksFor({ id: p.id, name: p.accountName || `Project #${p.id}` })}
                          data-testid={`button-tasks-onboarding-${p.id}`}
                        >
                          <ListChecks className="h-3.5 w-3.5 mr-1" /> Tasks
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        )}
      </PageBody>
      <NewOnboardingDialog open={openCreate} onOpenChange={setOpenCreate} />
      <OnboardingTasksSheet target={tasksFor} onClose={() => setTasksFor(null)} />
    </div>
  );
}

const onboardingSchema = z.object({
  accountId: z.coerce.number().int().positive("Account is required"),
  kickoffDate: z.string().optional(),
  targetGoliveDate: z.string().optional(),
});
type OnboardingFormValues = z.infer<typeof onboardingSchema>;

function NewOnboardingDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (n: boolean) => void }) {
  const accounts = useAccounts({ limit: 200 });
  const form = useForm<OnboardingFormValues>({
    resolver: zodResolver(onboardingSchema),
    defaultValues: { accountId: 0, kickoffDate: "", targetGoliveDate: "" },
  });
  const create = useCreateOnboarding({
    onSuccess: () => { onOpenChange(false); form.reset(); },
  });
  useEffect(() => { if (!open) form.reset(); }, [open, form]);

  const submit = (v: OnboardingFormValues) =>
    create.mutate({
      accountId: v.accountId,
      kickoffDate: v.kickoffDate || null,
      targetGoliveDate: v.targetGoliveDate || null,
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>New onboarding project</DialogTitle></DialogHeader>
        <form onSubmit={form.handleSubmit(submit)} className="grid gap-3">
          <div>
            <Label>Account *</Label>
            <Select
              value={form.watch("accountId") ? String(form.watch("accountId")) : ""}
              onValueChange={(v) => form.setValue("accountId", Number(v))}
            >
              <SelectTrigger data-testid="select-onboarding-account"><SelectValue placeholder="Select account" /></SelectTrigger>
              <SelectContent>
                {accounts.data?.rows.map(a => <SelectItem key={a.id} value={String(a.id)}>{a.accountName}</SelectItem>)}
              </SelectContent>
            </Select>
            {form.formState.errors.accountId && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.accountId.message}</p>
            )}
            <FieldError name="accountId" error={create.error} />
          </div>
          <div>
            <Label>Kickoff date</Label>
            <Input type="date" {...form.register("kickoffDate")} />
          </div>
          <div>
            <Label>Target go-live</Label>
            <Input type="date" {...form.register("targetGoliveDate")} />
          </div>
          {create.error && !apiFieldErrors(create.error) && (
            <p className="text-xs text-destructive">{apiErrorMessage(create.error)}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button
              type="submit"
              disabled={create.isPending}
              data-testid="button-save-onboarding"
            >
              {create.isPending ? "Saving…" : "Create project"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function OnboardingTasksSheet({
  target, onClose,
}: {
  target: { id: number; name: string } | null;
  onClose: () => void;
}) {
  const open = !!target;
  const tasks = useOnboardingTasks(target?.id);
  const update = useUpdateOnboardingTask({
    onError: (err) => console.warn("Task update failed:", apiErrorMessage(err)),
  });

  const rows = tasks.data?.rows ?? [];

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{target?.name} — tasks</SheetTitle>
          <SheetDescription>Mark tasks complete as the team finishes each step.</SheetDescription>
        </SheetHeader>
        <div className="mt-4">
          {tasks.isLoading ? <Loading /> :
           tasks.isError ? <ErrorState error={tasks.error} /> :
           rows.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">
              No tasks yet — they will be added here as the project progresses.
            </p>
           ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">Done</TableHead>
                  <TableHead>Task</TableHead>
                  <TableHead>Phase</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead>Due</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(t => {
                  const done = t.status === "completed" || !!t.completedAt;
                  return (
                    <TableRow key={t.id} data-testid={`row-task-${t.id}`}>
                      <TableCell>
                        <Checkbox
                          checked={done}
                          disabled={update.isPending}
                          onCheckedChange={(v) =>
                            update.mutate({
                              onboardingId: target!.id,
                              taskId: t.id,
                              body: { status: v ? "completed" : "in_progress" },
                            })
                          }
                          data-testid={`checkbox-task-${t.id}`}
                        />
                      </TableCell>
                      <TableCell className="text-sm">
                        <div className={done ? "line-through text-muted-foreground" : "font-medium"}>{t.taskTitle ?? t.taskName ?? `Task #${t.id}`}</div>
                        {t.description && <div className="text-xs text-muted-foreground">{t.description}</div>}
                      </TableCell>
                      <TableCell className="text-xs capitalize">{t.phase ? t.phase.replace(/_/g, " ") : "—"}</TableCell>
                      <TableCell className="text-xs">{t.assignedToName || "—"}</TableCell>
                      <TableCell className="text-xs">{formatDate(t.dueDate)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
