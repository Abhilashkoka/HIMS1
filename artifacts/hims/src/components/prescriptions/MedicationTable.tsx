import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";

export interface MedicationTableProps {
  prescriptions: any[];
}

export function MedicationTable({ prescriptions }: MedicationTableProps) {
  const allMeds = (prescriptions || []).flatMap((rx: any) =>
    Array.isArray(rx.medications)
      ? (rx.medications as Array<{ category?: string; name: string; dosage: string; frequency: string; duration: string; route?: string; instructions?: string }>).map((med) => ({
          ...med,
          rxDate: rx.createdAt,
          rxId: rx.id,
        }))
      : []
  );

  if (allMeds.length === 0) {
    return (
      <div className="border rounded-md overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-muted/40 text-xs text-muted-foreground">
              <th className="text-left py-2 px-3 font-medium">Date</th>
              <th className="text-left py-2 px-3 font-medium">Medicine Name</th>
              <th className="text-left py-2 px-3 font-medium">Dose</th>
              <th className="text-left py-2 px-3 font-medium">Frequency</th>
              <th className="text-left py-2 px-3 font-medium">Duration</th>
              <th className="text-left py-2 px-3 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colSpan={6} className="py-6 text-center text-xs text-muted-foreground">No medications prescribed</td>
            </tr>
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="border rounded-md overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-muted/40 text-xs text-muted-foreground">
            <th className="text-left py-2 px-3 font-medium">Date</th>
            <th className="text-left py-2 px-3 font-medium">Medicine Name</th>
            <th className="text-left py-2 px-3 font-medium">Dose</th>
            <th className="text-left py-2 px-3 font-medium">Frequency</th>
            <th className="text-left py-2 px-3 font-medium">Duration</th>
            <th className="text-left py-2 px-3 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {allMeds.map((med, i) => (
            <tr key={`${med.rxId}-${i}`} className="border-t">
              <td className="py-2 px-3 text-xs">{format(new Date(med.rxDate), "MMM d, yyyy")}</td>
              <td className="py-2 px-3 font-medium">{med.name}</td>
              <td className="py-2 px-3">{med.dosage}</td>
              <td className="py-2 px-3">{med.frequency?.replace(/_/g, " ")}</td>
              <td className="py-2 px-3">{med.duration?.replace(/_/g, " ")}</td>
              <td className="py-2 px-3"><Badge variant="outline" className="text-[10px] bg-green-50 text-green-700 border-green-200">Active</Badge></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
