import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import {
  useListAppointments,
  useCreateAppointment,
  useUpdateAppointment,
  useCreatePatient,
  useListPatients,
  useListDoctors,
  getListAppointmentsQueryKey,
  getListPatientsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Calendar, Plus, Clock, UserPlus, ChevronDown, ChevronUp, Check } from "lucide-react";

const initialForm = {
  patientId: "",
  doctorId: "",
  appointmentDate: "",
  duration: "30",
  type: "consultation",
  priority: "normal",
  notes: "",
};

const priorityOptions = [
  { value: "very_urgent", label: "Very Urgent", color: "bg-red-100 text-red-700 border-red-200" },
  { value: "urgent", label: "Urgent", color: "bg-orange-100 text-orange-700 border-orange-200" },
  { value: "normal", label: "Normal", color: "bg-blue-100 text-blue-700 border-blue-200" },
  { value: "low", label: "Low", color: "bg-gray-100 text-gray-600 border-gray-200" },
];

const initialNewPatient = {
  firstName: "",
  lastName: "",
  dateOfBirth: "",
  gender: "male" as "male" | "female" | "other",
  phone: "",
  aadhaarNumber: "",
  abhaId: "",
};

export default function Appointments() {
  const { data: appointments, isLoading } = useListAppointments();
  const { data: patients } = useListPatients();
  const { data: doctors } = useListDoctors();
  const createAppointment = useCreateAppointment();
  const updateAppointment = useUpdateAppointment();
  const createPatient = useCreatePatient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ ...initialForm });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [showNewPatient, setShowNewPatient] = useState(false);
  const [newPatient, setNewPatient] = useState({ ...initialNewPatient });
  const [newPatientErrors, setNewPatientErrors] = useState<Record<string, string>>({});

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!form.patientId) errs.patientId = "Please select a patient";
    if (!form.doctorId) errs.doctorId = "Please select a doctor";
    if (!form.appointmentDate) errs.appointmentDate = "Please select date and time";
    if (!form.duration || parseInt(form.duration) <= 0) errs.duration = "Enter a valid duration";
    return errs;
  };

  const handleRegisterPatient = () => {
    const errs: Record<string, string> = {};
    if (!newPatient.firstName.trim()) errs.firstName = "Required";
    if (!newPatient.lastName.trim()) errs.lastName = "Required";
    if (!newPatient.dateOfBirth) errs.dateOfBirth = "Required";
    if (!newPatient.phone.trim()) errs.phone = "Required";
    if (Object.keys(errs).length > 0) {
      setNewPatientErrors(errs);
      return;
    }
    setNewPatientErrors({});

    createPatient.mutate(
      {
        data: {
          firstName: newPatient.firstName.trim(),
          lastName: newPatient.lastName.trim(),
          dateOfBirth: newPatient.dateOfBirth,
          gender: newPatient.gender,
          phone: newPatient.phone.trim(),
          email: null,
          address: null,
          bloodGroup: null,
          allergies: null,
          medicalHistory: null,
          emergencyContact: null,
          emergencyPhone: null,
          aadhaarNumber: newPatient.aadhaarNumber.trim() || null,
          abhaId: newPatient.abhaId.trim() || null,
          insuranceProvider: null,
          insuranceId: null,
        },
      },
      {
        onSuccess: (patient) => {
          queryClient.invalidateQueries({ queryKey: getListPatientsQueryKey() });
          setForm((prev) => ({ ...prev, patientId: String(patient.id) }));
          setErrors((prev) => ({ ...prev, patientId: "" }));
          setShowNewPatient(false);
          setNewPatient({ ...initialNewPatient });
          toast({ title: "Patient registered", description: `${patient.firstName} ${patient.lastName} has been added.` });
        },
        onError: (error) => {
          toast({ title: "Failed to register patient", description: String(error), variant: "destructive" });
        },
      }
    );
  };

  const handleCreate = () => {
    const errs = validate();
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      toast({ title: "Missing fields", description: "Please fill in all required fields.", variant: "destructive" });
      return;
    }
    setErrors({});

    createAppointment.mutate(
      {
        data: {
          patientId: parseInt(form.patientId),
          doctorId: parseInt(form.doctorId),
          appointmentDate: new Date(form.appointmentDate).toISOString(),
          duration: parseInt(form.duration),
          type: form.type as "consultation" | "follow_up" | "procedure" | "virtual_consultation",
          priority: form.priority as "very_urgent" | "urgent" | "normal" | "low",
          notes: form.notes || null,
        },
      },
      {
        onSuccess: async (appointment: any) => {
          queryClient.invalidateQueries({ queryKey: getListAppointmentsQueryKey() });
          try {
            const token = localStorage.getItem("hims_access_token") || "";
            const billRes = await authFetch("/api/billing/appointment/create-bill", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
              body: JSON.stringify({
                appointmentId: appointment.id,
                patientId: parseInt(form.patientId),
                doctorId: parseInt(form.doctorId),
                visitType: form.type === "follow_up" ? "review" : form.type === "virtual_consultation" ? "video" : form.priority === "very_urgent" ? "emergency" : "new",
                patientCategory: "general",
              }),
            });
            if (billRes.ok) {
              const bill = await billRes.json();
              if (bill.isReviewWaived) {
                toast({ title: "Appointment scheduled", description: `Review waiver applied. ${bill.reviewWaiveReason}` });
              } else {
                toast({ title: "Appointment scheduled", description: `Bill ${bill.billNumber} created: ${new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(bill.billAmount)}. Payment pending.` });
              }
            } else {
              toast({ title: "Appointment scheduled", description: "Bill creation pending - proceed to billing counter" });
            }
          } catch {
            toast({ title: "Appointment scheduled successfully" });
          }
          setOpen(false);
          setForm({ ...initialForm });
          setErrors({});
          setShowNewPatient(false);
        },
        onError: (error) => {
          toast({ title: "Failed to schedule appointment", description: String(error), variant: "destructive" });
        },
      }
    );
  };

  const resetDialog = () => {
    setForm({ ...initialForm });
    setErrors({});
    setShowNewPatient(false);
    setNewPatient({ ...initialNewPatient });
    setNewPatientErrors({});
  };

  const selectedPatientName = patients?.find((p) => String(p.id) === form.patientId);

  const statusColors: Record<string, string> = {
    scheduled: "bg-blue-100 text-blue-700",
    completed: "bg-green-100 text-green-700",
    cancelled: "bg-red-100 text-red-700",
    no_show: "bg-yellow-100 text-yellow-700",
  };

  const getPriorityStyle = (priority: string) => {
    return priorityOptions.find((p) => p.value === priority)?.color || "bg-gray-100 text-gray-600";
  };

  const getPriorityLabel = (priority: string) => {
    return priorityOptions.find((p) => p.value === priority)?.label || priority;
  };

  const handlePriorityChange = (appointmentId: number, newPriority: string) => {
    updateAppointment.mutate(
      { id: appointmentId, data: { priority: newPriority as "very_urgent" | "urgent" | "normal" | "low" } },
      { onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListAppointmentsQueryKey() });
        toast({ title: "Priority updated" });
      }}
    );
  };

  return (
    <div className="p-8 space-y-6" data-testid="appointments-page">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight" data-testid="text-appointments-title">Appointments</h1>
          <p className="text-muted-foreground">Schedule and manage patient appointments.</p>
        </div>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) resetDialog(); }}>
          <DialogTrigger asChild>
            <Button data-testid="button-new-appointment"><Plus className="h-4 w-4 mr-2" /> New Appointment</Button>
          </DialogTrigger>
          <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Schedule Appointment</DialogTitle>
              <DialogDescription>Fill in all fields to schedule a new appointment.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 pt-2">
              <div className="space-y-2">
                <Label>Patient <span className="text-destructive">*</span></Label>
                <Select
                  value={form.patientId}
                  onValueChange={(v) => { setForm((prev) => ({ ...prev, patientId: v })); setErrors((prev) => ({ ...prev, patientId: "" })); }}
                >
                  <SelectTrigger data-testid="select-appointment-patient" className={errors.patientId ? "border-destructive" : ""}>
                    <SelectValue placeholder="Select patient" />
                  </SelectTrigger>
                  <SelectContent>
                    {patients?.map((p) => (
                      <SelectItem key={p.id} value={String(p.id)}>{p.firstName} {p.lastName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.patientId && <p className="text-xs text-destructive">{errors.patientId}</p>}

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-primary px-0 h-auto font-normal"
                  data-testid="button-toggle-new-patient"
                  onClick={() => setShowNewPatient(!showNewPatient)}
                >
                  {showNewPatient ? (
                    <><ChevronUp className="h-3.5 w-3.5 mr-1" /> Hide registration form</>
                  ) : (
                    <><UserPlus className="h-3.5 w-3.5 mr-1" /> Register new patient</>
                  )}
                </Button>

                {showNewPatient && (
                  <div className="border rounded-lg p-4 space-y-3 bg-muted/30" data-testid="new-patient-form">
                    <p className="text-sm font-medium">Quick Patient Registration</p>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">First Name <span className="text-destructive">*</span></Label>
                        <Input
                          data-testid="input-new-patient-first-name"
                          className={newPatientErrors.firstName ? "border-destructive" : ""}
                          value={newPatient.firstName}
                          onChange={(e) => { setNewPatient((p) => ({ ...p, firstName: e.target.value })); setNewPatientErrors((p) => ({ ...p, firstName: "" })); }}
                          placeholder="First name"
                        />
                        {newPatientErrors.firstName && <p className="text-xs text-destructive">{newPatientErrors.firstName}</p>}
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Last Name <span className="text-destructive">*</span></Label>
                        <Input
                          data-testid="input-new-patient-last-name"
                          className={newPatientErrors.lastName ? "border-destructive" : ""}
                          value={newPatient.lastName}
                          onChange={(e) => { setNewPatient((p) => ({ ...p, lastName: e.target.value })); setNewPatientErrors((p) => ({ ...p, lastName: "" })); }}
                          placeholder="Last name"
                        />
                        {newPatientErrors.lastName && <p className="text-xs text-destructive">{newPatientErrors.lastName}</p>}
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">Date of Birth <span className="text-destructive">*</span></Label>
                        <Input
                          type="date"
                          data-testid="input-new-patient-dob"
                          className={newPatientErrors.dateOfBirth ? "border-destructive" : ""}
                          value={newPatient.dateOfBirth}
                          onChange={(e) => { setNewPatient((p) => ({ ...p, dateOfBirth: e.target.value })); setNewPatientErrors((p) => ({ ...p, dateOfBirth: "" })); }}
                        />
                        {newPatientErrors.dateOfBirth && <p className="text-xs text-destructive">{newPatientErrors.dateOfBirth}</p>}
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Gender</Label>
                        <Select value={newPatient.gender} onValueChange={(v) => setNewPatient((p) => ({ ...p, gender: v as "male" | "female" | "other" }))}>
                          <SelectTrigger data-testid="select-new-patient-gender"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="male">Male</SelectItem>
                            <SelectItem value="female">Female</SelectItem>
                            <SelectItem value="other">Other</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Phone <span className="text-destructive">*</span></Label>
                      <Input
                        data-testid="input-new-patient-phone"
                        className={newPatientErrors.phone ? "border-destructive" : ""}
                        value={newPatient.phone}
                        onChange={(e) => { setNewPatient((p) => ({ ...p, phone: e.target.value })); setNewPatientErrors((p) => ({ ...p, phone: "" })); }}
                        placeholder="+91-XXXXXXXXXX"
                      />
                      {newPatientErrors.phone && <p className="text-xs text-destructive">{newPatientErrors.phone}</p>}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">Aadhaar Number</Label>
                        <Input
                          data-testid="input-new-patient-aadhaar"
                          value={newPatient.aadhaarNumber}
                          onChange={(e) => setNewPatient((p) => ({ ...p, aadhaarNumber: e.target.value.replace(/\D/g, "").slice(0, 12) }))}
                          placeholder="12-digit Aadhaar"
                          maxLength={12}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">ABHA ID</Label>
                        <Input
                          data-testid="input-new-patient-abha"
                          value={newPatient.abhaId}
                          onChange={(e) => setNewPatient((p) => ({ ...p, abhaId: e.target.value }))}
                          placeholder="ABHA Health ID"
                        />
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      className="w-full"
                      onClick={handleRegisterPatient}
                      disabled={createPatient.isPending}
                      data-testid="button-register-new-patient"
                    >
                      {createPatient.isPending ? "Registering..." : <><Check className="h-3.5 w-3.5 mr-1" /> Register & Select Patient</>}
                    </Button>
                  </div>
                )}
              </div>

              <Separator />

              <div className="space-y-2">
                <Label>Doctor <span className="text-destructive">*</span></Label>
                <Select
                  value={form.doctorId}
                  onValueChange={(v) => { setForm((prev) => ({ ...prev, doctorId: v })); setErrors((prev) => ({ ...prev, doctorId: "" })); }}
                >
                  <SelectTrigger data-testid="select-appointment-doctor" className={errors.doctorId ? "border-destructive" : ""}>
                    <SelectValue placeholder="Select doctor" />
                  </SelectTrigger>
                  <SelectContent>
                    {doctors?.map((d) => (
                      <SelectItem key={d.id} value={String(d.id)}>Dr. {d.firstName} {d.lastName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.doctorId && <p className="text-xs text-destructive">{errors.doctorId}</p>}
              </div>
              <div className="space-y-2">
                <Label>Date & Time <span className="text-destructive">*</span></Label>
                <Input
                  type="datetime-local"
                  data-testid="input-appointment-date"
                  className={errors.appointmentDate ? "border-destructive" : ""}
                  value={form.appointmentDate}
                  onChange={(e) => { setForm((prev) => ({ ...prev, appointmentDate: e.target.value })); setErrors((prev) => ({ ...prev, appointmentDate: "" })); }}
                />
                {errors.appointmentDate && <p className="text-xs text-destructive">{errors.appointmentDate}</p>}
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Duration (min) <span className="text-destructive">*</span></Label>
                  <Input
                    type="number"
                    min={1}
                    data-testid="input-appointment-duration"
                    className={errors.duration ? "border-destructive" : ""}
                    value={form.duration}
                    onChange={(e) => { setForm((prev) => ({ ...prev, duration: e.target.value })); setErrors((prev) => ({ ...prev, duration: "" })); }}
                  />
                  {errors.duration && <p className="text-xs text-destructive">{errors.duration}</p>}
                </div>
                <div className="space-y-2">
                  <Label>Type</Label>
                  <Select value={form.type} onValueChange={(v) => setForm((prev) => ({ ...prev, type: v }))}>
                    <SelectTrigger data-testid="select-appointment-type"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="consultation">Consultation</SelectItem>
                      <SelectItem value="follow_up">Follow Up</SelectItem>
                      <SelectItem value="procedure">Procedure</SelectItem>
                      <SelectItem value="virtual_consultation">Virtual Consultation</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-2">
                <Label>Priority</Label>
                <Select value={form.priority} onValueChange={(v) => setForm((prev) => ({ ...prev, priority: v }))}>
                  <SelectTrigger data-testid="select-appointment-priority"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {priorityOptions.map((p) => (
                      <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Notes (optional)</Label>
                <Input
                  data-testid="input-appointment-notes"
                  placeholder="Any additional notes..."
                  value={form.notes}
                  onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
                />
              </div>
              <Button
                className="w-full"
                type="button"
                onClick={handleCreate}
                disabled={createAppointment.isPending}
                data-testid="button-submit-appointment"
              >
                {createAppointment.isPending ? "Scheduling..." : "Schedule Appointment"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => <div key={i} className="h-20 bg-muted animate-pulse rounded-lg" />)}
        </div>
      ) : !appointments || appointments.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16">
            <Calendar className="h-12 w-12 text-muted-foreground mb-4" />
            <p className="text-muted-foreground">No appointments yet.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {appointments.map((appt) => (
            <Card key={appt.id} data-testid={`card-appointment-${appt.id}`}>
              <CardContent className="flex items-center justify-between py-4">
                <div className="flex items-center gap-4">
                  <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
                    <Calendar className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="font-medium">{appt.patientName}</p>
                    <p className="text-sm text-muted-foreground">
                      {appt.doctorName} - {new Date(appt.appointmentDate).toLocaleString()}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1 text-sm text-muted-foreground">
                    <Clock className="h-3.5 w-3.5" />
                    {appt.duration} min
                  </div>
                  <Select
                    value={appt.priority}
                    onValueChange={(v) => handlePriorityChange(appt.id, v)}
                  >
                    <SelectTrigger
                      className={`h-7 w-[120px] text-xs font-medium border ${getPriorityStyle(appt.priority)}`}
                      data-testid={`select-priority-${appt.id}`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {priorityOptions.map((p) => (
                        <SelectItem key={p.value} value={p.value}>
                          <span className={`text-xs font-medium`}>{p.label}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Badge variant="outline" className="capitalize">{appt.type.replace("_", " ")}</Badge>
                  <Badge className={statusColors[appt.status] || ""} variant="outline">
                    {appt.status.replace("_", " ")}
                  </Badge>
                  {appt.status === "scheduled" && (
                    <div className="flex gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid={`button-complete-appointment-${appt.id}`}
                        onClick={() => {
                          updateAppointment.mutate(
                            { id: appt.id, data: { status: "completed" } },
                            { onSuccess: () => queryClient.invalidateQueries({ queryKey: getListAppointmentsQueryKey() }) }
                          );
                        }}
                      >
                        Complete
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-destructive"
                        data-testid={`button-cancel-appointment-${appt.id}`}
                        onClick={() => {
                          updateAppointment.mutate(
                            { id: appt.id, data: { status: "cancelled" } },
                            { onSuccess: () => queryClient.invalidateQueries({ queryKey: getListAppointmentsQueryKey() }) }
                          );
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
