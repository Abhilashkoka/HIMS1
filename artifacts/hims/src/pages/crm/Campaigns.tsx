/**
 * /crm/campaigns — list of marketing campaigns + create dialog, with
 * launch/pause controls and a drill-down sheet showing recipients and
 * stats.  AI insights surface inline when the server supplies them.
 */
import { useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw, Search, Megaphone, TrendingUp, Play, Pause, Eye, Pencil } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  useCampaigns, useCampaign, useCampaignRecipients, useCreateCampaign,
  useLaunchCampaign, usePauseCampaign, useUpdateCampaign,
} from "@/lib/crm/hooks";
import {
  EmptyState, ErrorState, FieldError, Loading, PageBody, PageHeader, StatusBadge,
  formatDate, formatDateTime, formatMoney, apiErrorMessage, apiFieldErrors,
} from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";

const STATUS_OPTIONS = ["", "draft", "scheduled", "active", "paused", "completed", "cancelled"];
const CHANNEL_OPTIONS = ["", "email", "sms", "social", "events", "partner", "ads", "webinar"];

export default function CrmCampaigns() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [channel, setChannel] = useState("");
  const [openCreate, setOpenCreate] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);

  const params = useMemo(() => {
    const p: Record<string, unknown> = {};
    if (search) p.q = search;
    if (status) p.status = status;
    if (channel) p.channel = channel;
    return p;
  }, [search, status, channel]);

  const query = useCampaigns(params);
  const launch = useLaunchCampaign();
  const pause = usePauseCampaign();
  const rows = query.data?.rows ?? [];

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Campaigns"
        description="Marketing campaigns that feed leads and deals."
        actions={
          <>
            <Button variant="outline" onClick={() => query.refetch()} data-testid="button-refresh-campaigns">
              <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh
            </Button>
            <Button onClick={() => setOpenCreate(true)} data-testid="button-new-campaign">
              <Plus className="h-4 w-4 mr-1.5" /> New campaign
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
                placeholder="Search campaigns…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
                data-testid="input-search-campaigns"
              />
            </div>
            <Select value={status || "__all"} onValueChange={(v) => setStatus(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-[160px]"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map(s => (
                  <SelectItem key={s || "__all"} value={s || "__all"}>{s || "All statuses"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={channel || "__all"} onValueChange={(v) => setChannel(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-[160px]"><SelectValue placeholder="Channel" /></SelectTrigger>
              <SelectContent>
                {CHANNEL_OPTIONS.map(s => (
                  <SelectItem key={s || "__all"} value={s || "__all"}>{s || "All channels"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardContent>
        </Card>

        {query.isLoading ? <Loading /> :
         query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
         rows.length === 0 ? (
           <EmptyState
             title="No campaigns yet"
             description="Launch a campaign to track its leads, conversions, and ROI."
             action={<Button onClick={() => setOpenCreate(true)} size="sm"><Plus className="h-4 w-4 mr-1.5" /> New campaign</Button>}
           />
         ) : (
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Campaign #</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Channel</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Window</TableHead>
                  <TableHead className="text-right">Budget</TableHead>
                  <TableHead className="text-right">Spent</TableHead>
                  <TableHead className="text-right">Leads / Conv.</TableHead>
                  <TableHead>AI insight</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(c => {
                  const cStatus = (c.status || "").toLowerCase();
                  const canLaunch = cStatus === "draft" || cStatus === "paused" || cStatus === "scheduled";
                  const canPause = cStatus === "active";
                  return (
                    <TableRow key={c.id} data-testid={`row-campaign-${c.id}`}>
                      <TableCell className="font-mono text-xs">#{c.id}</TableCell>
                      <TableCell>
                        <button
                          className="text-left font-medium flex items-center gap-1.5"
                          onClick={() => setDetailId(c.id)}
                          data-testid={`link-campaign-${c.id}`}
                        >
                          <Megaphone className="h-3.5 w-3.5 text-muted-foreground" />
                          {c.campaignName}
                        </button>
                        {c.campaignType && <div className="text-xs text-muted-foreground">{c.campaignType}</div>}
                      </TableCell>
                      <TableCell className="text-sm capitalize">{c.channel || c.campaignType || "—"}</TableCell>
                      <TableCell><StatusBadge value={c.status} /></TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDate(c.startDate)} – {formatDate(c.endDate)}
                      </TableCell>
                      <TableCell className="text-right">{formatMoney(c.budget)}</TableCell>
                      <TableCell className="text-right">{formatMoney(c.actualSpend)}</TableCell>
                      <TableCell className="text-right">
                        <span className="text-sm">{c.leadsGenerated ?? 0} / {c.dealsGenerated ?? 0}</span>
                      </TableCell>
                      <TableCell>
                        {c.aiInsight ? (
                          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={c.aiInsight}>
                            <TrendingUp className="h-3 w-3" />
                            {c.aiInsight.length > 38 ? c.aiInsight.slice(0, 38) + "…" : c.aiInsight}
                          </span>
                        ) : "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button
                            size="sm" variant="ghost"
                            onClick={() => setDetailId(c.id)}
                            data-testid={`button-view-campaign-${c.id}`}
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="sm" variant="ghost"
                            onClick={() => setEditId(c.id)}
                            data-testid={`button-edit-campaign-${c.id}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          {canLaunch && (
                            <Button
                              size="sm" variant="ghost"
                              disabled={launch.isPending}
                              onClick={() => launch.mutate(c.id)}
                              data-testid={`button-launch-campaign-${c.id}`}
                            >
                              <Play className="h-3.5 w-3.5 mr-1 text-emerald-600" /> Launch
                            </Button>
                          )}
                          {canPause && (
                            <Button
                              size="sm" variant="ghost"
                              disabled={pause.isPending}
                              onClick={() => pause.mutate(c.id)}
                              data-testid={`button-pause-campaign-${c.id}`}
                            >
                              <Pause className="h-3.5 w-3.5 mr-1 text-amber-600" /> Pause
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        )}
      </PageBody>
      <CampaignDialog open={openCreate} onOpenChange={setOpenCreate} />
      <CampaignDialog
        open={editId !== null}
        onOpenChange={(o) => { if (!o) setEditId(null); }}
        campaignId={editId}
      />
      <CampaignDetail campaignId={detailId} onClose={() => setDetailId(null)} />
    </div>
  );
}

const campaignSchema = z.object({
  campaignName: z.string().min(1, "Campaign name is required"),
  channel: z.string().min(1),
  campaignType: z.string().optional(),
  budget: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  subjectLine: z.string().optional(),
});
type CampaignFormValues = z.infer<typeof campaignSchema>;

function CampaignDialog({
  open, onOpenChange, campaignId,
}: {
  open: boolean;
  onOpenChange: (n: boolean) => void;
  campaignId?: number | null;
}) {
  const isEdit = campaignId != null;
  const existing = useCampaign(isEdit ? campaignId! : null);

  const form = useForm<CampaignFormValues>({
    resolver: zodResolver(campaignSchema),
    defaultValues: {
      campaignName: "", channel: "email", campaignType: "",
      budget: "", startDate: "", endDate: "", subjectLine: "",
    },
  });

  const create = useCreateCampaign({
    onSuccess: () => { onOpenChange(false); form.reset(); },
  });
  const update = useUpdateCampaign({
    onSuccess: () => { onOpenChange(false); form.reset(); },
  });
  const mutation = isEdit ? update : create;

  useEffect(() => { if (!open) form.reset(); }, [open, form]);

  useEffect(() => {
    if (open && isEdit && existing.data) {
      const d = existing.data;
      form.reset({
        campaignName: d.campaignName ?? "",
        channel: d.channel ?? "email",
        campaignType: d.campaignType ?? "",
        budget: d.budget != null ? String(d.budget) : "",
        startDate: d.startDate ? String(d.startDate).slice(0, 10) : "",
        endDate: d.endDate ? String(d.endDate).slice(0, 10) : "",
        subjectLine: d.subjectLine ?? "",
      });
    }
  }, [open, isEdit, existing.data, form]);

  const submit = (v: CampaignFormValues) => {
    const body = {
      campaignName: v.campaignName,
      channel: v.channel,
      campaignType: v.campaignType || null,
      budget: v.budget || null,
      startDate: v.startDate || null,
      endDate: v.endDate || null,
      subjectLine: v.subjectLine || null,
    };
    if (isEdit) {
      update.mutate({ id: campaignId!, body });
    } else {
      create.mutate(body);
    }
  };

  const hydrating = isEdit && existing.isLoading;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit campaign" : "New campaign"}</DialogTitle>
        </DialogHeader>
        {hydrating ? <Loading /> : (
          <form onSubmit={form.handleSubmit(submit)} className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <Label>Campaign name *</Label>
              <Input {...form.register("campaignName")} data-testid="input-campaign-name" />
              {form.formState.errors.campaignName && (
                <p className="mt-1 text-xs text-destructive">{form.formState.errors.campaignName.message}</p>
              )}
              <FieldError name="campaignName" error={mutation.error} />
            </div>
            <div>
              <Label>Channel</Label>
              <Select
                value={form.watch("channel")}
                onValueChange={(v) => form.setValue("channel", v)}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CHANNEL_OPTIONS.filter(Boolean).map(c => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Type</Label>
              <Input {...form.register("campaignType")} placeholder="awareness / nurture …" />
            </div>
            <div>
              <Label>Budget</Label>
              <Input type="number" step="0.01" {...form.register("budget")} />
            </div>
            <div>
              <Label>Start date</Label>
              <Input type="date" {...form.register("startDate")} />
            </div>
            <div className="col-span-2">
              <Label>End date</Label>
              <Input type="date" {...form.register("endDate")} />
            </div>
            <div className="col-span-2">
              <Label>Subject line</Label>
              <Textarea rows={3} {...form.register("subjectLine")} placeholder="Email subject or campaign tagline" />
            </div>
            {mutation.error && !apiFieldErrors(mutation.error) && (
              <p className="col-span-2 text-xs text-destructive">{apiErrorMessage(mutation.error)}</p>
            )}
            <DialogFooter className="col-span-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={mutation.isPending} data-testid="button-save-campaign">
                {mutation.isPending ? "Saving…" : isEdit ? "Save changes" : "Create campaign"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CampaignDetail({ campaignId, onClose }: { campaignId: number | null; onClose: () => void }) {
  const open = !!campaignId;
  const c = useCampaign(campaignId);
  const recipients = useCampaignRecipients(campaignId);

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{c.data?.campaignName || "Campaign"}</SheetTitle>
          <SheetDescription>
            {c.data?.channel} · <StatusBadge value={c.data?.status} />
          </SheetDescription>
        </SheetHeader>

        {c.isLoading && <Loading />}
        {c.isError && <ErrorState error={c.error} />}

        {c.data && (
          <div className="space-y-4 mt-4">
            <div className="grid grid-cols-2 gap-3">
              <Stat label="Budget" value={formatMoney(c.data.budget)} />
              <Stat label="Spent" value={formatMoney(c.data.actualSpend)} />
              <Stat label="Leads generated" value={String(c.data.leadsGenerated ?? 0)} />
              <Stat label="Deals generated" value={String(c.data.dealsGenerated ?? 0)} />
              <Stat label="Start" value={formatDate(c.data.startDate)} />
              <Stat label="End" value={formatDate(c.data.endDate)} />
            </div>
            {c.data.subjectLine && (
              <div className="rounded-md border border-border p-3 text-sm">
                <p className="text-xs uppercase tracking-wide text-muted-foreground mb-1">Subject / tagline</p>
                {c.data.subjectLine}
              </div>
            )}
            {c.data.aiInsight && (
              <div className="rounded-md border border-violet-200 bg-violet-50 p-3 text-sm">
                <p className="text-xs uppercase tracking-wide text-violet-700 mb-1 flex items-center gap-1">
                  <TrendingUp className="h-3 w-3" /> AI insight
                </p>
                {c.data.aiInsight}
              </div>
            )}

            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground mb-2">Recipients</p>
              {recipients.isLoading ? <Loading /> :
               recipients.isError ? <p className="text-xs text-muted-foreground">No recipient data available.</p> :
               (recipients.data?.rows.length ?? 0) === 0 ? (
                 <p className="text-xs text-muted-foreground">No recipients added yet.</p>
               ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Recipient</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Sent</TableHead>
                      <TableHead>Opened</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {recipients.data!.rows.map(r => (
                      <TableRow key={r.id}>
                        <TableCell className="text-sm">
                          {r.recipientName || r.email || r.phone || `#${r.id}`}
                          {r.email && <div className="text-xs text-muted-foreground">{r.email}</div>}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="capitalize">{r.deliveryStatus || "pending"}</Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{formatDateTime(r.sentAt)}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{formatDateTime(r.openedAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="text-sm font-semibold tabular-nums">{value || "—"}</p>
    </div>
  );
}
