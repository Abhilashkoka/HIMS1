import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  Pill, Search, Plus, ChevronLeft, Shield, AlertTriangle,
  Thermometer, MapPin, BookOpen, CheckCircle, XCircle,
  ListTree, Beaker, FileSpreadsheet, Eye, Pencil, Trash2,
  ToggleLeft, ToggleRight, Grid3X3, ClipboardList, Users,
  Clock, Pause, Ban, ArrowRight, Phone, Download, Upload, Package,
  Building2, FlaskConical, Droplets
} from "lucide-react";
import DispensingCounter from "./DispensingCounter";
import OtcSales from "./OtcSales";
import PharmacyBilling from "./PharmacyBilling";
import PharmacyReturns from "./PharmacyReturns";
import PharmacyInventory from "./PharmacyInventory";
import PharmacyCounselling from "./PharmacyCounselling";
import PharmacyReports from "./PharmacyReports";
import PharmacyBranches from "./PharmacyBranches";
import PharmacyHighAlert from "./PharmacyHighAlert";
import PharmacyLasa from "./PharmacyLasa";
import PharmacyADE from "./PharmacyADE";
import PharmacyCrashCart from "./PharmacyCrashCart";
import PharmacyCompounding from "./PharmacyCompounding";
import PharmacyPvgi from "./PharmacyPvgi";
import PharmacyBuffer from "./PharmacyBuffer";
import PharmacyFormularyMgmt from "./PharmacyFormulary";
import PharmacyVialTracking from "./PharmacyVialTracking";
import PharmacyAbdm from "./PharmacyAbdm";
import UddDashboard from "./UddDashboard";
import UddMedicationOrders from "./UddMedicationOrders";
import UddCartFill from "./UddCartFill";
import UddMar from "./UddMar";
import UddReconciliation from "./UddReconciliation";
import UddPrnWorkflow from "./UddPrnWorkflow";
import { TallManText } from "@/components/TallManText";
import { useAuth } from "@/contexts/AuthContext";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";

type PharmacyRbacModule = "dispensing" | "pos_billing" | "returns" | "stock" | "counselling" | "reports" | "high_alert" | "lasa" | "ade" | "crash_cart" | "compounding" | "udd" | "pvgi" | "buffer" | "formulary" | "med_recon" | "vial_tracking" | "abdm" | "branches";

const TAB_MODULE_MAP: Record<string, PharmacyRbacModule> = {
  "udd-dashboard": "udd", "udd-orders": "udd", "udd-cart-fill": "udd", "udd-mar": "udd", "udd-reconciliation": "med_recon", "udd-prn": "udd",
  prescriptions: "dispensing", dispensing: "dispensing", otc: "pos_billing",
  billing: "pos_billing", returns: "returns", inventory: "stock",
  counselling: "counselling", "high-alert": "high_alert", lasa: "lasa",
  ade: "ade", "crash-cart": "crash_cart", compounding: "compounding",
  "vial-tracking": "vial_tracking", pvgi: "pvgi", buffer: "buffer",
  "formulary-mgmt": "formulary", abdm: "abdm", branches: "branches",
  reports: "reports", patients: "dispensing", drugs: "dispensing",
  categories: "dispensing", formulary: "dispensing", interactions: "dispensing",
  checker: "dispensing", allergies: "dispensing", racks: "stock",
};

const PHARMACY_READ_ROLES: Record<PharmacyRbacModule, string[]> = {
  dispensing: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "billing_cashier", "doctor", "nurse", "branch_manager", "auditor", "compliance_officer", "store_keeper", "branch_admin"],
  pos_billing: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "billing_cashier", "branch_manager", "auditor", "compliance_officer", "accountant", "branch_admin"],
  returns: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "billing_cashier", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  stock: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "store_keeper", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  counselling: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor", "nurse", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  reports: ["org_admin", "pharmacy_manager", "senior_pharmacist", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  high_alert: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  lasa: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  ade: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor", "nurse", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  crash_cart: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "nurse", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  compounding: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  udd: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "nurse", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  pvgi: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  buffer: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "store_keeper", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  formulary: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  med_recon: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor", "nurse", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  vial_tracking: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "nurse", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  abdm: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
  branches: ["org_admin", "pharmacy_manager", "branch_manager", "auditor", "compliance_officer", "branch_admin"],
};
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });

async function apiFetch(url: string) {
  const res = await authFetch(`${API}${url}`, { headers: headers() });
  if (!res.ok) throw new Error("Failed to fetch");
  return res.json();
}

