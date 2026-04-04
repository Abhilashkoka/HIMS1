import { useState } from "react";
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
import { useQueryClient } from "@tanstack/react-query";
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
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

const tabTriggerClass = "rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-3 text-xs";

function InfoRow({ label, value }: { label: string; value?: string | number | null }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-medium text-sm">{value ?? "--"}</p>
    </div>
  );
}

function VitalChip({ label, value, unit, color }: { label: string; value: string | number | null | undefined; unit?: string; color: string }) {
  const colorMap: Record<string, string> = {
    red: "bg-red-50 text-red-700 border-red-200",
    pink: "bg-pink-50 text-pink-700 border-pink-200",
    orange: "bg-orange-50 text-orange-700 border-orange-200",
    teal: "bg-teal-50 text-teal-700 border-teal-200",
    cyan: "bg-cyan-50 text-cyan-700 border-cyan-200",
    gray: "bg-gray-50 text-gray-700 border-gray-200",
    blue: "bg-blue-50 text-blue-700 border-blue-200",
    green: "bg-green-50 text-green-700 border-green-200",
    purple: "bg-purple-50 text-purple-700 border-purple-200",
  };
  return (
    <div className={`border rounded-lg px-3 py-2 ${colorMap[color] || colorMap.gray}`}>
      <p className="text-[10px] uppercase tracking-wide opacity-70">{label}</p>
      <p className="text-sm font-bold">{value ?? "--"}{unit && value ? ` ${unit}` : ""}</p>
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

  const { data: admission, isLoading } = useGetIpdAdmission(admissionId!, { query: { enabled: !!admissionId } });
  const patientId = admission?.patientId;

  const { data: patient } = useGetPatient(patientId!, { query: { enabled: !!patientId } });
  const { data: vitals } = useGetPatientVitals(patientId!, { query: { enabled: !!patientId } });
  const { data: timeline } = useGetPatientTimeline(patientId!, { query: { enabled: !!patientId } });
  const { data: prescriptions } = useListPrescriptions({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const { data: labReports } = useListLabReports({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const { data: bills } = useListBills({ patientId: patientId! }, { query: { enabled: !!patientId } });
  const updateAdmission = useUpdateIpdAdmission();

  const [nurseNotes, setNurseNotes] = useState("");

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

  const latestVitals = vitals && vitals.length > 0 ? vitals[0] : null;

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
                  Bed {admission.bedNumber || "Unassigned"} ({admission.wardName || "N/A"}) | Dr. {admission.doctorName} | Admitted: {format(new Date(admission.admissionDate), "MMM d, yyyy")}
                </p>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge className={admission.status === "admitted" ? "bg-green-600 text-white" : admission.status === "discharged" ? "bg-gray-400 text-white" : ""}>
              {admission.status}
            </Badge>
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
          <TabsList className="h-10 bg-transparent gap-0 p-0 w-max">
            <TabsTrigger value="overview" className={tabTriggerClass}><Clipboard className="h-3.5 w-3.5 mr-1" />Overview</TabsTrigger>
            <TabsTrigger value="nurse-notes" className={tabTriggerClass}><FileText className="h-3.5 w-3.5 mr-1" />Nurse Notes</TabsTrigger>
            <TabsTrigger value="medication" className={tabTriggerClass}><Pill className="h-3.5 w-3.5 mr-1" />Medication</TabsTrigger>
            <TabsTrigger value="prescription" className={tabTriggerClass}><Printer className="h-3.5 w-3.5 mr-1" />Prescription</TabsTrigger>
            <TabsTrigger value="consultant" className={tabTriggerClass}><Stethoscope className="h-3.5 w-3.5 mr-1" />Consultant Register</TabsTrigger>
            <TabsTrigger value="lab-investigation" className={tabTriggerClass}><FlaskConical className="h-3.5 w-3.5 mr-1" />Lab Investigation</TabsTrigger>
            <TabsTrigger value="operations" className={tabTriggerClass}><Scissors className="h-3.5 w-3.5 mr-1" />Operations</TabsTrigger>
            <TabsTrigger value="charges" className={tabTriggerClass}><Receipt className="h-3.5 w-3.5 mr-1" />Charges</TabsTrigger>
            <TabsTrigger value="payments" className={tabTriggerClass}><CreditCard className="h-3.5 w-3.5 mr-1" />Payments</TabsTrigger>
            <TabsTrigger value="live-consultation" className={tabTriggerClass}><Video className="h-3.5 w-3.5 mr-1" />Live Consultation</TabsTrigger>
            <TabsTrigger value="bed-history" className={tabTriggerClass}><Bed className="h-3.5 w-3.5 mr-1" />Bed History</TabsTrigger>
            <TabsTrigger value="timeline" className={tabTriggerClass}><Clock className="h-3.5 w-3.5 mr-1" />Timeline</TabsTrigger>
            <TabsTrigger value="treatment-history" className={tabTriggerClass}><History className="h-3.5 w-3.5 mr-1" />Treatment History</TabsTrigger>
            <TabsTrigger value="vitals" className={tabTriggerClass}><Activity className="h-3.5 w-3.5 mr-1" />Vitals</TabsTrigger>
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
                      <h2 className="text-xl font-bold">{admission.patientName}</h2>
                      <div className="grid grid-cols-3 gap-4 mt-3 text-sm">
                        <InfoRow label="Gender" value={patient?.gender} />
                        <InfoRow label="Age" value={patient?.dateOfBirth ? `${Math.floor((Date.now() - new Date(patient.dateOfBirth).getTime()) / 31557600000)} years` : null} />
                        <InfoRow label="Blood Group" value={patient?.bloodGroup} />
                        <InfoRow label="Phone" value={patient?.phone} />
                        <InfoRow label="Email" value={patient?.email} />
                        <InfoRow label="Address" value={patient?.address} />
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-3 mt-4 pt-4 border-t text-sm">
                    <InfoRow label="Admission ID" value={`#${admission.id}`} />
                    <InfoRow label="Bed" value={admission.bedNumber ? `${admission.bedNumber} (${admission.wardName})` : "Unassigned"} />
                    <InfoRow label="Attending Doctor" value={`Dr. ${admission.doctorName}`} />
                    <InfoRow label="Admitted" value={format(new Date(admission.admissionDate), "MMM d, yyyy h:mm a")} />
                  </div>
                  {admission.diagnosis && (
                    <div className="mt-4 pt-4 border-t">
                      <p className="text-xs text-muted-foreground">Diagnosis</p>
                      <p className="text-sm font-medium mt-1">{admission.diagnosis}</p>
                    </div>
                  )}
                  {admission.notes && (
                    <div className="mt-3">
                      <p className="text-xs text-muted-foreground">Notes</p>
                      <p className="text-sm mt-1">{admission.notes}</p>
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Activity className="h-4 w-4" /> Latest Vitals
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {latestVitals ? (
                    <div className="grid grid-cols-2 gap-2">
                      <VitalChip label="Temperature" value={latestVitals.temperature} unit="F" color="red" />
                      <VitalChip label="Pulse" value={latestVitals.pulse} unit="bpm" color="pink" />
                      <VitalChip label="BP" value={`${latestVitals.bloodPressureSystolic || "--"}/${latestVitals.bloodPressureDiastolic || "--"}`} unit="mmHg" color="orange" />
                      <VitalChip label="SpO2" value={latestVitals.oxygenSaturation} unit="%" color="teal" />
                      <VitalChip label="Resp. Rate" value={latestVitals.respiratoryRate} unit="/min" color="cyan" />
                      <VitalChip label="Weight" value={latestVitals.weight} unit="kg" color="gray" />
                      <VitalChip label="Height" value={latestVitals.height} unit="cm" color="blue" />
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground text-center py-6">No vitals recorded</p>
                  )}
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">Prescriptions</CardTitle>
              </CardHeader>
              <CardContent>
                {prescriptions && prescriptions.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Doctor</TableHead>
                        <TableHead>Diagnosis</TableHead>
                        <TableHead>Medicines</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {prescriptions.map((rx: any) => (
                        <TableRow key={rx.id}>
                          <TableCell className="text-xs">{format(new Date(rx.createdAt), "MMM d, yyyy")}</TableCell>
                          <TableCell><Badge variant="outline" className="text-xs capitalize">{rx.type}</Badge></TableCell>
                          <TableCell className="text-xs">{rx.doctorName || "--"}</TableCell>
                          <TableCell className="text-xs">{rx.diagnosis || "--"}</TableCell>
                          <TableCell className="text-xs">{rx.medicines?.length || 0} items</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-4">No prescriptions yet</p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">Lab Investigation</CardTitle>
              </CardHeader>
              <CardContent>
                {labReports && labReports.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Test</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Result</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {labReports.map((lr: any) => (
                        <TableRow key={lr.id}>
                          <TableCell className="text-xs">{format(new Date(lr.createdAt), "MMM d, yyyy")}</TableCell>
                          <TableCell className="text-xs">{lr.testName || "--"}</TableCell>
                          <TableCell><Badge variant="outline" className="text-xs capitalize">{lr.status}</Badge></TableCell>
                          <TableCell className="text-xs">{lr.result || "--"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-4">No lab reports yet</p>
                )}
              </CardContent>
            </Card>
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
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Pill className="h-4 w-4" /> Medication Schedule
                  </CardTitle>
                  <Button size="sm" variant="outline">Add Medication</Button>
                </div>
              </CardHeader>
              <CardContent>
                {prescriptions && prescriptions.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Medicine</TableHead>
                        <TableHead>Dosage</TableHead>
                        <TableHead>Frequency</TableHead>
                        <TableHead>Duration</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {prescriptions.flatMap((rx: any) =>
                        (rx.medicines || []).map((med: any, idx: number) => (
                          <TableRow key={`${rx.id}-${idx}`}>
                            <TableCell className="text-xs font-medium">{med.name || med.medicineName || "--"}</TableCell>
                            <TableCell className="text-xs">{med.dosage || "--"}</TableCell>
                            <TableCell className="text-xs">{med.frequency || "--"}</TableCell>
                            <TableCell className="text-xs">{med.duration || "--"}</TableCell>
                            <TableCell><Badge variant="outline" className="text-xs">Active</Badge></TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-8">No medications prescribed</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="prescription" className="mt-0 p-6">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Printer className="h-4 w-4" /> Prescriptions
                  </CardTitle>
                </div>
              </CardHeader>
              <CardContent>
                {prescriptions && prescriptions.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Doctor</TableHead>
                        <TableHead>Diagnosis</TableHead>
                        <TableHead>Medicines</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {prescriptions.map((rx: any) => (
                        <TableRow key={rx.id}>
                          <TableCell className="text-xs">{format(new Date(rx.createdAt), "MMM d, yyyy")}</TableCell>
                          <TableCell><Badge variant="outline" className="text-xs capitalize">{rx.type}</Badge></TableCell>
                          <TableCell className="text-xs">{rx.doctorName || "--"}</TableCell>
                          <TableCell className="text-xs">{rx.diagnosis || "--"}</TableCell>
                          <TableCell className="text-xs">{rx.medicines?.length || 0} items</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-8">No prescriptions</p>
                )}
              </CardContent>
            </Card>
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
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Test</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Result</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {labReports.map((lr: any) => (
                        <TableRow key={lr.id}>
                          <TableCell className="text-xs">{format(new Date(lr.createdAt), "MMM d, yyyy")}</TableCell>
                          <TableCell className="text-xs">{lr.testName || "--"}</TableCell>
                          <TableCell><Badge variant="outline" className="text-xs capitalize">{lr.status}</Badge></TableCell>
                          <TableCell className="text-xs">{lr.result || "--"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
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
                  <Button size="sm" variant="outline">Record Payment</Button>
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
        </ScrollArea>
      </Tabs>
    </div>
  );
}
