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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Calendar, Plus, Clock } from "lucide-react";

export default function Appointments() {
  const { data: appointments, isLoading } = useListAppointments();
  const { data: patients } = useListPatients();
  const { data: doctors } = useListDoctors();
  const createAppointment = useCreateAppointment();
  const updateAppointment = useUpdateAppointment();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ patientId: "", doctorId: "", appointmentDate: "", duration: "30", type: "consultation", notes: "" });

  const handleCreate = () => {
    if (!form.patientId || !form.doctorId || !form.appointmentDate) return;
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
          toast({ title: "Appointment scheduled" });
          setOpen(false);
          setForm({ patientId: "", doctorId: "", appointmentDate: "", duration: "30", type: "consultation", notes: "" });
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
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button data-testid="button-new-appointment"><Plus className="h-4 w-4 mr-2" /> New Appointment</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Schedule Appointment</DialogTitle>
            </DialogHeader>
            <div className="space-y-4 pt-4">
              <div className="space-y-2">
                <Label>Patient</Label>
                <Select value={form.patientId} onValueChange={(v) => setForm({ ...form, patientId: v })}>
                  <SelectTrigger data-testid="select-appointment-patient"><SelectValue placeholder="Select patient" /></SelectTrigger>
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
                  <SelectTrigger data-testid="select-appointment-doctor"><SelectValue placeholder="Select doctor" /></SelectTrigger>
                  <SelectContent>
                    {doctors?.map((d) => (
                      <SelectItem key={d.id} value={String(d.id)}>Dr. {d.firstName} {d.lastName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Date & Time</Label>
                <Input
                  type="datetime-local"
                  data-testid="input-appointment-date"
                  value={form.appointmentDate}
                  onChange={(e) => setForm({ ...form, appointmentDate: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Duration (min)</Label>
                  <Input
                    type="number"
                    data-testid="input-appointment-duration"
                    value={form.duration}
                    onChange={(e) => setForm({ ...form, duration: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Type</Label>
                  <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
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
              <Button className="w-full" onClick={handleCreate} disabled={createAppointment.isPending} data-testid="button-submit-appointment">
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
