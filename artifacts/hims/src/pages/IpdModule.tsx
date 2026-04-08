import { useState, useMemo } from "react";
import { useLocation } from "wouter";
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
import { BedDouble, UserPlus, ChevronDown, Building2, Layers, DoorOpen, Stethoscope } from "lucide-react";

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
