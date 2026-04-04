import { useState, useEffect } from "react";
import { useRoute, useLocation } from "wouter";
import {
  useListOpdQueue,
  useUpdateQueueEntry,
  useGetPatient,
  useGetPatientVitals,
  useGetPatientTimeline,
  useListOpdVisits,
  useListPrescriptions,
  useCreatePrescription,
  useListLabReports,
  useListAppointments,
  useListPathologyTests,
  useListRadiologyTests,
  useListBills,
  useCreateBill,
  getListOpdQueueQueryKey,
  getGetQueueStatsQueryKey,
  getListPrescriptionsQueryKey,
  getListLabReportsQueryKey,
  getListBillsQueryKey,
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
  Plus,
  Trash2,
  Printer,
  Download,
  Eye,
  Camera,
  Monitor,
  Bed,
  ArrowRightLeft,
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
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";

const esc = (str: string | null | undefined): string => {
  if (!str) return "";
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
};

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

  const { data: patient } = useGetPatient(patientId!, { query: { enabled: !!patientId } });
  const { data: vitals } = useGetPatientVitals(patientId!, { query: { enabled: !!patientId } });
  const { data: timeline } = useGetPatientTimeline(patientId!, { query: { enabled: !!patientId } });
  const { data: visits } = useListOpdVisits({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const { data: prescriptions } = useListPrescriptions({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const createPrescription = useCreatePrescription();
  const { data: labReports } = useListLabReports({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const { data: appointments } = useListAppointments({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const { data: pathologyTests } = useListPathologyTests();
  const { data: radiologyTests } = useListRadiologyTests();
  const { data: bills } = useListBills({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const createBill = useCreateBill();

  const [transferDialogOpen, setTransferDialogOpen] = useState(false);
  const [transferring, setTransferring] = useState(false);

  const [rxDialogOpen, setRxDialogOpen] = useState(false);
  const [rxType, setRxType] = useState<"digital" | "manual">("digital");
  const [rxHeaderNote, setRxHeaderNote] = useState("");
  const [rxFooterNote, setRxFooterNote] = useState("");
  const [rxDiagnosis, setRxDiagnosis] = useState("");
  const [rxSurgeryRec, setRxSurgeryRec] = useState("");
  const [rxMeds, setRxMeds] = useState<Array<{ category: string; name: string; dosage: string; frequency: string; duration: string; route: string; instructions: string }>>([]);
  const [rxPathologyTests, setRxPathologyTests] = useState<string[]>([]);
  const [rxRadiologyTests, setRxRadiologyTests] = useState<string[]>([]);
  const [rxNotifyTo, setRxNotifyTo] = useState<string[]>([]);
  const [rxViewId, setRxViewId] = useState<number | null>(null);

  const addMedRow = () => setRxMeds([...rxMeds, { category: "", name: "", dosage: "", frequency: "", duration: "", route: "oral", instructions: "" }]);
  const removeMedRow = (i: number) => setRxMeds(rxMeds.filter((_, idx) => idx !== i));
  const updateMedRow = (i: number, field: string, value: string) => {
    const updated = [...rxMeds];
    (updated[i] as any)[field] = value;
    setRxMeds(updated);
  };

  const resetRxForm = () => {
    setRxHeaderNote("");
    setRxFooterNote("");
    setRxDiagnosis("");
    setRxSurgeryRec("");
    setRxMeds([]);
    setRxPathologyTests([]);
    setRxRadiologyTests([]);
    setRxNotifyTo([]);
    setRxType("digital");
  };

  const handleSavePrescription = (andPrint: boolean) => {
    if (!entry) return;
    createPrescription.mutate(
      {
        data: {
          patientId: entry.patientId,
          doctorId: entry.doctorId,
          prescriptionType: rxType,
          medications: rxMeds.filter((m) => m.name),
          headerNote: rxHeaderNote || null,
          footerNote: rxFooterNote || null,
          diagnosis: rxDiagnosis || null,
          surgeryRecommendation: rxSurgeryRec || null,
          pathologyTests: rxPathologyTests.length > 0 ? rxPathologyTests : null,
          radiologyTests: rxRadiologyTests.length > 0 ? rxRadiologyTests : null,
          notifyTo: rxNotifyTo.length > 0 ? rxNotifyTo : null,
        },
      },
      {
        onSuccess: (data) => {
          queryClient.invalidateQueries({ queryKey: getListPrescriptionsQueryKey({ patientId: entry.patientId }) });
          queryClient.invalidateQueries({ queryKey: getListLabReportsQueryKey({ patientId: entry.patientId }) });
          toast({ title: `${rxType === "manual" ? "Manual" : "Digital"} prescription saved` });
          resetRxForm();
          setRxDialogOpen(false);
          if (andPrint) {
            setTimeout(() => handlePrintPrescription(data), 300);
          }
        },
      }
    );
  };

  const handlePrintPrescription = (rx: any) => {
    const printWindow = window.open("", "_blank");
    if (!printWindow) return;
    const meds = Array.isArray(rx.medications) ? rx.medications : [];
    printWindow.document.write(`
      <html><head><title>Prescription</title>
      <style>
        body { font-family: 'Segoe UI', sans-serif; padding: 40px; max-width: 800px; margin: 0 auto; color: #1a1a1a; }
        h1 { font-size: 20px; text-align: center; border-bottom: 2px solid #333; padding-bottom: 10px; }
        .patient-info { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 16px 0; font-size: 13px; }
        .patient-info span { color: #666; }
        .header-note, .footer-note { background: #f8f8f8; padding: 12px; border-radius: 4px; margin: 12px 0; font-size: 13px; }
        table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
        th { background: #f0f0f0; text-align: left; padding: 8px; font-weight: 600; border: 1px solid #ddd; }
        td { padding: 8px; border: 1px solid #ddd; }
        .section-title { font-size: 14px; font-weight: 600; margin: 20px 0 8px; text-transform: uppercase; color: #444; letter-spacing: 0.5px; }
        .tests { margin: 8px 0; font-size: 13px; }
        .tests li { margin: 4px 0; }
        .diagnosis { background: #f0f7ff; padding: 12px; border-radius: 4px; margin: 12px 0; font-size: 13px; }
        .footer { margin-top: 40px; display: flex; justify-content: space-between; font-size: 12px; color: #666; }
        .signature { margin-top: 60px; text-align: right; }
        .signature-line { border-top: 1px solid #333; width: 200px; margin-left: auto; padding-top: 4px; }
        @media print { body { padding: 20px; } }
      </style></head><body>
      <h1>MedCore HIMS -- Prescription</h1>
      <div class="patient-info">
        <div><span>Patient:</span> <strong>${esc(entry?.patientName)}</strong></div>
        <div><span>Date:</span> ${format(new Date(rx.createdAt || new Date()), "MMM d, yyyy")}</div>
        <div><span>MRN:</span> ${esc(entry?.patientMrn)}</div>
        <div><span>Doctor:</span> Dr. ${esc(entry?.doctorName)}</div>
        ${patient ? `<div><span>Age/Gender:</span> ${patient.dateOfBirth ? getAge(patient.dateOfBirth) : "--"} / ${esc(patient.gender) || "--"}</div>` : ""}
      </div>
      ${rx.headerNote ? `<div class="header-note">${esc(rx.headerNote)}</div>` : ""}
      ${rx.diagnosis ? `<div class="diagnosis"><strong>Diagnosis:</strong> ${esc(rx.diagnosis)}</div>` : ""}
      ${meds.length > 0 ? `
        <div class="section-title">Medications</div>
        <table>
          <thead><tr><th>#</th><th>Medicine</th><th>Dose</th><th>Frequency</th><th>Duration</th><th>Route</th><th>Instructions</th></tr></thead>
          <tbody>${meds.map((m: any, i: number) => `<tr><td>${i + 1}</td><td>${esc(m.name)}</td><td>${esc(m.dosage)}</td><td>${esc(m.frequency)}</td><td>${esc(m.duration)}</td><td>${esc(m.route)}</td><td>${esc(m.instructions) || "--"}</td></tr>`).join("")}</tbody>
        </table>` : ""}
      ${rx.pathologyTests?.length ? `<div class="section-title">Pathology Tests</div><ul class="tests">${rx.pathologyTests.map((t: string) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
      ${rx.radiologyTests?.length ? `<div class="section-title">Radiology Tests</div><ul class="tests">${rx.radiologyTests.map((t: string) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
      ${rx.surgeryRecommendation ? `<div class="section-title">Surgery Recommendation</div><p style="font-size:13px">${esc(rx.surgeryRecommendation)}</p>` : ""}
      ${rx.footerNote ? `<div class="footer-note">${esc(rx.footerNote)}</div>` : ""}
      <div class="signature"><div class="signature-line">Dr. ${esc(entry?.doctorName)}</div></div>
      <div class="footer"><span>Printed on ${format(new Date(), "MMM d, yyyy h:mm a")}</span><span>MedCore HIMS</span></div>
      </body></html>
    `);
    printWindow.document.close();
    printWindow.print();
  };

  const handlePrintBill = (billData?: any) => {
    const printWindow = window.open("", "_blank");
    if (!printWindow) return;
    const data = billData || { billNumber: "PREVIEW", items: [], subtotal: 0, totalAmount: 0, createdAt: new Date() };
    printWindow.document.write(`
      <html><head><title>Bill - ${data.billNumber}</title>
      <style>
        body { font-family: 'Segoe UI', sans-serif; padding: 40px; max-width: 800px; margin: 0 auto; color: #1a1a1a; }
        h1 { font-size: 20px; text-align: center; border-bottom: 2px solid #333; padding-bottom: 10px; }
        .info { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 16px 0; font-size: 13px; }
        .info span { color: #666; }
        table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
        th { background: #f0f0f0; text-align: left; padding: 8px; font-weight: 600; border: 1px solid #ddd; }
        td { padding: 8px; border: 1px solid #ddd; }
        .totals { text-align: right; margin: 16px 0; font-size: 13px; }
        .totals .total-row { font-weight: 700; font-size: 15px; border-top: 2px solid #333; padding-top: 8px; margin-top: 8px; }
        .footer { margin-top: 40px; text-align: center; font-size: 12px; color: #666; }
        @media print { body { padding: 20px; } }
      </style></head><body>
      <h1>MedCore HIMS -- Invoice</h1>
      <div class="info">
        <div><span>Bill No:</span> <strong>${esc(data.billNumber)}</strong></div>
        <div><span>Date:</span> ${format(new Date(data.createdAt), "MMM d, yyyy")}</div>
        <div><span>Patient:</span> ${esc(entry?.patientName)}</div>
        <div><span>MRN:</span> ${esc(entry?.patientMrn)}</div>
      </div>
      <table>
        <thead><tr><th>#</th><th>Description</th><th>Category</th><th>Qty</th><th>Unit Price</th><th>Amount</th></tr></thead>
        <tbody>${(data.items || []).map((it: any, i: number) => `<tr><td>${i + 1}</td><td>${esc(it.description)}</td><td>${esc(it.category)}</td><td>${it.quantity}</td><td>${it.unitPrice?.toFixed(2)}</td><td>${it.amount?.toFixed(2)}</td></tr>`).join("")}</tbody>
      </table>
      <div class="totals">
        <div>Subtotal: ${data.subtotal?.toFixed(2)}</div>
        ${data.discount ? `<div>Discount: -${data.discount.toFixed(2)}</div>` : ""}
        ${data.tax ? `<div>Tax: +${data.tax.toFixed(2)}</div>` : ""}
        <div class="total-row">Total: ${data.totalAmount?.toFixed(2)}</div>
      </div>
      <div class="footer">Thank you for choosing MedCore Hospital</div>
      </body></html>
    `);
    printWindow.document.close();
    printWindow.print();
  };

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

  const handleTransferToIPD = async () => {
    if (!queueId || !entry) return;
    setTransferring(true);
    try {
      const res = await fetch(`/api/opd/queue/${queueId}/transfer-to-ipd`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          diagnosis: consultForm.consultationNotes || entry.chiefComplaint || "",
          notes: consultForm.symptomsDescription || "",
        }),
      });
      if (!res.ok) throw new Error("Transfer failed");
      const data = await res.json();
      toast({ title: "Transferred to IPD", description: `${data.patientName} has been admitted to IPD (Admission #${data.admissionId})` });
      queryClient.invalidateQueries({ queryKey: getListOpdQueueQueryKey() });
      setTransferDialogOpen(false);
      navigate("/ipd");
    } catch {
      toast({ title: "Transfer failed", description: "Could not transfer patient to IPD", variant: "destructive" });
    } finally {
      setTransferring(false);
    }
  };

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
          <TabsContent value="overview" className="mt-0 p-6 space-y-6">
            <div className="grid grid-cols-3 gap-6">
              <Card className="col-span-2">
                <CardContent className="pt-5 pb-4">
                  <div className="flex gap-6">
                    <div className="h-24 w-24 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
                      <User className="h-10 w-10 text-muted-foreground/60" />
                    </div>
                    <div className="flex-1">
                      <h3 className="font-bold text-base mb-3">{entry.patientName}</h3>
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
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-3 mt-4 pt-4 border-t text-sm">
                    <InfoRow label="Case / OPD No" value={`#${entry.tokenNumber}`} />
                    <InfoRow label="MRN" value={entry.patientMrn} />
                    <InfoRow label="Consultant Doctor" value={`Dr. ${entry.doctorName}`} />
                    <InfoRow label="Check-in" value={format(new Date(entry.checkInTime), "MMM d, yyyy h:mm a")} />
                  </div>
                  <div className="mt-4 pt-4 border-t flex justify-end">
                    <Button variant="outline" size="sm" className="text-purple-700 border-purple-200 hover:bg-purple-50" onClick={() => setTransferDialogOpen(true)}>
                      <ArrowRightLeft className="mr-1.5 h-3.5 w-3.5" /> Transfer to IPD
                    </Button>
                  </div>
                </CardContent>
              </Card>

              <div className="space-y-3">
                {vitals && vitals.length > 0 ? (
                  <Card>
                    <CardHeader className="pb-2"><CardTitle className="text-sm">Latest Vitals</CardTitle></CardHeader>
                    <CardContent>
                      {vitals.slice(0, 1).map((v) => (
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

                {(entry.knownAllergies || patient?.allergies) && (
                  <Card className="border-orange-200 bg-orange-50/50">
                    <CardHeader className="pb-1"><CardTitle className="text-sm flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5 text-orange-500" /> Known Allergies</CardTitle></CardHeader>
                    <CardContent><p className="text-sm">{entry.knownAllergies || patient?.allergies}</p></CardContent>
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
                  {entry.chiefComplaint && (
                    <div className="bg-muted/40 rounded p-2.5">
                      <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">Chief Complaint</span>
                      <p className="text-sm mt-0.5">{entry.chiefComplaint}</p>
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
                  {!entry.chiefComplaint && !consultForm.symptomsTitle && !consultForm.consultationNotes && (
                    <p className="text-xs text-muted-foreground py-2">No symptoms or findings recorded</p>
                  )}

                  <div className="pt-3 mt-3 border-t">
                    <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium mb-2">Create Prescription</p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() => { setRxType("digital"); setRxDialogOpen(true); }}
                        className="flex flex-col items-center gap-1.5 p-3 rounded-lg border-2 border-dashed border-primary/30 bg-primary/5 hover:bg-primary/10 hover:border-primary/50 transition-colors cursor-pointer group"
                      >
                        <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center group-hover:bg-primary/20 transition-colors">
                          <Monitor className="h-4 w-4 text-primary" />
                        </div>
                        <span className="text-[11px] font-medium text-primary">Digital Prescription</span>
                      </button>
                      <button
                        onClick={() => { setRxType("manual"); setRxDialogOpen(true); }}
                        className="flex flex-col items-center gap-1.5 p-3 rounded-lg border-2 border-dashed border-orange-300/50 bg-orange-50/50 hover:bg-orange-50 hover:border-orange-400/50 transition-colors cursor-pointer group"
                      >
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
                        <SelectTrigger data-testid="select-symptoms-type" className="h-8 text-xs"><SelectValue placeholder="Select type" /></SelectTrigger>
                        <SelectContent>
                          {symptomsTypeOptions.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Symptoms Title</Label>
                      <Input data-testid="input-symptoms-title" className="h-8 text-xs" placeholder="e.g. Persistent headache" value={consultForm.symptomsTitle} onChange={(e) => setConsultForm((p) => ({ ...p, symptomsTitle: e.target.value }))} />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Symptoms Description</Label>
                    <Textarea data-testid="input-symptoms-description" placeholder="Onset, duration, severity..." className="min-h-[60px] resize-none text-xs" value={consultForm.symptomsDescription} onChange={(e) => setConsultForm((p) => ({ ...p, symptomsDescription: e.target.value }))} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Findings / Notes</Label>
                    <Textarea data-testid="input-consultation-notes" placeholder="Clinical observations..." className="min-h-[60px] resize-none text-xs" value={consultForm.consultationNotes} onChange={(e) => setConsultForm((p) => ({ ...p, consultationNotes: e.target.value }))} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs flex items-center gap-1"><AlertTriangle className="h-3 w-3 text-orange-500" /> Known Allergies</Label>
                    <Input data-testid="input-known-allergies" className="h-8 text-xs" placeholder="e.g. Penicillin, Sulfa drugs..." value={consultForm.knownAllergies} onChange={(e) => setConsultForm((p) => ({ ...p, knownAllergies: e.target.value }))} />
                  </div>
                  <Button onClick={handleSave} disabled={updateQueueEntry.isPending} size="sm" className="w-full" data-testid="button-save-consultation">
                    <Save className="mr-2 h-3.5 w-3.5" /> {updateQueueEntry.isPending ? "Saving..." : "Save Consultation Details"}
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
                    {prescriptions.map((rx) => (
                      <tr key={rx.id} className="border-t">
                        <td className="py-2 px-3 text-xs">{format(new Date(rx.createdAt), "MMM d, yyyy")}</td>
                        <td className="py-2 px-3"><Badge variant="outline" className={`text-[10px] capitalize ${rx.prescriptionType === "digital" ? "bg-blue-50 text-blue-700 border-blue-200" : "bg-orange-50 text-orange-700 border-orange-200"}`}>{rx.prescriptionType}</Badge></td>
                        <td className="py-2 px-3 text-xs">{rx.doctorName || "--"}</td>
                        <td className="py-2 px-3 text-xs">{rx.diagnosis || "--"}</td>
                        <td className="py-2 px-3 text-xs">{Array.isArray(rx.medications) ? (rx.medications as Array<{ name: string }>).map((m) => m.name).join(", ") : "--"}</td>
                        <td className="py-2 px-3 text-right">
                          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => handlePrintPrescription(rx)}>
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
              <TableEmpty cols={5} headers={["Date", "Medicine Name", "Dose", "Time", "Remark"]} />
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
                    {prescriptions.flatMap((rx) =>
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
                    {labReports.map((lr) => (
                      <tr key={lr.id} className="border-t">
                        <td className="py-2 px-3 font-medium">{lr.testName}</td>
                        <td className="py-2 px-3 text-xs">{lr.testCategory}</td>
                        <td className="py-2 px-3"><Badge variant="outline" className={`text-[10px] ${lr.status === "completed" ? "bg-green-50 text-green-700 border-green-200" : lr.status === "processing" ? "bg-blue-50 text-blue-700 border-blue-200" : "bg-amber-50 text-amber-700 border-amber-200"}`}>{lr.status}</Badge></td>
                        <td className="py-2 px-3 text-xs">{format(new Date(lr.orderedAt), "MMM d, yyyy")}</td>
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
                    <td className="py-2 px-3 font-medium">Consultation Fee</td>
                    <td className="py-2 px-3">OPD</td>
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
                  {timeline.slice(0, 5).map((event, i) => (
                    <div key={i} className="relative flex gap-3 items-start">
                      <div className="absolute -left-[13px] top-1.5 h-2 w-2 rounded-full bg-primary border-2 border-background" />
                      <div>
                        <p className="text-xs text-muted-foreground">{format(new Date(event.date), "MMM d, yyyy h:mm a")}</p>
                        <p className="text-sm"><span className="font-medium capitalize">{event.type.replace(/_/g, " ")}</span> -- {event.description}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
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

          <Dialog open={rxDialogOpen} onOpenChange={(open) => { setRxDialogOpen(open); if (!open) resetRxForm(); }}>
            <DialogContent className="max-w-[900px] max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                      <DialogTitle>
                        {rxType === "digital" ? "Add Digital Prescription" : "Add Manual Prescription"}
                      </DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 pt-2">
                      <div className="bg-muted/30 rounded-lg p-3 text-sm grid grid-cols-4 gap-3">
                        <div><span className="text-muted-foreground text-xs block">Patient</span><span className="font-medium">{entry.patientName}</span></div>
                        <div><span className="text-muted-foreground text-xs block">Age/Gender</span><span className="font-medium">{patient?.dateOfBirth ? getAge(patient.dateOfBirth) : "--"} / {patient?.gender || "--"}</span></div>
                        <div><span className="text-muted-foreground text-xs block">BP</span><span className="font-medium">{vitals?.[0]?.bloodPressureSystolic || "--"}/{vitals?.[0]?.bloodPressureDiastolic || "--"}</span></div>
                        <div><span className="text-muted-foreground text-xs block">Weight</span><span className="font-medium">{vitals?.[0]?.weight || "--"} kg</span></div>
                      </div>

                      <div className="grid grid-cols-3 gap-4">
                        <div className="col-span-2 space-y-4">
                          <div className="space-y-1">
                            <Label className="text-xs font-medium">Header Note</Label>
                            <Textarea placeholder="Header note..." className="min-h-[50px] resize-none text-xs" value={rxHeaderNote} onChange={(e) => setRxHeaderNote(e.target.value)} />
                          </div>

                          <div>
                            <div className="flex items-center justify-between mb-2">
                              <Label className="text-xs font-medium">Medicines</Label>
                              <Button size="sm" variant="outline" className="h-6 text-[10px] px-2" onClick={addMedRow}><Plus className="h-3 w-3 mr-1" /> Add Medicine</Button>
                            </div>
                            {rxMeds.length > 0 ? (
                              <div className="border rounded-md overflow-hidden">
                                <table className="w-full text-xs">
                                  <thead><tr className="bg-muted/40">
                                    <th className="text-left py-1.5 px-2 font-medium">Category</th>
                                    <th className="text-left py-1.5 px-2 font-medium">Medicine</th>
                                    <th className="text-left py-1.5 px-2 font-medium">Dose</th>
                                    <th className="text-left py-1.5 px-2 font-medium">Interval</th>
                                    <th className="text-left py-1.5 px-2 font-medium">Duration</th>
                                    <th className="text-left py-1.5 px-2 font-medium">Instruction</th>
                                    <th className="w-8"></th>
                                  </tr></thead>
                                  <tbody>
                                    {rxMeds.map((med, i) => (
                                      <tr key={i} className="border-t">
                                        <td className="p-1"><Input className="h-7 text-xs" placeholder="Tablet" value={med.category} onChange={(e) => updateMedRow(i, "category", e.target.value)} /></td>
                                        <td className="p-1"><Input className="h-7 text-xs" placeholder="Medicine name" value={med.name} onChange={(e) => updateMedRow(i, "name", e.target.value)} /></td>
                                        <td className="p-1"><Input className="h-7 text-xs" placeholder="500mg" value={med.dosage} onChange={(e) => updateMedRow(i, "dosage", e.target.value)} /></td>
                                        <td className="p-1">
                                          <Select value={med.frequency} onValueChange={(v) => updateMedRow(i, "frequency", v)}>
                                            <SelectTrigger className="h-7 text-xs"><SelectValue placeholder="Select" /></SelectTrigger>
                                            <SelectContent>
                                              <SelectItem value="once_daily">Once Daily</SelectItem>
                                              <SelectItem value="twice_daily">Twice Daily</SelectItem>
                                              <SelectItem value="thrice_daily">Thrice Daily</SelectItem>
                                              <SelectItem value="four_times">4 Times/Day</SelectItem>
                                              <SelectItem value="every_6hrs">Every 6 hrs</SelectItem>
                                              <SelectItem value="every_8hrs">Every 8 hrs</SelectItem>
                                              <SelectItem value="before_meals">Before Meals</SelectItem>
                                              <SelectItem value="after_meals">After Meals</SelectItem>
                                              <SelectItem value="bedtime">At Bedtime</SelectItem>
                                              <SelectItem value="sos">SOS</SelectItem>
                                              <SelectItem value="stat">STAT</SelectItem>
                                            </SelectContent>
                                          </Select>
                                        </td>
                                        <td className="p-1">
                                          <Select value={med.duration} onValueChange={(v) => updateMedRow(i, "duration", v)}>
                                            <SelectTrigger className="h-7 text-xs"><SelectValue placeholder="Select" /></SelectTrigger>
                                            <SelectContent>
                                              <SelectItem value="1_day">1 Day</SelectItem>
                                              <SelectItem value="3_days">3 Days</SelectItem>
                                              <SelectItem value="5_days">5 Days</SelectItem>
                                              <SelectItem value="7_days">7 Days</SelectItem>
                                              <SelectItem value="10_days">10 Days</SelectItem>
                                              <SelectItem value="14_days">14 Days</SelectItem>
                                              <SelectItem value="1_month">1 Month</SelectItem>
                                              <SelectItem value="2_months">2 Months</SelectItem>
                                              <SelectItem value="3_months">3 Months</SelectItem>
                                              <SelectItem value="continuous">Continuous</SelectItem>
                                            </SelectContent>
                                          </Select>
                                        </td>
                                        <td className="p-1"><Input className="h-7 text-xs" placeholder="Instructions" value={med.instructions} onChange={(e) => updateMedRow(i, "instructions", e.target.value)} /></td>
                                        <td className="p-1"><Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => removeMedRow(i)}><Trash2 className="h-3 w-3 text-destructive" /></Button></td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            ) : (
                              <div className="border rounded-md p-4 text-center text-xs text-muted-foreground">Click "Add Medicine" to start prescribing</div>
                            )}
                          </div>

                          <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1">
                              <Label className="text-xs font-medium">Surgery Recommendations</Label>
                              <Input className="h-8 text-xs" placeholder="Select or type recommendation" value={rxSurgeryRec} onChange={(e) => setRxSurgeryRec(e.target.value)} />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs font-medium">Diagnosis</Label>
                              <Input className="h-8 text-xs" placeholder="Enter diagnosis" value={rxDiagnosis} onChange={(e) => setRxDiagnosis(e.target.value)} />
                            </div>
                          </div>

                          <div className="space-y-1">
                            <Label className="text-xs font-medium">Footer Note</Label>
                            <Textarea placeholder="Footer note / instructions for patient..." className="min-h-[50px] resize-none text-xs" value={rxFooterNote} onChange={(e) => setRxFooterNote(e.target.value)} />
                          </div>
                        </div>

                        <div className="space-y-4">
                          <div className="space-y-2">
                            <Label className="text-xs font-medium">Pathology</Label>
                            <div className="border rounded-md p-2 max-h-[120px] overflow-y-auto space-y-1">
                              {pathologyTests?.slice(0, 15).map((t) => (
                                <label key={t.id} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5">
                                  <Checkbox
                                    checked={rxPathologyTests.includes(t.testName)}
                                    onCheckedChange={(checked) => {
                                      if (checked) setRxPathologyTests([...rxPathologyTests, t.testName]);
                                      else setRxPathologyTests(rxPathologyTests.filter((n) => n !== t.testName));
                                    }}
                                  />
                                  {t.testName}
                                </label>
                              ))}
                            </div>
                          </div>

                          <div className="space-y-2">
                            <Label className="text-xs font-medium">Radiology</Label>
                            <div className="border rounded-md p-2 max-h-[120px] overflow-y-auto space-y-1">
                              {radiologyTests?.slice(0, 15).map((t) => (
                                <label key={t.id} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5">
                                  <Checkbox
                                    checked={rxRadiologyTests.includes(t.testName)}
                                    onCheckedChange={(checked) => {
                                      if (checked) setRxRadiologyTests([...rxRadiologyTests, t.testName]);
                                      else setRxRadiologyTests(rxRadiologyTests.filter((n) => n !== t.testName));
                                    }}
                                  />
                                  {t.testName}
                                </label>
                              ))}
                            </div>
                          </div>

                          <div className="space-y-2">
                            <Label className="text-xs font-medium">Notification To</Label>
                            <div className="border rounded-md p-2 space-y-1">
                              {["Admin", "Accountant", "Doctor", "Pharmacist", "Pathologist", "Radiologist", "Receptionist", "Nurse"].map((role) => (
                                <label key={role} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5">
                                  <Checkbox
                                    checked={rxNotifyTo.includes(role)}
                                    onCheckedChange={(checked) => {
                                      if (checked) setRxNotifyTo([...rxNotifyTo, role]);
                                      else setRxNotifyTo(rxNotifyTo.filter((r) => r !== role));
                                    }}
                                  />
                                  {role}
                                </label>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="flex justify-end gap-2 pt-2 border-t">
                        <Button variant="outline" size="sm" onClick={() => handleSavePrescription(true)} disabled={createPrescription.isPending}>
                          <Printer className="mr-1.5 h-3.5 w-3.5" /> Save & Print
                        </Button>
                        <Button size="sm" onClick={() => handleSavePrescription(false)} disabled={createPrescription.isPending}>
                          <Save className="mr-1.5 h-3.5 w-3.5" /> {createPrescription.isPending ? "Saving..." : "Save"}
                        </Button>
                      </div>
                    </div>
            </DialogContent>
          </Dialog>

          <Dialog open={transferDialogOpen} onOpenChange={setTransferDialogOpen}>
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <ArrowRightLeft className="h-5 w-5 text-purple-600" /> Transfer to IPD
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4 pt-2">
                <div className="bg-purple-50 border border-purple-100 rounded-lg p-4">
                  <p className="text-sm font-medium text-purple-900">Transfer {entry?.patientName} to Inpatient Department?</p>
                  <p className="text-xs text-purple-700 mt-1">All medical records from this consultation (prescriptions, lab reports, vitals, and clinical notes) will be linked to the new IPD admission.</p>
                </div>
                <div className="text-xs text-muted-foreground space-y-1">
                  <p><span className="font-medium">Patient:</span> {entry?.patientName}</p>
                  <p><span className="font-medium">Doctor:</span> Dr. {entry?.doctorName}</p>
                  <p><span className="font-medium">Chief Complaint:</span> {entry?.chiefComplaint || "--"}</p>
                  {consultForm.consultationNotes && <p><span className="font-medium">Notes:</span> {consultForm.consultationNotes}</p>}
                </div>
                <div className="flex justify-end gap-2 pt-2 border-t">
                  <Button variant="outline" size="sm" onClick={() => setTransferDialogOpen(false)}>Cancel</Button>
                  <Button size="sm" className="bg-purple-600 hover:bg-purple-700" onClick={handleTransferToIPD} disabled={transferring}>
                    <Bed className="mr-1.5 h-3.5 w-3.5" /> {transferring ? "Transferring..." : "Confirm Transfer"}
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>

          <TabsContent value="medication" className="mt-0 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold">Medication / Prescriptions</h3>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => { setRxType("digital"); setRxDialogOpen(true); }}>
                  <Plus className="mr-1.5 h-3.5 w-3.5" /> Digital Prescription
                </Button>
                <Button size="sm" variant="outline" onClick={() => { setRxType("manual"); setRxDialogOpen(true); }}>
                  <Plus className="mr-1.5 h-3.5 w-3.5" /> Manual Prescription
                </Button>
              </div>
            </div>

            {!prescriptions || prescriptions.length === 0 ? (
              <EmptyState icon={<Pill className="h-8 w-8" />} text="No prescriptions on record" />
            ) : (
              <div className="space-y-3">
                {prescriptions.map((rx) => (
                  <Card key={rx.id}>
                    <CardContent className="py-4">
                      <div className="flex justify-between items-start mb-2">
                        <div className="flex items-center gap-2">
                          <p className="font-medium text-sm">{format(new Date(rx.createdAt), "MMM d, yyyy h:mm a")}</p>
                          <Badge variant="outline" className="text-[10px] capitalize">{rx.prescriptionType}</Badge>
                        </div>
                        <div className="flex items-center gap-2">
                          <p className="text-xs text-muted-foreground">Dr. {rx.doctorName}</p>
                          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => handlePrintPrescription(rx)}>
                            <Printer className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                      {rx.diagnosis && <p className="text-sm mb-2"><span className="text-muted-foreground">Diagnosis:</span> {rx.diagnosis}</p>}
                      {rx.headerNote && <div className="bg-muted/30 rounded p-2 text-xs mb-2">{rx.headerNote}</div>}
                      {Array.isArray(rx.medications) && rx.medications.length > 0 && (
                        <div className="border rounded-md overflow-hidden mb-2">
                          <table className="w-full text-xs">
                            <thead><tr className="bg-muted/40">
                              <th className="text-left py-1.5 px-2 font-medium">Medicine</th>
                              <th className="text-left py-1.5 px-2 font-medium">Dose</th>
                              <th className="text-left py-1.5 px-2 font-medium">Frequency</th>
                              <th className="text-left py-1.5 px-2 font-medium">Duration</th>
                              <th className="text-left py-1.5 px-2 font-medium">Route</th>
                            </tr></thead>
                            <tbody>
                              {(rx.medications as Array<{ name: string; dosage: string; frequency: string; duration: string; route: string }>).map((med, i) => (
                                <tr key={i} className="border-t">
                                  <td className="py-1.5 px-2 font-medium">{med.name}</td>
                                  <td className="py-1.5 px-2">{med.dosage}</td>
                                  <td className="py-1.5 px-2">{med.frequency?.replace(/_/g, " ")}</td>
                                  <td className="py-1.5 px-2">{med.duration?.replace(/_/g, " ")}</td>
                                  <td className="py-1.5 px-2">{med.route}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {rx.pathologyTests && (rx.pathologyTests as string[]).length > 0 && (
                        <div className="text-xs mb-1"><span className="text-muted-foreground">Pathology:</span> {(rx.pathologyTests as string[]).join(", ")}</div>
                      )}
                      {rx.radiologyTests && (rx.radiologyTests as string[]).length > 0 && (
                        <div className="text-xs mb-1"><span className="text-muted-foreground">Radiology:</span> {(rx.radiologyTests as string[]).join(", ")}</div>
                      )}
                      {rx.surgeryRecommendation && <div className="text-xs"><span className="text-muted-foreground">Surgery:</span> {rx.surgeryRecommendation}</div>}
                      {rx.footerNote && <div className="bg-muted/30 rounded p-2 text-xs mt-2">{rx.footerNote}</div>}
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
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold">Charges & Billing</h3>
              <Button size="sm" onClick={() => {
                if (!entry) return;
                const items: Array<{ description: string; category: string; quantity: number; unitPrice: number; amount: number }> = [
                  { description: "Consultation Fee", category: "OPD", quantity: 1, unitPrice: 500, amount: 500 },
                ];
                if (labReports && labReports.length > 0) {
                  labReports.forEach((lr) => {
                    items.push({ description: lr.testName, category: lr.testCategory, quantity: 1, unitPrice: 300, amount: 300 });
                  });
                }
                const subtotal = items.reduce((s, it) => s + it.amount, 0);
                createBill.mutate(
                  { data: { patientId: entry.patientId, billType: "opd", items, subtotal, totalAmount: subtotal } },
                  {
                    onSuccess: (data) => {
                      queryClient.invalidateQueries({ queryKey: getListBillsQueryKey({ patientId: entry.patientId }) });
                      toast({ title: "Bill generated" });
                      handlePrintBill(data);
                    },
                  }
                );
              }} disabled={createBill.isPending}>
                <Printer className="mr-1.5 h-3.5 w-3.5" /> Generate & Print Bill
              </Button>
            </div>

            {!bills || bills.length === 0 ? (
              <div className="space-y-3">
                <Card>
                  <CardContent className="py-4">
                    <div className="flex justify-between items-center">
                      <div>
                        <p className="font-medium text-sm">Consultation Fee</p>
                        <p className="text-xs text-muted-foreground">Dr. {entry.doctorName}</p>
                      </div>
                      <span className="font-semibold">500.00</span>
                    </div>
                  </CardContent>
                </Card>
                {labReports && labReports.length > 0 && labReports.map((lr) => (
                  <Card key={lr.id}>
                    <CardContent className="py-4">
                      <div className="flex justify-between items-center">
                        <div>
                          <p className="font-medium text-sm">{lr.testName}</p>
                          <p className="text-xs text-muted-foreground capitalize">{lr.testCategory}</p>
                        </div>
                        <span className="font-semibold">300.00</span>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            ) : (
              <div className="space-y-3">
                {bills.map((bill) => (
                  <Card key={bill.id}>
                    <CardContent className="py-4">
                      <div className="flex justify-between items-start mb-3">
                        <div>
                          <p className="font-medium text-sm">{bill.billNumber}</p>
                          <p className="text-xs text-muted-foreground">{format(new Date(bill.createdAt), "MMM d, yyyy h:mm a")}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className={`text-[10px] capitalize ${bill.paymentStatus === "paid" ? "bg-green-50 text-green-700 border-green-200" : bill.paymentStatus === "partial" ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-red-50 text-red-700 border-red-200"}`}>
                            {bill.paymentStatus}
                          </Badge>
                          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => handlePrintBill(bill)}>
                            <Printer className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                      <div className="border rounded-md overflow-hidden">
                        <table className="w-full text-xs">
                          <thead><tr className="bg-muted/40">
                            <th className="text-left py-1.5 px-2 font-medium">Description</th>
                            <th className="text-left py-1.5 px-2 font-medium">Category</th>
                            <th className="text-right py-1.5 px-2 font-medium">Amount</th>
                          </tr></thead>
                          <tbody>
                            {(bill.items as Array<{ description: string; category: string; amount: number }>).map((it, i) => (
                              <tr key={i} className="border-t">
                                <td className="py-1.5 px-2">{it.description}</td>
                                <td className="py-1.5 px-2">{it.category}</td>
                                <td className="py-1.5 px-2 text-right">{it.amount?.toFixed(2)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="flex justify-end mt-2">
                        <p className="text-sm font-semibold">Total: {bill.totalAmount?.toFixed(2)}</p>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="payments" className="mt-0 p-6">
            <h3 className="text-lg font-semibold mb-4">Payments</h3>
            {!bills || bills.length === 0 ? (
              <EmptyState icon={<CreditCard className="h-8 w-8" />} text="No bills generated yet. Generate a bill from the Charges tab first." />
            ) : (
              <div className="space-y-3">
                {bills.map((bill) => (
                  <Card key={bill.id}>
                    <CardContent className="py-4">
                      <div className="flex justify-between items-center">
                        <div>
                          <p className="font-medium text-sm">{bill.billNumber}</p>
                          <p className="text-xs text-muted-foreground">{format(new Date(bill.createdAt), "MMM d, yyyy")}</p>
                        </div>
                        <div className="text-right">
                          <p className="text-sm font-semibold">{bill.totalAmount?.toFixed(2)}</p>
                          <Badge variant="outline" className={`text-[10px] capitalize ${bill.paymentStatus === "paid" ? "bg-green-50 text-green-700 border-green-200" : "bg-amber-50 text-amber-700 border-amber-200"}`}>
                            {bill.paymentStatus}
                          </Badge>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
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

function EmptyState({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
      <div className="opacity-40 mb-3">{icon}</div>
      <p className="text-sm">{text}</p>
    </div>
  );
}
