import { format } from "date-fns";
import { Printer, Pill } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { printPrescription, type PrintPrescriptionOptions } from "./PrescriptionPrintHandler";

export interface PrescriptionListProps {
  prescriptions: any[];
  printOptions: PrintPrescriptionOptions;
}

export function PrescriptionList({ prescriptions, printOptions }: PrescriptionListProps) {
  if (!prescriptions || prescriptions.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
        <div className="opacity-40 mb-3"><Pill className="h-8 w-8" /></div>
        <p className="text-sm">No prescriptions on record</p>
      </div>
    );
  }

  return (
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
                <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => printPrescription(rx, printOptions)}>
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
  );
}
