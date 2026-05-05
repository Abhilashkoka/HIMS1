import { lazy, Suspense, useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Pill, Shield, AlertTriangle, BookOpen, Eye, Grid3X3,
  ListTree, Beaker, FileSpreadsheet, ClipboardList, Users,
  ArrowRight, Download, Package, Building2, FlaskConical, Droplets,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch, StatCard } from "./pharmacy/_shared";

const PrescriptionsTab = lazy(() => import("./pharmacy/PrescriptionsTab"));
const PatientsTab = lazy(() => import("./pharmacy/PatientsTab"));
const DrugMasterTab = lazy(() => import("./pharmacy/DrugMasterTab"));
const CategoriesTab = lazy(() => import("./pharmacy/CategoriesTab"));
const FormularyTab = lazy(() => import("./pharmacy/FormularyTab"));
const InteractionsTab = lazy(() => import("./pharmacy/InteractionsTab"));
const InteractionCheckerTab = lazy(() => import("./pharmacy/InteractionCheckerTab"));
const AllergiesTab = lazy(() => import("./pharmacy/AllergiesTab"));
const RackLocationsTab = lazy(() => import("./pharmacy/RackLocationsTab"));

const DispensingCounter = lazy(() => import("./DispensingCounter"));
const OtcSales = lazy(() => import("./OtcSales"));
const PharmacyBilling = lazy(() => import("./PharmacyBilling"));
const PharmacyReturns = lazy(() => import("./PharmacyReturns"));
const PharmacyInventory = lazy(() => import("./PharmacyInventory"));
const PharmacyCounselling = lazy(() => import("./PharmacyCounselling"));
const PharmacyReports = lazy(() => import("./PharmacyReports"));
const PharmacyBranches = lazy(() => import("./PharmacyBranches"));
const PharmacyHighAlert = lazy(() => import("./PharmacyHighAlert"));
const PharmacyLasa = lazy(() => import("./PharmacyLasa"));
const PharmacyADE = lazy(() => import("./PharmacyADE"));
const PharmacyCrashCart = lazy(() => import("./PharmacyCrashCart"));
const PharmacyCompounding = lazy(() => import("./PharmacyCompounding"));
const PharmacyPvgi = lazy(() => import("./PharmacyPvgi"));
const PharmacyBuffer = lazy(() => import("./PharmacyBuffer"));
const PharmacyFormularyMgmt = lazy(() => import("./PharmacyFormulary"));
const PharmacyVialTracking = lazy(() => import("./PharmacyVialTracking"));
const PharmacyAbdm = lazy(() => import("./PharmacyAbdm"));
const UddDashboard = lazy(() => import("./UddDashboard"));
const UddMedicationOrders = lazy(() => import("./UddMedicationOrders"));
const UddCartFill = lazy(() => import("./UddCartFill"));
const UddMar = lazy(() => import("./UddMar"));
const UddReconciliation = lazy(() => import("./UddReconciliation"));
const UddPrnWorkflow = lazy(() => import("./UddPrnWorkflow"));

type PharmacyRbacModule =
  | "dispensing" | "pos_billing" | "returns" | "stock" | "counselling" | "reports"
  | "high_alert" | "lasa" | "ade" | "crash_cart" | "compounding" | "udd" | "pvgi"
  | "buffer" | "formulary" | "med_recon" | "vial_tracking" | "abdm" | "branches";

const TAB_MODULE_MAP: Record<string, PharmacyRbacModule> = {
  "udd-dashboard": "udd", "udd-orders": "udd", "udd-cart-fill": "udd",
  "udd-mar": "udd", "udd-reconciliation": "med_recon", "udd-prn": "udd",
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

type Tab =
  | "drugs" | "categories" | "interactions" | "formulary" | "racks"
  | "checker" | "allergies" | "prescriptions" | "patients" | "dispensing"
  | "otc" | "billing" | "returns" | "inventory" | "counselling" | "reports"
  | "branches" | "high-alert" | "lasa" | "ade" | "crash-cart" | "compounding"
  | "udd-dashboard" | "udd-orders" | "udd-cart-fill" | "udd-mar"
  | "udd-reconciliation" | "udd-prn" | "vial-tracking" | "pvgi" | "buffer"
  | "formulary-mgmt" | "abdm";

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

function canAccessTab(tabId: string, role: string): boolean {
  const mod = TAB_MODULE_MAP[tabId];
  if (!mod) return true;
  const allowed = PHARMACY_READ_ROLES[mod];
  return allowed ? allowed.includes(role) : true;
}

function TabFallback() {
  return <div className="py-12 text-center text-sm text-muted-foreground">Loading…</div>;
}

export default function Pharmacy() {
  const { user } = useAuth();
  const userRole = user?.role || "pharmacist";
  const visibleTabs = TABS.filter((t) => canAccessTab(t.id, userRole));
  const defaultTab = (visibleTabs[0]?.id || "drugs") as Tab;
  const [tab, setTab] = useState<Tab>(defaultTab);
  const { data: stats } = useQuery({ queryKey: ["pharm-stats"], queryFn: () => apiFetch("/pharmacy/stats") });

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

      <Suspense fallback={<TabFallback />}>
        {tab === "udd-dashboard" && <UddDashboard onNavigate={(t: string) => setTab(t as Tab)} />}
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
      </Suspense>
    </div>
  );
}