async function apiPost(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

async function apiPatch(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

async function apiPut(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "PUT", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

async function apiDelete(url: string) {
  const res = await authFetch(`${API}${url}`, { method: "DELETE", headers: headers() });
  if (!res.ok) throw new Error("Failed");
  return res.json();
}

type Tab = "drugs" | "categories" | "interactions" | "formulary" | "racks" | "checker" | "allergies" | "prescriptions" | "patients" | "dispensing" | "otc" | "billing" | "returns" | "inventory" | "counselling" | "reports" | "branches" | "high-alert" | "lasa" | "ade" | "crash-cart" | "compounding" | "udd-dashboard" | "udd-orders" | "udd-cart-fill" | "udd-mar" | "udd-reconciliation" | "udd-prn" | "vial-tracking" | "pvgi" | "buffer" | "formulary-mgmt" | "abdm";

const TABS: { id: Tab; label: string; icon: any }[] = [
  { id: "udd-dashboard", label: "UDD Dashboard", icon: ClipboardList },
  { id: "udd-orders", label: "UDD Orders", icon: Pill },
  { id: "udd-cart-fill", label: "Cart Fill", icon: Package },
  { id: "udd-mar", label: "MAR", icon: ClipboardList },
  { id: "udd-reconciliation", label: "Med Reconciliation", icon: FileSpreadsheet },
  { id: "udd-prn", label: "PRN Workflow", icon: Pill },
  { id: "prescriptions", label: "Prescriptions", icon: ClipboardList },
  { id: "dispensing", label: "Dispensing", icon: FileSpreadsheet },
  { id: "otc", label: "OTC Sales", icon: Eye },
  { id: "billing", label: "Billing & Insurance", icon: ArrowRight },
  { id: "returns", label: "Returns & Refunds", icon: Download },
  { id: "inventory", label: "Inventory", icon: Package },
  { id: "counselling", label: "Counselling", icon: Shield },
  { id: "high-alert", label: "High-Alert Drugs", icon: AlertTriangle },
  { id: "lasa", label: "LASA Drugs", icon: Shield },
  { id: "ade", label: "ADE & Errors", icon: FileSpreadsheet },
  { id: "crash-cart", label: "Crash Carts", icon: Shield },
  { id: "compounding", label: "IV Compounding", icon: FlaskConical },
  { id: "vial-tracking", label: "Vial Tracking", icon: Droplets },
  { id: "pvgi", label: "Pharmacovigilance", icon: ClipboardList },
  { id: "buffer", label: "Buffer Stock", icon: Package },
  { id: "formulary-mgmt", label: "Formulary Committee", icon: BookOpen },
  { id: "abdm", label: "ABDM & e-Rx", icon: Shield },
  { id: "branches", label: "Multi-Pharmacy", icon: Building2 },
  { id: "reports", label: "Reports", icon: Eye },
  { id: "patients", label: "Patients", icon: Users },
  { id: "drugs", label: "Drug Master", icon: Pill },
  { id: "categories", label: "Categories", icon: ListTree },
  { id: "formulary", label: "Formulary", icon: BookOpen },
  { id: "interactions", label: "Interactions DB", icon: AlertTriangle },
  { id: "checker", label: "Interaction Checker", icon: Beaker },
  { id: "allergies", label: "Allergies DB", icon: Shield },
  { id: "racks", label: "Rack Locations", icon: Grid3X3 },
];

const DOSAGE_FORMS = ["tablet", "capsule", "syrup", "injection", "cream", "drops", "inhaler", "patch", "powder", "solution"];
const SCHEDULE_TYPES = ["OTC", "G", "H", "H1", "X", "narcotic", "psychotropic"];
const SEVERITY_COLORS: Record<string, string> = {
  mild: "bg-blue-100 text-blue-700",
  moderate: "bg-amber-100 text-amber-700",
  severe: "bg-red-100 text-red-700",
  contraindicated: "bg-red-200 text-red-900",
};
const ZONE_COLORS: Record<string, string> = {
  ambient: "bg-green-100 text-green-700",
  refrigerated: "bg-blue-100 text-blue-700",
  frozen: "bg-indigo-100 text-indigo-700",
  narcotic_safe: "bg-red-100 text-red-700",
};

function canAccessTab(tabId: string, role: string): boolean {
  const mod = TAB_MODULE_MAP[tabId];
  if (!mod) return true;
  const allowed = PHARMACY_READ_ROLES[mod];
  return allowed ? allowed.includes(role) : true;
}

export default function Pharmacy() {
  const { user } = useAuth();
  const userRole = user?.role || "pharmacist";
  const visibleTabs = TABS.filter((t) => canAccessTab(t.id, userRole));
  const defaultTab = visibleTabs[0]?.id || "drugs";
  const [tab, setTab] = useState<Tab>(defaultTab);
  const { data: stats } = useQuery({ queryKey: ["pharm-stats"], queryFn: () => apiFetch("/pharmacy/stats") });
  useQuery({ queryKey: ["pharm-drugs-list"], queryFn: () => apiFetch("/pharmacy/drugs") });

  useEffect(() => {
    const handler = () => setTab("lasa");
    window.addEventListener("open-lasa-incident", handler);
    return () => window.removeEventListener("open-lasa-incident", handler);
  }, []);

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Pharmacy</h1>
          <p className="text-sm text-muted-foreground">Drug Database & Formulary Management</p>
        </div>
        {stats && (
          <div className="flex gap-3">
            <StatCard label="Total Drugs" value={stats.total_drugs} />
            <StatCard label="Formulary" value={stats.formulary_drugs} />
            <StatCard label="Controlled" value={stats.controlled_drugs} accent="text-red-600" />
            <StatCard label="Interactions" value={stats.total_interactions} />
          </div>
        )}
      </div>

      <div className="flex gap-1 bg-muted/50 rounded-lg p-1 flex-wrap">
        {visibleTabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-md text-sm font-medium transition-all ${
              tab === t.id ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "udd-dashboard" && <UddDashboard onNavigate={(t) => setTab(t as Tab)} />}
      {tab === "udd-orders" && <UddMedicationOrders />}
      {tab === "udd-cart-fill" && <UddCartFill />}
      {tab === "udd-mar" && <UddMar />}
      {tab === "udd-reconciliation" && <UddReconciliation />}
      {tab === "udd-prn" && <UddPrnWorkflow />}
      {tab === "prescriptions" && <PrescriptionsTab />}
      {tab === "dispensing" && <DispensingCounter />}
      {tab === "otc" && <OtcSales />}
      {tab === "billing" && <PharmacyBilling />}
      {tab === "returns" && <PharmacyReturns />}
      {tab === "inventory" && <PharmacyInventory />}
      {tab === "counselling" && <PharmacyCounselling />}
      {tab === "high-alert" && <PharmacyHighAlert />}
      {tab === "lasa" && <PharmacyLasa />}
      {tab === "ade" && <PharmacyADE />}
      {tab === "crash-cart" && <PharmacyCrashCart />}
      {tab === "compounding" && <PharmacyCompounding />}
      {tab === "vial-tracking" && <PharmacyVialTracking />}
      {tab === "pvgi" && <PharmacyPvgi />}
      {tab === "buffer" && <PharmacyBuffer />}
      {tab === "formulary-mgmt" && <PharmacyFormularyMgmt />}
      {tab === "abdm" && <PharmacyAbdm />}
      {tab === "branches" && <PharmacyBranches />}
      {tab === "reports" && <PharmacyReports />}
      {tab === "patients" && <PatientsTab />}
      {tab === "drugs" && <DrugMasterTab />}
      {tab === "categories" && <CategoriesTab />}
      {tab === "formulary" && <FormularyTab />}
      {tab === "interactions" && <InteractionsTab />}
      {tab === "checker" && <InteractionCheckerTab />}
      {tab === "allergies" && <AllergiesTab />}
      {tab === "racks" && <RackLocationsTab />}
    </div>
  );
}

function StatCard({ label, value, accent }: { label: string; value: number | string; accent?: string }) {
  return (
    <div className="bg-background border rounded-lg px-4 py-2 text-center min-w-[90px]">
      <div className={`text-lg font-bold ${accent || ""}`}>{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  );
}

const STATUS_COLORS: Record<string, string> = {
  received: "bg-blue-100 text-blue-700",
  under_verification: "bg-amber-100 text-amber-700",
  verified: "bg-green-100 text-green-700",
  partially_dispensed: "bg-orange-100 text-orange-700",
  fully_dispensed: "bg-emerald-100 text-emerald-800",
  on_hold: "bg-yellow-100 text-yellow-700",
  cancelled: "bg-gray-100 text-gray-600",
};

const ROUTES = ["oral", "IV", "IM", "SC", "topical", "inhalation", "sublingual", "rectal", "other"];
const FREQUENCIES = ["OD", "BD", "TDS", "QDS", "SOS", "HS", "STAT", "Q4H", "Q6H", "Q8H", "Q12H", "weekly"];

function PrescriptionsTab() {
  const [filter, setFilter] = useState("queue");
  const [selectedRx, setSelectedRx] = useState<any>(null);
  const [showNew, setShowNew] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: queue } = useQuery({ queryKey: ["pharm-rx-queue"], queryFn: () => apiFetch("/pharmacy/prescriptions/queue"), refetchInterval: 15000 });
  const { data: all } = useQuery({ queryKey: ["pharm-rx-all", filter], queryFn: () => apiFetch(`/pharmacy/prescriptions${filter !== 'queue' ? `?status=${filter}` : ''}`), enabled: filter !== 'queue' });
  const { data: rxStats } = useQuery({ queryKey: ["pharm-rx-stats"], queryFn: () => apiFetch("/pharmacy/prescriptions/stats/summary"), refetchInterval: 15000 });
  const { data: hmis } = useQuery({ queryKey: ["pharm-rx-hmis"], queryFn: () => apiFetch("/pharmacy/prescriptions/pending-hmis"), enabled: showImport });

  const list = filter === 'queue' ? (queue || []) : (all || []);

  const importMut = useMutation({
    mutationFn: (hmisId: number) => apiPost(`/pharmacy/prescriptions/import-hmis/${hmisId}`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharm-rx-queue"] }); qc.invalidateQueries({ queryKey: ["pharm-rx-hmis"] }); qc.invalidateQueries({ queryKey: ["pharm-rx-stats"] }); toast({ title: "Prescription imported" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-2 flex-wrap">
          {[
            { id: "queue", label: "Active Queue" },
            { id: "received", label: "New" },
            { id: "verified", label: "Verified" },
            { id: "partially_dispensed", label: "Partial" },
            { id: "on_hold", label: "On Hold" },
            { id: "fully_dispensed", label: "Completed" },
            { id: "cancelled", label: "Cancelled" },
          ].map(f => (
            <button key={f.id} onClick={() => setFilter(f.id)} className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${filter === f.id ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}>{f.label}</button>
          ))}
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" className="text-amber-700 border-amber-300 hover:bg-amber-50" onClick={() => window.dispatchEvent(new CustomEvent('open-lasa-incident'))}><AlertTriangle className="h-4 w-4 mr-1" />Report LASA Incident</Button>
          <Button size="sm" variant="outline" onClick={() => setShowImport(true)}><Download className="h-4 w-4 mr-1" />Import from HMIS</Button>
          <Button size="sm" onClick={() => setShowNew(true)}><Plus className="h-4 w-4 mr-1" />New Prescription</Button>
        </div>
      </div>

      {rxStats && (
        <div className="flex gap-3 flex-wrap">
          <StatCard label="Pending" value={rxStats.pending_count} accent="text-blue-600" />
          <StatCard label="Verified" value={rxStats.verified_count} accent="text-green-600" />
          <StatCard label="Partial" value={rxStats.partial_count} accent="text-orange-600" />
          <StatCard label="On Hold" value={rxStats.on_hold_count} accent="text-yellow-600" />
          <StatCard label="Dispensed Today" value={rxStats.dispensed_today} />
          <StatCard label="Patients" value={rxStats.total_patients} />
        </div>
      )}

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left px-4 py-2 font-medium">Rx #</th>
              <th className="text-left px-4 py-2 font-medium">Patient</th>
              <th className="text-left px-4 py-2 font-medium">Doctor</th>
              <th className="text-left px-4 py-2 font-medium">Visit</th>
              <th className="text-left px-4 py-2 font-medium">Items</th>
              <th className="text-left px-4 py-2 font-medium">Status</th>
              <th className="text-left px-4 py-2 font-medium">Date</th>
            </tr>
          </thead>
          <tbody>
            {list.map((rx: any) => (
              <tr key={rx.id} onClick={() => setSelectedRx(rx)} className="border-t hover:bg-muted/30 cursor-pointer">
                <td className="px-4 py-2 font-mono text-xs">{rx.prescription_number}</td>
                <td className="px-4 py-2">
                  <div className="font-medium">{rx.patient_name}</div>
                  {rx.patient_phone && <div className="text-xs text-muted-foreground">{rx.patient_phone}</div>}
                </td>
                <td className="px-4 py-2 text-muted-foreground">{rx.doctor_name || '-'}</td>
                <td className="px-4 py-2"><span className="text-xs px-2 py-0.5 rounded bg-muted">{rx.visit_type}</span></td>
                <td className="px-4 py-2">
                  {rx.pending_items > 0 ? <span className="text-orange-600">{rx.pending_items}/{rx.item_count} pending</span> : <span>{rx.item_count} items</span>}
                </td>
                <td className="px-4 py-2"><span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[rx.status] || 'bg-muted'}`}>{rx.status.replace(/_/g, ' ')}</span></td>
                <td className="px-4 py-2 text-xs text-muted-foreground">{new Date(rx.created_at).toLocaleDateString()}</td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No prescriptions found</td></tr>}
          </tbody>
        </table>
      </div>

      {selectedRx && <PrescriptionDetailDialog rx={selectedRx} onClose={() => { setSelectedRx(null); qc.invalidateQueries({ queryKey: ["pharm-rx-queue"] }); qc.invalidateQueries({ queryKey: ["pharm-rx-all"] }); qc.invalidateQueries({ queryKey: ["pharm-rx-stats"] }); }} />}
      {showNew && <NewPrescriptionDialog onClose={() => { setShowNew(false); qc.invalidateQueries({ queryKey: ["pharm-rx-queue"] }); qc.invalidateQueries({ queryKey: ["pharm-rx-stats"] }); }} />}

      <Dialog open={showImport} onOpenChange={setShowImport}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Import Prescriptions from HMIS</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Recent prescriptions from the doctor module not yet imported into pharmacy queue:</p>
          <div className="space-y-2 mt-2">
            {(hmis || []).length === 0 && <p className="text-sm text-muted-foreground text-center py-4">No pending HMIS prescriptions</p>}
            {(hmis || []).map((h: any) => (
              <div key={h.id} className="border rounded-lg p-3 flex items-center justify-between">
                <div>
                  <div className="font-medium">{h.patient_name} <span className="text-xs text-muted-foreground ml-1">{h.mrn}</span></div>
                  <div className="text-sm text-muted-foreground">Dr. {h.doctor_name || 'Unknown'} | {h.diagnosis || 'No diagnosis'}</div>
                  <div className="text-xs text-muted-foreground">{new Date(h.created_at).toLocaleString()} | {Array.isArray(h.medications) ? h.medications.length : 0} medications</div>
                </div>
                <Button size="sm" onClick={() => importMut.mutate(h.id)} disabled={importMut.isPending}><ArrowRight className="h-4 w-4 mr-1" />Import</Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PrescriptionDetailDialog({ rx, onClose }: { rx: any; onClose: () => void }) {
  const [detailTab, setDetailTab] = useState<"items" | "validate" | "history">("items");
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: detail } = useQuery({ queryKey: ["pharm-rx-detail", rx.id], queryFn: () => apiFetch(`/pharmacy/prescriptions/${rx.id}`) });
  const { data: validation, refetch: revalidate } = useQuery({ queryKey: ["pharm-rx-validate", rx.id], queryFn: () => apiPost(`/pharmacy/prescriptions/${rx.id}/validate`, {}), enabled: false });
  const { data: medHistory } = useQuery({ queryKey: ["pharm-patient-hist", rx.patient_id], queryFn: () => apiFetch(`/pharmacy/patients/${rx.patient_id}/medication-history`), enabled: detailTab === "history" });

  const statusMut = useMutation({
    mutationFn: (data: any) => apiPatch(`/pharmacy/prescriptions/${rx.id}/status`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharm-rx-detail", rx.id] }); toast({ title: "Status updated" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const dispenseMut = useMutation({
    mutationFn: (data: any) => apiPost(`/pharmacy/prescriptions/${rx.id}/dispense`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharm-rx-detail", rx.id] }); toast({ title: "Items dispensed" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const items = detail?.items || [];
  const allergies = Array.isArray(detail?.known_allergies) ? detail.known_allergies : [];
  const currentMeds = Array.isArray(detail?.current_medications) ? detail.current_medications : [];

  const handleDispenseAll = () => {
    const pending = items.filter((i: any) => i.status === 'pending' || i.status === 'partially_dispensed');
    if (!pending.length) { toast({ title: "No items to dispense" }); return; }
    dispenseMut.mutate({ items: pending.map((i: any) => ({ item_id: i.id, qty_dispensed: i.qty_pending || i.total_qty_prescribed })), dispensed_by: "pharmacist" });
  };

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <span className="font-mono">{rx.prescription_number}</span>
            <span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[detail?.status || rx.status] || 'bg-muted'}`}>{(detail?.status || rx.status).replace(/_/g, ' ')}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-3 gap-4 text-sm border-b pb-4">
          <div>
            <div className="text-muted-foreground text-xs">Patient</div>
            <div className="font-medium">{detail?.patient_name || rx.patient_name}</div>
            <div className="text-xs text-muted-foreground">{detail?.patient_age ? `${detail.patient_age}y ${detail.patient_gender}` : ''} {detail?.patient_blood_group ? `| ${detail.patient_blood_group}` : ''}</div>
          </div>
          <div>
            <div className="text-muted-foreground text-xs">Doctor</div>
            <div>{detail?.doctor_name || rx.doctor_name || '-'}</div>
            <div className="text-xs text-muted-foreground">{detail?.doctor_reg_number || ''}</div>
          </div>
          <div>
            <div className="text-muted-foreground text-xs">Visit</div>
            <div>{detail?.visit_type || rx.visit_type} | {detail?.prescription_source || 'digital'}</div>
            <div className="text-xs text-muted-foreground">{new Date(rx.created_at).toLocaleString()}</div>
          </div>
        </div>

        {allergies.length > 0 && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3">
            <div className="font-medium text-red-700 text-sm flex items-center gap-1"><AlertTriangle className="h-4 w-4" /> Known Allergies</div>
            <div className="text-xs text-red-600 mt-1">{allergies.map((a: any, i: number) => <span key={i} className="mr-3">{a.class}{a.specific_drugs?.length ? ` (${a.specific_drugs.join(', ')})` : ''} - {a.reaction}</span>)}</div>
          </div>
        )}

        {currentMeds.length > 0 && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
            <div className="font-medium text-blue-700 text-sm">Current Medications</div>
            <div className="text-xs text-blue-600 mt-1 flex flex-wrap gap-2">{currentMeds.map((m: any, i: number) => <span key={i} className="bg-blue-100 px-2 py-0.5 rounded">{m.drug} ({m.frequency})</span>)}</div>
          </div>
        )}

        <div className="flex gap-1 border-b">
          {[
            { id: "items" as const, label: "Items & Dispensing" },
            { id: "validate" as const, label: "Validation Checks" },
            { id: "history" as const, label: "Patient History" },
          ].map(t => (
            <button key={t.id} onClick={() => { setDetailTab(t.id); if (t.id === 'validate') revalidate(); }}
              className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${detailTab === t.id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>{t.label}</button>
          ))}
        </div>

        {detailTab === "items" && (
          <div className="space-y-3">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className="text-left px-3 py-2 font-medium">Drug</th>
                  <th className="text-left px-3 py-2 font-medium">Dose</th>
                  <th className="text-left px-3 py-2 font-medium">Freq</th>
                  <th className="text-left px-3 py-2 font-medium">Duration</th>
                  <th className="text-left px-3 py-2 font-medium">Qty</th>
                  <th className="text-left px-3 py-2 font-medium">Dispensed</th>
                  <th className="text-left px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item: any) => (
                  <tr key={item.id} className="border-t">
                    <td className="px-3 py-2">
                      <div className="font-medium">{item.brand_name}</div>
                      <div className="text-xs text-muted-foreground">{item.generic_name} {item.strength}</div>
                      {item.instructions && <div className="text-xs text-blue-600 mt-0.5">{item.instructions}</div>}
                      {item.substituted_drug_id && <div className="text-xs text-orange-600 mt-0.5">Substituted: {item.substitution_reason}</div>}
                    </td>
                    <td className="px-3 py-2">{item.dose_quantity} {item.dose_unit}</td>
                    <td className="px-3 py-2">{item.frequency}</td>
                    <td className="px-3 py-2">{item.duration_days ? `${item.duration_days}d` : '-'}</td>
                    <td className="px-3 py-2">{item.total_qty_prescribed}</td>
                    <td className="px-3 py-2">
                      <span className={item.qty_dispensed > 0 ? 'text-green-600 font-medium' : ''}>{item.qty_dispensed}</span>
                      {item.qty_pending > 0 && <span className="text-orange-600 text-xs ml-1">({item.qty_pending} pending)</span>}
                    </td>
                    <td className="px-3 py-2"><span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[item.status] || 'bg-muted'}`}>{item.status.replace(/_/g, ' ')}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex gap-2 justify-end pt-2 border-t">
              {(detail?.status === 'received') && (
                <Button size="sm" variant="outline" onClick={() => statusMut.mutate({ status: "verified", verified_by: "pharmacist" })}><CheckCircle className="h-4 w-4 mr-1" />Verify</Button>
              )}
              {detail?.status === 'verified' && (
                <Button size="sm" variant="default" onClick={async () => {
                  try {
                    await apiPost("/pharmacy/dispensing/orders", { prescription_id: detail.id });
                    toast({ title: "Sent to dispensing counter" });
                    qc.invalidateQueries({ queryKey: ["disp-orders"] });
                    qc.invalidateQueries({ queryKey: ["disp-stats"] });
                  } catch (e: any) { toast({ title: e.message || "Failed", variant: "destructive" }); }
                }}><FileSpreadsheet className="h-4 w-4 mr-1" />Send to Dispensing</Button>
              )}
              {['verified', 'partially_dispensed'].includes(detail?.status) && (
                <Button size="sm" onClick={handleDispenseAll}><Pill className="h-4 w-4 mr-1" />Dispense All Pending</Button>
              )}
              {!['on_hold', 'cancelled', 'fully_dispensed'].includes(detail?.status) && (
                <>
                  <Button size="sm" variant="outline" onClick={() => statusMut.mutate({ status: "on_hold", hold_reason: "Drug unavailable" })}><Pause className="h-4 w-4 mr-1" />Hold</Button>
                  <Button size="sm" variant="destructive" onClick={() => statusMut.mutate({ status: "cancelled" })}><Ban className="h-4 w-4 mr-1" />Cancel</Button>
                </>
              )}
              {detail?.status === 'on_hold' && (
                <Button size="sm" onClick={() => statusMut.mutate({ status: "received" })}><ArrowRight className="h-4 w-4 mr-1" />Resume</Button>
              )}
            </div>
          </div>
        )}

        {detailTab === "validate" && (
          <div className="space-y-3">
            {!validation && <Button size="sm" onClick={() => revalidate()}>Run Validation Checks</Button>}
            {validation && (
              <>
                <div className="flex gap-3">
                  <StatCard label="Warnings" value={validation.total_warnings} accent={validation.has_blocking_warnings ? 'text-red-600' : ''} />
                  <StatCard label="Blocking" value={validation.has_blocking_warnings ? 'Yes' : 'No'} accent={validation.has_blocking_warnings ? 'text-red-600' : 'text-green-600'} />
                </div>
                {validation.warnings.length === 0 && <div className="text-center py-6 text-green-600 font-medium"><CheckCircle className="h-8 w-8 mx-auto mb-2" />All checks passed. Safe to dispense.</div>}
                <div className="space-y-2">
                  {validation.warnings.map((w: any, i: number) => (
                    <div key={i} className={`border rounded-lg p-3 ${w.severity === 'severe' || w.severity === 'contraindicated' ? 'border-red-300 bg-red-50' : w.severity === 'moderate' ? 'border-amber-300 bg-amber-50' : 'border-blue-200 bg-blue-50'}`}>
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`text-xs font-medium px-2 py-0.5 rounded ${SEVERITY_COLORS[w.severity] || 'bg-muted'}`}>{w.severity}</span>
                        <span className="text-xs font-medium px-2 py-0.5 rounded bg-muted">{w.type.replace(/_/g, ' ')}</span>
                        <span className="font-medium text-sm">{w.drug}</span>
                      </div>
                      <p className="text-sm">{w.message}</p>
                      {w.management && <p className="text-xs text-muted-foreground mt-1">Management: {w.management}</p>}
                      {w.alternatives?.length > 0 && (
                        <div className="text-xs mt-1">Alternatives: {w.alternatives.map((a: any) => `${a.brand_name} (${a.generic_name} ${a.strength})`).join(', ')}</div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {detailTab === "history" && (
          <div className="space-y-2">
            <h4 className="text-sm font-medium">Medication History (last 6 months)</h4>
            {(medHistory || []).length === 0 && <p className="text-sm text-muted-foreground text-center py-4">No dispensing history</p>}
            <div className="space-y-1">
              {(medHistory || []).map((h: any) => (
                <div key={h.id} className="flex items-center justify-between border rounded px-3 py-2 text-sm">
                  <div>
                    <span className="font-medium">{h.drug_name || h.drug_brand || 'Unknown'}</span>
                    <span className="text-muted-foreground ml-2">x{h.qty}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">{new Date(h.dispensed_date).toLocaleDateString()} | {h.dispensed_by || '-'}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function NewPrescriptionDialog({ onClose }: { onClose: () => void }) {
  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [showNewPatient, setShowNewPatient] = useState(false);
  const [newPatient, setNewPatient] = useState({ name: "", age: "", gender: "male", phone: "" });
  const [doctorName, setDoctorName] = useState("");
  const [visitType, setVisitType] = useState("walkin");
  const [rxItems, setRxItems] = useState<any[]>([{ brand_name: "", generic_name: "", strength: "", frequency: "", duration_days: "", total_qty_prescribed: "", route: "oral", instructions: "", drug_master_id: null }]);
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: drugs } = useQuery({ queryKey: ["pharm-drugs-list"], queryFn: () => apiFetch("/pharmacy/drugs") });
  const { data: patients } = useQuery({ queryKey: ["pharm-patient-search", patientSearch], queryFn: () => apiFetch(`/pharmacy/patients?search=${patientSearch}`), enabled: patientSearch.length >= 2 });

  const createPatientMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/patients", data),
    onSuccess: (p) => { setSelectedPatient(p); setShowNewPatient(false); toast({ title: "Patient registered" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const createRxMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/prescriptions", data),
    onSuccess: () => { toast({ title: "Prescription created" }); onClose(); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const addItem = () => setRxItems([...rxItems, { brand_name: "", generic_name: "", strength: "", frequency: "", duration_days: "", total_qty_prescribed: "", route: "oral", instructions: "", drug_master_id: null }]);
  const removeItem = (idx: number) => { if (rxItems.length > 1) setRxItems(rxItems.filter((_, i) => i !== idx)); };
  const updateItem = (idx: number, field: string, val: any) => {
    const n = [...rxItems];
    n[idx] = { ...n[idx], [field]: val };
    if (field === 'drug_master_id' && val) {
      const drug = (drugs || []).find((d: any) => d.id === parseInt(val));
      if (drug) { n[idx].brand_name = drug.brand_name; n[idx].generic_name = drug.generic_name; n[idx].strength = drug.strength || ''; n[idx].dosage_form = drug.dosage_form || ''; }
    }
    setRxItems(n);
  };

  const handleSubmit = () => {
    if (!selectedPatient) { toast({ title: "Select a patient", variant: "destructive" }); return; }
    const validItems = rxItems.filter(i => i.brand_name && i.generic_name);
    if (!validItems.length) { toast({ title: "Add at least one drug", variant: "destructive" }); return; }
    createRxMut.mutate({
      patient_id: selectedPatient.id,
      visit_type: visitType,
      doctor_name: doctorName || undefined,
      prescription_source: "paper",
      items: validItems.map(i => ({ ...i, duration_days: parseInt(i.duration_days) || undefined, total_qty_prescribed: parseInt(i.total_qty_prescribed) || 0, drug_master_id: i.drug_master_id ? parseInt(i.drug_master_id) : undefined })),
    });
  };

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>New Prescription</DialogTitle></DialogHeader>

        {!selectedPatient ? (
          <div className="space-y-3">
            <Label>Search Patient (name, phone, or MRN)</Label>
            <div className="flex gap-2">
              <Input value={patientSearch} onChange={e => setPatientSearch(e.target.value)} placeholder="Search patient..." />
              <Button variant="outline" onClick={() => setShowNewPatient(true)}><Plus className="h-4 w-4 mr-1" />Walk-in</Button>
            </div>
            {patients && patients.length > 0 && (
              <div className="border rounded-lg max-h-40 overflow-y-auto">
                {patients.map((p: any) => (
                  <div key={p.id} onClick={() => setSelectedPatient(p)} className="px-3 py-2 hover:bg-muted cursor-pointer border-b last:border-0 flex justify-between">
                    <span className="font-medium">{p.name} {p.mrn ? <span className="text-xs text-muted-foreground ml-1">{p.mrn}</span> : ''}</span>
                    <span className="text-sm text-muted-foreground">{p.phone}</span>
                  </div>
                ))}
              </div>
            )}
            {showNewPatient && (
              <div className="border rounded-lg p-3 space-y-2 bg-muted/30">
                <h4 className="font-medium text-sm">Quick Registration</h4>
                <div className="grid grid-cols-4 gap-2">
                  <Input placeholder="Name *" value={newPatient.name} onChange={e => setNewPatient({ ...newPatient, name: e.target.value })} />
                  <Input placeholder="Phone" value={newPatient.phone} onChange={e => setNewPatient({ ...newPatient, phone: e.target.value })} />
                  <Input placeholder="Age" type="number" value={newPatient.age} onChange={e => setNewPatient({ ...newPatient, age: e.target.value })} />
                  <select value={newPatient.gender} onChange={e => setNewPatient({ ...newPatient, gender: e.target.value })} className="h-10 rounded-md border border-input bg-background px-3 text-sm">
                    <option value="male">Male</option><option value="female">Female</option><option value="other">Other</option>
                  </select>
                </div>
                <Button size="sm" onClick={() => createPatientMut.mutate({ name: newPatient.name, age: parseInt(newPatient.age) || undefined, gender: newPatient.gender, phone: newPatient.phone || undefined })} disabled={!newPatient.name}>Register</Button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <div className="font-medium">{selectedPatient.name} {selectedPatient.mrn ? <span className="text-xs text-muted-foreground">{selectedPatient.mrn}</span> : ''}</div>
                <div className="text-xs text-muted-foreground">{selectedPatient.age ? `${selectedPatient.age}y` : ''} {selectedPatient.gender || ''} {selectedPatient.phone ? `| ${selectedPatient.phone}` : ''}</div>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setSelectedPatient(null)}>Change Patient</Button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Doctor Name</Label>
                <Input value={doctorName} onChange={e => setDoctorName(e.target.value)} placeholder="Dr." />
              </div>
              <div>
                <Label>Visit Type</Label>
                <select value={visitType} onChange={e => setVisitType(e.target.value)} className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm">
                  <option value="walkin">Walk-in</option><option value="OPD">OPD</option><option value="IPD">IPD</option><option value="teleconsult">Teleconsult</option>
                </select>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="font-medium text-sm">Prescription Items</h4>
                <Button variant="outline" size="sm" onClick={addItem}><Plus className="h-3 w-3 mr-1" />Add Drug</Button>
              </div>
              {rxItems.map((item, idx) => (
                <div key={idx} className="border rounded-lg p-3 space-y-2 relative">
                  {rxItems.length > 1 && <button onClick={() => removeItem(idx)} className="absolute top-2 right-2 text-red-400 hover:text-red-600"><XCircle className="h-4 w-4" /></button>}
                  <div className="grid grid-cols-4 gap-2">
                    <div className="col-span-2">
                      <Label className="text-xs">Drug</Label>
                      <select value={item.drug_master_id || ''} onChange={e => updateItem(idx, 'drug_master_id', e.target.value)}
                        className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                        <option value="">-- Select from database --</option>
                        {(drugs || []).map((d: any) => <option key={d.id} value={d.id}>{d.brand_name} ({d.generic_name} {d.strength || ''})</option>)}
                      </select>
                    </div>
                    <div><Label className="text-xs">Brand</Label><Input className="h-9" value={item.brand_name} onChange={e => updateItem(idx, 'brand_name', e.target.value)} /></div>
                    <div><Label className="text-xs">Generic</Label><Input className="h-9" value={item.generic_name} onChange={e => updateItem(idx, 'generic_name', e.target.value)} /></div>
                  </div>
                  <div className="grid grid-cols-5 gap-2">
                    <div><Label className="text-xs">Strength</Label><Input className="h-9" value={item.strength} onChange={e => updateItem(idx, 'strength', e.target.value)} /></div>
                    <div><Label className="text-xs">Frequency</Label>
                      <select value={item.frequency} onChange={e => updateItem(idx, 'frequency', e.target.value)} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                        <option value="">-</option>{FREQUENCIES.map(f => <option key={f} value={f}>{f}</option>)}
                      </select>
                    </div>
                    <div><Label className="text-xs">Days</Label><Input className="h-9" type="number" value={item.duration_days} onChange={e => updateItem(idx, 'duration_days', e.target.value)} /></div>
                    <div><Label className="text-xs">Total Qty</Label><Input className="h-9" type="number" value={item.total_qty_prescribed} onChange={e => updateItem(idx, 'total_qty_prescribed', e.target.value)} /></div>
                    <div><Label className="text-xs">Route</Label>
                      <select value={item.route} onChange={e => updateItem(idx, 'route', e.target.value)} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                        {ROUTES.map(r => <option key={r} value={r}>{r}</option>)}
                      </select>
                    </div>
                  </div>
                  <Input placeholder="Instructions (e.g. after food)" value={item.instructions || ''} onChange={e => updateItem(idx, 'instructions', e.target.value)} />
                </div>
              ))}
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button onClick={handleSubmit} disabled={createRxMut.isPending}>{createRxMut.isPending ? 'Creating...' : 'Create Prescription'}</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PatientsTab() {
  const [search, setSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [showAdd, setShowAdd] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: patients } = useQuery({ queryKey: ["pharm-patients", search], queryFn: () => apiFetch(`/pharmacy/patients?search=${search}`) });
  const { data: detail } = useQuery({ queryKey: ["pharm-patient-detail", selectedPatient?.id], queryFn: () => apiFetch(`/pharmacy/patients/${selectedPatient?.id}`), enabled: !!selectedPatient });

  const [form, setForm] = useState({ name: "", age: "", gender: "male", phone: "", email: "", blood_group: "", address: "" });

  const createMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/patients", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharm-patients"] }); setShowAdd(false); setForm({ name: "", age: "", gender: "male", phone: "", email: "", blood_group: "", address: "" }); toast({ title: "Patient added" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="relative w-80">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="Search by name, phone, or MRN..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Patient</Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left px-4 py-2 font-medium">Name</th>
              <th className="text-left px-4 py-2 font-medium">MRN</th>
              <th className="text-left px-4 py-2 font-medium">Age/Gender</th>
              <th className="text-left px-4 py-2 font-medium">Phone</th>
              <th className="text-left px-4 py-2 font-medium">Blood Group</th>
              <th className="text-left px-4 py-2 font-medium">Allergies</th>
              <th className="text-left px-4 py-2 font-medium">Conditions</th>
            </tr>
          </thead>
          <tbody>
            {(patients || []).map((p: any) => (
              <tr key={p.id} onClick={() => setSelectedPatient(p)} className="border-t hover:bg-muted/30 cursor-pointer">
                <td className="px-4 py-2 font-medium">{p.name}</td>
                <td className="px-4 py-2 text-xs text-muted-foreground font-mono">{p.mrn || '-'}</td>
                <td className="px-4 py-2">{p.age ? `${p.age}y` : '-'} {p.gender || ''}</td>
                <td className="px-4 py-2">{p.phone || '-'}</td>
                <td className="px-4 py-2">{p.blood_group || '-'}</td>
                <td className="px-4 py-2 text-xs">{Array.isArray(p.known_allergies) && p.known_allergies.length > 0 ? <span className="text-red-600">{p.known_allergies.map((a: any) => a.class || a).join(', ')}</span> : <span className="text-muted-foreground">None</span>}</td>
                <td className="px-4 py-2 text-xs">{Array.isArray(p.chronic_conditions) && p.chronic_conditions.length > 0 ? p.chronic_conditions.join(', ') : '-'}</td>
              </tr>
            ))}
            {(patients || []).length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">No patients found</td></tr>}
          </tbody>
        </table>
      </div>

      {selectedPatient && detail && (
        <Dialog open onOpenChange={() => setSelectedPatient(null)}>
          <DialogContent className="max-w-3xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{detail.name} {detail.mrn ? <span className="text-sm font-normal text-muted-foreground ml-2">{detail.mrn}</span> : ''}</DialogTitle>
            </DialogHeader>
            <div className="grid grid-cols-3 gap-4 text-sm">
              <div><span className="text-muted-foreground">Age:</span> {detail.age || '-'}</div>
              <div><span className="text-muted-foreground">Gender:</span> {detail.gender || '-'}</div>
              <div><span className="text-muted-foreground">Blood Group:</span> {detail.blood_group || '-'}</div>
              <div><span className="text-muted-foreground">Phone:</span> {detail.phone || '-'}</div>
              <div><span className="text-muted-foreground">Email:</span> {detail.email || '-'}</div>
              <div><span className="text-muted-foreground">HMIS Link:</span> {detail.patient_id ? 'Yes' : 'Walk-in'}</div>
            </div>

            {Array.isArray(detail.known_allergies) && detail.known_allergies.length > 0 && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3">
                <div className="font-medium text-red-700 text-sm">Known Allergies</div>
                {detail.known_allergies.map((a: any, i: number) => (
                  <div key={i} className="text-sm text-red-600 mt-1">{a.class} {a.specific_drugs?.length ? `(${a.specific_drugs.join(', ')})` : ''} - {a.severity} - {a.reaction}</div>
                ))}
              </div>
            )}

            {Array.isArray(detail.current_medications) && detail.current_medications.length > 0 && (
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                <div className="font-medium text-blue-700 text-sm">Current Medications</div>
                <div className="flex flex-wrap gap-2 mt-1">{detail.current_medications.map((m: any, i: number) => <span key={i} className="bg-blue-100 text-blue-700 text-xs px-2 py-1 rounded">{m.drug} ({m.frequency}) since {m.since}</span>)}</div>
              </div>
            )}

            <div>
              <h4 className="font-medium text-sm mb-2">Medication History</h4>
              {detail.medication_history?.length === 0 && <p className="text-sm text-muted-foreground">No dispensing history</p>}
              <div className="space-y-1 max-h-48 overflow-y-auto">
                {(detail.medication_history || []).map((h: any) => (
                  <div key={h.id} className="flex justify-between border rounded px-3 py-1.5 text-sm">
                    <span>{h.drug_name || h.drug_brand || 'Unknown'} x{h.qty}</span>
                    <span className="text-xs text-muted-foreground">{new Date(h.dispensed_date).toLocaleDateString()} | {h.dispensed_by || '-'}</span>
                  </div>
                ))}
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Pharmacy Patient</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Name *</Label><Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
            <div className="grid grid-cols-3 gap-2">
              <div><Label>Age</Label><Input type="number" value={form.age} onChange={e => setForm({ ...form, age: e.target.value })} /></div>
              <div><Label>Gender</Label>
                <select value={form.gender} onChange={e => setForm({ ...form, gender: e.target.value })} className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm">
                  <option value="male">Male</option><option value="female">Female</option><option value="other">Other</option>
                </select>
              </div>
              <div><Label>Blood Group</Label><Input value={form.blood_group} onChange={e => setForm({ ...form, blood_group: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Phone</Label><Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></div>
              <div><Label>Email</Label><Input value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button onClick={() => createMut.mutate({ name: form.name, age: parseInt(form.age) || undefined, gender: form.gender, phone: form.phone || undefined, email: form.email || undefined, blood_group: form.blood_group || undefined })} disabled={!form.name}>Add Patient</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DrugMasterTab() {
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [scheduleFilter, setScheduleFilter] = useState("all");
  const [formFilter, setFormFilter] = useState("all");
  const [showAdd, setShowAdd] = useState(false);
  const [selectedDrug, setSelectedDrug] = useState<any>(null);
  const [showDetail, setShowDetail] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (categoryFilter !== "all") params.set("categoryId", categoryFilter);
  if (scheduleFilter !== "all") params.set("scheduleType", scheduleFilter);
  if (formFilter !== "all") params.set("dosageForm", formFilter);

  const { data: drugs, isLoading } = useQuery({
    queryKey: ["pharm-drugs", search, categoryFilter, scheduleFilter, formFilter],
    queryFn: () => apiFetch(`/pharmacy/drugs?${params.toString()}`),
  });

  const { data: categories } = useQuery({ queryKey: ["pharm-categories"], queryFn: () => apiFetch("/pharmacy/categories") });

  const { data: drugDetail } = useQuery({
    queryKey: ["pharm-drug-detail", selectedDrug?.id],
    queryFn: () => apiFetch(`/pharmacy/drugs/${selectedDrug?.id}`),
    enabled: !!selectedDrug && showDetail,
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search brand, generic, manufacturer..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={categoryFilter} onValueChange={setCategoryFilter}>
          <SelectTrigger className="w-[180px]"><SelectValue placeholder="Category" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Categories</SelectItem>
            {categories?.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={scheduleFilter} onValueChange={setScheduleFilter}>
          <SelectTrigger className="w-[130px]"><SelectValue placeholder="Schedule" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Schedules</SelectItem>
            {SCHEDULE_TYPES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={formFilter} onValueChange={setFormFilter}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Form" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Forms</SelectItem>
            {DOSAGE_FORMS.map(f => <SelectItem key={f} value={f}>{f.charAt(0).toUpperCase() + f.slice(1)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Drug</Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-3 font-medium">Brand Name</th>
              <th className="text-left p-3 font-medium">Generic Name</th>
              <th className="text-left p-3 font-medium">Manufacturer</th>
              <th className="text-left p-3 font-medium">Form</th>
              <th className="text-left p-3 font-medium">Strength</th>
              <th className="text-left p-3 font-medium">Schedule</th>
              <th className="text-right p-3 font-medium">MRP</th>
              <th className="text-center p-3 font-medium">Formulary</th>
              <th className="text-center p-3 font-medium">Flags</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr><td colSpan={10} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : drugs?.length === 0 ? (
              <tr><td colSpan={10} className="p-8 text-center text-muted-foreground">No drugs found</td></tr>
            ) : (
              drugs?.map((d: any) => (
                <tr key={d.id} className="border-t hover:bg-muted/30 cursor-pointer" onClick={() => { setSelectedDrug(d); setShowDetail(true); }}>
                  <td className="p-3 font-medium">{d.brand_name}</td>
                  <td className="p-3 text-muted-foreground">{d.generic_name}</td>
                  <td className="p-3 text-muted-foreground">{d.manufacturer || "-"}</td>
                  <td className="p-3"><span className="capitalize">{d.dosage_form}</span></td>
                  <td className="p-3">{d.strength || "-"}</td>
                  <td className="p-3">
                    <span className={`text-xs px-2 py-0.5 rounded font-medium ${
                      d.schedule_type === "narcotic" || d.schedule_type === "psychotropic" || d.schedule_type === "X"
                        ? "bg-red-100 text-red-700" : d.schedule_type === "H1" ? "bg-amber-100 text-amber-700"
                        : d.schedule_type === "H" ? "bg-blue-100 text-blue-700" : "bg-green-100 text-green-700"
                    }`}>{d.schedule_type}</span>
                  </td>
                  <td className="p-3 text-right font-mono">{parseFloat(d.mrp || 0).toFixed(2)}</td>
                  <td className="p-3 text-center">
                    {d.is_formulary ? <CheckCircle className="h-4 w-4 text-green-600 mx-auto" /> : <XCircle className="h-4 w-4 text-red-400 mx-auto" />}
                  </td>
                  <td className="p-3 text-center">
                    <div className="flex items-center justify-center gap-1">
                      {d.is_cold_chain && <Thermometer className="h-3.5 w-3.5 text-blue-500" />}
                      {d.is_habit_forming && <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />}
                    </div>
                  </td>
                  <td className="p-3">
                    <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); setSelectedDrug(d); setShowDetail(true); }}>
                      <Eye className="h-4 w-4" />
                    </Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {showAdd && <AddDrugDialog categories={categories || []} onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-drugs"] }); qc.invalidateQueries({ queryKey: ["pharm-stats"] }); toast({ title: "Drug added" }); }} />}
      {showDetail && selectedDrug && <DrugDetailDialog drug={selectedDrug} detail={drugDetail} onClose={() => { setShowDetail(false); setSelectedDrug(null); }} />}
    </div>
  );
}

function AddDrugDialog({ categories, onClose, onDone }: { categories: any[]; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState<any>({
    brandName: "", genericName: "", manufacturer: "", drugCategoryId: null,
    dosageForm: "tablet", strength: "", unitOfMeasure: "strip", hsnCode: "",
    gstRate: 12, mrp: 0, scheduleType: "OTC", isHabitForming: false,
    isColdChain: false, storageCondition: "", reorderLevel: 10, minStock: 5,
    maxStock: 500, isFormulary: true, formularyNotes: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.brandName || !form.genericName) { toast({ title: "Brand and generic name required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/drugs", { ...form, drugCategoryId: form.drugCategoryId ? parseInt(form.drugCategoryId) : null });
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Add New Drug</DialogTitle></DialogHeader>
        <div className="grid grid-cols-2 gap-4">
          <div><Label>Brand Name *</Label><Input value={form.brandName} onChange={(e) => setForm({ ...form, brandName: e.target.value })} /></div>
          <div><Label>Generic Name *</Label><Input value={form.genericName} onChange={(e) => setForm({ ...form, genericName: e.target.value })} /></div>
          <div><Label>Manufacturer</Label><Input value={form.manufacturer} onChange={(e) => setForm({ ...form, manufacturer: e.target.value })} /></div>
          <div><Label>Category</Label>
            <Select value={form.drugCategoryId || "none"} onValueChange={(v) => setForm({ ...form, drugCategoryId: v === "none" ? null : v })}>
              <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">None</SelectItem>
                {categories.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Dosage Form</Label>
            <Select value={form.dosageForm} onValueChange={(v) => setForm({ ...form, dosageForm: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{DOSAGE_FORMS.map(f => <SelectItem key={f} value={f}>{f.charAt(0).toUpperCase() + f.slice(1)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div><Label>Strength</Label><Input value={form.strength} onChange={(e) => setForm({ ...form, strength: e.target.value })} placeholder="e.g. 500mg" /></div>
          <div><Label>Unit of Measure</Label><Input value={form.unitOfMeasure} onChange={(e) => setForm({ ...form, unitOfMeasure: e.target.value })} /></div>
          <div><Label>HSN Code</Label><Input value={form.hsnCode} onChange={(e) => setForm({ ...form, hsnCode: e.target.value })} /></div>
          <div><Label>GST Rate (%)</Label><Input type="number" value={form.gstRate} onChange={(e) => setForm({ ...form, gstRate: parseFloat(e.target.value) || 0 })} /></div>
          <div><Label>MRP</Label><Input type="number" value={form.mrp} onChange={(e) => setForm({ ...form, mrp: parseFloat(e.target.value) || 0 })} /></div>
          <div><Label>Schedule Type</Label>
            <Select value={form.scheduleType} onValueChange={(v) => setForm({ ...form, scheduleType: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{SCHEDULE_TYPES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div><Label>Storage Condition</Label><Input value={form.storageCondition} onChange={(e) => setForm({ ...form, storageCondition: e.target.value })} placeholder="e.g. Store below 25C" /></div>
          <div className="flex items-center gap-4 col-span-2 pt-2">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={form.isFormulary} onChange={(e) => setForm({ ...form, isFormulary: e.target.checked })} className="rounded" />In Formulary
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={form.isColdChain} onChange={(e) => setForm({ ...form, isColdChain: e.target.checked })} className="rounded" />Cold Chain
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={form.isHabitForming} onChange={(e) => setForm({ ...form, isHabitForming: e.target.checked })} className="rounded" />Habit Forming
            </label>
          </div>
          <div className="col-span-2">
            <Label>Reorder / Min / Max Stock</Label>
            <div className="flex gap-2">
              <Input type="number" value={form.reorderLevel} onChange={(e) => setForm({ ...form, reorderLevel: parseInt(e.target.value) || 0 })} placeholder="Reorder" />
              <Input type="number" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: parseInt(e.target.value) || 0 })} placeholder="Min" />
              <Input type="number" value={form.maxStock} onChange={(e) => setForm({ ...form, maxStock: parseInt(e.target.value) || 0 })} placeholder="Max" />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save Drug"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DrugDetailDialog({ drug, detail, onClose }: { drug: any; detail: any; onClose: () => void }) {
  const [detailTab, setDetailTab] = useState<"details" | "interactions" | "generics" | "rack" | "lasa">("details");
  const [rackAdjWarning, setRackAdjWarning] = useState<any>(null);

  const { data: lasaAlerts } = useQuery({
    queryKey: ["drug-lasa-alerts", drug.id],
    queryFn: () => apiFetch(`/pharmacy/lasa/check-alert?drugId=${drug.id}`),
  });

  useEffect(() => {
    if (detailTab !== "rack" || rackAdjWarning || !detail?.rackLocations?.length || !drug.id) return;
    const loc = detail.rackLocations[0];
    apiFetch(`/pharmacy/lasa/check-rack-adjacency?drugId=${drug.id}&rackCode=${loc.rack_code}&shelf=${loc.shelf}`)
      .then(res => setRackAdjWarning(res))
      .catch(err => console.error("Rack adjacency check failed:", err));
  }, [detailTab, drug.id, detail?.rackLocations, rackAdjWarning]);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pill className="h-5 w-5" />{drug.brand_name}
            <span className="text-sm font-normal text-muted-foreground">({drug.generic_name})</span>
            {lasaAlerts?.hasAlerts && (
              <span className="text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-medium">LASA</span>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="flex gap-1 bg-muted/50 rounded-lg p-1 mb-4">
          {[
            { id: "details" as const, label: "Details" },
            { id: "interactions" as const, label: `Interactions (${detail?.interactions?.length || 0})` },
            { id: "generics" as const, label: `Brands (${detail?.genericBrands?.length || 0})` },
            { id: "rack" as const, label: `Rack (${detail?.rackLocations?.length || 0})` },
            { id: "lasa" as const, label: `LASA (${lasaAlerts?.alerts?.length || 0})` },
          ].map((t) => (
            <button key={t.id} onClick={() => setDetailTab(t.id)}
              className={`flex-1 text-xs font-medium py-2 rounded-md transition ${detailTab === t.id ? "bg-background shadow-sm" : "text-muted-foreground"}`}>
              {t.label}
            </button>
          ))}
        </div>

        {detailTab === "details" && (
          <div className="grid grid-cols-3 gap-3 text-sm">
            <InfoField label="Brand" value={drug.brand_name} />
            <InfoField label="Generic" value={drug.generic_name} />
            <InfoField label="Manufacturer" value={drug.manufacturer} />
            <InfoField label="Category" value={drug.category_name} />
            <InfoField label="Dosage Form" value={drug.dosage_form} />
            <InfoField label="Strength" value={drug.strength} />
            <InfoField label="Schedule" value={drug.schedule_type} />
            <InfoField label="MRP" value={`Rs ${parseFloat(drug.mrp || 0).toFixed(2)}`} />
            <InfoField label="GST" value={`${drug.gst_rate}%`} />
            <InfoField label="HSN" value={drug.hsn_code} />
            <InfoField label="Storage" value={drug.storage_condition} />
            <InfoField label="Unit" value={drug.unit_of_measure} />
            <InfoField label="Reorder Level" value={drug.reorder_level} />
            <InfoField label="Min Stock" value={drug.min_stock} />
            <InfoField label="Max Stock" value={drug.max_stock} />
            <div className="col-span-3 flex gap-4 pt-2">
              <FlagBadge label="Formulary" active={drug.is_formulary} />
              <FlagBadge label="Cold Chain" active={drug.is_cold_chain} />
              <FlagBadge label="Habit Forming" active={drug.is_habit_forming} />
            </div>
            {drug.formulary_notes && <div className="col-span-3"><Label className="text-xs text-muted-foreground">Formulary Notes</Label><p className="text-sm">{drug.formulary_notes}</p></div>}
          </div>
        )}

        {detailTab === "interactions" && (
          <div className="space-y-2">
            {!detail?.interactions?.length ? (
              <p className="text-sm text-muted-foreground p-4 text-center">No known interactions found</p>
            ) : (
              detail.interactions.map((i: any) => (
                <div key={i.id} className="border rounded-lg p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <div className="font-medium text-sm">{i.drug_a_generic} + {i.drug_b_generic}</div>
                    <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[i.severity]}`}>{i.severity}</span>
                  </div>
                  {i.interaction_description && <p className="text-xs text-muted-foreground">{i.interaction_description}</p>}
                  {i.clinical_effect && <p className="text-xs"><span className="font-medium">Effect:</span> {i.clinical_effect}</p>}
                  {i.management_recommendation && <p className="text-xs"><span className="font-medium">Management:</span> {i.management_recommendation}</p>}
                </div>
              ))
            )}
          </div>
        )}

        {detailTab === "generics" && (
          <div className="space-y-2">
            {!detail?.genericBrands?.length ? (
              <p className="text-sm text-muted-foreground p-4 text-center">No generic-brand mappings</p>
            ) : (
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50">
                    <tr>
                      <th className="text-left p-2 font-medium">Brand</th>
                      <th className="text-left p-2 font-medium">Manufacturer</th>
                      <th className="text-left p-2 font-medium">Strength</th>
                      <th className="text-left p-2 font-medium">Form</th>
                      <th className="text-center p-2 font-medium">Preferred</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.genericBrands.map((g: any) => (
                      <tr key={g.id} className="border-t">
                        <td className="p-2 font-medium">{g.brand_name}</td>
                        <td className="p-2 text-muted-foreground">{g.manufacturer}</td>
                        <td className="p-2">{g.strength}</td>
                        <td className="p-2 capitalize">{g.form}</td>
                        <td className="p-2 text-center">{g.is_preferred_generic ? <CheckCircle className="h-4 w-4 text-green-600 mx-auto" /> : "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {detailTab === "rack" && (
          <div className="space-y-2">
            {rackAdjWarning && rackAdjWarning.hasWarning && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-1">
                <p className="text-xs font-semibold text-amber-800 flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> LASA Rack Adjacency Warning</p>
                {rackAdjWarning.warnings.map((w: any, i: number) => (
                  <p key={i} className="text-xs text-amber-700">{w.message}</p>
                ))}
              </div>
            )}
            {!detail?.rackLocations?.length ? (
              <p className="text-sm text-muted-foreground p-4 text-center">No rack locations assigned</p>
            ) : (
              detail.rackLocations.map((r: any) => (
                <div key={r.id} className="border rounded-lg p-3 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-sm">{r.rack_code} / {r.shelf} / {r.bin}</div>
                    <div className="text-xs text-muted-foreground">{r.branch_name || "Branch"}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-xs px-2 py-0.5 rounded ${ZONE_COLORS[r.zone_type] || "bg-gray-100"}`}>{r.zone_type}</span>
                    {r.primary_location && <span className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded">Primary</span>}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {detailTab === "lasa" && (
          <div className="space-y-2">
            {!lasaAlerts?.alerts?.length ? (
              <p className="text-sm text-muted-foreground p-4 text-center">No LASA pairs found for this drug</p>
            ) : (
              lasaAlerts.alerts.map((alert: any) => (
                <div key={alert.pairId} className={`border rounded-lg p-3 space-y-1 ${alert.riskLevel === 'high' ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'}`}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`text-xs px-2 py-0.5 rounded font-medium ${alert.riskLevel === 'high' ? 'bg-red-200 text-red-800' : 'bg-amber-200 text-amber-800'}`}>
                        {alert.riskLevel.toUpperCase()} RISK
                      </span>
                      <span className="text-xs text-muted-foreground">{alert.similarityType}</span>
                    </div>
                    {alert.requiresSecondVerification && (
                      <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">Requires 2nd verification</span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 mt-2">
                    <div>
                      <p className="text-xs text-muted-foreground">This drug</p>
                      <TallManText text={alert.currentDrugTallman} className="text-sm font-medium" />
                    </div>
                    <ArrowRight className="h-4 w-4 text-muted-foreground" />
                    <div>
                      <p className="text-xs text-muted-foreground">Confusable with</p>
                      <TallManText text={alert.confusableDrugTallman} className="text-sm font-medium" />
                    </div>
                  </div>
                  {alert.notes && <p className="text-xs text-muted-foreground mt-1">{alert.notes}</p>}
                </div>
              ))
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function InfoField({ label, value }: { label: string; value: any }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value || "-"}</div>
    </div>
  );
}

function FlagBadge({ label, active }: { label: string; active: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded ${active ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>
      {active ? <CheckCircle className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}{label}
    </span>
  );
}

function CategoriesTab() {
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState("none");
  const [desc, setDesc] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: categories, isLoading } = useQuery({ queryKey: ["pharm-categories"], queryFn: () => apiFetch("/pharmacy/categories") });

  const topLevel = categories?.filter((c: any) => !c.parent_category_id) || [];
  const getChildren = (parentId: number) => categories?.filter((c: any) => c.parent_category_id === parentId) || [];

  const handleAdd = async () => {
    if (!name.trim()) return;
    try {
      await apiPost("/pharmacy/categories", { name, parentCategoryId: parentId !== "none" ? parseInt(parentId) : null, description: desc || undefined });
      qc.invalidateQueries({ queryKey: ["pharm-categories"] });
      qc.invalidateQueries({ queryKey: ["pharm-stats"] });
      toast({ title: "Category added" });
      setShowAdd(false); setName(""); setParentId("none"); setDesc("");
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="text-lg font-semibold">Drug Categories</h3>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Category</Button>
      </div>

      {isLoading ? <p className="text-muted-foreground text-sm">Loading...</p> : (
        <div className="grid grid-cols-2 gap-4">
          {topLevel.map((cat: any) => (
            <div key={cat.id} className="border rounded-lg p-4">
              <div className="flex items-center justify-between mb-2">
                <h4 className="font-semibold">{cat.name}</h4>
                <span className="text-xs text-muted-foreground">{cat.drug_count} drugs</span>
              </div>
              {cat.description && <p className="text-xs text-muted-foreground mb-2">{cat.description}</p>}
              {getChildren(cat.id).length > 0 && (
                <div className="ml-4 space-y-1 border-l pl-3">
                  {getChildren(cat.id).map((child: any) => (
                    <div key={child.id} className="flex items-center justify-between text-sm">
                      <span>{child.name}</span>
                      <span className="text-xs text-muted-foreground">{child.drug_count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Category</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Name *</Label><Input value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div><Label>Parent Category</Label>
              <Select value={parentId} onValueChange={setParentId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None (Top Level)</SelectItem>
                  {topLevel.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label>Description</Label><Input value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button onClick={handleAdd}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FormularyTab() {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "in" | "out">("all");
  const qc = useQueryClient();
  const { toast } = useToast();

  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (filter === "in") params.set("formularyOnly", "true");

  const { data: drugs } = useQuery({
    queryKey: ["pharm-formulary", search, filter],
    queryFn: () => apiFetch(`/pharmacy/drugs?${params.toString()}`),
  });

  const filtered = filter === "out" ? drugs?.filter((d: any) => !d.is_formulary) : drugs;

  const toggleFormulary = async (drug: any) => {
    try {
      await apiPut(`/pharmacy/drugs/${drug.id}/formulary`, { isFormulary: !drug.is_formulary });
      qc.invalidateQueries({ queryKey: ["pharm-formulary"] });
      qc.invalidateQueries({ queryKey: ["pharm-stats"] });
      toast({ title: `${drug.brand_name} ${!drug.is_formulary ? "added to" : "removed from"} formulary` });
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search drugs..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <div className="flex gap-1 bg-muted/50 rounded-lg p-1">
          {[{ id: "all" as const, label: "All" }, { id: "in" as const, label: "In Formulary" }, { id: "out" as const, label: "Non-Formulary" }].map((f) => (
            <button key={f.id} onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${filter === f.id ? "bg-background shadow-sm" : "text-muted-foreground"}`}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-3 font-medium">Drug</th>
              <th className="text-left p-3 font-medium">Generic</th>
              <th className="text-left p-3 font-medium">Category</th>
              <th className="text-left p-3 font-medium">Schedule</th>
              <th className="text-left p-3 font-medium">Notes</th>
              <th className="text-center p-3 font-medium">Status</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {filtered?.map((d: any) => (
              <tr key={d.id} className="border-t hover:bg-muted/30">
                <td className="p-3 font-medium">{d.brand_name}</td>
                <td className="p-3 text-muted-foreground">{d.generic_name}</td>
                <td className="p-3 text-muted-foreground">{d.category_name || "-"}</td>
                <td className="p-3"><span className="text-xs px-2 py-0.5 rounded bg-gray-100">{d.schedule_type}</span></td>
                <td className="p-3 text-xs text-muted-foreground max-w-[200px] truncate">{d.formulary_notes || "-"}</td>
                <td className="p-3 text-center">
                  {d.is_formulary
                    ? <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded">In Formulary</span>
                    : <span className="text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded">Non-Formulary</span>}
                </td>
                <td className="p-3">
                  <Button variant="ghost" size="sm" onClick={() => toggleFormulary(d)}>
                    {d.is_formulary ? <ToggleRight className="h-4 w-4 text-green-600" /> : <ToggleLeft className="h-4 w-4 text-gray-400" />}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function InteractionsTab() {
  const [search, setSearch] = useState("");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [showAdd, setShowAdd] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (severityFilter !== "all") params.set("severity", severityFilter);

  const { data: interactions } = useQuery({
    queryKey: ["pharm-interactions", search, severityFilter],
    queryFn: () => apiFetch(`/pharmacy/interactions?${params.toString()}`),
  });

  const handleDelete = async (id: number) => {
    try {
      await apiDelete(`/pharmacy/interactions/${id}`);
      qc.invalidateQueries({ queryKey: ["pharm-interactions"] });
      qc.invalidateQueries({ queryKey: ["pharm-stats"] });
      toast({ title: "Interaction deleted" });
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search drugs..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={severityFilter} onValueChange={setSeverityFilter}>
          <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Severities</SelectItem>
            <SelectItem value="contraindicated">Contraindicated</SelectItem>
            <SelectItem value="severe">Severe</SelectItem>
            <SelectItem value="moderate">Moderate</SelectItem>
            <SelectItem value="mild">Mild</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Interaction</Button>
      </div>

      <div className="space-y-2">
        {interactions?.map((i: any) => (
          <div key={i.id} className="border rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm">{i.drug_a_generic}</span>
                <span className="text-muted-foreground text-sm">+</span>
                <span className="font-semibold text-sm">{i.drug_b_generic}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[i.severity]}`}>{i.severity}</span>
                <Button variant="ghost" size="sm" onClick={() => handleDelete(i.id)}><Trash2 className="h-4 w-4 text-red-400" /></Button>
              </div>
            </div>
            {i.interaction_description && <p className="text-sm text-muted-foreground">{i.interaction_description}</p>}
            {i.clinical_effect && <p className="text-sm"><span className="font-medium">Clinical Effect:</span> {i.clinical_effect}</p>}
            {i.management_recommendation && <p className="text-sm"><span className="font-medium">Management:</span> {i.management_recommendation}</p>}
          </div>
        ))}
      </div>

      {showAdd && <AddInteractionDialog onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-interactions"] }); qc.invalidateQueries({ queryKey: ["pharm-stats"] }); toast({ title: "Interaction added" }); }} />}
    </div>
  );
}

function AddInteractionDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ drugAGeneric: "", drugBGeneric: "", severity: "moderate", interactionDescription: "", clinicalEffect: "", managementRecommendation: "" });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.drugAGeneric || !form.drugBGeneric) { toast({ title: "Both drug names required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/interactions", form);
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add Drug Interaction</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Drug A (Generic) *</Label><Input value={form.drugAGeneric} onChange={(e) => setForm({ ...form, drugAGeneric: e.target.value })} /></div>
          <div><Label>Drug B (Generic) *</Label><Input value={form.drugBGeneric} onChange={(e) => setForm({ ...form, drugBGeneric: e.target.value })} /></div>
          <div><Label>Severity</Label>
            <Select value={form.severity} onValueChange={(v) => setForm({ ...form, severity: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="mild">Mild</SelectItem>
                <SelectItem value="moderate">Moderate</SelectItem>
                <SelectItem value="severe">Severe</SelectItem>
                <SelectItem value="contraindicated">Contraindicated</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label>Description</Label><Input value={form.interactionDescription} onChange={(e) => setForm({ ...form, interactionDescription: e.target.value })} /></div>
          <div><Label>Clinical Effect</Label><Input value={form.clinicalEffect} onChange={(e) => setForm({ ...form, clinicalEffect: e.target.value })} /></div>
          <div><Label>Management</Label><Input value={form.managementRecommendation} onChange={(e) => setForm({ ...form, managementRecommendation: e.target.value })} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InteractionCheckerTab() {
  const [drugInputs, setDrugInputs] = useState(["__none__", "__none__"]);
  const [result, setResult] = useState<any>(null);
  const [checking, setChecking] = useState(false);
  const { toast } = useToast();

  const { data: drugs, isLoading: drugsLoading } = useQuery({ queryKey: ["pharm-drugs-list"], queryFn: () => apiFetch("/pharmacy/drugs") });
  const genericNames = [...new Set((drugs || []).map((d: any) => d.generic_name))].sort();

  const addDrug = () => setDrugInputs([...drugInputs, "__none__"]);
  const removeDrug = (idx: number) => { if (drugInputs.length > 2) setDrugInputs(drugInputs.filter((_, i) => i !== idx)); };
  const updateDrug = (idx: number, val: string) => { const n = [...drugInputs]; n[idx] = val; setDrugInputs(n); };

  const checkInteractions = async () => {
    const names = drugInputs.filter(n => n && n !== "__none__");
    if (names.length < 2) { toast({ title: "Enter at least 2 drugs", variant: "destructive" }); return; }
    setChecking(true);
    try {
      const res = await apiPost("/pharmacy/check-interactions", { drugNames: names });
      setResult(res);
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setChecking(false);
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h3 className="text-lg font-semibold mb-1">Drug Interaction Checker</h3>
        <p className="text-sm text-muted-foreground">Enter two or more drugs to check for known interactions and allergen cross-reactivity</p>
      </div>

      {drugsLoading && <p className="text-sm text-muted-foreground">Loading drug database...</p>}
      <div className="space-y-3">
        {drugInputs.map((drug, idx) => (
          <div key={idx} className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground w-16">Drug {idx + 1}</span>
            <select
              value={drug}
              onChange={(e) => updateDrug(idx, e.target.value)}
              className="flex-1 h-10 rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid={`drug-select-${idx + 1}`}
            >
              <option value="__none__">-- Select drug (generic name) --</option>
              {genericNames.map((g: string) => <option key={g} value={g}>{g}</option>)}
            </select>
            {drugInputs.length > 2 && (
              <Button variant="ghost" size="sm" onClick={() => removeDrug(idx)}><XCircle className="h-4 w-4 text-red-400" /></Button>
            )}
          </div>
        ))}
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={addDrug}><Plus className="h-4 w-4 mr-1" />Add Drug</Button>
          <Button size="sm" onClick={checkInteractions} disabled={checking}>
            {checking ? "Checking..." : "Check Interactions"}
          </Button>
        </div>
      </div>

      {result && (
        <div className="space-y-4">
          <div className="flex gap-3">
            <StatCard label="Drugs Checked" value={result.drugCount} />
            <StatCard label="Pairs Checked" value={result.pairsChecked} />
            <StatCard label="Interactions Found" value={result.interactionsFound} accent={result.interactionsFound > 0 ? "text-red-600" : undefined} />
            <StatCard label="Allergy Warnings" value={result.allergyWarnings?.length || 0} accent={result.allergyWarnings?.length > 0 ? "text-amber-600" : undefined} />
          </div>

          {result.interactionsFound === 0 && result.allergyWarnings?.length === 0 ? (
            <div className="border rounded-lg p-6 text-center">
              <CheckCircle className="h-8 w-8 text-green-500 mx-auto mb-2" />
              <p className="font-medium">No interactions found</p>
              <p className="text-sm text-muted-foreground">The selected drugs have no known interactions in the database</p>
            </div>
          ) : (
            <>
              {result.interactions?.length > 0 && (
                <div>
                  <h4 className="font-semibold text-sm mb-2 flex items-center gap-1"><AlertTriangle className="h-4 w-4 text-red-500" />Drug Interactions</h4>
                  <div className="space-y-2">
                    {result.interactions.map((i: any, idx: number) => (
                      <div key={idx} className={`border-l-4 rounded-r-lg p-3 space-y-1 ${
                        i.severity === "contraindicated" || i.severity === "severe" ? "border-red-500 bg-red-50"
                        : i.severity === "moderate" ? "border-amber-500 bg-amber-50" : "border-blue-500 bg-blue-50"}`}>
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-sm">{i.drug_a_generic} + {i.drug_b_generic}</span>
                          <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[i.severity]}`}>{i.severity.toUpperCase()}</span>
                        </div>
                        {i.interaction_description && <p className="text-sm">{i.interaction_description}</p>}
                        {i.clinical_effect && <p className="text-xs"><span className="font-medium">Effect:</span> {i.clinical_effect}</p>}
                        {i.management_recommendation && <p className="text-xs"><span className="font-medium">Recommendation:</span> {i.management_recommendation}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {result.allergyWarnings?.length > 0 && (
                <div>
                  <h4 className="font-semibold text-sm mb-2 flex items-center gap-1"><Shield className="h-4 w-4 text-amber-500" />Allergy Warnings</h4>
                  <div className="space-y-2">
                    {result.allergyWarnings.map((a: any, idx: number) => (
                      <div key={idx} className="border-l-4 border-amber-500 bg-amber-50 rounded-r-lg p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-sm">{a.drug_generic} -- {a.allergen_class}</span>
                          <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[a.severity]}`}>{a.severity}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">Reaction: {a.reaction_type}</p>
                        {a.cross_reactivity_drugs?.length > 0 && (
                          <p className="text-xs">Cross-reactive: {(typeof a.cross_reactivity_drugs === "string" ? JSON.parse(a.cross_reactivity_drugs) : a.cross_reactivity_drugs).join(", ")}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function AllergiesTab() {
  const [showAdd, setShowAdd] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: allergies } = useQuery({ queryKey: ["pharm-allergies"], queryFn: () => apiFetch("/pharmacy/allergies") });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="text-lg font-semibold">Drug Allergy Database</h3>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Entry</Button>
      </div>

      <div className="space-y-2">
        {allergies?.map((a: any) => {
          const crossDrugs = typeof a.cross_reactivity_drugs === "string" ? JSON.parse(a.cross_reactivity_drugs) : (a.cross_reactivity_drugs || []);
          return (
            <div key={a.id} className="border rounded-lg p-4">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{a.drug_generic}</span>
                  <span className="text-xs bg-gray-100 px-2 py-0.5 rounded">{a.allergen_class}</span>
                </div>
                <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[a.severity]}`}>{a.severity}</span>
              </div>
              {a.reaction_type && <p className="text-sm text-muted-foreground">Reaction: {a.reaction_type}</p>}
              {crossDrugs.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  <span className="text-xs text-muted-foreground mr-1">Cross-reactive:</span>
                  {crossDrugs.map((d: string) => (
                    <span key={d} className="text-xs bg-red-50 text-red-700 px-1.5 py-0.5 rounded">{d}</span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {showAdd && <AddAllergyDialog onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-allergies"] }); toast({ title: "Allergy entry added" }); }} />}
    </div>
  );
}

function AddAllergyDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ drugGeneric: "", allergenClass: "", crossReactivityDrugs: "", reactionType: "", severity: "moderate" });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.drugGeneric || !form.allergenClass) { toast({ title: "Drug and allergen class required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/allergies", {
        ...form,
        crossReactivityDrugs: form.crossReactivityDrugs ? form.crossReactivityDrugs.split(",").map(s => s.trim()) : [],
      });
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add Drug Allergy Entry</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Drug (Generic) *</Label><Input value={form.drugGeneric} onChange={(e) => setForm({ ...form, drugGeneric: e.target.value })} /></div>
          <div><Label>Allergen Class *</Label><Input value={form.allergenClass} onChange={(e) => setForm({ ...form, allergenClass: e.target.value })} placeholder="e.g. Beta-Lactam, NSAID" /></div>
          <div><Label>Cross-Reactive Drugs (comma-separated)</Label><Input value={form.crossReactivityDrugs} onChange={(e) => setForm({ ...form, crossReactivityDrugs: e.target.value })} placeholder="Drug1, Drug2" /></div>
          <div><Label>Reaction Type</Label><Input value={form.reactionType} onChange={(e) => setForm({ ...form, reactionType: e.target.value })} placeholder="e.g. Anaphylaxis" /></div>
          <div><Label>Severity</Label>
            <Select value={form.severity} onValueChange={(v) => setForm({ ...form, severity: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="mild">Mild</SelectItem>
                <SelectItem value="moderate">Moderate</SelectItem>
                <SelectItem value="severe">Severe</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RackLocationsTab() {
  const [showAdd, setShowAdd] = useState(false);
  const [showAssign, setShowAssign] = useState<any>(null);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: racks } = useQuery({ queryKey: ["pharm-racks"], queryFn: () => apiFetch("/pharmacy/racks") });

  const grouped: Record<string, any[]> = {};
  racks?.forEach((r: any) => {
    const key = r.rack_code;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(r);
  });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-lg font-semibold">Rack Location Map</h3>
          <p className="text-sm text-muted-foreground">Visual grid of storage locations with occupancy</p>
        </div>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Location</Button>
      </div>

      <div className="grid grid-cols-3 gap-4">
        {Object.entries(grouped).map(([rackCode, locations]) => (
          <div key={rackCode} className="border rounded-lg overflow-hidden">
            <div className="bg-muted/50 px-4 py-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Grid3X3 className="h-4 w-4" />
                <span className="font-semibold">{rackCode}</span>
              </div>
              <span className={`text-xs px-2 py-0.5 rounded ${ZONE_COLORS[locations[0]?.zone_type] || "bg-gray-100"}`}>
                {locations[0]?.zone_type}
              </span>
            </div>
            <div className="p-3 space-y-2">
              {locations.map((loc: any) => {
                const occupancyPct = loc.capacity > 0 ? (loc.current_occupancy / loc.capacity) * 100 : 0;
                return (
                  <div key={loc.id} className="flex items-center justify-between text-sm border rounded p-2">
                    <div>
                      <span className="font-medium">{loc.shelf}/{loc.bin}</span>
                      <div className="text-xs text-muted-foreground">{loc.assigned_drugs} drugs assigned</div>
                    </div>
                    <div className="text-right">
                      <div className="text-xs text-muted-foreground">{loc.current_occupancy}/{loc.capacity}</div>
                      <div className="w-16 h-1.5 bg-gray-200 rounded-full mt-1">
                        <div className={`h-full rounded-full ${occupancyPct > 80 ? "bg-red-500" : occupancyPct > 50 ? "bg-amber-500" : "bg-green-500"}`}
                          style={{ width: `${Math.min(occupancyPct, 100)}%` }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {showAdd && <AddRackDialog onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-racks"] }); toast({ title: "Rack location added" }); }} />}
    </div>
  );
}

function AddRackDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ branchId: 1, rackCode: "", shelf: "", bin: "", zoneType: "ambient", capacity: 100 });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.rackCode) { toast({ title: "Rack code required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/racks", form);
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add Rack Location</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Rack Code *</Label><Input value={form.rackCode} onChange={(e) => setForm({ ...form, rackCode: e.target.value })} placeholder="e.g. R-A3" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Shelf</Label><Input value={form.shelf} onChange={(e) => setForm({ ...form, shelf: e.target.value })} placeholder="e.g. S1" /></div>
            <div><Label>Bin</Label><Input value={form.bin} onChange={(e) => setForm({ ...form, bin: e.target.value })} placeholder="e.g. B1" /></div>
          </div>
          <div><Label>Zone Type</Label>
            <Select value={form.zoneType} onValueChange={(v) => setForm({ ...form, zoneType: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ambient">Ambient</SelectItem>
                <SelectItem value="refrigerated">Refrigerated</SelectItem>
                <SelectItem value="frozen">Frozen</SelectItem>
                <SelectItem value="narcotic_safe">Narcotic Safe</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label>Capacity</Label><Input type="number" value={form.capacity} onChange={(e) => setForm({ ...form, capacity: parseInt(e.target.value) || 100 })} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
