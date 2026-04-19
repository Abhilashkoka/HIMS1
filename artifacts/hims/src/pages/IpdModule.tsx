import { useState, useMemo, useEffect } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { authFetch } from "@/lib/authFetch";
import { Input } from "@/components/ui/input";
import {
  useListBeds,
  useListIpdAdmissions,
  useCreateIpdAdmission,
  useUpdateIpdAdmission,
  useListPatients,
  useListDoctors,
  getListBedsQueryKey,
  getListIpdAdmissionsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { BedDouble, UserPlus, ChevronDown, Building2, Layers, DoorOpen, Stethoscope, Plus } from "lucide-react";

const API_BASE = (import.meta as any).env?.VITE_API_URL || "";

interface BranchSummary { id: number; name: string; code?: string }

type BedItem = {
  id: number;
  bedNumber: string;
  wardId: number;
  wardName?: string | null;
  block?: string | null;
  floor?: number | null;
  status: string;
  patientId?: number | null;
  patientName?: string | null;
  doctorName?: string | null;
  admissionId?: number | null;
};

function buildHierarchy(beds: BedItem[]) {
  const blocks: Record<string, Record<number, Record<string, BedItem[]>>> = {};
  for (const bed of beds) {
    const blockName = bed.block || "Unassigned";
    const floorNum = bed.floor ?? 0;
    const wardName = bed.wardName || "Unknown Ward";
    if (!blocks[blockName]) blocks[blockName] = {};
    if (!blocks[blockName][floorNum]) blocks[blockName][floorNum] = {};
    if (!blocks[blockName][floorNum][wardName]) blocks[blockName][floorNum][wardName] = [];
    blocks[blockName][floorNum][wardName].push(bed);
  }
  return blocks;
}

export default function IpdModule() {
  const [, navigate] = useLocation();
  const { data: beds, isLoading: loadingBeds } = useListBeds();
  const { data: admissions, isLoading: loadingAdmissions } = useListIpdAdmissions();
  const { data: patients } = useListPatients();
  const { data: doctors } = useListDoctors();
  const createAdmission = useCreateIpdAdmission();
  const updateAdmission = useUpdateIpdAdmission();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ patientId: "", doctorId: "", bedId: "", diagnosis: "", notes: "" });

  // ── Branch context ────────────────────────────────────────────────────────
  // Bed visibility is enforced server-side from the user's session. Here we
  // load the branches the current user is allowed to see so we can (a) show a
  // banner identifying the active branch, and (b) pick a target branch when an
  // admin (who can see multiple) creates a new ward.
  const { user } = useAuth();
  const isAdmin = user?.role === "super_admin" || user?.role === "org_admin";
  const [branches, setBranches] = useState<BranchSummary[]>([]);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await authFetch(`${API_BASE}/api/admin/branches`);
        if (!r.ok) return;
        const data = await r.json();
        if (!alive || !Array.isArray(data)) return;
        setBranches(data.map((b: any) => ({ id: b.id, name: b.name, code: b.code })));
      } catch {
        // Non-admins may lack access to /admin/branches; that's fine — we only
        // need branch metadata for the admin add-ward flow and the banner.
      }
    })();
    return () => { alive = false; };
  }, []);

  // Distinct branch IDs actually represented in the bed list (inferred from
  // wards). Useful for showing "viewing N branch(es)" feedback.
  const visibleBranchIds = useMemo(() => {
    const ids = new Set<number>();
    for (const b of beds || []) {
      // bedItem doesn't carry branchId today, so we rely on ward+block uniqueness
      // grouped by (block, floor, wardName) — for the banner we just count
      // unique ward names as a proxy. This is intentionally lightweight.
      ids.add(b.wardId);
    }
    return ids;
  }, [beds]);

  // ── Add Ward dialog state ────────────────────────────────────────────────
  const [wardDialogOpen, setWardDialogOpen] = useState(false);
  const [wardForm, setWardForm] = useState({
    name: "",
    block: "Block A",
    floor: "1",
    branchId: "",
    bedCount: "6",
    bedPrefix: "",
  });
  const [savingWard, setSavingWard] = useState(false);
  const handleCreateWard = async () => {
    if (!wardForm.name.trim()) {
      toast({ title: "Ward name is required", variant: "destructive" });
      return;
    }
    const branchId = wardForm.branchId
      ? parseInt(wardForm.branchId, 10)
      : (user?.branchId ?? branches[0]?.id ?? null);
    if (!branchId) {
      toast({ title: "No branch context — cannot create ward.", variant: "destructive" });
      return;
    }
    setSavingWard(true);
    try {
      const r = await authFetch(`${API_BASE}/api/ipd/wards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: wardForm.name.trim(),
          block: wardForm.block.trim() || null,
          floor: wardForm.floor ? parseInt(wardForm.floor, 10) : null,
          branchId,
          bedCount: wardForm.bedCount ? parseInt(wardForm.bedCount, 10) : 0,
          bedPrefix: wardForm.bedPrefix.trim() || undefined,
        }),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${r.status}`);
      }
      toast({ title: "Ward created", description: `${wardForm.name} added to your branch layout.` });
      setWardDialogOpen(false);
      setWardForm({ name: "", block: "Block A", floor: "1", branchId: "", bedCount: "6", bedPrefix: "" });
      queryClient.invalidateQueries({ queryKey: getListBedsQueryKey() });
    } catch (e: any) {
      toast({ title: "Failed to create ward", description: e?.message || String(e), variant: "destructive" });
    } finally {
      setSavingWard(false);
    }
  };

  const bedStatusColor: Record<string, string> = {
    available: "bg-green-100 text-green-700 border-green-300",
    occupied: "bg-red-100 text-red-700 border-red-300",
    maintenance: "bg-yellow-100 text-yellow-700 border-yellow-300",
  };

  const hierarchy = useMemo(() => beds ? buildHierarchy(beds) : {}, [beds]);
  const sortedBlocks = useMemo(() => Object.keys(hierarchy).sort(), [hierarchy]);

  const handleAdmit = () => {
    if (!form.patientId || !form.doctorId) return;
    createAdmission.mutate(
      {
        data: {
          patientId: parseInt(form.patientId),
          doctorId: parseInt(form.doctorId),
          bedId: form.bedId ? parseInt(form.bedId) : null,
          diagnosis: form.diagnosis || null,
          notes: form.notes || null,
        },
      },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListIpdAdmissionsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListBedsQueryKey() });
          toast({ title: "Patient admitted" });
          setOpen(false);
          setForm({ patientId: "", doctorId: "", bedId: "", diagnosis: "", notes: "" });
        },
      }
    );
  };

  const availableBeds = beds?.filter((b) => b.status === "available") || [];

  const totalAvailable = beds?.filter((b) => b.status === "available").length || 0;
  const totalOccupied = beds?.filter((b) => b.status === "occupied").length || 0;
  const totalMaintenance = beds?.filter((b) => b.status === "maintenance").length || 0;
  const totalBeds = beds?.length || 0;

  return (
    <div className="p-8 space-y-6" data-testid="ipd-page">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight" data-testid="text-ipd-title">IPD Module</h1>
          <p className="text-muted-foreground">Ward management, bed allocation, and admissions.</p>
        </div>
        <div className="flex items-center gap-2">
          <Dialog open={wardDialogOpen} onOpenChange={setWardDialogOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" data-testid="button-add-ward">
                <Plus className="h-4 w-4 mr-2" /> Add Ward
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>Add ward to bed layout</DialogTitle></DialogHeader>
              <div className="space-y-4 pt-4">
                {isAdmin && branches.length > 1 && (
                  <div className="space-y-2">
                    <Label>Branch</Label>
                    <Select value={wardForm.branchId} onValueChange={(v) => setWardForm({ ...wardForm, branchId: v })}>
                      <SelectTrigger data-testid="select-ward-branch">
                        <SelectValue placeholder={user?.branchId ? `My branch (#${user.branchId})` : "Select branch"} />
                      </SelectTrigger>
                      <SelectContent>
                        {branches.map((b) => (
                          <SelectItem key={b.id} value={String(b.id)}>{b.name}{b.code ? ` (${b.code})` : ""}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>Block</Label>
                    <Input data-testid="input-ward-block" value={wardForm.block} onChange={(e) => setWardForm({ ...wardForm, block: e.target.value })} placeholder="Block A" />
                  </div>
                  <div className="space-y-2">
                    <Label>Floor</Label>
                    <Input data-testid="input-ward-floor" type="number" value={wardForm.floor} onChange={(e) => setWardForm({ ...wardForm, floor: e.target.value })} placeholder="1" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Ward name</Label>
                  <Input data-testid="input-ward-name" value={wardForm.name} onChange={(e) => setWardForm({ ...wardForm, name: e.target.value })} placeholder="e.g. General Ward A" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>Initial bed count</Label>
                    <Input data-testid="input-ward-bedcount" type="number" min="0" max="100" value={wardForm.bedCount} onChange={(e) => setWardForm({ ...wardForm, bedCount: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>Bed prefix (optional)</Label>
                    <Input data-testid="input-ward-bedprefix" value={wardForm.bedPrefix} onChange={(e) => setWardForm({ ...wardForm, bedPrefix: e.target.value })} placeholder={`${wardForm.block || "B"}-`} />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  Beds will be created as available and numbered sequentially (e.g. {(wardForm.bedPrefix || `${wardForm.block || "B"}-`)}01, {(wardForm.bedPrefix || `${wardForm.block || "B"}-`)}02, …).
                </p>
                <Button className="w-full" onClick={handleCreateWard} disabled={savingWard} data-testid="button-submit-ward">
                  {savingWard ? "Creating…" : "Create ward"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        <Dialog open={open} onOpenChange={(v) => { if (!v) setForm({ patientId: "", doctorId: "", bedId: "", diagnosis: "", notes: "" }); setOpen(v); }}>
          <DialogTrigger asChild>
            <Button data-testid="button-new-admission" onClick={() => setForm({ patientId: "", doctorId: "", bedId: "", diagnosis: "", notes: "" })}><UserPlus className="h-4 w-4 mr-2" /> Admit Patient</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>{form.bedId ? `Admit Patient to Bed ${beds?.find(b => String(b.id) === form.bedId)?.bedNumber || form.bedId}` : "New Admission"}</DialogTitle></DialogHeader>
            <div className="space-y-4 pt-4">
              <div className="space-y-2">
                <Label>Patient</Label>
                <Select value={form.patientId} onValueChange={(v) => setForm({ ...form, patientId: v })}>
                  <SelectTrigger data-testid="select-admit-patient"><SelectValue placeholder="Select patient" /></SelectTrigger>
                  <SelectContent>
                    {patients?.map((p) => (
                      <SelectItem key={p.id} value={String(p.id)}>{p.firstName} {p.lastName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Doctor</Label>
                <Select value={form.doctorId} onValueChange={(v) => setForm({ ...form, doctorId: v })}>
                  <SelectTrigger data-testid="select-admit-doctor"><SelectValue placeholder="Select doctor" /></SelectTrigger>
                  <SelectContent>
                    {doctors?.map((d) => (
                      <SelectItem key={d.id} value={String(d.id)}>Dr. {d.firstName} {d.lastName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Bed</Label>
                <Select value={form.bedId} onValueChange={(v) => setForm({ ...form, bedId: v })}>
                  <SelectTrigger data-testid="select-admit-bed"><SelectValue placeholder="Select bed" /></SelectTrigger>
                  <SelectContent>
                    {availableBeds.map((b) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.bedNumber} - {b.wardName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Diagnosis</Label>
                <Textarea data-testid="input-admit-diagnosis" value={form.diagnosis} onChange={(e) => setForm({ ...form, diagnosis: e.target.value })} />
              </div>
              <Button className="w-full" onClick={handleAdmit} disabled={createAdmission.isPending} data-testid="button-submit-admission">
                {createAdmission.isPending ? "Admitting..." : "Admit Patient"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      <Tabs defaultValue="beds">
        <TabsList data-testid="ipd-tabs">
          <TabsTrigger value="beds">Bed Management</TabsTrigger>
          <TabsTrigger value="admissions">Admissions</TabsTrigger>
        </TabsList>

        <TabsContent value="beds" className="mt-4">
          {loadingBeds ? (
            <div className="grid grid-cols-6 gap-3">
              {[...Array(12)].map((_, i) => <div key={i} className="h-24 bg-muted animate-pulse rounded-lg" />)}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3 p-3 bg-primary/5 rounded-lg border border-primary/20">
                <div className="flex items-center gap-2 text-sm">
                  <Building2 className="h-4 w-4 text-primary" />
                  <span className="font-medium">
                    {isAdmin
                      ? `Showing all branches you have access to${branches.length ? ` (${branches.length})` : ""}.`
                      : (() => {
                          const myBranch = branches.find((b) => b.id === user?.branchId);
                          return `Showing beds for: ${myBranch?.name || (user?.branchId ? `Branch #${user.branchId}` : "your branch")}`;
                        })()}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">
                  {visibleBranchIds.size} ward{visibleBranchIds.size === 1 ? "" : "s"} visible
                </span>
              </div>
              {totalBeds === 0 && (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                    <BedDouble className="h-10 w-10 text-muted-foreground mb-3" />
                    <p className="font-medium">No bed layout configured for this branch yet.</p>
                    <p className="text-sm text-muted-foreground mt-1 mb-4">
                      Click <span className="font-medium">Add Ward</span> above to start building this branch's layout.
                      New branches are auto-seeded with a starter ward, but custom branches can be designed from scratch.
                    </p>
                    <Button onClick={() => setWardDialogOpen(true)} data-testid="button-empty-add-ward">
                      <Plus className="h-4 w-4 mr-2" /> Add your first ward
                    </Button>
                  </CardContent>
                </Card>
              )}
              <div className="flex items-center gap-6 p-3 bg-muted/40 rounded-lg border">
                <div className="text-sm font-medium">Total: {totalBeds} beds</div>
                <div className="flex items-center gap-2 text-sm">
                  <div className="h-3 w-3 rounded bg-green-400" /> Available ({totalAvailable})
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <div className="h-3 w-3 rounded bg-red-400" /> Occupied ({totalOccupied})
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <div className="h-3 w-3 rounded bg-yellow-400" /> Maintenance ({totalMaintenance})
                </div>
              </div>

              {sortedBlocks.map((blockName) => {
                const floors = hierarchy[blockName];
                const sortedFloors = Object.keys(floors).map(Number).sort((a, b) => a - b);
                const blockBeds = Object.values(floors).flatMap((f) => Object.values(f).flat());
                const blockOccupied = blockBeds.filter((b) => b.status === "occupied").length;
                const blockAvailable = blockBeds.filter((b) => b.status === "available").length;

                return (
                  <Collapsible key={blockName} defaultOpen>
                    <CollapsibleTrigger className="flex items-center gap-3 w-full p-3 rounded-lg bg-primary/5 hover:bg-primary/10 transition-colors border border-primary/20 group">
                      <ChevronDown className="h-5 w-5 text-primary transition-transform group-data-[state=closed]:-rotate-90" />
                      <Building2 className="h-5 w-5 text-primary" />
                      <span className="font-semibold text-lg">{blockName}</span>
                      <div className="ml-auto flex items-center gap-3 text-xs text-muted-foreground">
                        <span>{blockBeds.length} beds</span>
                        <Badge variant="outline" className="bg-green-50 text-green-700 border-green-200">{blockAvailable} available</Badge>
                        <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200">{blockOccupied} occupied</Badge>
                      </div>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="ml-4 mt-2 space-y-2">
                      {sortedFloors.map((floorNum) => {
                        const wards = floors[floorNum];
                        const sortedWards = Object.keys(wards).sort();
                        const floorBeds = Object.values(wards).flat();
                        const floorOccupied = floorBeds.filter((b) => b.status === "occupied").length;
                        const floorAvailable = floorBeds.filter((b) => b.status === "available").length;

                        return (
                          <Collapsible key={floorNum} defaultOpen>
                            <CollapsibleTrigger className="flex items-center gap-3 w-full p-2.5 rounded-md bg-blue-50/50 hover:bg-blue-50 transition-colors border border-blue-100 group">
                              <ChevronDown className="h-4 w-4 text-blue-600 transition-transform group-data-[state=closed]:-rotate-90" />
                              <Layers className="h-4 w-4 text-blue-600" />
                              <span className="font-medium">Floor {floorNum}</span>
                              <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                                <span>{floorBeds.length} beds</span>
                                <span className="text-green-600">{floorAvailable} avail</span>
                                <span className="text-red-600">{floorOccupied} occ</span>
                              </div>
                            </CollapsibleTrigger>
                            <CollapsibleContent className="ml-4 mt-2 space-y-3">
                              {sortedWards.map((wardName) => {
                                const wardBeds = wards[wardName];
                                return (
                                  <div key={wardName} className="border rounded-lg p-3">
                                    <div className="flex items-center gap-2 mb-3">
                                      <DoorOpen className="h-4 w-4 text-muted-foreground" />
                                      <span className="font-medium text-sm">{wardName}</span>
                                      <span className="text-xs text-muted-foreground">({wardBeds.length} beds)</span>
                                    </div>
                                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
                                      {wardBeds.map((bed) => {
                                        const isOccupiedClickable = bed.status === "occupied" && !!bed.admissionId;
                                        const isAvailableClickable = bed.status === "available";
                                        const isClickable = isOccupiedClickable || isAvailableClickable;
                                        return (
                                          <Card
                                            key={bed.id}
                                            className={`border-2 ${bedStatusColor[bed.status] || ""} ${isClickable ? "cursor-pointer hover:shadow-md hover:scale-[1.02] transition-all" : ""}`}
                                            data-testid={`bed-card-${bed.id}`}
                                            onClick={() => {
                                              if (isOccupiedClickable && bed.admissionId) {
                                                navigate(`/ipd/patient/${bed.admissionId}`);
                                              } else if (isAvailableClickable) {
                                                setForm({ patientId: "", doctorId: "", bedId: String(bed.id), diagnosis: "", notes: "" });
                                                setOpen(true);
                                              }
                                            }}
                                          >
                                            <CardContent className="p-2.5 text-center">
                                              <BedDouble className="h-4 w-4 mx-auto mb-1" />
                                              <p className="font-semibold text-xs">{bed.bedNumber}</p>
                                              {bed.patientName && (
                                                <p className="text-[11px] mt-1 font-medium truncate" title={bed.patientName}>{bed.patientName}</p>
                                              )}
                                              {bed.doctorName && (
                                                <p className="text-[10px] text-muted-foreground truncate flex items-center justify-center gap-0.5" title={`Dr. ${bed.doctorName}`}>
                                                  <Stethoscope className="h-2.5 w-2.5 inline-block flex-shrink-0" />
                                                  Dr. {bed.doctorName}
                                                </p>
                                              )}
                                            </CardContent>
                                          </Card>
                                        );
                                      })}
                                    </div>
                                  </div>
                                );
                              })}
                            </CollapsibleContent>
                          </Collapsible>
                        );
                      })}
                    </CollapsibleContent>
                  </Collapsible>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent value="admissions" className="mt-4">
          {loadingAdmissions ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => <div key={i} className="h-20 bg-muted animate-pulse rounded-lg" />)}
            </div>
          ) : !admissions || admissions.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-16">
                <BedDouble className="h-12 w-12 text-muted-foreground mb-4" />
                <p className="text-muted-foreground">No admissions.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {admissions.map((adm) => (
                <Card key={adm.id} data-testid={`admission-card-${adm.id}`} className="cursor-pointer hover:shadow-md transition-shadow" onClick={() => navigate(`/ipd/patient/${adm.id}`)}>
                  <CardContent className="flex items-center justify-between py-4">
                    <div>
                      <p className="font-medium">{adm.patientName}</p>
                      <p className="text-sm text-muted-foreground">
                        {adm.doctorName} | {adm.bedNumber ? `Bed ${adm.bedNumber} (${adm.wardName})` : "No bed assigned"}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Admitted: {new Date(adm.admissionDate).toLocaleDateString()}
                        {adm.diagnosis && ` | ${adm.diagnosis}`}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={adm.status === "admitted" ? "default" : adm.status === "discharged" ? "secondary" : "outline"}>
                        {adm.status}
                      </Badge>
                      {adm.status === "admitted" && (
                        <Button
                          size="sm"
                          variant="outline"
                          data-testid={`button-discharge-${adm.id}`}
                          onClick={(e) => { e.stopPropagation();
                            updateAdmission.mutate(
                              { id: adm.id, data: { status: "discharged" } },
                              {
                                onSuccess: () => {
                                  queryClient.invalidateQueries({ queryKey: getListIpdAdmissionsQueryKey() });
                                  queryClient.invalidateQueries({ queryKey: getListBedsQueryKey() });
                                  toast({ title: "Patient discharged" });
                                },
                              }
                            );
                          }}
                        >
                          Discharge
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
