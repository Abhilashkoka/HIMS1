import { useState } from "react";
import {
  useListAppointments,
  useCreateAppointment,
  useUpdateAppointment,
  useListPatients,
  useListDoctors,
  getListAppointmentsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Calendar, Plus, Clock } from "lucide-react";

const initialForm = {
  patientId: "",
  doctorId: "",
  appointmentDate: "",
  duration: "30",
  type: "consultation",
  notes: "",
};

export default function Appointments() {
  const { data: appointments, isLoading } = useListAppointments();
  const { data: patients } = useListPatients();
  const { data: doctors } = useListDoctors();
  const createAppointment = useCreateAppointment();
  const updateAppointment = useUpdateAppointment();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ ...initialForm });
  const [errors, setErrors] = useState<Record<string, string>>({});

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!form.patientId) errs.patientId = "Please select a patient";
    if (!form.doctorId) errs.doctorId = "Please select a doctor";
    if (!form.appointmentDate) errs.appointmentDate = "Please select date and time";
    if (!form.duration || parseInt(form.duration) <= 0) errs.duration = "Enter a valid duration";
    return errs;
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
          notes: form.notes || null,
        },
      },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListAppointmentsQueryKey() });
          toast({ title: "Appointment scheduled successfully" });
          setOpen(false);
          setForm({ ...initialForm });
          setErrors({});
        },
        onError: (error) => {
          toast({ title: "Failed to schedule appointment", description: String(error), variant: "destructive" });
        },
      }
    );
  };

  const statusColors: Record<string, string> = {
    scheduled: "bg-blue-100 text-blue-700",
    completed: "bg-green-100 text-green-700",
    cancelled: "bg-red-100 text-red-700",
    no_show: "bg-yellow-100 text-yellow-700",
  };

  return (
    <div className="p-8 space-y-6" data-testid="appointments-page">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight" data-testid="text-appointments-title">Appointments</h1>
          <p className="text-muted-foreground">Schedule and manage patient appointments.</p>
        </div>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) { setForm({ ...initialForm }); setErrors({}); } }}>
          <DialogTrigger asChild>
            <Button data-testid="button-new-appointment"><Plus className="h-4 w-4 mr-2" /> New Appointment</Button>
          </DialogTrigger>
          <DialogContent>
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
              </div>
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
