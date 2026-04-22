import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Briefcase, Plus, Pencil, Link2, Trash2, Check, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";

const API = import.meta.env.VITE_API_URL || "/api";

interface Entity {
  id: number;
  orgId: number;
  name: string;
  legalName: string | null;
  shortCode: string;
  entityType: string;
  primaryServiceLine: string;
  gstin: string | null;
  pan: string | null;
  cin: string | null;
  drugLicenseNo: string | null;
  nablAccreditationNo: string | null;
  registeredAddress: string | null;
  billingAddress: string | null;
  invoiceNumberFormat: string | null;
  isActive: boolean;
  branchCount?: number;
  branches?: { id: number; branchId: number; branchName: string; branchCode: string; serviceLine: string; isPrimary: boolean }[];
}

interface Branch { id: number; name: string; code: string }

const ENTITY_TYPES = ["pvt_ltd", "public_ltd", "llp", "partnership", "proprietorship", "trust", "society", "section_8"] as const;
const SERVICE_LINES = ["hospital", "clinic", "diagnostic", "pharmacy", "research"] as const;

function authHeaders(): HeadersInit {
  const t = localStorage.getItem("hims_access_token");
  return t ? { Authorization: `Bearer ${t}`, "Content-Type": "application/json" } : { "Content-Type": "application/json" };
}

