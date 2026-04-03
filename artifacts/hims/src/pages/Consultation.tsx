import { useState, useEffect } from "react";
import { useRoute, useLocation } from "wouter";
import {
  useListOpdQueue,
  useUpdateQueueEntry,
  useGetPatientVitals,
  useGetPatientTimeline,
  useListOpdVisits,
  useListPrescriptions,
  useListLabReports,
  useListAppointments,
  getListOpdQueueQueryKey,
  getGetQueueStatsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  ArrowLeft,
  User,
  Calendar,
  Activity,
  Heart,
  Pill,
  Scissors,
  DollarSign,
  CreditCard,
  Video,
  ClipboardList,
  Clock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  FileText,
  Thermometer,
  Droplets,
  Save,
  Stethoscope,
  Microscope,
  FlaskConical,
  ScanLine,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";

const symptomsTypeOptions = [
  { value: "acute", label: "Acute" },
  { value: "chronic", label: "Chronic" },
  { value: "recurring", label: "Recurring" },
  { value: "progressive", label: "Progressive" },
  { value: "intermittent", label: "Intermittent" },
  { value: "sudden_onset", label: "Sudden Onset" },
  { value: "gradual_onset", label: "Gradual Onset" },
];

export default function Consultation() {
  const [, params] = useRoute("/opd/consultation/:queueId");
  const [, navigate] = useLocation();
  const queueId = params?.queueId ? parseInt(params.queueId) : null;
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: queueEntries } = useListOpdQueue();
  const updateQueueEntry = useUpdateQueueEntry();

  const entry = queueEntries?.find((e) => e.id === queueId);
  const patientId = entry?.patientId;

  const { data: vitals } = useGetPatientVitals(patientId!, { query: { enabled: !!patientId } });
  const { data: timeline } = useGetPatientTimeline(patientId!, { query: { enabled: !!patientId } });
  const { data: visits } = useListOpdVisits({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const { data: prescriptions } = useListPrescriptions({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const { data: labReports } = useListLabReports({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const { data: appointments } = useListAppointments({ patientId: patientId! }, { query: { enabled: !!patientId } });

  const [consultForm, setConsultForm] = useState({
    symptomsType: "",
    symptomsTitle: "",
    symptomsDescription: "",
    consultationNotes: "",
    knownAllergies: "",
  });

  useEffect(() => {
    if (entry) {
      setConsultForm({
        symptomsType: entry.symptomsType || "",
        symptomsTitle: entry.symptomsTitle || "",
        symptomsDescription: entry.symptomsDescription || "",
        consultationNotes: entry.consultationNotes || "",
        knownAllergies: entry.knownAllergies || "",
      });
    }
  }, [entry?.id]);

  const handleSave = () => {
    if (!queueId) return;
    updateQueueEntry.mutate(
      {
        id: queueId,
        data: {
          symptomsType: consultForm.symptomsType || null,
          symptomsTitle: consultForm.symptomsTitle || null,
          symptomsDescription: consultForm.symptomsDescription || null,
          consultationNotes: consultForm.consultationNotes || null,
          knownAllergies: consultForm.knownAllergies || null,
        },
      },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListOpdQueueQueryKey() });
          toast({ title: "Consultation details saved" });
        },
      }
    );
  };

  const handleComplete = () => {
    if (!queueId) return;
    updateQueueEntry.mutate(
      { id: queueId, data: { status: "completed" } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListOpdQueueQueryKey() });
          queryClient.invalidateQueries({ queryKey: getGetQueueStatsQueryKey() });
          toast({ title: "Consultation completed" });
          navigate("/opd");
        },
      }
    );
  };

  const handleCancel = () => {
    if (!queueId) return;
    updateQueueEntry.mutate(
      { id: queueId, data: { status: "cancelled" } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListOpdQueueQueryKey() });
          queryClient.invalidateQueries({ queryKey: getGetQueueStatsQueryKey() });
          toast({ title: "Consultation cancelled" });
          navigate("/opd");
        },
      }
    );
  };

  if (!entry) {
    return (
      <div className="flex items-center justify-center h-[calc(100vh-4rem)]">
        <div className="text-center">
          <p className="text-muted-foreground mb-4">Queue entry not found</p>
          <Button variant="outline" onClick={() => navigate("/opd")}>
            <ArrowLeft className="mr-2 h-4 w-4" /> Back to Queue
          </Button>
        </div>
      </div>
    );
  }

  const virtualConsultations = appointments?.filter((a) => a.type === "virtual_consultation") || [];

  return (
    <div className="flex flex-col h-[calc(100vh-4rem)]">
      <div className="border-b bg-card px-6 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Button variant="ghost" size="sm" onClick={() => navigate("/opd")} data-testid="button-back-to-queue">
              <ArrowLeft className="h-4 w-4 mr-1" /> Queue
            </Button>
            <Separator orientation="vertical" className="h-8" />
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
                <User className="h-5 w-5 text-primary" />
              </div>
              <div>
                <h1 className="text-lg font-bold">Token #{entry.tokenNumber} - {entry.patientName}</h1>
                <p className="text-xs text-muted-foreground">MRN: {entry.patientMrn} | Dr. {entry.doctorName} | {format(new Date(entry.checkInTime), "MMM d, yyyy h:mm a")}</p>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge className={entry.status === "in_consultation" ? "bg-primary text-white" : ""}>{entry.status.replace(/_/g, " ")}</Badge>
            <Badge variant="outline" className="capitalize">{entry.priority}</Badge>
            {entry.status === "in_consultation" && (
              <>
                <Button size="sm" className="bg-green-600 hover:bg-green-700" onClick={handleComplete} disabled={updateQueueEntry.isPending} data-testid="button-complete">
                  <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Complete
                </Button>
                <Button size="sm" variant="outline" className="text-destructive" onClick={handleCancel} disabled={updateQueueEntry.isPending}>
                  <XCircle className="h-3.5 w-3.5 mr-1" /> Cancel
                </Button>
              </>
            )}
          </div>
        </div>
      </div>

      <Tabs defaultValue="overview" className="flex-1 flex flex-col">
        <div className="border-b bg-muted/20 px-6 overflow-x-auto scrollbar-hide">
          <TabsList className="h-10 bg-transparent gap-0 p-0 w-max">
            <TabsTrigger value="overview" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Overview</TabsTrigger>
            <TabsTrigger value="visits" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Visits</TabsTrigger>
            <TabsTrigger value="vitals" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Vitals</TabsTrigger>
            <TabsTrigger value="lab-investigation" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Lab Investigation</TabsTrigger>
            <TabsTrigger value="medication" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Medication</TabsTrigger>
            <TabsTrigger value="procedures" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Procedures / Operations</TabsTrigger>
            <TabsTrigger value="charges" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Charges</TabsTrigger>
            <TabsTrigger value="payments" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Payments</TabsTrigger>
            <TabsTrigger value="virtual" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Virtual Consultations</TabsTrigger>
            <TabsTrigger value="treatment" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Treatment History</TabsTrigger>
            <TabsTrigger value="timeline" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs">Timeline</TabsTrigger>
          </TabsList>
        </div>

        <ScrollArea className="flex-1">
          <TabsContent value="overview" className="mt-0 p-6">
            <div className="grid grid-cols-3 gap-6">
              <div className="col-span-2 space-y-6">
                {entry.chiefComplaint && (
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm">Chief Complaint</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <p className="text-sm">{entry.chiefComplaint}</p>
                    </CardContent>
                  </Card>
                )}

                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <FileText className="h-4 w-4 text-primary" />
                      Consultation Details
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label className="text-xs">Symptoms Type</Label>
                        <Select value={consultForm.symptomsType} onValueChange={(v) => setConsultForm((p) => ({ ...p, symptomsType: v }))}>
                          <SelectTrigger data-testid="select-symptoms-type"><SelectValue placeholder="Select type" /></SelectTrigger>
                          <SelectContent>
                            {symptomsTypeOptions.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">Symptoms Title</Label>
                        <Input data-testid="input-symptoms-title" placeholder="e.g. Persistent headache" value={consultForm.symptomsTitle} onChange={(e) => setConsultForm((p) => ({ ...p, symptomsTitle: e.target.value }))} />
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Symptoms Description</Label>
                      <Textarea data-testid="input-symptoms-description" placeholder="Describe the symptoms in detail..." className="min-h-[80px] resize-none" value={consultForm.symptomsDescription} onChange={(e) => setConsultForm((p) => ({ ...p, symptomsDescription: e.target.value }))} />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Note</Label>
                      <Textarea data-testid="input-consultation-notes" placeholder="Clinical observations, examination findings..." className="min-h-[80px] resize-none" value={consultForm.consultationNotes} onChange={(e) => setConsultForm((p) => ({ ...p, consultationNotes: e.target.value }))} />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs flex items-center gap-1"><AlertTriangle className="h-3 w-3 text-orange-500" /> Any Known Allergies</Label>
                      <Input data-testid="input-known-allergies" placeholder="e.g. Penicillin, Sulfa drugs..." value={consultForm.knownAllergies} onChange={(e) => setConsultForm((p) => ({ ...p, knownAllergies: e.target.value }))} />
                    </div>
                    <Button onClick={handleSave} disabled={updateQueueEntry.isPending} className="w-full" data-testid="button-save-consultation">
                      <Save className="mr-2 h-4 w-4" /> {updateQueueEntry.isPending ? "Saving..." : "Save Consultation Details"}
                    </Button>
                  </CardContent>
                </Card>
              </div>

              <div className="space-y-4">
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm">Patient Info</CardTitle></CardHeader>
                  <CardContent className="space-y-2 text-sm">
                    <div className="flex justify-between"><span className="text-muted-foreground">Token</span><span className="font-medium">#{entry.tokenNumber}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Check-in</span><span className="font-medium">{format(new Date(entry.checkInTime), "h:mm a")}</span></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Priority</span><Badge variant="outline" className="capitalize h-5 text-xs">{entry.priority}</Badge></div>
                    <div className="flex justify-between"><span className="text-muted-foreground">Doctor</span><span className="font-medium">Dr. {entry.doctorName}</span></div>
                  </CardContent>
                </Card>

                {vitals && vitals.length > 0 && (
                  <Card>
                    <CardHeader className="pb-2"><CardTitle className="text-sm">Latest Vitals</CardTitle></CardHeader>
                    <CardContent className="space-y-2">
                      {vitals.slice(0, 1).map((v) => (
                        <div key={v.id} className="space-y-1.5 text-sm">
                          {(v.bloodPressureSystolic || v.bloodPressureDiastolic) && <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1"><Heart className="h-3 w-3" /> BP</span><span className="font-medium">{v.bloodPressureSystolic}/{v.bloodPressureDiastolic} mmHg</span></div>}
                          {v.heartRate && <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1"><Activity className="h-3 w-3" /> HR</span><span className="font-medium">{v.heartRate} bpm</span></div>}
                          {v.temperature && <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1"><Thermometer className="h-3 w-3" /> Temp</span><span className="font-medium">{v.temperature} F</span></div>}
                          {v.oxygenSaturation && <div className="flex justify-between"><span className="text-muted-foreground flex items-center gap-1"><Droplets className="h-3 w-3" /> SpO2</span><span className="font-medium">{v.oxygenSaturation}%</span></div>}
                          {v.weight && <div className="flex justify-between"><span className="text-muted-foreground">Weight</span><span className="font-medium">{v.weight} kg</span></div>}
                          <p className="text-xs text-muted-foreground">{format(new Date(v.recordedAt), "MMM d, h:mm a")}</p>
                        </div>
                      ))}
                    </CardContent>
                  </Card>
                )}

                {entry.knownAllergies && (
                  <Card className="border-orange-200 bg-orange-50/50">
                    <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-1"><AlertTriangle className="h-4 w-4 text-orange-500" /> Allergies</CardTitle></CardHeader>
                    <CardContent><p className="text-sm">{entry.knownAllergies}</p></CardContent>
                  </Card>
                )}
              </div>
            </div>
          </TabsContent>

          <TabsContent value="visits" className="mt-0 p-6">
            <h3 className="text-lg font-semibold mb-4">Visit History</h3>
            {!visits || visits.length === 0 ? (
              <EmptyState icon={<Calendar className="h-8 w-8" />} text="No previous visits found" />
            ) : (
              <div className="space-y-3">
                {visits.map((visit) => (
                  <Card key={visit.id}>
                    <CardContent className="py-4">
                      <div className="flex justify-between items-start mb-2">
                        <div>
                          <p className="font-medium text-sm">{format(new Date(visit.visitDate), "MMM d, yyyy")}</p>
                          <p className="text-xs text-muted-foreground">{visit.doctorName}</p>
                        </div>
                        <Badge variant="outline" className="capitalize text-xs">{visit.status}</Badge>
                      </div>
                      {visit.chiefComplaint && <p className="text-sm text-muted-foreground mb-1"><span className="font-medium">Complaint:</span> {visit.chiefComplaint}</p>}
                      {visit.diagnosis && <p className="text-sm text-muted-foreground"><span className="font-medium">Diagnosis:</span> {visit.diagnosis}</p>}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="vitals" className="mt-0 p-6">
            <h3 className="text-lg font-semibold mb-4">Vitals Record</h3>
            {!vitals || vitals.length === 0 ? (
              <EmptyState icon={<Heart className="h-8 w-8" />} text="No vitals recorded yet" />
            ) : (
              <div className="space-y-3">
                {vitals.map((v) => (
                  <Card key={v.id}>
                    <CardContent className="py-4">
                      <p className="text-xs text-muted-foreground mb-2">{format(new Date(v.recordedAt), "MMM d, yyyy h:mm a")}</p>
                      <div className="grid grid-cols-4 gap-4 text-sm">
                        {(v.bloodPressureSystolic || v.bloodPressureDiastolic) && <div><span className="text-muted-foreground block text-xs">Blood Pressure</span><span className="font-medium">{v.bloodPressureSystolic}/{v.bloodPressureDiastolic} mmHg</span></div>}
                        {v.heartRate && <div><span className="text-muted-foreground block text-xs">Heart Rate</span><span className="font-medium">{v.heartRate} bpm</span></div>}
                        {v.temperature && <div><span className="text-muted-foreground block text-xs">Temperature</span><span className="font-medium">{v.temperature} F</span></div>}
                        {v.respiratoryRate && <div><span className="text-muted-foreground block text-xs">Resp. Rate</span><span className="font-medium">{v.respiratoryRate} /min</span></div>}
                        {v.oxygenSaturation && <div><span className="text-muted-foreground block text-xs">SpO2</span><span className="font-medium">{v.oxygenSaturation}%</span></div>}
                        {v.weight && <div><span className="text-muted-foreground block text-xs">Weight</span><span className="font-medium">{v.weight} kg</span></div>}
                        {v.height && <div><span className="text-muted-foreground block text-xs">Height</span><span className="font-medium">{v.height} cm</span></div>}
                      </div>
                      {v.recordedBy && <p className="text-xs text-muted-foreground mt-2">Recorded by: {v.recordedBy}</p>}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="lab-investigation" className="mt-0 p-6">
            <LabInvestigationTab labReports={labReports || []} />
          </TabsContent>

          <TabsContent value="medication" className="mt-0 p-6">
            <h3 className="text-lg font-semibold mb-4">Medication / Prescriptions</h3>
            {!prescriptions || prescriptions.length === 0 ? (
              <EmptyState icon={<Pill className="h-8 w-8" />} text="No prescriptions on record" />
            ) : (
              <div className="space-y-3">
                {prescriptions.map((rx) => (
                  <Card key={rx.id}>
                    <CardContent className="py-4">
                      <div className="flex justify-between items-start mb-2">
                        <p className="font-medium text-sm">{format(new Date(rx.createdAt), "MMM d, yyyy")}</p>
                        <p className="text-xs text-muted-foreground">{rx.doctorName}</p>
                      </div>
                      {rx.diagnosis && <p className="text-sm mb-2"><span className="text-muted-foreground">Diagnosis:</span> {rx.diagnosis}</p>}
                      {Array.isArray(rx.medications) && (
                        <div className="space-y-1.5">
                          {(rx.medications as Array<{ name: string; dosage: string; frequency: string; duration: string }>).map((med, i) => (
                            <div key={i} className="bg-muted/30 rounded p-2 text-sm">
                              <span className="font-medium">{med.name}</span> - {med.dosage}, {med.frequency} for {med.duration}
                            </div>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="procedures" className="mt-0 p-6">
            <h3 className="text-lg font-semibold mb-4">Procedures / Operations</h3>
            <EmptyState icon={<Scissors className="h-8 w-8" />} text="No procedures or operations recorded. This section will be populated as procedures are performed." />
          </TabsContent>

          <TabsContent value="charges" className="mt-0 p-6">
            <h3 className="text-lg font-semibold mb-4">Charges</h3>
            <div className="space-y-3">
              <Card>
                <CardContent className="py-4">
                  <div className="flex justify-between items-center">
                    <div>
                      <p className="font-medium text-sm">Consultation Fee</p>
                      <p className="text-xs text-muted-foreground">Dr. {entry.doctorName} - {format(new Date(entry.checkInTime), "MMM d, yyyy")}</p>
                    </div>
                    <span className="font-semibold">--</span>
                  </div>
                </CardContent>
              </Card>
              <EmptyState icon={<DollarSign className="h-8 w-8" />} text="Detailed charge breakdown will appear here as items are added during consultation." />
            </div>
          </TabsContent>

          <TabsContent value="payments" className="mt-0 p-6">
            <h3 className="text-lg font-semibold mb-4">Payments</h3>
            <EmptyState icon={<CreditCard className="h-8 w-8" />} text="No payment records yet. Payment entries will appear here once charges are settled." />
          </TabsContent>

          <TabsContent value="virtual" className="mt-0 p-6">
            <h3 className="text-lg font-semibold mb-4">Virtual Consultations</h3>
            {virtualConsultations.length === 0 ? (
              <EmptyState icon={<Video className="h-8 w-8" />} text="No virtual consultations scheduled for this patient" />
            ) : (
              <div className="space-y-3">
                {virtualConsultations.map((vc) => (
                  <Card key={vc.id}>
                    <CardContent className="py-4">
                      <div className="flex justify-between items-start">
                        <div>
                          <p className="font-medium text-sm">{format(new Date(vc.appointmentDate), "MMM d, yyyy h:mm a")}</p>
                          <p className="text-xs text-muted-foreground">{vc.doctorName}</p>
                          {vc.notes && <p className="text-sm text-muted-foreground mt-1">{vc.notes}</p>}
                        </div>
                        <Badge variant="outline" className="capitalize text-xs">{vc.status}</Badge>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="treatment" className="mt-0 p-6">
            <h3 className="text-lg font-semibold mb-4">Treatment History</h3>
            {(!visits || visits.length === 0) && (!prescriptions || prescriptions.length === 0) ? (
              <EmptyState icon={<ClipboardList className="h-8 w-8" />} text="No treatment history available" />
            ) : (
              <div className="space-y-3">
                {visits?.map((visit) => (
                  <Card key={`visit-${visit.id}`}>
                    <CardContent className="py-4">
                      <div className="flex items-start gap-3">
                        <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center mt-0.5">
                          <Stethoscope className="h-4 w-4 text-primary" />
                        </div>
                        <div className="flex-1">
                          <div className="flex justify-between items-start">
                            <p className="font-medium text-sm">{format(new Date(visit.visitDate), "MMM d, yyyy")}</p>
                            <Badge variant="outline" className="capitalize text-xs">{visit.status}</Badge>
                          </div>
                          <p className="text-xs text-muted-foreground">{visit.doctorName}</p>
                          {visit.diagnosis && <p className="text-sm mt-1">Diagnosis: {visit.diagnosis}</p>}
                          {visit.notes && <p className="text-sm text-muted-foreground mt-1">{visit.notes}</p>}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
                {prescriptions?.map((rx) => (
                  <Card key={`rx-${rx.id}`}>
                    <CardContent className="py-4">
                      <div className="flex items-start gap-3">
                        <div className="h-8 w-8 rounded-full bg-green-100 flex items-center justify-center mt-0.5">
                          <Pill className="h-4 w-4 text-green-600" />
                        </div>
                        <div className="flex-1">
                          <p className="font-medium text-sm">Prescription - {format(new Date(rx.createdAt), "MMM d, yyyy")}</p>
                          <p className="text-xs text-muted-foreground">{rx.doctorName}</p>
                          {rx.diagnosis && <p className="text-sm mt-1">{rx.diagnosis}</p>}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="timeline" className="mt-0 p-6">
            <h3 className="text-lg font-semibold mb-4">Timeline</h3>
            {!timeline || timeline.length === 0 ? (
              <EmptyState icon={<Clock className="h-8 w-8" />} text="No timeline events found" />
            ) : (
              <div className="relative pl-6">
                <div className="absolute left-2.5 top-0 bottom-0 w-px bg-border" />
                <div className="space-y-4">
                  {timeline.map((event, i) => (
                    <div key={i} className="relative">
                      <div className="absolute -left-[14px] top-1.5 h-2.5 w-2.5 rounded-full bg-primary border-2 border-background" />
                      <Card>
                        <CardContent className="py-3">
                          <p className="text-xs text-muted-foreground mb-1">{format(new Date(event.date), "MMM d, yyyy h:mm a")}</p>
                          <p className="text-sm font-medium capitalize">{event.type.replace(/_/g, " ")}</p>
                          <p className="text-sm text-muted-foreground">{event.description}</p>
                        </CardContent>
                      </Card>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </TabsContent>
        </ScrollArea>
      </Tabs>
    </div>
  );
}

const PATHOLOGY_CATEGORIES = [
  "hematology", "biochemistry", "microbiology", "serology", "immunology",
  "histopathology", "cytology", "urinalysis", "clinical_pathology", "pathology",
];

const RADIOLOGY_CATEGORIES = [
  "radiology", "x-ray", "ultrasound", "ct_scan", "mri", "pet_scan",
  "fluoroscopy", "mammography", "angiography", "nuclear_medicine",
];

function classifyReport(category: string): "pathology" | "radiology" | "other" {
  const lower = category.toLowerCase().replace(/[\s-]/g, "_");
  if (PATHOLOGY_CATEGORIES.some((c) => lower.includes(c))) return "pathology";
  if (RADIOLOGY_CATEGORIES.some((c) => lower.includes(c))) return "radiology";
  return "other";
}

function getStatusColor(status: string) {
  if (status === "completed") return "bg-green-100 text-green-700 border-green-200";
  if (status === "processing") return "bg-blue-100 text-blue-700 border-blue-200";
  return "bg-amber-100 text-amber-700 border-amber-200";
}

function LabInvestigationTab({ labReports }: { labReports: Array<{ id: number; testName: string; testCategory: string; status: string; results?: string | null; normalRange?: string | null; remarks?: string | null; orderedAt: string; completedAt?: string | null; doctorName?: string | null }> }) {
  const [activeSection, setActiveSection] = useState<"pathology" | "radiology">("pathology");

  const pathologyReports = labReports.filter((r) => {
    const cls = classifyReport(r.testCategory);
    return cls === "pathology" || cls === "other";
  });
  const radiologyReports = labReports.filter((r) => classifyReport(r.testCategory) === "radiology");

  const activeReports = activeSection === "pathology" ? pathologyReports : radiologyReports;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Lab Investigation</h3>
      </div>

      <div className="flex gap-2">
        <Button
          variant={activeSection === "pathology" ? "default" : "outline"}
          size="sm"
          onClick={() => setActiveSection("pathology")}
          data-testid="tab-pathology"
        >
          <FlaskConical className="h-3.5 w-3.5 mr-1.5" />
          Pathology ({pathologyReports.length})
        </Button>
        <Button
          variant={activeSection === "radiology" ? "default" : "outline"}
          size="sm"
          onClick={() => setActiveSection("radiology")}
          data-testid="tab-radiology"
        >
          <ScanLine className="h-3.5 w-3.5 mr-1.5" />
          Radiology ({radiologyReports.length})
        </Button>
      </div>

      {activeReports.length === 0 ? (
        <EmptyState
          icon={activeSection === "pathology" ? <FlaskConical className="h-8 w-8" /> : <ScanLine className="h-8 w-8" />}
          text={`No ${activeSection} reports on record`}
        />
      ) : (
        <div className="space-y-3">
          {activeReports.map((report) => (
            <Card key={report.id}>
              <CardContent className="py-4">
                <div className="flex justify-between items-start mb-2">
                  <div className="flex items-center gap-2">
                    {classifyReport(report.testCategory) === "radiology" ? (
                      <ScanLine className="h-4 w-4 text-purple-500" />
                    ) : (
                      <FlaskConical className="h-4 w-4 text-teal-500" />
                    )}
                    <div>
                      <p className="font-medium text-sm">{report.testName}</p>
                      <p className="text-xs text-muted-foreground">{report.testCategory}</p>
                    </div>
                  </div>
                  <Badge variant="outline" className={`text-xs ${getStatusColor(report.status)}`}>
                    {report.status}
                  </Badge>
                </div>
                <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 mt-3 text-sm">
                  <div>
                    <span className="text-muted-foreground text-xs block">Ordered</span>
                    <span className="font-medium">{format(new Date(report.orderedAt), "MMM d, yyyy h:mm a")}</span>
                  </div>
                  {report.completedAt && (
                    <div>
                      <span className="text-muted-foreground text-xs block">Completed</span>
                      <span className="font-medium">{format(new Date(report.completedAt), "MMM d, yyyy h:mm a")}</span>
                    </div>
                  )}
                  {report.doctorName && (
                    <div>
                      <span className="text-muted-foreground text-xs block">Ordered By</span>
                      <span className="font-medium">{report.doctorName}</span>
                    </div>
                  )}
                  {report.normalRange && (
                    <div>
                      <span className="text-muted-foreground text-xs block">Normal Range</span>
                      <span className="font-medium">{report.normalRange}</span>
                    </div>
                  )}
                </div>
                {report.results && (
                  <div className="mt-3 bg-muted/30 rounded-md p-3">
                    <span className="text-xs text-muted-foreground block mb-1">Results</span>
                    <p className="text-sm whitespace-pre-wrap">{report.results}</p>
                  </div>
                )}
                {report.remarks && (
                  <div className="mt-2">
                    <span className="text-xs text-muted-foreground block mb-0.5">Remarks</span>
                    <p className="text-sm text-muted-foreground">{report.remarks}</p>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function EmptyState({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
      <div className="opacity-40 mb-3">{icon}</div>
      <p className="text-sm">{text}</p>
    </div>
  );
}
