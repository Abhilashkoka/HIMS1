import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { useRoute, useLocation } from "wouter";
import { format } from "date-fns";
import {
  useGetIpdAdmission,
  useUpdateIpdAdmission,
  useGetPatient,
  useGetPatientVitals,
  useGetPatientTimeline,
  useListPrescriptions,
  useListLabReports,
  useListBills,
  getListIpdAdmissionsQueryKey,
  getListBedsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  User,
  Bed,
  Clipboard,
  Pill,
  FileText,
  Stethoscope,
  FlaskConical,
  Scissors,
  Receipt,
  CreditCard,
  Video,
  History,
  Clock,
  Activity,
  Printer,
  AlertTriangle,
  DollarSign,
  Microscope,
  Save,
  Monitor,
  Camera,
  FileSpreadsheet,
  Dumbbell,
} from "lucide-react";
import { IpdPhysioPanel } from "@/components/physio/IpdPhysioPanel";
import { PhysioReferralModal } from "@/components/physio/PhysioReferralModal";
import { physioApi } from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { DraggableTabsList, useDraggableTabs, type TabItem } from "@/components/ui/draggable-tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { PrescriptionDialog, PrescriptionList, MedicationTable, printPrescription } from "@/components/prescriptions";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

interface PhysioIntegrationFlags {
  physioModuleEnabled: boolean;
  physioIpdIntegration: boolean;
}

const tabTriggerClass = "rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs";

const defaultIpdTabs: TabItem[] = [
  { value: "overview", label: "Overview", icon: <Clipboard className="h-3.5 w-3.5 mr-1" /> },
  { value: "nurse-notes", label: "Nurse Notes", icon: <FileText className="h-3.5 w-3.5 mr-1" /> },
  { value: "medication", label: "Medication", icon: <Pill className="h-3.5 w-3.5 mr-1" /> },
  { value: "prescription", label: "Prescription", icon: <Printer className="h-3.5 w-3.5 mr-1" /> },
  { value: "consultant", label: "Consultant Register", icon: <Stethoscope className="h-3.5 w-3.5 mr-1" /> },
  { value: "lab-investigation", label: "Lab Investigation", icon: <FlaskConical className="h-3.5 w-3.5 mr-1" /> },
  { value: "operations", label: "Operations", icon: <Scissors className="h-3.5 w-3.5 mr-1" /> },
  { value: "charges", label: "Charges", icon: <Receipt className="h-3.5 w-3.5 mr-1" /> },
  { value: "payments", label: "Payments", icon: <CreditCard className="h-3.5 w-3.5 mr-1" /> },
  { value: "live-consultation", label: "Live Consultation", icon: <Video className="h-3.5 w-3.5 mr-1" /> },
  { value: "bed-history", label: "Bed History", icon: <Bed className="h-3.5 w-3.5 mr-1" /> },
  { value: "timeline", label: "Timeline", icon: <Clock className="h-3.5 w-3.5 mr-1" /> },
  { value: "treatment-history", label: "Treatment History", icon: <History className="h-3.5 w-3.5 mr-1" /> },
  { value: "vitals", label: "Vitals", icon: <Activity className="h-3.5 w-3.5 mr-1" /> },
  { value: "physiotherapy", label: "Physiotherapy", icon: <Dumbbell className="h-3.5 w-3.5 mr-1" /> },
];

const symptomsTypeOptions = [
  { value: "acute", label: "Acute" },
  { value: "chronic", label: "Chronic" },
  { value: "recurring", label: "Recurring" },
  { value: "progressive", label: "Progressive" },
  { value: "intermittent", label: "Intermittent" },
  { value: "sudden_onset", label: "Sudden Onset" },
  { value: "gradual_onset", label: "Gradual Onset" },
];

function getAge(dob: string): string {
  const birth = new Date(dob);
  const now = new Date();
  let years = now.getFullYear() - birth.getFullYear();
  let months = now.getMonth() - birth.getMonth();
  if (months < 0) { years--; months += 12; }
  if (now.getDate() < birth.getDate()) { months--; if (months < 0) { years--; months += 12; } }
  if (years > 0) return `${years} Year${years > 1 ? "s" : ""}${months > 0 ? `, ${months} Month${months > 1 ? "s" : ""}` : ""}`;
  return `${months} Month${months !== 1 ? "s" : ""}`;
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="text-muted-foreground text-xs block">{label}</span>
      <span className="font-medium text-xs">{value}</span>
    </div>
  );
}

const vitalColors: Record<string, string> = {
  red: "bg-red-50 border-red-100 text-red-700",
  pink: "bg-pink-50 border-pink-100 text-pink-700",
  orange: "bg-orange-50 border-orange-100 text-orange-700",
  teal: "bg-teal-50 border-teal-100 text-teal-700",
  cyan: "bg-cyan-50 border-cyan-100 text-cyan-700",
  gray: "bg-gray-50 border-gray-100 text-gray-700",
  blue: "bg-blue-50 border-blue-100 text-blue-700",
};

function VitalChip({ label, value, unit, color }: { label: string; value: string; unit: string; color: string }) {
  return (
    <div className={`rounded-md border px-2.5 py-1.5 ${vitalColors[color] || vitalColors.gray}`}>
      <span className="text-[10px] block opacity-70">{label}</span>
      <span className="text-sm font-semibold">{value}</span>
      <span className="text-[10px] ml-0.5">{unit}</span>
    </div>
  );
}

function SectionHeader({ title, icon }: { title: string; icon: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 pt-2">
      {icon}
      <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">{title}</h3>
    </div>
  );
}

function TableEmpty({ cols, headers }: { cols: number; headers: string[] }) {
  return (
    <div className="border rounded-md overflow-hidden">
      <table className="w-full text-sm">
        <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
          {headers.map((h) => <th key={h} className="text-left py-2 px-3 font-medium">{h}</th>)}
        </tr></thead>
        <tbody>
          <tr><td colSpan={cols} className="py-6 text-center text-xs text-muted-foreground">No records</td></tr>
        </tbody>
      </table>
    </div>
  );
}