export default function SettingsEntities() {
  const { toast } = useToast();
  const [entities, setEntities] = useState<Entity[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Entity | null>(null);
  const [creating, setCreating] = useState(false);
  const [linkingFor, setLinkingFor] = useState<Entity | null>(null);
  const [linkBranchId, setLinkBranchId] = useState<string>("");
  const [linkBranchPickerOpen, setLinkBranchPickerOpen] = useState(false);
  const [linkServiceLine, setLinkServiceLine] = useState<string>("hospital");

  const loadAll = async () => {
    setLoading(true);
    try {
      const [entRes, brRes] = await Promise.all([
        fetch(`${API}/admin/entities`, { headers: authHeaders() }),
        fetch(`${API}/admin/branches`, { headers: authHeaders() }),
      ]);
      if (entRes.ok) setEntities(await entRes.json());
      if (brRes.ok) setBranches(await brRes.json());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadAll(); }, []);

  const openEntity = async (id: number) => {
    const r = await fetch(`${API}/admin/entities/${id}`, { headers: authHeaders() });
    if (r.ok) setEditing(await r.json());
  };

  const saveEntity = async (data: Partial<Entity>, id?: number) => {
    const url = id ? `${API}/admin/entities/${id}` : `${API}/admin/entities`;
    const method = id ? "PATCH" : "POST";
    const r = await fetch(url, { method, headers: authHeaders(), body: JSON.stringify(data) });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      toast({ title: "Save failed", description: err.error || "Please try again", variant: "destructive" });
      return false;
    }
    toast({ title: id ? "Entity updated" : "Entity created" });
    setEditing(null);
    setCreating(false);
    await loadAll();
    return true;
  };

  const linkBranch = async () => {
    if (!linkingFor) return;
    const branchId = Number(linkBranchId);
    if (!branchId) { toast({ title: "Pick a branch", variant: "destructive" }); return; }
    const r = await fetch(`${API}/admin/entities/${linkingFor.id}/branches`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ branchId, serviceLine: linkServiceLine }),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      toast({ title: "Link failed", description: err.error || "Please try again", variant: "destructive" });
      return;
    }
    toast({ title: "Branch linked" });
    setLinkBranchId("");
    const refreshed = await fetch(`${API}/admin/entities/${linkingFor.id}`, { headers: authHeaders() });
    if (refreshed.ok) setLinkingFor(await refreshed.json());
    loadAll();
  };

  const unlinkBranch = async (linkId: number) => {
    if (!linkingFor) return;
    const r = await fetch(`${API}/admin/entities/${linkingFor.id}/branches/${linkId}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    if (!r.ok) { toast({ title: "Unlink failed", variant: "destructive" }); return; }
    toast({ title: "Branch unlinked" });
    const refreshed = await fetch(`${API}/admin/entities/${linkingFor.id}`, { headers: authHeaders() });
    if (refreshed.ok) setLinkingFor(await refreshed.json());
    loadAll();
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Briefcase className="h-5 w-5" /> Legal Entities
            </CardTitle>
            <CardDescription>
              Manage the legal entities operating under your organization. Each entity has its own
              GSTIN, invoice numbering and may operate from one or more branches.
            </CardDescription>
          </div>
          <Button onClick={() => setCreating(true)} data-testid="entity-create-btn">
            <Plus className="h-4 w-4 mr-1.5" /> New Entity
          </Button>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : entities.length === 0 ? (
            <p className="text-sm text-muted-foreground">No entities yet. Create your first one.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left border-b">
                    <th className="py-2 px-2 font-medium">Name</th>
                    <th className="py-2 px-2 font-medium">Code</th>
                    <th className="py-2 px-2 font-medium">Type</th>
                    <th className="py-2 px-2 font-medium">Service Line</th>
                    <th className="py-2 px-2 font-medium">GSTIN</th>
                    <th className="py-2 px-2 font-medium">Branches</th>
                    <th className="py-2 px-2 font-medium">Status</th>
                    <th className="py-2 px-2 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {entities.map(e => (
                    <tr key={e.id} className="border-b hover:bg-muted/30" data-testid={`entity-row-${e.id}`}>
                      <td className="py-2 px-2 font-medium">{e.name}</td>
                      <td className="py-2 px-2"><Badge variant="outline">{e.shortCode}</Badge></td>
                      <td className="py-2 px-2 text-xs text-muted-foreground">{e.entityType.replace("_", " ")}</td>
                      <td className="py-2 px-2 text-xs text-muted-foreground">{e.primaryServiceLine}</td>
                      <td className="py-2 px-2 text-xs">{e.gstin || "—"}</td>
                      <td className="py-2 px-2"><Badge variant="secondary">{e.branchCount ?? 0}</Badge></td>
                      <td className="py-2 px-2">
                        {e.isActive
                          ? <Badge>Active</Badge>
                          : <Badge variant="outline">Inactive</Badge>}
                      </td>
                      <td className="py-2 px-2 text-right space-x-1">
                        <Button size="sm" variant="ghost" onClick={() => openEntity(e.id)} data-testid={`entity-edit-${e.id}`}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={async () => {
                          const r = await fetch(`${API}/admin/entities/${e.id}`, { headers: authHeaders() });
                          if (r.ok) setLinkingFor(await r.json());
                        }} data-testid={`entity-link-${e.id}`}>
                          <Link2 className="h-3.5 w-3.5" />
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

      {(editing || creating) && (
        <EntityForm
          entity={editing}
          onCancel={() => { setEditing(null); setCreating(false); }}
          onSave={saveEntity}
        />
      )}

      <Dialog open={!!linkingFor} onOpenChange={(o) => { if (!o) setLinkingFor(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Branches for {linkingFor?.name}</DialogTitle>
          </DialogHeader>
          {linkingFor && (
            <div className="space-y-4">
              <div className="border rounded-md">
                {linkingFor.branches && linkingFor.branches.length > 0 ? (
                  <table className="w-full text-sm">
                    <thead className="bg-muted/30 text-left">
                      <tr>
                        <th className="py-2 px-3 font-medium">Branch</th>
                        <th className="py-2 px-3 font-medium">Service Line</th>
                        <th className="py-2 px-3 font-medium text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {linkingFor.branches.map(b => (
                        <tr key={b.id} className="border-t" data-testid={`branch-link-${b.id}`}>
                          <td className="py-2 px-3">{b.branchName} <span className="text-xs text-muted-foreground">({b.branchCode})</span></td>
                          <td className="py-2 px-3 text-xs"><Badge variant="outline">{b.serviceLine}</Badge></td>
                          <td className="py-2 px-3 text-right">
                            <Button size="sm" variant="ghost" onClick={() => unlinkBranch(b.id)} data-testid={`unlink-${b.id}`}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="p-4 text-sm text-muted-foreground">No branches linked.</p>
                )}
              </div>
              <div className="border-t pt-4 grid grid-cols-3 gap-2 items-end">
                <div>
                  <Label className="text-xs">Branch</Label>
                  {(() => {
                    const available = branches.filter(br => !linkingFor.branches?.some(lb => lb.branchId === br.id));
                    const selected = available.find(br => String(br.id) === linkBranchId);
                    return (
                      <Popover open={linkBranchPickerOpen} onOpenChange={setLinkBranchPickerOpen}>
                        <PopoverTrigger asChild>
                          <Button
                            variant="outline"
                            role="combobox"
                            aria-expanded={linkBranchPickerOpen}
                            className="w-full justify-between font-normal h-9"
                            data-testid="entity-link-branch-trigger"
                          >
                            <span className="truncate">
                              {selected ? `${selected.name} (${selected.code})` : "Select branch"}
                            </span>
                            <ChevronsUpDown className="h-3.5 w-3.5 opacity-50 shrink-0 ml-2" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-[320px] p-0" align="start">
                          <Command>
                            <CommandInput placeholder="Search branches…" className="h-9" />
                            <CommandList className="max-h-72 overflow-y-auto">
                              <CommandEmpty>No branch found.</CommandEmpty>
                              <CommandGroup>
                                {available.map(br => (
                                  <CommandItem
                                    key={br.id}
                                    value={`${br.name} ${br.code} ${br.id}`}
                                    onSelect={() => {
                                      setLinkBranchId(String(br.id));
                                      setLinkBranchPickerOpen(false);
                                    }}
                                    data-testid={`entity-link-branch-option-${br.id}`}
                                  >
                                    <Check className={cn("mr-2 h-4 w-4", linkBranchId === String(br.id) ? "opacity-100" : "opacity-0")} />
                                    <span className="truncate">{br.name}</span>
                                    <span className="ml-auto text-[10px] text-muted-foreground">{br.code}</span>
                                  </CommandItem>
                                ))}
                              </CommandGroup>
                            </CommandList>
                          </Command>
                        </PopoverContent>
                      </Popover>
                    );
                  })()}
                </div>
                <div>
                  <Label className="text-xs">Service Line</Label>
                  <Select value={linkServiceLine} onValueChange={setLinkServiceLine}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {SERVICE_LINES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <Button onClick={linkBranch} data-testid="entity-link-add-btn">
                  <Plus className="h-4 w-4 mr-1.5" /> Link
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EntityForm({ entity, onCancel, onSave }: {
  entity: Entity | null;
  onCancel: () => void;
  onSave: (data: Partial<Entity>, id?: number) => Promise<boolean>;
}) {
  const [form, setForm] = useState<Partial<Entity>>(() => entity || {
    name: "", shortCode: "", entityType: "pvt_ltd", primaryServiceLine: "hospital", isActive: true,
  });
  const [busy, setBusy] = useState(false);
  const isEdit = !!entity;

  const update = (k: keyof Entity, v: unknown) => setForm(f => ({ ...f, [k]: v }));

  return (
    <Dialog open={true} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? `Edit ${entity!.name}` : "New Entity"}</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label>Name *</Label>
            <Input value={form.name || ""} onChange={e => update("name", e.target.value)} data-testid="entity-name" />
          </div>
          <div>
            <Label>Short Code *</Label>
            <Input value={form.shortCode || ""} onChange={e => update("shortCode", e.target.value)} data-testid="entity-shortcode" />
          </div>
          <div>
            <Label>Legal Name</Label>
            <Input value={form.legalName || ""} onChange={e => update("legalName", e.target.value)} />
          </div>
          <div>
            <Label>Entity Type</Label>
            <Select value={(form.entityType as string) || "pvt_ltd"} onValueChange={v => update("entityType", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {ENTITY_TYPES.map(t => <SelectItem key={t} value={t}>{t.replace("_", " ")}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Primary Service Line</Label>
            <Select value={(form.primaryServiceLine as string) || "hospital"} onValueChange={v => update("primaryServiceLine", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {SERVICE_LINES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>GSTIN</Label>
            <Input value={form.gstin || ""} onChange={e => update("gstin", e.target.value)} />
          </div>
          <div>
            <Label>PAN</Label>
            <Input value={form.pan || ""} onChange={e => update("pan", e.target.value)} />
          </div>
          <div>
            <Label>CIN</Label>
            <Input value={form.cin || ""} onChange={e => update("cin", e.target.value)} />
          </div>
          <div>
            <Label>Drug License No</Label>
            <Input value={form.drugLicenseNo || ""} onChange={e => update("drugLicenseNo", e.target.value)} />
          </div>
          <div>
            <Label>NABL Accreditation No</Label>
            <Input value={form.nablAccreditationNo || ""} onChange={e => update("nablAccreditationNo", e.target.value)} />
          </div>
          <div className="col-span-2">
            <Label>Registered Address</Label>
            <Textarea rows={2} value={form.registeredAddress || ""} onChange={e => update("registeredAddress", e.target.value)} />
          </div>
          <div className="col-span-2">
            <Label>Billing Address</Label>
            <Textarea rows={2} value={form.billingAddress || ""} onChange={e => update("billingAddress", e.target.value)} />
          </div>
          <div>
            <Label>Invoice Number Format</Label>
            <Input value={form.invoiceNumberFormat || ""} onChange={e => update("invoiceNumberFormat", e.target.value)} placeholder="e.g. INV-{YYYY}-{####}" />
          </div>
          <div className="flex items-center gap-2 pt-6">
            <Switch checked={form.isActive ?? true} onCheckedChange={v => update("isActive", v)} />
            <Label>Active</Label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button
            disabled={busy || !form.name || !form.shortCode}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave(form, entity?.id);
              } finally { setBusy(false); }
            }}
            data-testid="entity-save-btn"
          >
            {isEdit ? "Save changes" : "Create entity"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
