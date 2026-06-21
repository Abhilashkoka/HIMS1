import { useParams } from "wouter";
import {
  useGetPatient,
  useGetPatientTimeline,
  useGetPatientVitals,
  useListPrescriptions,
  useListLabReports,
  getGetPatientQueryKey,
  getGetPatientTimelineQueryKey,
  getGetPatientVitalsQueryKey,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import { format } from "date-fns";
import {
  User,
  Phone,
  Mail,
  MapPin,
  Heart,
  Activity,
  FileText,
  FlaskConical,
  Clock,
  Droplets,
  Thermometer,
  Wind,
} from "lucide-react";

export default function PatientDetail() {
  const params = useParams<{ id: string }>();
  const patientId = parseInt(params.id || "0", 10);

  const { data: patient, isLoading: loadingPatient } = useGetPatient(patientId, {
    query: { enabled: !!patientId, queryKey: getGetPatientQueryKey(patientId) },
  });
  const { data: timeline } = useGetPatientTimeline(patientId, {
    query: { enabled: !!patientId, queryKey: getGetPatientTimelineQueryKey(patientId) },
  });
  const { data: vitals } = useGetPatientVitals(patientId, {
    query: { enabled: !!patientId, queryKey: getGetPatientVitalsQueryKey(patientId) },
  });
  const { data: prescriptions } = useListPrescriptions({ patientId });
  const { data: labReports } = useListLabReports({ patientId });

  if (loadingPatient) {
    return (
      <div className="p-8 space-y-4">
        <div className="h-8 w-64 bg-muted animate-pulse rounded" />
        <div className="h-48 bg-muted animate-pulse rounded-lg" />
      </div>
    );
  }

  if (!patient) {
    return <div className="p-8 text-muted-foreground">Patient not found.</div>;
  }

  const latestVitals = vitals?.[0];

  return (
    <div className="p-8 space-y-6" data-testid="patient-detail-page">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold" data-testid="text-patient-name">
            {patient.firstName} {patient.lastName}
          </h1>
          <p className="text-muted-foreground">MRN: {patient.mrn}{patient.aadhaarNumber ? ` | Aadhaar: ${patient.aadhaarNumber}` : ""}{patient.abhaId ? ` | ABHA: ${patient.abhaId}` : ""}</p>
          {patient.registeredAt &&
            new Date(patient.registeredAt).toDateString() !==
              new Date(patient.createdAt).toDateString() && (
              <p
                className="text-xs text-muted-foreground mt-1"
                data-testid="text-patient-registered-at"
              >
                Registered: {format(new Date(patient.registeredAt), "MMM d, yyyy")}
              </p>
            )}
        </div>
        <Badge variant={patient.status === "active" ? "default" : "secondary"} data-testid="badge-patient-status">
          {patient.status}
        </Badge>
      </div>

      <div className="grid grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <User className="h-5 w-5 text-muted-foreground" />
            <div>
              <p className="text-xs text-muted-foreground">Gender / DOB</p>
              <p className="text-sm font-medium capitalize">{patient.gender} / {new Date(patient.dateOfBirth).toLocaleDateString()}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <Phone className="h-5 w-5 text-muted-foreground" />
            <div>
              <p className="text-xs text-muted-foreground">Phone</p>
              <p className="text-sm font-medium">{patient.phone}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <Droplets className="h-5 w-5 text-muted-foreground" />
            <div>
              <p className="text-xs text-muted-foreground">Blood Group</p>
              <p className="text-sm font-medium">{patient.bloodGroup || "N/A"}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 flex items-center gap-3">
            <Heart className="h-5 w-5 text-muted-foreground" />
            <div>
              <p className="text-xs text-muted-foreground">Allergies</p>
              <p className="text-sm font-medium">{patient.allergies || "None reported"}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {latestVitals && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Latest Vitals</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-6 gap-4">
              {latestVitals.bloodPressureSystolic && (
                <div className="text-center">
                  <Activity className="h-4 w-4 mx-auto text-blue-500 mb-1" />
                  <p className="text-xs text-muted-foreground">BP</p>
                  <p className="text-sm font-semibold">{latestVitals.bloodPressureSystolic}/{latestVitals.bloodPressureDiastolic}</p>
                </div>
              )}
              {latestVitals.heartRate && (
                <div className="text-center">
                  <Heart className="h-4 w-4 mx-auto text-red-400 mb-1" />
                  <p className="text-xs text-muted-foreground">Heart Rate</p>
                  <p className="text-sm font-semibold">{latestVitals.heartRate} bpm</p>
                </div>
              )}
              {latestVitals.temperature && (
                <div className="text-center">
                  <Thermometer className="h-4 w-4 mx-auto text-orange-400 mb-1" />
                  <p className="text-xs text-muted-foreground">Temp</p>
                  <p className="text-sm font-semibold">{latestVitals.temperature}°F</p>
                </div>
              )}
              {latestVitals.respiratoryRate && (
                <div className="text-center">
                  <Wind className="h-4 w-4 mx-auto text-green-500 mb-1" />
                  <p className="text-xs text-muted-foreground">Resp. Rate</p>
                  <p className="text-sm font-semibold">{latestVitals.respiratoryRate}/min</p>
                </div>
              )}
              {latestVitals.oxygenSaturation && (
                <div className="text-center">
                  <Activity className="h-4 w-4 mx-auto text-cyan-500 mb-1" />
                  <p className="text-xs text-muted-foreground">SpO2</p>
                  <p className="text-sm font-semibold">{latestVitals.oxygenSaturation}%</p>
                </div>
              )}
              {latestVitals.weight && (
                <div className="text-center">
                  <User className="h-4 w-4 mx-auto text-purple-400 mb-1" />
                  <p className="text-xs text-muted-foreground">Weight</p>
                  <p className="text-sm font-semibold">{latestVitals.weight} kg</p>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <Tabs defaultValue="timeline" className="space-y-4">
        <TabsList data-testid="patient-detail-tabs">
          <TabsTrigger value="timeline"><Clock className="h-4 w-4 mr-1" /> Timeline</TabsTrigger>
          <TabsTrigger value="prescriptions"><FileText className="h-4 w-4 mr-1" /> Prescriptions</TabsTrigger>
          <TabsTrigger value="lab-reports"><FlaskConical className="h-4 w-4 mr-1" /> Lab Reports</TabsTrigger>
          <TabsTrigger value="info"><User className="h-4 w-4 mr-1" /> Details</TabsTrigger>
        </TabsList>

        <TabsContent value="timeline">
          <Card>
            <CardContent className="pt-6">
              {!timeline || timeline.length === 0 ? (
                <p className="text-muted-foreground text-center py-8">No history available.</p>
              ) : (
                <div className="space-y-4">
                  {timeline.map((entry) => (
                    <div key={entry.id} className="flex gap-4 items-start">
                      <div className="mt-1">
                        {entry.type === "visit" && <Activity className="h-4 w-4 text-blue-500" />}
                        {entry.type === "prescription" && <FileText className="h-4 w-4 text-green-500" />}
                        {entry.type === "lab_report" && <FlaskConical className="h-4 w-4 text-purple-500" />}
                        {entry.type === "admission" && <MapPin className="h-4 w-4 text-orange-500" />}
                        {entry.type === "discharge" && <MapPin className="h-4 w-4 text-emerald-500" />}
                        {entry.type === "vitals" && <Heart className="h-4 w-4 text-red-400" />}
                      </div>
                      <div className="flex-1">
                        <p className="text-sm font-medium">{entry.title}</p>
                        {entry.description && <p className="text-xs text-muted-foreground">{entry.description}</p>}
                        <p className="text-xs text-muted-foreground mt-1">{new Date(entry.date).toLocaleString()}</p>
                      </div>
                      <Badge variant="outline" className="text-xs capitalize">{entry.type.replace("_", " ")}</Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="prescriptions">
          <Card>
            <CardContent className="pt-6">
              {!prescriptions || prescriptions.length === 0 ? (
                <p className="text-muted-foreground text-center py-8">No prescriptions yet.</p>
              ) : (
                <div className="space-y-4">
                  {prescriptions.map((rx) => (
                    <div key={rx.id} className="border rounded-lg p-4">
                      <div className="flex justify-between items-start mb-3">
                        <div>
                          <p className="font-medium">Rx #{rx.id}</p>
                          <p className="text-xs text-muted-foreground">By {rx.doctorName} on {new Date(rx.createdAt).toLocaleDateString()}</p>
                        </div>
                        {rx.diagnosis && <Badge variant="outline">{rx.diagnosis}</Badge>}
                      </div>
                      <Separator className="mb-3" />
                      <div className="space-y-2">
                        {rx.medications.map((med, i) => (
                          <div key={i} className="text-sm flex justify-between">
                            <span className="font-medium">{med.name} {med.dosage}</span>
                            <span className="text-muted-foreground">{med.frequency} - {med.duration} ({med.route})</span>
                          </div>
                        ))}
                      </div>
                      {rx.instructions && (
                        <p className="text-xs text-muted-foreground mt-3 italic">{rx.instructions}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="lab-reports">
          <Card>
            <CardContent className="pt-6">
              {!labReports || labReports.length === 0 ? (
                <p className="text-muted-foreground text-center py-8">No lab reports yet.</p>
              ) : (
                <div className="space-y-3">
                  {labReports.map((report) => (
                    <div key={report.id} className="border rounded-lg p-4 flex items-center justify-between">
                      <div>
                        <p className="font-medium">{report.testName}</p>
                        <p className="text-xs text-muted-foreground">{report.testCategory} - Ordered {new Date(report.orderedAt).toLocaleDateString()}</p>
                        {report.results && <p className="text-sm mt-1">{report.results}</p>}
                      </div>
                      <Badge
                        variant={report.status === "completed" ? "default" : report.status === "processing" ? "secondary" : "outline"}
                      >
                        {report.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="info">
          <Card>
            <CardContent className="pt-6">
              <div className="grid grid-cols-2 gap-6">
                <div className="space-y-3">
                  <div>
                    <p className="text-xs text-muted-foreground">Email</p>
                    <p className="text-sm">{patient.email || "N/A"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Address</p>
                    <p className="text-sm">{patient.address || "N/A"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Emergency Contact</p>
                    <p className="text-sm">{patient.emergencyContact || "N/A"} {patient.emergencyPhone ? `(${patient.emergencyPhone})` : ""}</p>
                  </div>
                </div>
                <div className="space-y-3">
                  <div>
                    <p className="text-xs text-muted-foreground">Aadhaar Number</p>
                    <p className="text-sm">{patient.aadhaarNumber || "N/A"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">ABHA ID</p>
                    <p className="text-sm">{patient.abhaId || "N/A"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Medical History</p>
                    <p className="text-sm">{patient.medicalHistory || "N/A"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Insurance Provider</p>
                    <p className="text-sm">{patient.insuranceProvider || "N/A"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Insurance ID</p>
                    <p className="text-sm">{patient.insuranceId || "N/A"}</p>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
