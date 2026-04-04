import { useState } from "react";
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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { BedDouble, Plus, UserPlus } from "lucide-react";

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

  return (
    <div className="p-8 space-y-6" data-testid="ipd-page">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight" data-testid="text-ipd-title">IPD Module</h1>
          <p className="text-muted-foreground">Ward management, bed allocation, and admissions.</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button data-testid="button-new-admission"><UserPlus className="h-4 w-4 mr-2" /> Admit Patient</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>New Admission</DialogTitle></DialogHeader>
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
                <Label>Bed (Optional)</Label>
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
            <div>
              <div className="flex gap-4 mb-4">
                <div className="flex items-center gap-2 text-sm">
                  <div className="h-3 w-3 rounded bg-green-400" /> Available ({beds?.filter((b) => b.status === "available").length})
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <div className="h-3 w-3 rounded bg-red-400" /> Occupied ({beds?.filter((b) => b.status === "occupied").length})
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <div className="h-3 w-3 rounded bg-yellow-400" /> Maintenance ({beds?.filter((b) => b.status === "maintenance").length})
                </div>
              </div>
              <div className="grid grid-cols-6 gap-3">
                {beds?.map((bed) => {
                  const bedAdmission = bed.status === "occupied" && bed.patientId
                    ? admissions?.find((a) => a.patientId === bed.patientId && a.status === "admitted")
                    : null;
                  const isClickable = !!bedAdmission;
                  return (
                    <Card
                      key={bed.id}
                      className={`border-2 ${bedStatusColor[bed.status] || ""} ${isClickable ? "cursor-pointer hover:shadow-md hover:scale-[1.02] transition-all" : ""}`}
                      data-testid={`bed-card-${bed.id}`}
                      onClick={() => { if (bedAdmission) navigate(`/ipd/patient/${bedAdmission.id}`); }}
                    >
                      <CardContent className="p-3 text-center">
                        <BedDouble className="h-5 w-5 mx-auto mb-1" />
                        <p className="font-semibold text-sm">{bed.bedNumber}</p>
                        <p className="text-xs">{bed.wardName}</p>
                        {bed.patientName && <p className="text-xs mt-1 font-medium">{bed.patientName}</p>}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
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
