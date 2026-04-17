import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Package, AlertTriangle, Clock, Pill, Activity, ChevronRight
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); };

interface Props {
  onNavigate?: (tab: string) => void;
}

export default function UddDashboard({ onNavigate }: Props) {
  const [selectedWard, setSelectedWard] = useState("");

  const { data: wards } = useQuery({ queryKey: ["udd-wards"], queryFn: () => apiFetch("/pharmacy/udd/wards") });
  const { data: dashboard } = useQuery({
    queryKey: ["udd-dashboard", selectedWard],
    queryFn: () => apiFetch(`/pharmacy/udd/dashboard${selectedWard && selectedWard !== 'all' ? `?wardId=${selectedWard}` : ''}`),
    refetchInterval: 30000,
  });

  const schedule = dashboard?.todaySchedule || { total: 0, administered: 0, pending: 0 };
  const completionRate = schedule.total > 0 ? Math.round((parseInt(schedule.administered) / parseInt(schedule.total)) * 100) : 0;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold flex items-center gap-2"><Activity className="h-5 w-5" /> Ward Pharmacy Dashboard</h3>
          <p className="text-sm text-muted-foreground">Unit Dose Dispensing overview</p>
        </div>
        <Select value={selectedWard} onValueChange={setSelectedWard}>
          <SelectTrigger className="w-[200px] h-8 text-sm"><SelectValue placeholder="All wards" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Wards</SelectItem>
            {(wards || []).map((w: any) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-4 gap-4">
        <StatCard icon={Pill} label="Active Orders" value={dashboard?.activeOrders || 0} color="text-blue-600" bgColor="bg-blue-50" />
        <StatCard icon={Clock} label="Today's Doses" value={`${schedule.administered}/${schedule.total}`}
          subtitle={`${completionRate}% complete`} color="text-purple-600" bgColor="bg-purple-50" />
        <StatCard icon={AlertTriangle} label="Missed Doses" value={dashboard?.missedDoseCount || 0}
          color={dashboard?.missedDoseCount > 0 ? "text-red-600" : "text-green-600"}
          bgColor={dashboard?.missedDoseCount > 0 ? "bg-red-50" : "bg-green-50"} />
        <StatCard icon={Package} label="Pending Cart Fills" value={dashboard?.pendingCartFills?.length || 0} color="text-amber-600" bgColor="bg-amber-50" />
      </div>

      <div className="grid grid-cols-2 gap-6">
        <div className="border rounded-lg overflow-hidden">
          <div className="bg-muted/50 px-4 py-3 flex items-center justify-between">
            <h4 className="font-semibold text-sm flex items-center gap-2"><Package className="h-4 w-4" /> Pending Cart Fills</h4>
            {onNavigate && <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => onNavigate("udd-cart-fill")}>View All <ChevronRight className="h-3 w-3 ml-1" /></Button>}
          </div>
          <div className="divide-y max-h-[300px] overflow-y-auto">
            {(!dashboard?.pendingCartFills || dashboard.pendingCartFills.length === 0) ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">No pending cart fills</div>
            ) : (
              dashboard.pendingCartFills.map((cf: any) => (
                <div key={cf.id} className="px-4 py-3 hover:bg-muted/20">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-medium text-sm">{cf.ward_name}</span>
                      <span className="text-xs text-muted-foreground ml-2">{cf.fill_date}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs">{cf.packed_items}/{cf.total_items} packed</span>
                      <span className={`text-xs px-2 py-0.5 rounded ${cf.status === 'first_verified' ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'}`}>
                        {cf.status.replace(/_/g, " ")}
                      </span>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="border rounded-lg overflow-hidden">
          <div className="bg-muted/50 px-4 py-3 flex items-center justify-between">
            <h4 className="font-semibold text-sm flex items-center gap-2"><Clock className="h-4 w-4" /> PRN Requests Pending</h4>
            {onNavigate && <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => onNavigate("udd-prn")}>View All <ChevronRight className="h-3 w-3 ml-1" /></Button>}
          </div>
          <div className="divide-y max-h-[300px] overflow-y-auto">
            {(!dashboard?.prnRequestsPending || dashboard.prnRequestsPending.length === 0) ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">No pending PRN requests</div>
            ) : (
              dashboard.prnRequestsPending.map((pr: any) => (
                <div key={pr.id} className="px-4 py-3 hover:bg-muted/20">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-medium text-sm">{pr.drug_name}</span>
                      <span className="text-xs text-muted-foreground ml-2">{pr.dose}</span>
                    </div>
                    <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded">PRN</span>
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    {pr.patient_name} | Bed {pr.bed_number} | {pr.ward_name}
                    <span className="ml-2">{new Date(pr.created_at).toLocaleTimeString()}</span>
                  </div>
                  {pr.reason && <div className="text-xs mt-0.5 text-blue-600">Reason: {pr.reason}</div>}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {dashboard?.missedDoseCount > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4">
          <div className="flex items-center gap-2 text-red-700 font-medium text-sm">
            <AlertTriangle className="h-4 w-4" />
            {dashboard.missedDoseCount} missed dose(s) today
          </div>
          <p className="text-xs text-red-600 mt-1">Review missed doses and ensure follow-up actions are taken.</p>
        </div>
      )}
    </div>
  );
}

function StatCard({ icon: Icon, label, value, subtitle, color, bgColor }: {
  icon: any; label: string; value: string | number; subtitle?: string; color: string; bgColor: string;
}) {
  return (
    <div className={`${bgColor} border rounded-lg px-4 py-4`}>
      <div className="flex items-center justify-between mb-2">
        <Icon className={`h-5 w-5 ${color}`} />
      </div>
      <div className={`text-2xl font-bold ${color}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
      {subtitle && <div className="text-[10px] text-muted-foreground mt-0.5">{subtitle}</div>}
    </div>
  );
}
