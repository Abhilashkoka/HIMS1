import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { FileSpreadsheet, CheckCircle, XCircle, AlertTriangle, Clock, Pause, Ban } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await fetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); };

const SHIFTS = [
  { value: "24h", label: "Full Day (24h)" },
  { value: "day", label: "Day Shift (6AM–6PM)" },
  { value: "night", label: "Night Shift (6PM–6AM)" },
  { value: "morning", label: "Morning (6AM–2PM)" },
  { value: "afternoon", label: "Afternoon (2PM–10PM)" },
];

const STATUS_BADGE: Record<string, { bg: string; icon: any }> = {
  given: { bg: "bg-green-100 text-green-700", icon: CheckCircle },
  missed: { bg: "bg-red-100 text-red-700", icon: XCircle },
  held: { bg: "bg-yellow-100 text-yellow-700", icon: Pause },
  refused: { bg: "bg-orange-100 text-orange-700", icon: Ban },
};

export default function UddReconciliation() {
  const [selectedWard, setSelectedWard] = useState("");
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split("T")[0]);
  const [selectedShift, setSelectedShift] = useState("24h");

  const { data: wards } = useQuery({ queryKey: ["udd-wards"], queryFn: () => apiFetch("/pharmacy/udd/wards") });
  const { data: reconciliation, isLoading } = useQuery({
    queryKey: ["udd-reconciliation", selectedWard, selectedDate, selectedShift],
    queryFn: () => apiFetch(`/pharmacy/udd/reconciliation?wardId=${selectedWard}&date=${selectedDate}&shift=${selectedShift}`),
    enabled: !!selectedWard,
  });

  const summary = reconciliation?.summary || {};
  const details = reconciliation?.details || [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold flex items-center gap-2">
          <FileSpreadsheet className="h-5 w-5" /> Reconciliation
        </h3>
        <div className="flex items-center gap-2">
          <Select value={selectedWard} onValueChange={setSelectedWard}>
            <SelectTrigger className="w-[180px] h-8 text-sm"><SelectValue placeholder="Select ward" /></SelectTrigger>
            <SelectContent>{(wards || []).map((w: any) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}</SelectContent>
          </Select>
          <Input type="date" className="w-[150px] h-8 text-sm" value={selectedDate} onChange={e => setSelectedDate(e.target.value)} />
          <Select value={selectedShift} onValueChange={setSelectedShift}>
            <SelectTrigger className="w-[180px] h-8 text-sm"><SelectValue /></SelectTrigger>
            <SelectContent>{SHIFTS.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>

      {!selectedWard ? (
        <div className="text-center py-16 text-muted-foreground border rounded-lg bg-muted/20">
          <FileSpreadsheet className="h-10 w-10 mx-auto mb-3 opacity-40" />
          <p className="font-medium">Select a ward to view reconciliation</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-6 gap-3">
            <div className="border rounded-lg p-3 text-center">
              <div className="text-2xl font-bold">{summary.totalScheduled || 0}</div>
              <div className="text-xs text-muted-foreground">Total Scheduled</div>
            </div>
            <div className="border rounded-lg p-3 text-center bg-green-50">
              <div className="text-2xl font-bold text-green-700">{summary.administered || 0}</div>
              <div className="text-xs text-green-600">Administered</div>
            </div>
            <div className="border rounded-lg p-3 text-center bg-red-50">
              <div className="text-2xl font-bold text-red-700">{summary.missed || 0}</div>
              <div className="text-xs text-red-600">Missed</div>
            </div>
            <div className="border rounded-lg p-3 text-center bg-yellow-50">
              <div className="text-2xl font-bold text-yellow-700">{summary.held || 0}</div>
              <div className="text-xs text-yellow-600">Held</div>
            </div>
            <div className="border rounded-lg p-3 text-center bg-blue-50">
              <div className="text-2xl font-bold text-blue-700">{summary.dispensed || 0}</div>
              <div className="text-xs text-blue-600">Dispensed</div>
            </div>
            <div className="border rounded-lg p-3 text-center bg-amber-50">
              <div className="text-2xl font-bold text-amber-700">{summary.discrepancies || 0}</div>
              <div className="text-xs text-amber-600">Discrepancies</div>
            </div>
          </div>

          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className="text-left px-3 py-2 font-medium">Patient</th>
                  <th className="text-left px-3 py-2 font-medium">Bed</th>
                  <th className="text-left px-3 py-2 font-medium">Drug</th>
                  <th className="text-left px-3 py-2 font-medium">Dose</th>
                  <th className="text-center px-3 py-2 font-medium">Time</th>
                  <th className="text-center px-3 py-2 font-medium">Schedule</th>
                  <th className="text-center px-3 py-2 font-medium">Administered</th>
                  <th className="text-center px-3 py-2 font-medium">Dispensed</th>
                  <th className="text-center px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {details.map((d: any, i: number) => {
                  const adminBadge = d.administered ? STATUS_BADGE[d.administered] : null;
                  const AdminIcon = adminBadge?.icon;
                  return (
                    <tr key={i} className={`border-t hover:bg-muted/20 ${d.discrepancy ? 'bg-amber-50/50' : ''}`}>
                      <td className="px-3 py-2 text-xs font-medium">{d.patient_name}</td>
                      <td className="px-3 py-2 text-xs">{d.bed_number}</td>
                      <td className="px-3 py-2 text-xs">{d.drug_name}</td>
                      <td className="px-3 py-2 text-xs">{d.dose}</td>
                      <td className="px-3 py-2 text-xs text-center">{d.scheduled_time?.slice(0, 5)}</td>
                      <td className="px-3 py-2 text-center">
                        <span className={`text-[10px] px-1.5 py-0.5 rounded ${d.schedule_status === 'administered' ? 'bg-green-100 text-green-700' : d.schedule_status === 'scheduled' ? 'bg-gray-100 text-gray-600' : 'bg-red-100 text-red-600'}`}>
                          {d.schedule_status}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-center">
                        {d.administered ? (
                          <span className={`text-[10px] px-1.5 py-0.5 rounded inline-flex items-center gap-0.5 ${adminBadge?.bg}`}>
                            {AdminIcon && <AdminIcon className="h-3 w-3" />}
                            {d.administered}
                          </span>
                        ) : <span className="text-[10px] text-muted-foreground">-</span>}
                      </td>
                      <td className="px-3 py-2 text-center">
                        {d.dispensed ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">{d.dispensed}</span>
                        ) : <span className="text-[10px] text-muted-foreground">-</span>}
                      </td>
                      <td className="px-3 py-2 text-center">
                        {d.discrepancy ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 inline-flex items-center gap-0.5">
                            <AlertTriangle className="h-3 w-3" /> Discrepancy
                          </span>
                        ) : (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-700 inline-flex items-center gap-0.5">
                            <CheckCircle className="h-3 w-3" /> OK
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {details.length === 0 && (
                  <tr><td colSpan={9} className="px-4 py-8 text-center text-muted-foreground">
                    {isLoading ? "Loading..." : "No scheduled doses found for this ward/date/shift"}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
