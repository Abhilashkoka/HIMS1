import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import {
  useListOpdQueue,
  useGetQueueStats,
  useListAppointments,
  useUpdateQueueEntry,
  useUpdateAppointment,
  useRecordVitals,
  useSaveQueueNurseAssessment,
  useSuggestQueueTriage,
  useGetQueueTriageAiOpinion,
  useGetQueueNurseAssessment,
  getListOpdQueueQueryKey,
  getGetQueueStatsQueryKey,
  getListAppointmentsQueryKey,
  getGetPatientVitalsQueryKey,
  getGetQueueNurseAssessmentQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  UserPlus,
  Activity,
  Clock,
  Users,
  PlayCircle,
  Calendar,
  Stethoscope,
  Check,
  CheckCircle2,
  XCircle,
  Video,
  Save,
  FileText,
  AlertTriangle,
  Heart,
  Thermometer,
  Droplets,
  Ruler,
  Weight,
  Phone,
  User,
  Cake,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import OPDConsultation from "./OPDConsultation";

const priorityOptions = [
  { value: "very_urgent", label: "Very Urgent", color: "bg-red-100 text-red-700 border-red-200" },
  { value: "urgent", label: "Urgent", color: "bg-orange-100 text-orange-700 border-orange-200" },
  { value: "normal", label: "Normal", color: "bg-blue-100 text-blue-700 border-blue-200" },
  { value: "low", label: "Low", color: "bg-gray-100 text-gray-600 border-gray-200" },
];

function calcAge(dob: Date | string | null | undefined): number | null {
  if (!dob) return null;
  const d = typeof dob === "string" ? new Date(dob) : dob;
  if (isNaN(d.getTime())) return null;
  const diff = Date.now() - d.getTime();
  return Math.floor(diff / (365.25 * 24 * 60 * 60 * 1000));
}

function genderShort(g?: string | null): string {
  if (!g) return "";
  const v = g.toLowerCase();
  if (v.startsWith("m")) return "M";
  if (v.startsWith("f")) return "F";
  return g.charAt(0).toUpperCase();
}

function safeFormat(value: Date | string | null | undefined, fmt: string): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (isNaN(d.getTime())) return "—";
  try { return format(d, fmt); } catch { return "—"; }
}

function patientMeta(p: { patientGender?: string | null; patientDateOfBirth?: Date | string | null }): string {
  const parts: string[] = [];
  const g = genderShort(p.patientGender);
  if (g) parts.push(g);
  const a = calcAge(p.patientDateOfBirth);
  if (a !== null) parts.push(`${a}y`);
  return parts.join(" / ");
}

function getAuthHeaders() {
  const token = localStorage.getItem("hims_access_token") || "";
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

function getPaymentStatusBadge(status: string | null) {
  if (!status || status === "not_applicable") return null;
  const map: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
    paid: { label: "Paid", variant: "default" },
    waived: { label: "Waived", variant: "secondary" },
    payment_pending: { label: "Payment Pending", variant: "destructive" },
    emergency_pending: { label: "Emergency", variant: "destructive" },
    refunded: { label: "Refunded", variant: "outline" },
  };
  const m = map[status] || { label: status, variant: "outline" as const };
  return <Badge variant={m.variant} className="text-[10px] px-1.5 py-0">{m.label}</Badge>;
}

