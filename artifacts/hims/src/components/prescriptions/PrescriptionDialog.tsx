import { useState } from "react";
import {
  useCreatePrescription,
  useListPathologyTests,
  useListRadiologyTests,
  getListPrescriptionsQueryKey,
  getListLabReportsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Printer, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { printPrescription, type PrintPrescriptionOptions } from "./PrescriptionPrintHandler";

export interface PrescriptionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prescriptionType: "digital" | "manual";
  patientId: number;
  doctorId: number;
  patientName: string;
  doctorName: string;
  patientAge?: string;
  patientGender?: string;
  patientMrn?: string;
  latestBP?: string;
  latestWeight?: string;
  visitId?: number;
  admissionId?: number;
  onSuccess?: () => void;
}

type MedRow = {
  category: string;
  name: string;
  dosage: string;
  frequency: string;
  duration: string;
  route: string;
  instructions: string;
};

export function PrescriptionDialog({
  open,
  onOpenChange,
  prescriptionType,
  patientId,
  doctorId,
  patientName,
  doctorName,
  patientAge,
  patientGender,
  patientMrn,
  latestBP,
  latestWeight,
  visitId,
  admissionId,
  onSuccess,
}: PrescriptionDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const createPrescription = useCreatePrescription();
  const { data: pathologyTests } = useListPathologyTests();
  const { data: radiologyTests } = useListRadiologyTests();

  const [headerNote, setHeaderNote] = useState("");
  const [footerNote, setFooterNote] = useState("");
  const [diagnosis, setDiagnosis] = useState("");
  const [surgeryRec, setSurgeryRec] = useState("");
  const [meds, setMeds] = useState<MedRow[]>([]);
  const [selectedPathology, setSelectedPathology] = useState<string[]>([]);
  const [selectedRadiology, setSelectedRadiology] = useState<string[]>([]);
  const [notifyTo, setNotifyTo] = useState<string[]>([]);

  const addMedRow = () =>
    setMeds([...meds, { category: "", name: "", dosage: "", frequency: "", duration: "", route: "oral", instructions: "" }]);
  const removeMedRow = (i: number) => setMeds(meds.filter((_, idx) => idx !== i));
  const updateMedRow = (i: number, field: string, value: string) => {
    const updated = [...meds];
    (updated[i] as any)[field] = value;
    setMeds(updated);
  };

  const resetForm = () => {
    setHeaderNote("");
    setFooterNote("");
    setDiagnosis("");
    setSurgeryRec("");
    setMeds([]);
    setSelectedPathology([]);
    setSelectedRadiology([]);
    setNotifyTo([]);
  };

  const handleSave = (andPrint: boolean) => {
    createPrescription.mutate(
      {
        data: {
          patientId,
          doctorId,
          prescriptionType,
          medications: meds.filter((m) => m.name),
          headerNote: headerNote || null,
          footerNote: footerNote || null,
          diagnosis: diagnosis || null,
          surgeryRecommendation: surgeryRec || null,
          pathologyTests: selectedPathology.length > 0 ? selectedPathology : null,
          radiologyTests: selectedRadiology.length > 0 ? selectedRadiology : null,
          notifyTo: notifyTo.length > 0 ? notifyTo : null,
          ...(visitId ? { visitId } : {}),
        },
      },
      {
        onSuccess: (data) => {
          queryClient.invalidateQueries({ queryKey: getListPrescriptionsQueryKey({ patientId }) });
          queryClient.invalidateQueries({ queryKey: getListLabReportsQueryKey({ patientId }) });
          toast({ title: `${prescriptionType === "manual" ? "Manual" : "Digital"} prescription saved` });
          resetForm();
          onOpenChange(false);
          onSuccess?.();
          if (andPrint) {
            const printOpts: PrintPrescriptionOptions = {
              patientName,
              doctorName,
              patientMrn,
              patientAge,
              patientGender,
              admissionId,
            };
            setTimeout(() => printPrescription(data, printOpts), 300);
          }
        },
      }
    );
  };

  const handleClose = (isOpen: boolean) => {
    onOpenChange(isOpen);
    if (!isOpen) resetForm();
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-[900px] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {prescriptionType === "digital" ? "Add Digital Prescription" : "Add Manual Prescription"}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <div className="bg-muted/30 rounded-lg p-3 text-sm grid grid-cols-4 gap-3">
            <div><span className="text-muted-foreground text-xs block">Patient</span><span className="font-medium">{patientName}</span></div>
            <div><span className="text-muted-foreground text-xs block">Age/Gender</span><span className="font-medium">{patientAge || "--"} / {patientGender || "--"}</span></div>
            <div><span className="text-muted-foreground text-xs block">BP</span><span className="font-medium">{latestBP || "--"}</span></div>
            <div><span className="text-muted-foreground text-xs block">Weight</span><span className="font-medium">{latestWeight || "--"}</span></div>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div className="col-span-2 space-y-4">
              <div className="space-y-1">
                <Label className="text-xs font-medium">Header Note</Label>
                <Textarea placeholder="Header note..." className="min-h-[50px] resize-none text-xs" value={headerNote} onChange={(e) => setHeaderNote(e.target.value)} />
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <Label className="text-xs font-medium">Medicines</Label>
                  <Button size="sm" variant="outline" className="h-6 text-[10px] px-2" onClick={addMedRow}><Plus className="h-3 w-3 mr-1" /> Add Medicine</Button>
                </div>
                {meds.length > 0 ? (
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
                        {meds.map((med, i) => (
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
                  <Input className="h-8 text-xs" placeholder="Select or type recommendation" value={surgeryRec} onChange={(e) => setSurgeryRec(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs font-medium">Diagnosis</Label>
                  <Input className="h-8 text-xs" placeholder="Enter diagnosis" value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} />
                </div>
              </div>

              <div className="space-y-1">
                <Label className="text-xs font-medium">Footer Note</Label>
                <Textarea placeholder="Footer note / instructions for patient..." className="min-h-[50px] resize-none text-xs" value={footerNote} onChange={(e) => setFooterNote(e.target.value)} />
              </div>
            </div>

            <div className="space-y-4">
              <div className="space-y-2">
                <Label className="text-xs font-medium">Pathology</Label>
                <div className="border rounded-md p-2 max-h-[120px] overflow-y-auto space-y-1">
                  {pathologyTests?.slice(0, 15).map((t) => (
                    <label key={t.id} className="flex items-center gap-2 text-xs cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5">
                      <Checkbox
                        checked={selectedPathology.includes(t.testName)}
                        onCheckedChange={(checked) => {
                          if (checked) setSelectedPathology([...selectedPathology, t.testName]);
                          else setSelectedPathology(selectedPathology.filter((n) => n !== t.testName));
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
                        checked={selectedRadiology.includes(t.testName)}
                        onCheckedChange={(checked) => {
                          if (checked) setSelectedRadiology([...selectedRadiology, t.testName]);
                          else setSelectedRadiology(selectedRadiology.filter((n) => n !== t.testName));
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
                        checked={notifyTo.includes(role)}
                        onCheckedChange={(checked) => {
                          if (checked) setNotifyTo([...notifyTo, role]);
                          else setNotifyTo(notifyTo.filter((r) => r !== role));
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
            <Button variant="outline" size="sm" onClick={() => handleSave(true)} disabled={createPrescription.isPending}>
              <Printer className="mr-1.5 h-3.5 w-3.5" /> Save & Print
            </Button>
            <Button size="sm" onClick={() => handleSave(false)} disabled={createPrescription.isPending}>
              <Save className="mr-1.5 h-3.5 w-3.5" /> {createPrescription.isPending ? "Saving..." : "Save"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