function EmptySection({ icon: Icon, message }: { icon: React.ElementType; message: string }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center py-16">
        <Icon className="h-12 w-12 text-muted-foreground/40 mb-4" />
        <p className="text-muted-foreground text-sm">{message}</p>
      </CardContent>
    </Card>
  );
}

export default function IpdPatient() {
  const [, params] = useRoute("/ipd/patient/:admissionId");
  const [, navigate] = useLocation();
  const admissionId = params?.admissionId ? parseInt(params.admissionId) : null;
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: admission, isLoading } = useGetIpdAdmission(admissionId!, { query: { enabled: !!admissionId } as any });
  const patientId = admission?.patientId;

  const { data: patient } = useGetPatient(patientId!, { query: { enabled: !!patientId } as any });
  const { data: vitals } = useGetPatientVitals(patientId!, { query: { enabled: !!patientId } as any });
  const { data: timeline } = useGetPatientTimeline(patientId!, { query: { enabled: !!patientId } as any });
  const { data: prescriptions } = useListPrescriptions({ patientId: patientId! }, { query: { enabled: !!patientId } as any });
  const { data: labReports } = useListLabReports({ patientId: patientId! }, { query: { enabled: !!patientId } as any });
  const { data: bills } = useListBills({ patientId: patientId! }, { query: { enabled: !!patientId } as any });
  const updateAdmission = useUpdateIpdAdmission();

  const API = import.meta.env.VITE_API_URL || "/api";
  const reconToken = () => localStorage.getItem("hims_access_token") || "";
  const { data: reconStatus } = useQuery({
    queryKey: ["recon-status", admissionId],
    queryFn: async () => {
      const r = await authFetch(`${API}/pharmacy/med-reconciliation/admission-status/${admissionId}`, {
        headers: { Authorization: `Bearer ${reconToken()}` },
      });
      if (!r.ok) return null;
      return r.json();
    },
    enabled: !!admissionId,
  });

  const { tabs: ipdTabsBase, handleReorder: handleTabReorder } = useDraggableTabs("ipd-patient", defaultIpdTabs);
  const [nurseNotes, setNurseNotes] = useState("");
  const [rxDialogOpen, setRxDialogOpen] = useState(false);
  const [rxType, setRxType] = useState<"digital" | "manual">("digital");
  const [physioReferralOpen, setPhysioReferralOpen] = useState(false);

  // Physio module integration flags drive the IPD integration (button + tab).
  // Uses the lightweight integration-flags endpoint that is reachable for any
  // authenticated user (full settings is RBAC-gated to physio_settings).
  // Best-effort: failures fall back to the integration being hidden.
  const { data: physioFlags } = useQuery<PhysioIntegrationFlags | null>({
    queryKey: ["physio-integration-flags"],
    queryFn: async () => {
      try { return await physioApi.getIntegrationFlags(); } catch { return null; }
    },
    staleTime: 5 * 60 * 1000,
  });
  const physioIpdEnabled = !!(
    physioFlags?.physioModuleEnabled && physioFlags?.physioIpdIntegration
  );
  const ipdTabs = physioIpdEnabled
    ? ipdTabsBase
    : ipdTabsBase.filter((t) => t.value !== "physiotherapy");

  const rxPrintOptions = {
    patientName: admission?.patientName || "",
    patientAge: patient?.dateOfBirth ? getAge(patient.dateOfBirth) : undefined,
    patientGender: patient?.gender || undefined,
    doctorName: admission?.doctorName || "",
    admissionId: admissionId || undefined,
  };

  const [consultForm, setConsultForm] = useState({
    symptomsType: "",
    symptomsTitle: "",
    symptomsDescription: "",
    consultationNotes: "",
    knownAllergies: "",
  });

  useEffect(() => {
    if (admission) {
      setConsultForm((prev) => ({
        ...prev,
        symptomsTitle: admission.diagnosis || "",
        consultationNotes: admission.notes || "",
      }));
    }
  }, [admission?.id]);

  useEffect(() => {
    if (patient?.allergies) {
      setConsultForm((prev) => ({ ...prev, knownAllergies: patient.allergies || "" }));
    }
  }, [patient?.id]);


  if (!admissionId) {
    return (
      <div className="flex items-center justify-center h-64">
        <p className="text-muted-foreground">Invalid admission ID</p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex flex-col h-[calc(100vh-4rem)]">
        <div className="border-b bg-card px-6 py-3">
          <div className="h-10 bg-muted animate-pulse rounded w-64" />
        </div>
        <div className="p-6 space-y-4">
          {[1, 2, 3].map((i) => <div key={i} className="h-32 bg-muted animate-pulse rounded-lg" />)}
        </div>
      </div>
    );
  }

  if (!admission) {
    return (
      <div className="flex flex-col items-center justify-center h-64">
        <p className="text-muted-foreground mb-4">Admission not found</p>
        <Button variant="outline" onClick={() => navigate("/ipd")}>
          <ArrowLeft className="mr-2 h-4 w-4" /> Back to IPD
        </Button>
      </div>
    );
  }



  const handleDischarge = () => {
    updateAdmission.mutate(
      { id: admissionId, data: { status: "discharged" } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListIpdAdmissionsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListBedsQueryKey() });
          toast({ title: "Patient discharged successfully" });
          navigate("/ipd");
        },
      }
    );
  };

  return (
    <div className="flex flex-col h-[calc(100vh-4rem)]">
      <div className="border-b bg-card px-6 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Button variant="ghost" size="sm" onClick={() => navigate("/ipd")}>
              <ArrowLeft className="h-4 w-4 mr-1" /> IPD
            </Button>
            <Separator orientation="vertical" className="h-8" />
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-full bg-purple-100 flex items-center justify-center">
                <User className="h-5 w-5 text-purple-600" />
              </div>
              <div>
                <h1 className="text-lg font-bold">{admission.patientName}</h1>
                <p className="text-xs text-muted-foreground">
                  Bed {admission.bedNumber || "Unassigned"} ({admission.wardName || "N/A"}) | Dr. {admission.doctorName} | Admitted: {format(new Date(admission.admissionDate), "MMM d, yyyy")}{admission.caseNumber ? ` | Case: ${admission.caseNumber}` : ""}
                </p>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {reconStatus && (
              <Badge
                variant="outline"
                className={`text-[10px] gap-1 ${
                  reconStatus.overallStatus === "completed" ? "border-green-300 bg-green-50 text-green-700" :
                  reconStatus.overallStatus === "in_progress" ? "border-blue-300 bg-blue-50 text-blue-700" :
                  reconStatus.overallStatus === "not_started" ? "border-gray-300 bg-gray-50 text-gray-500" :
                  "border-amber-300 bg-amber-50 text-amber-700"
                }`}
              >
                <FileSpreadsheet className="h-3 w-3" />
                Med Recon: {reconStatus.overallStatus === "not_started" ? "Not Started" : reconStatus.overallStatus.replace(/_/g, " ")}
                {reconStatus.unresolvedDiscrepancies > 0 && (
                  <span className="bg-red-500 text-white rounded-full px-1 text-[9px] ml-0.5">{reconStatus.unresolvedDiscrepancies}</span>
                )}
              </Badge>
            )}
            <Badge className={admission.status === "admitted" ? "bg-green-600 text-white" : admission.status === "discharged" ? "bg-gray-400 text-white" : ""}>
              {admission.status}
            </Badge>
            {physioIpdEnabled && admission.status === "admitted" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setPhysioReferralOpen(true)}
                data-testid="button-refer-physio"
              >
                <Dumbbell className="h-3.5 w-3.5 mr-1 text-emerald-600" /> Refer to Physio
              </Button>
            )}
            {admission.status === "admitted" && (
              <Button size="sm" variant="outline" className="text-destructive" onClick={handleDischarge} disabled={updateAdmission.isPending}>
                Discharge
              </Button>
            )}
          </div>
        </div>
      </div>

      <Tabs defaultValue="overview" className="flex-1 flex flex-col">
        <div className="border-b bg-muted/20 px-6 overflow-x-auto scrollbar-hide">
          <DraggableTabsList
            tabs={ipdTabs}
            onReorder={handleTabReorder}
            triggerClassName={tabTriggerClass}
          />
        </div>

        <ScrollArea className="flex-1">
          <TabsContent value="overview" className="mt-0 p-6 space-y-6">
            <div className="grid grid-cols-3 gap-6">
              <Card className="col-span-2">
                <CardContent className="pt-5 pb-4">
                  <div className="flex gap-6">
                    <div className="h-24 w-24 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
                      <User className="h-10 w-10 text-muted-foreground/60" />
                    </div>
                    <div className="flex-1">
                      <h3 className="font-bold text-base mb-3">{admission.patientName}</h3>
                      <div className="grid grid-cols-3 gap-x-6 gap-y-2 text-sm">
                        <InfoRow label="Gender" value={patient?.gender ? patient.gender.charAt(0).toUpperCase() + patient.gender.slice(1) : "--"} />
                        <InfoRow label="Age" value={patient?.dateOfBirth ? getAge(patient.dateOfBirth) : "--"} />
                        <InfoRow label="Phone" value={patient?.phone || "--"} />
                        <InfoRow label="Blood Group" value={patient?.bloodGroup || "--"} />
                        <InfoRow label="Email" value={patient?.email || "--"} />
                        <InfoRow label="Address" value={patient?.address || "--"} />
                        <InfoRow label="Emergency Contact" value={patient?.emergencyContact || "--"} />
                        <InfoRow label="Emergency Phone" value={patient?.emergencyPhone || "--"} />
                        <InfoRow label="Insurance" value={patient?.insuranceProvider || "--"} />
                        {patient?.insuranceId && <InfoRow label="Insurance ID" value={patient.insuranceId} />}
                        {patient?.aadhaarNumber && <InfoRow label="Aadhaar" value={patient.aadhaarNumber} />}
                        {patient?.abhaId && <InfoRow label="ABHA ID" value={patient.abhaId} />}
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-3 mt-4 pt-4 border-t text-sm">
                    <InfoRow label="Admission ID" value={`#${admission.id}`} />
                    <InfoRow label="Case ID" value={admission.caseNumber || "--"} />
                    <InfoRow label="Bed" value={admission.bedNumber ? `${admission.bedNumber} (${admission.wardName})` : "Unassigned"} />
                    <InfoRow label="Attending Doctor" value={`Dr. ${admission.doctorName}`} />
                    <InfoRow label="Admitted" value={format(new Date(admission.admissionDate), "MMM d, yyyy h:mm a")} />
                  </div>
                </CardContent>
              </Card>

              <div className="space-y-3">
                {vitals && vitals.length > 0 ? (
                  <Card>
                    <CardHeader className="pb-2"><CardTitle className="text-sm">Latest Vitals</CardTitle></CardHeader>
                    <CardContent>
                      {vitals.slice(0, 1).map((v: any) => (
                        <div key={v.id} className="grid grid-cols-2 gap-2">
                          {(v.bloodPressureSystolic || v.bloodPressureDiastolic) && <VitalChip label="BP" value={`${v.bloodPressureSystolic || "--"}/${v.bloodPressureDiastolic || "--"}`} unit="mmHg" color="red" />}
                          {v.heartRate && <VitalChip label="HR" value={`${v.heartRate}`} unit="bpm" color="pink" />}
                          {v.temperature && <VitalChip label="Temp" value={`${v.temperature}`} unit="F" color="orange" />}
                          {v.respiratoryRate && <VitalChip label="RR" value={`${v.respiratoryRate}`} unit="/min" color="teal" />}
                          {v.oxygenSaturation && <VitalChip label="SpO2" value={`${v.oxygenSaturation}`} unit="%" color="cyan" />}
                          {v.weight && <VitalChip label="Wt" value={`${v.weight}`} unit="kg" color="gray" />}
                          {v.height && <VitalChip label="Ht" value={`${v.height}`} unit="cm" color="blue" />}
                        </div>
                      ))}
                      <p className="text-[10px] text-muted-foreground mt-2">{format(new Date(vitals[0].recordedAt), "MMM d, h:mm a")} {vitals[0].recordedBy && `by ${vitals[0].recordedBy}`}</p>
                    </CardContent>
                  </Card>
                ) : (
                  <Card>
                    <CardHeader className="pb-2"><CardTitle className="text-sm">Vitals</CardTitle></CardHeader>
                    <CardContent><p className="text-xs text-muted-foreground">No vitals recorded yet</p></CardContent>
                  </Card>
                )}

                {(consultForm.knownAllergies || patient?.allergies) && (
                  <Card className="border-orange-200 bg-orange-50/50">
                    <CardHeader className="pb-1"><CardTitle className="text-sm flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5 text-orange-500" /> Known Allergies</CardTitle></CardHeader>
                    <CardContent><p className="text-sm">{consultForm.knownAllergies || patient?.allergies}</p></CardContent>
                  </Card>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-6">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2"><Stethoscope className="h-4 w-4 text-primary" /> Symptoms / Findings</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {admission.diagnosis && (
                    <div className="bg-muted/40 rounded p-2.5">
                      <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">Diagnosis</span>
                      <p className="text-sm mt-0.5">{admission.diagnosis}</p>
                    </div>
                  )}
                  {consultForm.symptomsType && (
                    <div className="flex items-center gap-2 text-sm">
                      <span className="text-muted-foreground text-xs">Type:</span>
                      <Badge variant="outline" className="capitalize text-xs">{consultForm.symptomsType.replace(/_/g, " ")}</Badge>
                    </div>
                  )}
                  {consultForm.symptomsTitle && (
                    <div className="text-sm"><span className="text-muted-foreground text-xs block">Title</span>{consultForm.symptomsTitle}</div>
                  )}
                  {consultForm.symptomsDescription && (
                    <div className="text-sm"><span className="text-muted-foreground text-xs block">Description</span><p className="whitespace-pre-wrap">{consultForm.symptomsDescription}</p></div>
                  )}
                  {consultForm.consultationNotes && (
                    <div className="bg-blue-50/50 border border-blue-100 rounded p-2.5">
                      <span className="text-[10px] uppercase tracking-wider text-blue-500 font-medium">Findings / Notes</span>
                      <p className="text-sm mt-0.5 whitespace-pre-wrap">{consultForm.consultationNotes}</p>
                    </div>
                  )}
                  {admission.notes && !consultForm.consultationNotes && (
                    <div className="bg-blue-50/50 border border-blue-100 rounded p-2.5">
                      <span className="text-[10px] uppercase tracking-wider text-blue-500 font-medium">Admission Notes</span>
                      <p className="text-sm mt-0.5 whitespace-pre-wrap">{admission.notes}</p>
                    </div>
                  )}
                  {!admission.diagnosis && !consultForm.symptomsTitle && !consultForm.consultationNotes && !admission.notes && (
                    <p className="text-xs text-muted-foreground py-2">No symptoms or findings recorded</p>
                  )}

                  <div className="pt-3 mt-3 border-t">
                    <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium mb-2">Create Prescription</p>
                    <div className="grid grid-cols-2 gap-2">
                      <button className="flex flex-col items-center gap-1.5 p-3 rounded-lg border-2 border-dashed border-primary/30 bg-primary/5 hover:bg-primary/10 hover:border-primary/50 transition-colors cursor-pointer group" onClick={() => { setRxType("digital"); setRxDialogOpen(true); }}>
                        <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center group-hover:bg-primary/20 transition-colors">
                          <Monitor className="h-4 w-4 text-primary" />
                        </div>
                        <span className="text-[11px] font-medium text-primary">Digital Prescription</span>
                      </button>
                      <button className="flex flex-col items-center gap-1.5 p-3 rounded-lg border-2 border-dashed border-orange-300/50 bg-orange-50/50 hover:bg-orange-50 hover:border-orange-400/50 transition-colors cursor-pointer group" onClick={() => { setRxType("manual"); setRxDialogOpen(true); }}>
                        <div className="h-8 w-8 rounded-full bg-orange-100 flex items-center justify-center group-hover:bg-orange-200 transition-colors">
                          <Camera className="h-4 w-4 text-orange-600" />
                        </div>
                        <span className="text-[11px] font-medium text-orange-700">Manual Prescription</span>
                      </button>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2"><FileText className="h-4 w-4 text-primary" /> Edit Consultation Details</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs">Symptoms Type</Label>
                      <Select value={consultForm.symptomsType} onValueChange={(v) => setConsultForm((p) => ({ ...p, symptomsType: v }))}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select type" /></SelectTrigger>
                        <SelectContent>
                          {symptomsTypeOptions.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Symptoms Title</Label>
                      <Input className="h-8 text-xs" placeholder="e.g. Persistent headache" value={consultForm.symptomsTitle} onChange={(e) => setConsultForm((p) => ({ ...p, symptomsTitle: e.target.value }))} />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Symptoms Description</Label>
                    <Textarea placeholder="Onset, duration, severity..." className="min-h-[60px] resize-none text-xs" value={consultForm.symptomsDescription} onChange={(e) => setConsultForm((p) => ({ ...p, symptomsDescription: e.target.value }))} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Findings / Notes</Label>
                    <Textarea placeholder="Clinical observations..." className="min-h-[60px] resize-none text-xs" value={consultForm.consultationNotes} onChange={(e) => setConsultForm((p) => ({ ...p, consultationNotes: e.target.value }))} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs flex items-center gap-1"><AlertTriangle className="h-3 w-3 text-orange-500" /> Known Allergies</Label>
                    <Input className="h-8 text-xs" placeholder="e.g. Penicillin, Sulfa drugs..." value={consultForm.knownAllergies} onChange={(e) => setConsultForm((p) => ({ ...p, knownAllergies: e.target.value }))} />
                  </div>
                  <Button size="sm" className="w-full" onClick={() => {
                    updateAdmission.mutate(
                      { id: admissionId, data: { diagnosis: consultForm.symptomsTitle || admission.diagnosis, notes: consultForm.consultationNotes || admission.notes } },
                      { onSuccess: () => { toast({ title: "Consultation details saved" }); } }
                    );
                  }} disabled={updateAdmission.isPending}>
                    <Save className="mr-2 h-3.5 w-3.5" /> {updateAdmission.isPending ? "Saving..." : "Save Consultation Details"}
                  </Button>
                </CardContent>
              </Card>
            </div>

            <SectionHeader title="Prescriptions" icon={<FileText className="h-4 w-4 text-indigo-600" />} />
            {!prescriptions || prescriptions.length === 0 ? (
              <TableEmpty cols={6} headers={["Date", "Type", "Doctor", "Diagnosis", "Medicines", "Actions"]} />
            ) : (
              <div className="border rounded-md overflow-hidden">
                <table className="w-full text-sm">
                  <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
                    <th className="text-left py-2 px-3 font-medium">Date</th>
                    <th className="text-left py-2 px-3 font-medium">Type</th>
                    <th className="text-left py-2 px-3 font-medium">Doctor</th>
                    <th className="text-left py-2 px-3 font-medium">Diagnosis</th>
                    <th className="text-left py-2 px-3 font-medium">Medicines</th>
                    <th className="text-right py-2 px-3 font-medium">Actions</th>
                  </tr></thead>
                  <tbody>
                    {prescriptions.map((rx: any) => (
                      <tr key={rx.id} className="border-t">
                        <td className="py-2 px-3 text-xs">{format(new Date(rx.createdAt), "MMM d, yyyy")}</td>
                        <td className="py-2 px-3"><Badge variant="outline" className={`text-[10px] capitalize ${rx.prescriptionType === "digital" ? "bg-blue-50 text-blue-700 border-blue-200" : "bg-orange-50 text-orange-700 border-orange-200"}`}>{rx.prescriptionType || rx.type}</Badge></td>
                        <td className="py-2 px-3 text-xs">{rx.doctorName || "--"}</td>
                        <td className="py-2 px-3 text-xs">{rx.diagnosis || "--"}</td>
                        <td className="py-2 px-3 text-xs">{Array.isArray(rx.medications) ? (rx.medications as Array<{ name: string }>).map((m) => m.name).join(", ") : "--"}</td>
                        <td className="py-2 px-3 text-right">
                          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => printPrescription(rx, rxPrintOptions)}>
                            <Printer className="h-3.5 w-3.5" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <SectionHeader title="Medication" icon={<Pill className="h-4 w-4 text-green-600" />} />
            {!prescriptions || prescriptions.length === 0 ? (
              <TableEmpty cols={5} headers={["Date", "Medicine Name", "Dose", "Frequency", "Duration"]} />
            ) : (
              <div className="border rounded-md overflow-hidden">
                <table className="w-full text-sm">
                  <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
                    <th className="text-left py-2 px-3 font-medium">Date</th>
                    <th className="text-left py-2 px-3 font-medium">Medicine Name</th>
                    <th className="text-left py-2 px-3 font-medium">Dose</th>
                    <th className="text-left py-2 px-3 font-medium">Frequency</th>
                    <th className="text-left py-2 px-3 font-medium">Duration</th>
                  </tr></thead>
                  <tbody>
                    {prescriptions.flatMap((rx: any) =>
                      Array.isArray(rx.medications) ? (rx.medications as Array<{ name: string; dosage: string; frequency: string; duration: string }>).map((med, i) => (
                        <tr key={`${rx.id}-${i}`} className="border-t">
                          <td className="py-2 px-3 text-xs">{format(new Date(rx.createdAt), "MMM d, yyyy")}</td>
                          <td className="py-2 px-3 font-medium">{med.name}</td>
                          <td className="py-2 px-3">{med.dosage}</td>
                          <td className="py-2 px-3">{med.frequency}</td>
                          <td className="py-2 px-3">{med.duration}</td>
                        </tr>
                      )) : []
                    )}
                  </tbody>
                </table>
              </div>
            )}

            <SectionHeader title="Lab Investigation" icon={<Microscope className="h-4 w-4 text-teal-600" />} />
            {!labReports || labReports.length === 0 ? (
              <TableEmpty cols={5} headers={["Test Name", "Category", "Status", "Ordered", "Approved By"]} />
            ) : (
              <div className="border rounded-md overflow-hidden">
                <table className="w-full text-sm">
                  <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
                    <th className="text-left py-2 px-3 font-medium">Test Name</th>
                    <th className="text-left py-2 px-3 font-medium">Category</th>
                    <th className="text-left py-2 px-3 font-medium">Status</th>
                    <th className="text-left py-2 px-3 font-medium">Ordered</th>
                    <th className="text-left py-2 px-3 font-medium">Approved By</th>
                  </tr></thead>
                  <tbody>
                    {labReports.map((lr: any) => (
                      <tr key={lr.id} className="border-t">
                        <td className="py-2 px-3 font-medium">{lr.testName}</td>
                        <td className="py-2 px-3 text-xs">{lr.testCategory}</td>
                        <td className="py-2 px-3"><Badge variant="outline" className={`text-[10px] ${lr.status === "completed" ? "bg-green-50 text-green-700 border-green-200" : lr.status === "processing" ? "bg-blue-50 text-blue-700 border-blue-200" : "bg-amber-50 text-amber-700 border-amber-200"}`}>{lr.status}</Badge></td>
                        <td className="py-2 px-3 text-xs">{format(new Date(lr.orderedAt || lr.createdAt), "MMM d, yyyy")}</td>
                        <td className="py-2 px-3 text-xs">{lr.doctorName || "--"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <SectionHeader title="Operations / Procedures" icon={<Scissors className="h-4 w-4 text-purple-600" />} />
            <TableEmpty cols={5} headers={["Procedure Name", "Type", "Status", "Date", "Surgeon"]} />

            <SectionHeader title="Charges" icon={<DollarSign className="h-4 w-4 text-amber-600" />} />
            <div className="border rounded-md overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
                  <th className="text-left py-2 px-3 font-medium">Name</th>
                  <th className="text-left py-2 px-3 font-medium">Charge Type</th>
                  <th className="text-right py-2 px-3 font-medium">Amount</th>
                </tr></thead>
                <tbody>
                  <tr className="border-t">
                    <td className="py-2 px-3 font-medium">Bed Charges</td>
                    <td className="py-2 px-3">IPD</td>
                    <td className="py-2 px-3 text-right">--</td>
                  </tr>
                  <tr className="border-t">
                    <td className="py-2 px-3 font-medium">Consultation Fee</td>
                    <td className="py-2 px-3">IPD</td>
                    <td className="py-2 px-3 text-right">--</td>
                  </tr>
                  {labReports && labReports.length > 0 && (
                    <tr className="border-t">
                      <td className="py-2 px-3 font-medium">Lab Investigation ({labReports.length} test{labReports.length > 1 ? "s" : ""})</td>
                      <td className="py-2 px-3">Pathology / Radiology</td>
                      <td className="py-2 px-3 text-right">--</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <SectionHeader title="Payment" icon={<CreditCard className="h-4 w-4 text-violet-600" />} />
            <TableEmpty cols={4} headers={["Transaction ID", "Date", "Payment Mode", "Paid Amount"]} />

            <SectionHeader title="Timeline" icon={<Clock className="h-4 w-4 text-gray-600" />} />
            {!timeline || timeline.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4">No timeline events</p>
            ) : (
              <div className="relative pl-5">
                <div className="absolute left-[7px] top-1 bottom-1 w-px bg-border" />
                <div className="space-y-3">
                  {timeline.slice(0, 5).map((event: any, i: number) => {
                    let dateStr = "--";
                    try { dateStr = format(new Date(event.date || event.createdAt), "MMM d, yyyy h:mm a"); } catch {}
                    return (
                      <div key={i} className="relative flex gap-3 items-start">
                        <div className="absolute -left-[13px] top-1.5 h-2 w-2 rounded-full bg-primary border-2 border-background" />
                        <div>
                          <p className="text-xs text-muted-foreground">{dateStr}</p>
                          <p className="text-sm"><span className="font-medium capitalize">{(event.type || "").replace(/_/g, " ")}</span> -- {event.description}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </TabsContent>

          <TabsContent value="nurse-notes" className="mt-0 p-6 space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <FileText className="h-4 w-4" /> Nurse Notes
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <Textarea
                  placeholder="Add nurse observation notes..."
                  value={nurseNotes}
                  onChange={(e) => setNurseNotes(e.target.value)}
                  rows={5}
                />
                <div className="flex justify-end">
                  <Button size="sm" disabled={!nurseNotes.trim()}>
                    Save Note
                  </Button>
                </div>
                <Separator />
                <p className="text-sm text-muted-foreground text-center py-8">No nurse notes recorded yet</p>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="medication" className="mt-0 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold">Medication / Prescriptions</h3>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => { setRxType("digital"); setRxDialogOpen(true); }}>
                  <Pill className="mr-1.5 h-3.5 w-3.5" /> Digital Prescription
                </Button>
                <Button size="sm" variant="outline" onClick={() => { setRxType("manual"); setRxDialogOpen(true); }}>
                  <Pill className="mr-1.5 h-3.5 w-3.5" /> Manual Prescription
                </Button>
              </div>
            </div>
            <MedicationTable prescriptions={prescriptions || []} />
          </TabsContent>

          <TabsContent value="prescription" className="mt-0 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold">Prescriptions</h3>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => { setRxType("digital"); setRxDialogOpen(true); }}>
                  <Printer className="mr-1.5 h-3.5 w-3.5" /> Digital Prescription
                </Button>
                <Button size="sm" variant="outline" onClick={() => { setRxType("manual"); setRxDialogOpen(true); }}>
                  <Printer className="mr-1.5 h-3.5 w-3.5" /> Manual Prescription
                </Button>
              </div>
            </div>
            <PrescriptionList prescriptions={prescriptions || []} printOptions={rxPrintOptions} />
          </TabsContent>

          <TabsContent value="consultant" className="mt-0 p-6">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Stethoscope className="h-4 w-4" /> Consultant Register
                  </CardTitle>
                  <Button size="sm" variant="outline">Add Consultation</Button>
                </div>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Consultant</TableHead>
                      <TableHead>Specialty</TableHead>
                      <TableHead>Notes</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell colSpan={5} className="text-center text-sm text-muted-foreground py-8">No consultant visits recorded</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="lab-investigation" className="mt-0 p-6">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <FlaskConical className="h-4 w-4" /> Lab Investigation
                  </CardTitle>
                  <Button size="sm" variant="outline">Order Test</Button>
                </div>
              </CardHeader>
              <CardContent>
                {labReports && labReports.length > 0 ? (
                  <div className="space-y-3">
                    {labReports.map((lr: any) => {
                      const statusStyle = lr.status === "completed"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : lr.status === "processing"
                        ? "bg-blue-50 text-blue-700 border-blue-200"
                        : "bg-amber-50 text-amber-700 border-amber-200";
                      const pdfUrl = lr.remarks?.startsWith("PDF Report: ") ? lr.remarks.replace("PDF Report: ", "") : null;

                      return (
                        <div key={lr.id} className="border rounded-lg p-3">
                          <div className="flex items-center justify-between mb-1">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium">{lr.testName}</span>
                              <Badge variant="outline" className={`text-[10px] ${lr.testCategory === "pathology" ? "bg-violet-50 text-violet-700" : "bg-sky-50 text-sky-700"}`}>
                                {lr.testCategory}
                              </Badge>
                              <Badge variant="outline" className={`text-[10px] ${statusStyle}`}>
                                {lr.status}
                              </Badge>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] text-muted-foreground">
                                Ordered: {format(new Date(lr.orderedAt || lr.createdAt), "MMM d, yyyy HH:mm")}
                                {lr.completedAt && ` | Completed: ${format(new Date(lr.completedAt), "MMM d, yyyy HH:mm")}`}
                              </span>
                              {pdfUrl && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-6 text-[10px] gap-1"
                                  onClick={() => window.open(`/api${pdfUrl.startsWith("/api") ? pdfUrl.slice(4) : pdfUrl}`, "_blank")}
                                >
                                  <Printer className="h-3 w-3" />
                                  Print Report
                                </Button>
                              )}
                            </div>
                          </div>
                          {lr.results ? (
                            <div className="mt-2 bg-muted/30 rounded p-2">
                              <p className="text-[10px] font-medium text-muted-foreground mb-1">Results</p>
                              <div className="text-xs font-mono whitespace-pre-wrap">{lr.results}</div>
                            </div>
                          ) : (
                            <p className="text-xs text-muted-foreground mt-1">
                              {lr.status === "pending" ? "Awaiting sample collection" : lr.status === "processing" ? "Sample being processed in lab" : "No results available"}
                            </p>
                          )}
                          {lr.normalRange && (
                            <p className="text-[10px] text-muted-foreground mt-1">Reference: {lr.normalRange}</p>
                          )}
                          {lr.remarks && !lr.remarks.startsWith("PDF Report: ") && (
                            <div className="mt-1">
                              <span className="text-[10px] text-muted-foreground">Remarks: </span>
                              <span className="text-xs text-muted-foreground">{lr.remarks}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-8">No lab investigations</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="operations" className="mt-0 p-6">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Scissors className="h-4 w-4" /> Operations / Procedures
                  </CardTitle>
                  <Button size="sm" variant="outline">Schedule Operation</Button>
                </div>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Procedure Name</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Surgeon</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell colSpan={5} className="text-center text-sm text-muted-foreground py-8">No operations scheduled</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="charges" className="mt-0 p-6">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Receipt className="h-4 w-4" /> Charges
                  </CardTitle>
                  <Button size="sm" variant="outline">Add Charge</Button>
                </div>
              </CardHeader>
              <CardContent>
                {bills && bills.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Bill No</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Items</TableHead>
                        <TableHead>Total</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bills.map((bill: any) => (
                        <TableRow key={bill.id}>
                          <TableCell className="text-xs font-medium">{bill.billNumber}</TableCell>
                          <TableCell className="text-xs">{format(new Date(bill.createdAt), "MMM d, yyyy")}</TableCell>
                          <TableCell className="text-xs">{bill.items?.length || 0} items</TableCell>
                          <TableCell className="text-xs font-medium">Rs. {bill.totalAmount}</TableCell>
                          <TableCell><Badge variant="outline" className="text-xs capitalize">{bill.paymentStatus}</Badge></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-8">No charges recorded</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="payments" className="mt-0 p-6">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <CreditCard className="h-4 w-4" /> Payments
                  </CardTitle>
                  <a href="/billing"><Button size="sm" variant="outline">Go to Billing</Button></a>
                </div>
              </CardHeader>
              <CardContent>
                {bills && bills.length > 0 ? (
                  <>
                    <div className="grid grid-cols-3 gap-4 mb-6">
                      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-center">
                        <p className="text-xs text-blue-600 uppercase tracking-wide">Total Charges</p>
                        <p className="text-2xl font-bold text-blue-700">Rs. {bills.reduce((s: number, b: any) => s + (b.totalAmount || 0), 0)}</p>
                      </div>
                      <div className="bg-green-50 border border-green-200 rounded-lg p-4 text-center">
                        <p className="text-xs text-green-600 uppercase tracking-wide">Paid</p>
                        <p className="text-2xl font-bold text-green-700">Rs. {bills.reduce((s: number, b: any) => s + (b.paidAmount || 0), 0)}</p>
                      </div>
                      <div className="bg-orange-50 border border-orange-200 rounded-lg p-4 text-center">
                        <p className="text-xs text-orange-600 uppercase tracking-wide">Balance</p>
                        <p className="text-2xl font-bold text-orange-700">Rs. {bills.reduce((s: number, b: any) => s + (b.totalAmount || 0) - (b.paidAmount || 0), 0)}</p>
                      </div>
                    </div>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Bill No</TableHead>
                          <TableHead>Amount</TableHead>
                          <TableHead>Paid</TableHead>
                          <TableHead>Method</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {bills.map((bill: any) => (
                          <TableRow key={bill.id}>
                            <TableCell className="text-xs font-medium">{bill.billNumber}</TableCell>
                            <TableCell className="text-xs">Rs. {bill.totalAmount}</TableCell>
                            <TableCell className="text-xs">Rs. {bill.paidAmount || 0}</TableCell>
                            <TableCell className="text-xs capitalize">{bill.paymentMethod || "--"}</TableCell>
                            <TableCell><Badge variant="outline" className="text-xs capitalize">{bill.paymentStatus}</Badge></TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-8">No payments recorded</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="live-consultation" className="mt-0 p-6">
            <EmptySection icon={Video} message="No live consultations scheduled" />
          </TabsContent>

          <TabsContent value="bed-history" className="mt-0 p-6">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Bed className="h-4 w-4" /> Bed History
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Bed</TableHead>
                      <TableHead>Ward</TableHead>
                      <TableHead>Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {admission.bedNumber ? (
                      <TableRow>
                        <TableCell className="text-xs">{format(new Date(admission.admissionDate), "MMM d, yyyy h:mm a")}</TableCell>
                        <TableCell className="text-xs font-medium">{admission.bedNumber}</TableCell>
                        <TableCell className="text-xs">{admission.wardName}</TableCell>
                        <TableCell><Badge variant="outline" className="text-xs">Assigned</Badge></TableCell>
                      </TableRow>
                    ) : (
                      <TableRow>
                        <TableCell colSpan={4} className="text-center text-sm text-muted-foreground py-8">No bed history</TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="timeline" className="mt-0 p-6">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Clock className="h-4 w-4" /> Timeline
                </CardTitle>
              </CardHeader>
              <CardContent>
                {timeline && timeline.length > 0 ? (
                  <div className="space-y-4">
                    {timeline.map((event: any, idx: number) => {
                      let dateStr = "--";
                      try { dateStr = format(new Date(event.createdAt), "MMM d, yyyy h:mm a"); } catch {}
                      return (
                        <div key={idx} className="flex gap-3">
                          <div className="flex flex-col items-center">
                            <div className="h-2.5 w-2.5 rounded-full bg-primary mt-1.5" />
                            {idx < timeline.length - 1 && <div className="flex-1 w-px bg-border mt-1" />}
                          </div>
                          <div className="pb-4">
                            <p className="text-sm font-medium">{event.description || event.type}</p>
                            <p className="text-xs text-muted-foreground">{dateStr}</p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-8">No timeline events</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="treatment-history" className="mt-0 p-6">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <History className="h-4 w-4" /> Treatment History
                </CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Treatment</TableHead>
                      <TableHead>Doctor</TableHead>
                      <TableHead>Notes</TableHead>
                      <TableHead>Outcome</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell colSpan={5} className="text-center text-sm text-muted-foreground py-8">No treatment history</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="vitals" className="mt-0 p-6 space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Activity className="h-4 w-4" /> Vitals History
                  </CardTitle>
                  <Button size="sm" variant="outline">Record Vitals</Button>
                </div>
              </CardHeader>
              <CardContent>
                {vitals && vitals.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Temp</TableHead>
                        <TableHead>Pulse</TableHead>
                        <TableHead>BP</TableHead>
                        <TableHead>SpO2</TableHead>
                        <TableHead>Resp</TableHead>
                        <TableHead>Weight</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {vitals.map((v: any) => (
                        <TableRow key={v.id}>
                          <TableCell className="text-xs">{format(new Date(v.recordedAt || v.createdAt), "MMM d, yyyy h:mm a")}</TableCell>
                          <TableCell className="text-xs">{v.temperature ? `${v.temperature} F` : "--"}</TableCell>
                          <TableCell className="text-xs">{v.pulse ? `${v.pulse} bpm` : "--"}</TableCell>
                          <TableCell className="text-xs">{`${v.bloodPressureSystolic || "--"}/${v.bloodPressureDiastolic || "--"}`}</TableCell>
                          <TableCell className="text-xs">{v.oxygenSaturation ? `${v.oxygenSaturation}%` : "--"}</TableCell>
                          <TableCell className="text-xs">{v.respiratoryRate ? `${v.respiratoryRate}/min` : "--"}</TableCell>
                          <TableCell className="text-xs">{v.weight ? `${v.weight} kg` : "--"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-8">No vitals recorded</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {physioIpdEnabled && admissionId != null && admission?.patientId != null && (
            <TabsContent value="physiotherapy" className="mt-0 p-6">
              <IpdPhysioPanel
                admissionId={admissionId}
                patientId={admission.patientId}
                patientName={admission.patientName ?? undefined}
                onRequestReferral={() => setPhysioReferralOpen(true)}
              />
            </TabsContent>
          )}
        </ScrollArea>

        {physioIpdEnabled && admissionId != null && admission?.patientId != null && (
          <PhysioReferralModal
            open={physioReferralOpen}
            onOpenChange={setPhysioReferralOpen}
            patientId={admission.patientId}
            patientName={admission.patientName ?? undefined}
            ipdAdmissionId={admissionId}
            uhid={(admission as any).patientUhid ?? null}
            referringDoctorId={admission.doctorId ?? null}
            referringDept={admission.wardName ?? null}
            surgeryType={(admission as any).surgeryType ?? null}
            postOpDay={(admission as any).postOpDay ?? null}
            defaultDiagnosis={admission.diagnosis ?? null}
          />
        )}

        {admission && (
          <PrescriptionDialog
            open={rxDialogOpen}
            onOpenChange={setRxDialogOpen}
            prescriptionType={rxType}
            patientId={admission.patientId}
            doctorId={admission.doctorId}
            patientName={admission.patientName || ""}
            doctorName={admission.doctorName || ""}
            patientAge={patient?.dateOfBirth ? getAge(patient.dateOfBirth) : undefined}
            patientGender={patient?.gender || undefined}
            latestBP={vitals?.[0] ? `${vitals[0].bloodPressureSystolic || "--"}/${vitals[0].bloodPressureDiastolic || "--"}` : undefined}
            latestWeight={vitals?.[0]?.weight ? `${vitals[0].weight} kg` : undefined}
            admissionId={admissionId}
          />
        )}
      </Tabs>
    </div>
  );
}