export default function OpdQueue() {
  const { data: queueEntries, isLoading: queueLoading } = useListOpdQueue();
  const { data: stats, isLoading: statsLoading } = useGetQueueStats();
  const { data: appointments, isLoading: appointmentsLoading } = useListAppointments();
  const updateQueueEntry = useUpdateQueueEntry();
  const updateAppointment = useUpdateAppointment();
  const recordVitals = useRecordVitals();
  const saveNurseAssessment = useSaveQueueNurseAssessment();
  const suggestTriage = useSuggestQueueTriage();
  const aiTriageOpinion = useGetQueueTriageAiOpinion();
  const [triageSuggestion, setTriageSuggestion] = useState<{ suggested: string; rationale: string; signals: string[] } | null>(null);
  const [aiOpinion, setAiOpinion] = useState<{ suggested: string; agrees_with_rules: boolean; rationale: string; red_flags: string[]; recommended_actions: string[] } | null>(null);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const [selectedEntry, setSelectedEntry] = useState<number | null>(null);

  const { data: apptPaymentStatuses = {} } = useQuery({
    queryKey: ["opd-appt-payment-status"],
    queryFn: async () => {
      try {
        const res = await authFetch("/api/appointments", { headers: getAuthHeaders() });
        if (!res.ok) return {};
        const rows = await res.json();
        const map: Record<number, string> = {};
        for (const r of rows) {
          if (r.paymentStatus && r.paymentStatus !== "not_applicable") {
            map[r.id] = r.paymentStatus;
          }
        }
        const pendingRes = await authFetch("/api/billing/appointment/pending", { headers: getAuthHeaders() });
        if (pendingRes.ok) {
          const pending = await pendingRes.json();
          for (const p of pending) {
            map[p.appointment_id] = p.appt_payment_status || "payment_pending";
          }
        }
        return map;
      } catch { return {}; }
    },
    refetchInterval: 15000,
  });

  const [consultForm, setConsultForm] = useState({
    symptomsType: "" as string,
    symptomsTitle: "",
    symptomsDescription: "",
    consultationNotes: "",
    knownAllergies: "",
  });

  const emptyVitals = {
    bpSystolic: "",
    bpDiastolic: "",
    heartRate: "",
    temperature: "",
    respiratoryRate: "",
    oxygenSaturation: "",
    weight: "",
    height: "",
    bloodSugar: "",
    painScore: "",
    triageCategory: "routine",
    nurseNotes: "",
  };
  const [vitalsForm, setVitalsForm] = useState(emptyVitals);
  // Snapshot of the last persisted vitals (server-loaded OR just-saved).
  // null means nothing has been saved yet for this patient — used to drive
  // the Save Assessment button label: null → "Save Assessment",
  // equal to current form → "Saved" (disabled),
  // differs from current form → "Update Assessment".
  const [savedVitalsSnapshot, setSavedVitalsSnapshot] = useState<string | null>(null);
  const currentVitalsSnapshot = JSON.stringify(vitalsForm);
  const vitalsDirty = savedVitalsSnapshot !== null && savedVitalsSnapshot !== currentVitalsSnapshot;
  const vitalsJustSaved = savedVitalsSnapshot !== null && savedVitalsSnapshot === currentVitalsSnapshot;

  const computedBmi = (() => {
    const h = parseFloat(vitalsForm.height);
    const w = parseFloat(vitalsForm.weight);
    if (!h || !w || h <= 0) return null;
    return parseFloat((w / ((h / 100) ** 2)).toFixed(1));
  })();
  const bmiCategory = (() => {
    if (computedBmi === null) return null;
    if (computedBmi < 18.5) return { label: "Underweight", color: "text-blue-600" };
    if (computedBmi < 25) return { label: "Normal", color: "text-green-600" };
    if (computedBmi < 30) return { label: "Overweight", color: "text-yellow-600" };
    return { label: "Obese", color: "text-red-600" };
  })();

  const { data: existingAssessment } = useGetQueueNurseAssessment(
    selectedEntry as number,
    { query: { enabled: !!selectedEntry } as any },
  );

  const selected = queueEntries?.find((e) => e.id === selectedEntry);

  useEffect(() => {
    if (selected) {
      setConsultForm({
        symptomsType: selected.symptomsType || "",
        symptomsTitle: selected.symptomsTitle || "",
        symptomsDescription: selected.symptomsDescription || "",
        consultationNotes: selected.consultationNotes || "",
        knownAllergies: selected.knownAllergies || "",
      });
      const a: any = existingAssessment;
      if (a && a.id) {
        const loaded = {
          bpSystolic: a.bp_systolic != null ? String(a.bp_systolic) : "",
          bpDiastolic: a.bp_diastolic != null ? String(a.bp_diastolic) : "",
          heartRate: a.pulse != null ? String(a.pulse) : "",
          temperature: a.temperature != null ? String(a.temperature) : "",
          respiratoryRate: a.respiratory_rate != null ? String(a.respiratory_rate) : "",
          oxygenSaturation: a.spo2 != null ? String(a.spo2) : "",
          weight: a.weight_kg != null ? String(a.weight_kg) : "",
          height: a.height_cm != null ? String(a.height_cm) : "",
          bloodSugar: a.blood_sugar_mg != null ? String(a.blood_sugar_mg) : "",
          painScore: a.pain_score != null ? String(a.pain_score) : "",
          triageCategory: a.triage_category || "routine",
          nurseNotes: a.nurse_notes || "",
        };
        setVitalsForm(loaded);
        // Server-loaded assessment is a persisted snapshot — start the
        // button in the "Saved" state so editing flips it to
        // "Update Assessment".
        setSavedVitalsSnapshot(JSON.stringify(loaded));
      } else {
        setVitalsForm(emptyVitals);
        setSavedVitalsSnapshot(null);
      }
    }
  }, [selectedEntry, selected?.id, (existingAssessment as any)?.id]);

  const handleSaveConsultation = useCallback(() => {
    if (!selectedEntry) return;
    updateQueueEntry.mutate(
      {
        id: selectedEntry,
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
  }, [selectedEntry, consultForm, updateQueueEntry, queryClient, toast]);

  const symptomsTypeOptions = [
    { value: "acute", label: "Acute" },
    { value: "chronic", label: "Chronic" },
    { value: "recurring", label: "Recurring" },
    { value: "progressive", label: "Progressive" },
    { value: "intermittent", label: "Intermittent" },
    { value: "sudden_onset", label: "Sudden Onset" },
    { value: "gradual_onset", label: "Gradual Onset" },
  ];

  const getPriorityStyle = (priority: string) => {
    return priorityOptions.find((p) => p.value === priority)?.color || "bg-gray-100 text-gray-600";
  };

  const handleAppointmentPriorityChange = (appointmentId: number, newPriority: string) => {
    updateAppointment.mutate(
      { id: appointmentId, data: { priority: newPriority as "very_urgent" | "urgent" | "normal" | "low" } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListAppointmentsQueryKey() });
          toast({ title: "Priority updated" });
        },
      }
    );
  };

  const getPriorityBadge = (priority: string) => {
    switch (priority) {
      case "emergency":
        return <Badge className="bg-destructive hover:bg-destructive/90 text-white">Emergency</Badge>;
      case "urgent":
        return <Badge className="bg-orange-400 text-white hover:bg-orange-500">Urgent</Badge>;
      default:
        return <Badge variant="secondary">Normal</Badge>;
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "in_consultation":
        return <Badge className="bg-primary hover:bg-primary/90 text-white">In Consultation</Badge>;
      case "completed":
        return <Badge className="bg-green-500 hover:bg-green-600 text-white">Completed</Badge>;
      case "cancelled":
        return <Badge variant="destructive">Cancelled</Badge>;
      default:
        return <Badge variant="outline">Waiting</Badge>;
    }
  };

  const getAppointmentStatusBadge = (status: string) => {
    switch (status) {
      case "scheduled":
        return <Badge className="bg-blue-100 text-blue-700">Scheduled</Badge>;
      case "completed":
        return <Badge className="bg-green-100 text-green-700">Completed</Badge>;
      case "cancelled":
        return <Badge className="bg-red-100 text-red-700">Cancelled</Badge>;
      case "no_show":
        return <Badge className="bg-yellow-100 text-yellow-700">No Show</Badge>;
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  const getTypeIcon = (type: string) => {
    if (type === "virtual_consultation") return <Video className="h-3.5 w-3.5 text-purple-500" />;
    if (type === "procedure") return <Activity className="h-3.5 w-3.5 text-orange-500" />;
    return <Stethoscope className="h-3.5 w-3.5 text-primary" />;
  };

  const handleStatusChange = (entryId: number, newStatus: "in_consultation" | "completed" | "cancelled") => {
    updateQueueEntry.mutate(
      { id: entryId, data: { status: newStatus } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListOpdQueueQueryKey() });
          queryClient.invalidateQueries({ queryKey: getGetQueueStatsQueryKey() });
          const label = newStatus === "in_consultation" ? "Consultation started" : newStatus === "completed" ? "Consultation completed" : "Entry cancelled";
          toast({ title: label });
          if (newStatus === "completed" || newStatus === "cancelled") setSelectedEntry(null);
        },
      }
    );
  };

  const waitingEntries = queueEntries?.filter((q) => q.status === "waiting") || [];
  const activeEntries = queueEntries?.filter((q) => q.status !== "waiting") || [];

  return (
    <div className="flex h-[calc(100vh-4rem)] overflow-hidden">
      <div className="w-[420px] border-r bg-muted/20 flex flex-col">
        <div className="p-4 border-b bg-card">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-xl font-bold tracking-tight">OPD Queue</h2>
          </div>

          <div className="grid grid-cols-3 gap-2 text-sm">
            <div className="bg-background p-2 rounded-md border flex flex-col items-center justify-center text-center">
              <span className="text-muted-foreground text-xs mb-1">Waiting</span>
              <span className="text-xl font-bold text-foreground">{stats?.totalWaiting || 0}</span>
            </div>
            <div className="bg-background p-2 rounded-md border flex flex-col items-center justify-center text-center">
              <span className="text-muted-foreground text-xs mb-1">In Consult</span>
              <span className="text-xl font-bold text-primary">{stats?.totalInConsultation || 0}</span>
            </div>
            <div className="bg-background p-2 rounded-md border flex flex-col items-center justify-center text-center">
              <span className="text-muted-foreground text-xs mb-1">Avg. Wait</span>
              <span className="text-xl font-bold text-muted-foreground">{stats?.averageWaitTime || 0}m</span>
            </div>
          </div>
        </div>

        <Tabs defaultValue="queue" className="flex-1 flex flex-col">
          <div className="px-4 pt-4">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="queue">Queue ({waitingEntries.length})</TabsTrigger>
              <TabsTrigger value="active">Active ({activeEntries.filter((e) => e.status === "in_consultation").length})</TabsTrigger>
              <TabsTrigger value="appointments">Appts ({appointments?.length || 0})</TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="queue" className="flex-1 mt-0">
            <ScrollArea className="h-[calc(100vh-16rem)]">
              <div className="p-4 space-y-2">
                {queueLoading ? (
                  Array.from({ length: 4 }).map((_, i) => (
                    <Card key={i}><CardContent className="p-3"><Skeleton className="h-12 w-full" /></CardContent></Card>
                  ))
                ) : waitingEntries.length === 0 ? (
                  <div className="text-center p-8 text-muted-foreground">
                    <Users className="mx-auto h-8 w-8 mb-2 opacity-50" />
                    <p>Queue is empty</p>
                  </div>
                ) : (
                  waitingEntries.map((entry) => (
                    <Card
                      key={entry.id}
                      className={`cursor-pointer hover:bg-muted/50 transition-colors ${selectedEntry === entry.id ? "ring-2 ring-primary" : ""}`}
                      onClick={() => setSelectedEntry(entry.id)}
                      data-testid={`queue-entry-${entry.id}`}
                    >
                      <CardContent className="p-3">
                        <div className="flex justify-between items-start mb-1.5">
                          <div className="flex items-center gap-2">
                            <span className="text-lg font-bold text-primary">#{entry.tokenNumber}</span>
                            <span className="font-medium text-sm">{entry.patientName}</span>
                          </div>
                          {getPriorityBadge(entry.priority)}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground mb-1.5">
                          {entry.patientMrn && (
                            <span className="font-mono bg-muted px-1.5 py-0.5 rounded">{entry.patientMrn}</span>
                          )}
                          {patientMeta(entry) && (
                            <span className="flex items-center gap-1"><User className="h-3 w-3" />{patientMeta(entry)}</span>
                          )}
                          {entry.patientBloodGroup && (
                            <span className="flex items-center gap-1 text-red-600"><Droplets className="h-3 w-3" />{entry.patientBloodGroup}</span>
                          )}
                          {entry.patientPhone && (
                            <span className="flex items-center gap-1"><Phone className="h-3 w-3" />{entry.patientPhone}</span>
                          )}
                        </div>
                        {entry.chiefComplaint && (
                          <p className="text-xs text-muted-foreground mb-1.5 line-clamp-1">{entry.chiefComplaint}</p>
                        )}
                        <div className="flex justify-between items-center text-xs text-muted-foreground">
                          <div className="flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {safeFormat(entry.checkInTime, "h:mm a")}
                          </div>
                          <span className="font-medium">Dr. {entry.doctorName}</span>
                        </div>
                      </CardContent>
                    </Card>
                  ))
                )}
              </div>
            </ScrollArea>
          </TabsContent>

          <TabsContent value="active" className="flex-1 mt-0">
            <ScrollArea className="h-[calc(100vh-16rem)]">
              <div className="p-4 space-y-2">
                {activeEntries.length === 0 ? (
                  <div className="text-center p-8 text-muted-foreground">
                    <Stethoscope className="mx-auto h-8 w-8 mb-2 opacity-50" />
                    <p>No active or completed entries</p>
                  </div>
                ) : (
                  activeEntries.map((entry) => (
                    <Card
                      key={entry.id}
                      className={`cursor-pointer transition-colors ${entry.status === "in_consultation" ? "border-primary shadow-sm" : ""} ${selectedEntry === entry.id ? "ring-2 ring-primary" : ""}`}
                      onClick={() => setSelectedEntry(entry.id)}
                    >
                      <CardContent className="p-3">
                        <div className="flex justify-between items-start mb-1.5">
                          <div className="flex items-center gap-2">
                            <span className="text-lg font-bold mr-1">#{entry.tokenNumber}</span>
                            <span className="font-medium text-sm">{entry.patientName}</span>
                          </div>
                          {getStatusBadge(entry.status)}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground mb-1.5">
                          {entry.patientMrn && (
                            <span className="font-mono bg-muted px-1.5 py-0.5 rounded">{entry.patientMrn}</span>
                          )}
                          {patientMeta(entry) && (
                            <span className="flex items-center gap-1"><User className="h-3 w-3" />{patientMeta(entry)}</span>
                          )}
                          {entry.patientBloodGroup && (
                            <span className="flex items-center gap-1 text-red-600"><Droplets className="h-3 w-3" />{entry.patientBloodGroup}</span>
                          )}
                        </div>
                        <div className="flex justify-between items-center text-xs text-muted-foreground">
                          <div className="flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {safeFormat(entry.checkInTime, "h:mm a")}
                          </div>
                          <span className="font-medium">Dr. {entry.doctorName}</span>
                        </div>
                      </CardContent>
                    </Card>
                  ))
                )}
              </div>
            </ScrollArea>
          </TabsContent>

          <TabsContent value="appointments" className="flex-1 mt-0">
            <ScrollArea className="h-[calc(100vh-16rem)]">
              <div className="p-4 space-y-2">
                {appointmentsLoading ? (
                  Array.from({ length: 3 }).map((_, i) => (
                    <Card key={i}><CardContent className="p-3"><Skeleton className="h-12 w-full" /></CardContent></Card>
                  ))
                ) : !appointments || appointments.length === 0 ? (
                  <div className="text-center p-8 text-muted-foreground">
                    <Calendar className="mx-auto h-8 w-8 mb-2 opacity-50" />
                    <p>No appointments</p>
                  </div>
                ) : (
                  appointments.map((appt) => (
                    <Card key={appt.id} data-testid={`appointment-entry-${appt.id}`}>
                      <CardContent className="p-3">
                        <div className="flex justify-between items-start mb-1.5">
                          <div className="flex items-center gap-2">
                            {getTypeIcon(appt.type)}
                            <span className="font-medium text-sm">{appt.patientName}</span>
                          </div>
                          <div className="flex items-center gap-1">
                            {getPaymentStatusBadge((apptPaymentStatuses as Record<number,string>)[appt.id] || null)}
                            {getAppointmentStatusBadge(appt.status)}
                          </div>
                        </div>
                        <div className="flex justify-between items-center text-xs text-muted-foreground mt-1">
                          <div className="flex items-center gap-1">
                            <Calendar className="h-3 w-3" />
                            {safeFormat(appt.appointmentDate, "MMM d, yyyy")}
                          </div>
                          <div className="flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {safeFormat(appt.appointmentDate, "h:mm a")}
                          </div>
                        </div>
                        <div className="flex justify-between items-center mt-1.5">
                          <span className="text-xs text-muted-foreground">{appt.doctorName}</span>
                          <Select
                            value={appt.priority}
                            onValueChange={(v) => handleAppointmentPriorityChange(appt.id, v)}
                          >
                            <SelectTrigger
                              className={`h-6 w-[100px] text-[10px] font-medium border ${getPriorityStyle(appt.priority)}`}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {priorityOptions.map((p) => (
                                <SelectItem key={p.value} value={p.value}>
                                  <span className="text-xs">{p.label}</span>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        {appt.notes && (
                          <p className="text-xs text-muted-foreground mt-1 line-clamp-1 italic">{appt.notes}</p>
                        )}
                      </CardContent>
                    </Card>
                  ))
                )}
              </div>
            </ScrollArea>
          </TabsContent>
        </Tabs>
      </div>

      <div className="flex-1 flex flex-col bg-background">
        {selected ? (
          <ScrollArea className="flex-1">
            <div className="p-6 space-y-5">
              <div className="flex items-start justify-between">
                <div>
                  <h2 className="text-xl font-bold">Token #{selected.tokenNumber} - {selected.patientName}</h2>
                  <p className="text-sm text-muted-foreground">MRN: {selected.patientMrn}{selected.caseNumber ? ` | Case: ${selected.caseNumber}` : ""} | Dr. {selected.doctorName}</p>
                </div>
                {getStatusBadge(selected.status)}
              </div>

              {(() => {
                const fmtTime = (v: any) => {
                  if (!v) return null;
                  const d = new Date(v);
                  return isNaN(d.getTime()) ? null : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
                };
                const a: any = existingAssessment;
                const hasAssessment = !!(a && (a.bp_systolic || a.pulse || a.spo2 || a.temperature || a.weight_kg || a.height_cm || a.blood_sugar_mg || a.pain_score !== null && a.pain_score !== undefined));
                const isCompleted = selected.status === "completed";
                const inConsult = selected.status === "in_consultation" || isCompleted;
                const steps = [
                  { key: "registered", label: "Registered", time: fmtTime(selected.checkInTime), done: true, active: false },
                  { key: "token", label: `Token #${selected.tokenNumber}`, time: fmtTime(selected.checkInTime), done: !!selected.tokenNumber, active: !hasAssessment && !inConsult && !!selected.tokenNumber },
                  { key: "nurse", label: "Nurse Assessment", time: hasAssessment ? (a?.recorded_at ? fmtTime(a.recorded_at) : "done") : null, done: hasAssessment, active: !hasAssessment && selected.status === "waiting" },
                  { key: "consult", label: isCompleted ? "Consultation Done" : "Consultation", time: fmtTime(selected.consultationStartTime), done: isCompleted, active: selected.status === "in_consultation" },
                  { key: "completed", label: "Completed", time: fmtTime(selected.consultationEndTime), done: isCompleted, active: false },
                ];
                const currentIdx = steps.findIndex((s) => s.active);
                const triageBadge = a?.triage_category && a.triage_category !== "routine" ? a.triage_category : null;
                return (
                  <Card>
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                          <Activity className="h-4 w-4 text-primary" />
                          <h3 className="text-sm font-semibold">Patient Journey</h3>
                        </div>
                        {triageBadge && (
                          <span
                            className={`text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full ${
                              triageBadge === "critical" ? "bg-red-100 text-red-700" :
                              triageBadge === "emergent" ? "bg-orange-100 text-orange-700" :
                              "bg-amber-100 text-amber-700"
                            }`}
                            data-testid="journey-triage-badge"
                          >
                            {triageBadge}
                          </span>
                        )}
                      </div>
                      <div className="flex items-start gap-1 overflow-x-auto pb-1" data-testid="patient-journey">
                        {steps.map((s, i) => {
                          const isActive = s.active || (currentIdx === -1 && i === steps.length - 1 && isCompleted);
                          const isDone = s.done && !s.active;
                          const dotCls = isDone
                            ? "bg-emerald-500 text-white border-emerald-500"
                            : isActive
                              ? "bg-blue-500 text-white border-blue-500 ring-2 ring-blue-200 animate-pulse"
                              : "bg-gray-100 text-gray-400 border-gray-300";
                          const lineCls = isDone || isActive ? "bg-emerald-400" : "bg-gray-200";
                          return (
                            <div key={s.key} className="flex-1 min-w-[90px] flex flex-col items-center text-center">
                              <div className="flex items-center w-full">
                                <div className={`flex-1 h-0.5 ${i === 0 ? "bg-transparent" : lineCls}`} />
                                <div className={`h-7 w-7 shrink-0 rounded-full border-2 flex items-center justify-center text-xs font-semibold ${dotCls}`}>
                                  {isDone ? "✓" : i + 1}
                                </div>
                                <div className={`flex-1 h-0.5 ${i === steps.length - 1 ? "bg-transparent" : (steps[i + 1]?.done || steps[i + 1]?.active ? "bg-emerald-400" : "bg-gray-200")}`} />
                              </div>
                              <p className={`mt-1.5 text-[11px] font-medium leading-tight ${isActive ? "text-blue-700" : isDone ? "text-emerald-700" : "text-gray-500"}`}>
                                {s.label}
                              </p>
                              {s.time && <p className="text-[10px] text-muted-foreground">{s.time}</p>}
                            </div>
                          );
                        })}
                      </div>
                    </CardContent>
                  </Card>
                );
              })()}

              <Card>
                <CardContent className="p-4">
                  <div className="flex items-center gap-2 mb-3">
                    <User className="h-4 w-4 text-primary" />
                    <h3 className="text-sm font-semibold">Patient Information</h3>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                    <div>
                      <p className="text-xs text-muted-foreground">MRN</p>
                      <p className="font-mono font-medium">{selected.patientMrn || "—"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground flex items-center gap-1"><Cake className="h-3 w-3" />Age</p>
                      <p className="font-medium">{calcAge(selected.patientDateOfBirth) !== null ? `${calcAge(selected.patientDateOfBirth)} yrs` : "—"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Gender</p>
                      <p className="font-medium capitalize">{selected.patientGender || "—"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground flex items-center gap-1"><Droplets className="h-3 w-3 text-red-500" />Blood Group</p>
                      <p className="font-medium">{selected.patientBloodGroup || "—"}</p>
                    </div>
                    <div className="col-span-2 md:col-span-2">
                      <p className="text-xs text-muted-foreground flex items-center gap-1"><Phone className="h-3 w-3" />Phone</p>
                      {selected.patientPhone ? (
                        <a href={`tel:${selected.patientPhone}`} className="font-medium text-primary hover:underline">{selected.patientPhone}</a>
                      ) : (
                        <p className="font-medium">—</p>
                      )}
                    </div>
                    {selected.knownAllergies && (
                      <div className="col-span-2 md:col-span-2">
                        <p className="text-xs text-muted-foreground flex items-center gap-1"><AlertTriangle className="h-3 w-3 text-orange-500" />Known Allergies</p>
                        <p className="font-medium text-orange-700">{selected.knownAllergies}</p>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              <div className="grid grid-cols-3 gap-3">
                <Card>
                  <CardContent className="pt-3 pb-3 text-center">
                    <Clock className="h-4 w-4 mx-auto text-muted-foreground mb-1" />
                    <p className="text-xs text-muted-foreground">Check-in</p>
                    <p className="text-sm font-medium">{safeFormat(selected.checkInTime, "h:mm a")}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-3 pb-3 text-center">
                    <Users className="h-4 w-4 mx-auto text-muted-foreground mb-1" />
                    <p className="text-xs text-muted-foreground">Priority</p>
                    <p className="text-sm font-medium capitalize">{selected.priority}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-3 pb-3 text-center">
                    <Activity className="h-4 w-4 mx-auto text-muted-foreground mb-1" />
                    <p className="text-xs text-muted-foreground">Status</p>
                    <p className="text-sm font-medium capitalize">{selected.status.replace(/_/g, " ")}</p>
                  </CardContent>
                </Card>
              </div>

              {selected.chiefComplaint && (
                <div className="bg-muted/30 border rounded-lg p-3">
                  <p className="text-xs text-muted-foreground mb-1">Chief Complaint</p>
                  <p className="text-sm">{selected.chiefComplaint}</p>
                </div>
              )}

              <Separator />

              <div>
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <Heart className="h-4 w-4 text-red-500" />
                    <h3 className="text-sm font-semibold">Nurse Assessment</h3>
                  </div>
                  {computedBmi !== null && bmiCategory && (
                    <div className="text-xs flex items-center gap-2" data-testid="text-bmi-display">
                      <span className="text-muted-foreground">BMI:</span>
                      <span className={`font-semibold ${bmiCategory.color}`}>
                        {computedBmi} ({bmiCategory.label})
                      </span>
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs flex items-center gap-1"><Droplets className="h-3 w-3 text-red-400" /> BP Systolic (mmHg)</Label>
                      <Input data-testid="input-bp-systolic" type="number" placeholder="120" value={vitalsForm.bpSystolic} onChange={(e) => setVitalsForm((p) => ({ ...p, bpSystolic: e.target.value }))} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs flex items-center gap-1"><Droplets className="h-3 w-3 text-blue-400" /> BP Diastolic (mmHg)</Label>
                      <Input data-testid="input-bp-diastolic" type="number" placeholder="80" value={vitalsForm.bpDiastolic} onChange={(e) => setVitalsForm((p) => ({ ...p, bpDiastolic: e.target.value }))} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs flex items-center gap-1"><Activity className="h-3 w-3 text-pink-500" /> Heart Rate (bpm)</Label>
                      <Input data-testid="input-heart-rate" type="number" placeholder="72" value={vitalsForm.heartRate} onChange={(e) => setVitalsForm((p) => ({ ...p, heartRate: e.target.value }))} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs flex items-center gap-1"><Thermometer className="h-3 w-3 text-orange-500" /> Temperature (F)</Label>
                      <Input data-testid="input-temperature" type="number" step="0.1" placeholder="98.6" value={vitalsForm.temperature} onChange={(e) => setVitalsForm((p) => ({ ...p, temperature: e.target.value }))} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs flex items-center gap-1"><Activity className="h-3 w-3 text-teal-500" /> Resp. Rate (/min)</Label>
                      <Input data-testid="input-respiratory-rate" type="number" placeholder="16" value={vitalsForm.respiratoryRate} onChange={(e) => setVitalsForm((p) => ({ ...p, respiratoryRate: e.target.value }))} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs flex items-center gap-1"><Droplets className="h-3 w-3 text-cyan-500" /> SpO2 (%)</Label>
                      <Input data-testid="input-spo2" type="number" step="0.1" placeholder="98" value={vitalsForm.oxygenSaturation} onChange={(e) => setVitalsForm((p) => ({ ...p, oxygenSaturation: e.target.value }))} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs flex items-center gap-1"><Weight className="h-3 w-3 text-gray-500" /> Weight (kg)</Label>
                      <Input data-testid="input-weight" type="number" step="0.1" placeholder="70" value={vitalsForm.weight} onChange={(e) => setVitalsForm((p) => ({ ...p, weight: e.target.value }))} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs flex items-center gap-1"><Ruler className="h-3 w-3 text-gray-500" /> Height (cm)</Label>
                      <Input data-testid="input-height" type="number" step="0.1" placeholder="170" value={vitalsForm.height} onChange={(e) => setVitalsForm((p) => ({ ...p, height: e.target.value }))} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs flex items-center gap-1"><Droplets className="h-3 w-3 text-purple-500" /> Blood Sugar (mg/dL)</Label>
                      <Input data-testid="input-blood-sugar" type="number" step="0.1" placeholder="110" value={vitalsForm.bloodSugar} onChange={(e) => setVitalsForm((p) => ({ ...p, bloodSugar: e.target.value }))} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs flex items-center gap-1"><Activity className="h-3 w-3 text-amber-500" /> Pain Score (0-10)</Label>
                      <Input data-testid="input-pain-score" type="number" min="0" max="10" placeholder="0" value={vitalsForm.painScore} onChange={(e) => setVitalsForm((p) => ({ ...p, painScore: e.target.value }))} />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs flex items-center gap-1"><AlertTriangle className="h-3 w-3 text-orange-500" /> Triage Category</Label>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-[11px]"
                        disabled={!selected || suggestTriage.isPending}
                        data-testid="button-suggest-triage"
                        onClick={() => {
                          if (!selected) return;
                          suggestTriage.mutate(
                            {
                              id: selected.id,
                              data: {
                                bp_systolic: vitalsForm.bpSystolic ? parseInt(vitalsForm.bpSystolic) : null,
                                bp_diastolic: vitalsForm.bpDiastolic ? parseInt(vitalsForm.bpDiastolic) : null,
                                pulse: vitalsForm.heartRate ? parseInt(vitalsForm.heartRate) : null,
                                temperature: vitalsForm.temperature ? parseFloat(vitalsForm.temperature) : null,
                                respiratory_rate: vitalsForm.respiratoryRate ? parseInt(vitalsForm.respiratoryRate) : null,
                                spo2: vitalsForm.oxygenSaturation ? parseInt(vitalsForm.oxygenSaturation) : null,
                                blood_sugar_mg: vitalsForm.bloodSugar ? parseFloat(vitalsForm.bloodSugar) : null,
                                pain_score: vitalsForm.painScore ? parseInt(vitalsForm.painScore) : null,
                                chief_complaint: selected.chiefComplaint || null,
                                nurse_notes: vitalsForm.nurseNotes || null,
                              },
                            },
                            {
                              onSuccess: (res: any) => setTriageSuggestion(res),
                              onError: () => toast({ title: "Couldn't get suggestion", variant: "destructive" }),
                            },
                          );
                        }}
                      >
                        {suggestTriage.isPending ? "Analyzing…" : "AI Suggest"}
                      </Button>
                    </div>
                    <Select value={vitalsForm.triageCategory} onValueChange={(v) => setVitalsForm((p) => ({ ...p, triageCategory: v }))}>
                      <SelectTrigger data-testid="select-triage-category">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="routine">Routine</SelectItem>
                        <SelectItem value="urgent">Urgent</SelectItem>
                        <SelectItem value="emergent">Emergent</SelectItem>
                        <SelectItem value="critical">Critical</SelectItem>
                      </SelectContent>
                    </Select>
                    {triageSuggestion && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 mt-1 px-2 text-[11px] w-full"
                        disabled={!selected || aiTriageOpinion.isPending}
                        data-testid="button-ai-second-opinion"
                        onClick={() => {
                          if (!selected) return;
                          setAiOpinion(null);
                          aiTriageOpinion.mutate(
                            {
                              id: selected.id,
                              data: {
                                bp_systolic: vitalsForm.bpSystolic ? parseInt(vitalsForm.bpSystolic) : null,
                                bp_diastolic: vitalsForm.bpDiastolic ? parseInt(vitalsForm.bpDiastolic) : null,
                                pulse: vitalsForm.heartRate ? parseInt(vitalsForm.heartRate) : null,
                                temperature: vitalsForm.temperature ? parseFloat(vitalsForm.temperature) : null,
                                respiratory_rate: vitalsForm.respiratoryRate ? parseInt(vitalsForm.respiratoryRate) : null,
                                spo2: vitalsForm.oxygenSaturation ? parseInt(vitalsForm.oxygenSaturation) : null,
                                blood_sugar_mg: vitalsForm.bloodSugar ? parseFloat(vitalsForm.bloodSugar) : null,
                                pain_score: vitalsForm.painScore ? parseInt(vitalsForm.painScore) : null,
                                chief_complaint: selected.chiefComplaint || null,
                                nurse_notes: vitalsForm.nurseNotes || null,
                                rules_suggested: triageSuggestion.suggested,
                                rules_signals: triageSuggestion.signals,
                              },
                            },
                            {
                              onSuccess: (res: any) => setAiOpinion(res),
                              onError: () => toast({ title: "AI second opinion unavailable", variant: "destructive" }),
                            },
                          );
                        }}
                      >
                        {aiTriageOpinion.isPending ? "Consulting AI…" : "Get AI Second Opinion"}
                      </Button>
                    )}
                    {aiOpinion && (
                      <div
                        data-testid="triage-ai-opinion"
                        className={`mt-2 rounded-md border p-2 text-xs ${
                          aiOpinion.suggested === "critical" ? "border-red-300 bg-red-50 text-red-900" :
                          aiOpinion.suggested === "emergent" ? "border-orange-300 bg-orange-50 text-orange-900" :
                          aiOpinion.suggested === "urgent" ? "border-amber-300 bg-amber-50 text-amber-900" :
                          "border-emerald-300 bg-emerald-50 text-emerald-900"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span><b>AI Second Opinion:</b> {aiOpinion.suggested.toUpperCase()} {aiOpinion.agrees_with_rules ? "✓ agrees" : "⚠ differs"}</span>
                          {vitalsForm.triageCategory !== aiOpinion.suggested && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-6 px-2 text-[11px]"
                              data-testid="button-apply-ai-opinion"
                              onClick={() => setVitalsForm((p) => ({ ...p, triageCategory: aiOpinion.suggested }))}
                            >
                              Apply
                            </Button>
                          )}
                        </div>
                        <div className="mt-1 leading-snug">{aiOpinion.rationale}</div>
                        {aiOpinion.red_flags.length > 0 && (
                          <div className="mt-1.5">
                            <b>Red flags:</b>
                            <ul className="list-disc pl-4">
                              {aiOpinion.red_flags.map((f, i) => <li key={i}>{f}</li>)}
                            </ul>
                          </div>
                        )}
                        {aiOpinion.recommended_actions.length > 0 && (
                          <div className="mt-1.5">
                            <b>Recommended actions:</b>
                            <ul className="list-disc pl-4">
                              {aiOpinion.recommended_actions.map((a, i) => <li key={i}>{a}</li>)}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                    {triageSuggestion && (
                      <div
                        data-testid="triage-suggestion"
                        className={`mt-1 rounded-md border p-2 text-xs ${
                          triageSuggestion.suggested === "critical" ? "border-red-300 bg-red-50 text-red-800" :
                          triageSuggestion.suggested === "emergent" ? "border-orange-300 bg-orange-50 text-orange-800" :
                          triageSuggestion.suggested === "urgent" ? "border-amber-300 bg-amber-50 text-amber-800" :
                          "border-emerald-300 bg-emerald-50 text-emerald-800"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span><b>Suggested:</b> {triageSuggestion.suggested.toUpperCase()}</span>
                          {vitalsForm.triageCategory !== triageSuggestion.suggested && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-6 px-2 text-[11px]"
                              data-testid="button-apply-triage-suggestion"
                              onClick={() => setVitalsForm((p) => ({ ...p, triageCategory: triageSuggestion.suggested }))}
                            >
                              Apply
                            </Button>
                          )}
                        </div>
                        <div className="mt-1 leading-snug">{triageSuggestion.rationale}</div>
                      </div>
                    )}
                  </div>

                  <Button
                    className="w-full"
                    variant={vitalsJustSaved ? "default" : "outline"}
                    disabled={saveNurseAssessment.isPending || vitalsJustSaved}
                    data-testid="button-save-vitals"
                    aria-label={
                      saveNurseAssessment.isPending
                        ? "Saving assessment"
                        : vitalsJustSaved
                          ? "Assessment saved"
                          : vitalsDirty
                            ? "Update assessment"
                            : "Save assessment"
                    }
                    onClick={() => {
                      if (!selected) return;
                      const snapshotAtSubmit = JSON.stringify(vitalsForm);
                      const body: Record<string, any> = {
                        bp_systolic: vitalsForm.bpSystolic ? parseInt(vitalsForm.bpSystolic) : null,
                        bp_diastolic: vitalsForm.bpDiastolic ? parseInt(vitalsForm.bpDiastolic) : null,
                        pulse: vitalsForm.heartRate ? parseInt(vitalsForm.heartRate) : null,
                        temperature: vitalsForm.temperature ? parseFloat(vitalsForm.temperature) : null,
                        respiratory_rate: vitalsForm.respiratoryRate ? parseInt(vitalsForm.respiratoryRate) : null,
                        spo2: vitalsForm.oxygenSaturation ? parseInt(vitalsForm.oxygenSaturation) : null,
                        weight_kg: vitalsForm.weight ? parseFloat(vitalsForm.weight) : null,
                        height_cm: vitalsForm.height ? parseFloat(vitalsForm.height) : null,
                        blood_sugar_mg: vitalsForm.bloodSugar ? parseFloat(vitalsForm.bloodSugar) : null,
                        pain_score: vitalsForm.painScore ? parseInt(vitalsForm.painScore) : null,
                        triage_category: vitalsForm.triageCategory || "routine",
                        nurse_notes: vitalsForm.nurseNotes || null,
                      };
                      const wasUpdate = vitalsDirty;
                      saveNurseAssessment.mutate(
                        { id: selected.id, data: body },
                        {
                          onSuccess: () => {
                            queryClient.invalidateQueries({ queryKey: getGetQueueNurseAssessmentQueryKey(selected.id) });
                            queryClient.invalidateQueries({ queryKey: getGetPatientVitalsQueryKey(selected.patientId) });
                            // Record the just-saved snapshot so the
                            // button flips to "Saved" and back to
                            // "Update Assessment" on the next edit.
                            setSavedVitalsSnapshot(snapshotAtSubmit);
                            toast({ title: wasUpdate ? "Nurse assessment updated" : "Nurse assessment saved" });
                          },
                          onError: (e: any) => {
                            toast({ title: "Failed to save assessment", description: e?.message || "Please try again", variant: "destructive" });
                          },
                        },
                      );
                    }}
                  >
                    {vitalsJustSaved ? (
                      <Check className="mr-2 h-4 w-4" />
                    ) : (
                      <Heart className="mr-2 h-4 w-4" />
                    )}
                    {saveNurseAssessment.isPending
                      ? "Saving..."
                      : vitalsJustSaved
                        ? "Saved"
                        : vitalsDirty
                          ? "Update Assessment"
                          : "Save Assessment"}
                  </Button>
                </div>
              </div>

              <Separator />

              <div>
                <div className="flex items-center gap-2 mb-4">
                  <FileText className="h-4 w-4 text-primary" />
                  <h3 className="text-sm font-semibold">Consultation Details</h3>
                </div>

                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label className="text-xs">Symptoms Type</Label>
                      <Select
                        value={consultForm.symptomsType}
                        onValueChange={(v) => setConsultForm((prev) => ({ ...prev, symptomsType: v }))}
                      >
                        <SelectTrigger data-testid="select-symptoms-type">
                          <SelectValue placeholder="Select type" />
                        </SelectTrigger>
                        <SelectContent>
                          {symptomsTypeOptions.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Symptoms Title</Label>
                      <Input
                        data-testid="input-symptoms-title"
                        placeholder="e.g. Persistent headache"
                        value={consultForm.symptomsTitle}
                        onChange={(e) => setConsultForm((prev) => ({ ...prev, symptomsTitle: e.target.value }))}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs">Symptoms Description</Label>
                    <Textarea
                      data-testid="input-symptoms-description"
                      placeholder="Describe the symptoms in detail - onset, duration, severity, location, aggravating/relieving factors..."
                      className="min-h-[80px] resize-none"
                      value={consultForm.symptomsDescription}
                      onChange={(e) => setConsultForm((prev) => ({ ...prev, symptomsDescription: e.target.value }))}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs">Note</Label>
                    <Textarea
                      data-testid="input-consultation-notes"
                      placeholder="Clinical observations, examination findings, plan of care..."
                      className="min-h-[80px] resize-none"
                      value={consultForm.consultationNotes}
                      onChange={(e) => setConsultForm((prev) => ({ ...prev, consultationNotes: e.target.value }))}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs flex items-center gap-1">
                      <AlertTriangle className="h-3 w-3 text-orange-500" />
                      Any Known Allergies
                    </Label>
                    <Input
                      data-testid="input-known-allergies"
                      placeholder="e.g. Penicillin, Sulfa drugs, Peanuts, Latex..."
                      value={consultForm.knownAllergies}
                      onChange={(e) => setConsultForm((prev) => ({ ...prev, knownAllergies: e.target.value }))}
                    />
                  </div>

                  <Button
                    onClick={handleSaveConsultation}
                    disabled={updateQueueEntry.isPending}
                    className="w-full"
                    data-testid="button-save-consultation"
                  >
                    <Save className="mr-2 h-4 w-4" />
                    {updateQueueEntry.isPending ? "Saving..." : "Save Consultation Details"}
                  </Button>
                </div>
              </div>

              <Separator />

              <div className="flex gap-3">
                {selected.status === "waiting" && (
                  <Button
                    className="flex-1"
                    onClick={() => {
                      updateQueueEntry.mutate(
                        { id: selected.id, data: { status: "in_consultation" } },
                        {
                          onSuccess: () => {
                            queryClient.invalidateQueries({ queryKey: getListOpdQueueQueryKey() });
                            queryClient.invalidateQueries({ queryKey: getGetQueueStatsQueryKey() });
                            navigate(`/opd/consultation/${selected.id}`);
                          },
                        }
                      );
                    }}
                    disabled={updateQueueEntry.isPending}
                    data-testid="button-start-consultation"
                  >
                    <PlayCircle className="mr-2 h-4 w-4" /> Start Consultation
                  </Button>
                )}
                {selected.status === "in_consultation" && (
                  <Button
                    className="flex-1"
                    onClick={() => navigate(`/opd/consultation/${selected.id}`)}
                    data-testid="button-continue-consultation"
                  >
                    <PlayCircle className="mr-2 h-4 w-4" /> Continue Consultation
                  </Button>
                )}
                {(selected.status === "waiting" || selected.status === "in_consultation") && (
                  <Button
                    variant="outline"
                    className="text-destructive"
                    onClick={() => handleStatusChange(selected.id, "cancelled")}
                    disabled={updateQueueEntry.isPending}
                    data-testid="button-cancel-entry"
                  >
                    <XCircle className="mr-2 h-4 w-4" /> Cancel
                  </Button>
                )}
              </div>
            </div>
          </ScrollArea>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center max-w-md mx-auto p-8">
            <div className="w-24 h-24 rounded-full bg-primary/10 flex items-center justify-center mb-6">
              <Activity className="h-10 w-10 text-primary" />
            </div>
            <h2 className="text-2xl font-bold mb-2">Consultation Workspace</h2>
            <p className="text-muted-foreground mb-8">
              Select a patient from the queue to start the consultation. You can record vitals, write prescriptions, and order lab tests here.
            </p>
            {waitingEntries.length > 0 && (
              <Button
                size="lg"
                className="w-full max-w-sm"
                onClick={() => {
                  const next = waitingEntries[0];
                  updateQueueEntry.mutate(
                    { id: next.id, data: { status: "in_consultation" } },
                    {
                      onSuccess: () => {
                        queryClient.invalidateQueries({ queryKey: getListOpdQueueQueryKey() });
                        queryClient.invalidateQueries({ queryKey: getGetQueueStatsQueryKey() });
                        navigate(`/opd/consultation/${next.id}`);
                      },
                    }
                  );
                }}
                disabled={updateQueueEntry.isPending}
              >
                <PlayCircle className="mr-2 h-5 w-5" /> Start Next Consultation
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
