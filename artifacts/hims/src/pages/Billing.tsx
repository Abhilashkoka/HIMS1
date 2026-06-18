import { authFetch } from "@/lib/authFetch";
import React, { useState, useEffect, useCallback, useMemo } from "react";
import { useSearch } from "wouter";
import { formatBillPurpose } from "@workspace/shared";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import {
  LayoutList,
  Stethoscope,
  CreditCard,
  Percent,
  ShieldCheck,
  Scissors,
  PackageCheck,
  Receipt,
  History,
  Plus,
  Pencil,
  Save,
  X,
  Trash2,
  DollarSign,
  TrendingUp,
  FileText,
  BarChart3,
  Search,
  Banknote,
  Printer,
  XCircle,
  CheckCircle,
  Clock,
  AlertCircle,
  Eye,
  Zap,
  Monitor,
  Timer,
  LayoutDashboard,
  Globe,
  Download,
} from "lucide-react";
import { createPaymentIntent, type CreateIntentResponse } from "@/lib/payment-checkout";
import { PatientGatewayCheckout, type CheckoutPhase } from "@/components/PatientGatewayCheckout";
import { CounterManagement } from "./billing/CounterManagement";
import { ShiftManagement } from "./billing/ShiftManagement";
import { CounterDashboard } from "./billing/CounterDashboard";

const API = "/api";

function getToken() {
  return localStorage.getItem("hims_access_token") || "";
}

function authHeaders() {
  return { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" };
}

async function apiFetch(path: string, opts?: RequestInit) {
  const res = await authFetch(`${API}${path}`, { ...opts, headers: { ...authHeaders(), ...opts?.headers } });
  if (res.status === 401) {
    localStorage.removeItem("hims_access_token");
    localStorage.removeItem("hims_refresh_token");
    localStorage.removeItem("hims_user");
    window.location.href = "/";
    throw new Error("Session expired. Please log in again.");
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

function formatCurrency(n: number | string) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(n || 0));
}

function formatDate(d: string | null) {
  if (!d) return "--";
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

type Tab = "bill-create" | "bill-list" | "receipts" | "concessions" | "refund-tracker" | "exception-dashboard" | "appt-billing" | "path-billing" | "rad-billing" | "ot-advances" | "rates" | "doctor-rates" | "category-matrix" | "advance-rules" | "surgery-rules" | "packages" | "tax" | "payment-gate" | "rate-history" | "hc-billing" | "hc-tracker" | "hc-reports" | "counter-mgmt" | "shift-mgmt" | "counter-dashboard" | "price-list";

const TABS: { id: Tab; label: string; icon: any }[] = [
  { id: "bill-create", label: "Create Bill", icon: FileText },
  { id: "bill-list", label: "Bills & Payments", icon: Banknote },
  { id: "receipts", label: "Receipts", icon: Receipt },
  { id: "concessions", label: "Concession Queue", icon: Percent },
  { id: "refund-tracker", label: "Refund Tracker", icon: Receipt },
  { id: "exception-dashboard", label: "Exceptions", icon: AlertCircle },
  { id: "appt-billing", label: "OPD Billing Queue", icon: Stethoscope },
  { id: "path-billing", label: "Pathology Billing", icon: FileText },
  { id: "rad-billing", label: "Radiology Billing", icon: Zap },
  { id: "ot-advances", label: "OT Advances", icon: Scissors },
  { id: "price-list", label: "Price List", icon: Search },
  { id: "rates", label: "Service Rate Master", icon: LayoutList },
  { id: "doctor-rates", label: "Doctor Rate Card", icon: Stethoscope },
  { id: "category-matrix", label: "Patient Category Matrix", icon: DollarSign },
  { id: "advance-rules", label: "Advance Deposit Rules", icon: CreditCard },
  { id: "surgery-rules", label: "Surgery Advance Rules", icon: Scissors },
  { id: "packages", label: "Health Checkup Packages", icon: PackageCheck },
  { id: "hc-billing", label: "HC Billing", icon: PackageCheck },
  { id: "hc-tracker", label: "HC Tracker", icon: CheckCircle },
  { id: "hc-reports", label: "HC Reports", icon: FileText },
  { id: "tax", label: "GST / Tax Config", icon: BarChart3 },
  { id: "payment-gate", label: "Payment Gate", icon: ShieldCheck },
  { id: "rate-history", label: "Rate History", icon: History },
  { id: "counter-mgmt", label: "Counter Management", icon: Monitor },
  { id: "shift-mgmt", label: "Shift Management", icon: Timer },
  { id: "counter-dashboard", label: "Counter Dashboard", icon: LayoutDashboard },
];

const DEPARTMENTS = [
  { value: "OPD", label: "OPD" },
  { value: "lab", label: "Laboratory" },
  { value: "radiology", label: "Radiology" },
  { value: "IPD", label: "IPD" },
  { value: "OT", label: "Operation Theater" },
  { value: "pharmacy", label: "Pharmacy" },
  { value: "health_checkup", label: "Health Checkup" },
  { value: "ambulance", label: "Ambulance" },
  { value: "other", label: "Other" },
];

const SERVICE_TYPES = [
  { value: "consultation", label: "Consultation" },
  { value: "investigation", label: "Investigation" },
  { value: "procedure", label: "Procedure" },
  { value: "room_rent", label: "Room Rent" },
  { value: "package", label: "Package" },
  { value: "consumable", label: "Consumable" },
  { value: "other", label: "Other" },
];

const PATIENT_CATEGORIES = [
  { value: "general", label: "General" },
  { value: "staff", label: "Staff" },
  { value: "vip", label: "VIP" },
  { value: "senior_citizen", label: "Senior Citizen" },
  { value: "bpl", label: "BPL" },
  { value: "government", label: "Government" },
  { value: "corporate", label: "Corporate" },
];

const VISIT_TYPES = [
  { value: "new", label: "New Visit" },
  { value: "review", label: "Review" },
  { value: "specialist", label: "Specialist" },
  { value: "emergency", label: "Emergency" },
  { value: "video", label: "Video Consultation" },
  { value: "procedure", label: "Procedure" },
];

const ADMISSION_TYPES = [
  { value: "general", label: "General" },
  { value: "surgical", label: "Surgical" },
  { value: "ICU", label: "ICU" },
  { value: "maternity", label: "Maternity" },
  { value: "day_care", label: "Day Care" },
  { value: "emergency", label: "Emergency" },
];

export default function Billing() {
  // Task #929 — admins arriving from the cancellation-mapping
  // drill-down (Cancellation Mappings → matched bills → click bill #)
  // land here with `?bill=BILL_NUMBER` in the URL. Auto-switch to the
  // Bills & Payments tab and pre-filter to that exact bill so the
  // admin lands directly on the row, not a generic list. The query
  // param is read once on mount via useMemo to seed initial state;
  // the admin can still switch tabs / clear the search afterwards
  // without the URL fighting them.
  const search = useSearch();
  const initialBillNumber = useMemo(() => {
    const v = new URLSearchParams(search).get("bill");
    return v ? v.trim() : "";
  }, [search]);
  // Deep-link from the finance dashboard "Cancellations by Category" tile:
  // ?status=cancelled&category=<slug> lands directly on the cancelled-bills
  // view with that category pre-selected. Read once on mount to seed state.
  const initialStatus = useMemo(() => {
    const v = new URLSearchParams(search).get("status");
    return v ? v.trim().toLowerCase() : "";
  }, [search]);
  const initialCategory = useMemo(() => {
    const v = new URLSearchParams(search).get("category");
    return v ? v.trim().toLowerCase() : "";
  }, [search]);
  const [activeTab, setActiveTab] = useState<Tab>(
    initialBillNumber || initialStatus === "cancelled" ? "bill-list" : "bill-create",
  );

  const { data: engineStats } = useQuery({
    queryKey: ["billing-engine-stats"],
    queryFn: () => apiFetch("/billing/engine/stats"),
  });

  const { data: currentShift } = useQuery({
    queryKey: ["current-shift"],
    queryFn: () => apiFetch("/billing/engine/shifts/current"),
    refetchInterval: 15000,
  });

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Billing Module</h1>
          <p className="text-sm text-muted-foreground">Central Payment Engine and Rate Configuration</p>
        </div>
        {currentShift && (
          <div className="flex items-center gap-3 bg-green-50 border border-green-200 rounded-lg px-4 py-2 text-sm">
            <div className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
            <span className="font-medium text-green-800">{currentShift.counter_name}</span>
            <div className="flex gap-3 text-xs">
              <span>Cash: <strong>{formatCurrency(currentShift.total_cash)}</strong></span>
              <span>UPI: <strong>{formatCurrency(currentShift.total_upi)}</strong></span>
              <span>Card: <strong>{formatCurrency(currentShift.total_card)}</strong></span>
              <span className="font-bold text-green-800">Total: {formatCurrency(currentShift.total_collection)}</span>
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 md:grid-cols-5 gap-3">
        <StatCard label="Total Bills" value={engineStats?.total_bills || 0} icon={FileText} />
        <StatCard label="Pending" value={engineStats?.pending_bills || 0} icon={Clock} />
        <StatCard label="Collected" value={formatCurrency(engineStats?.total_collected || 0)} icon={Banknote} />
        <StatCard label="Outstanding" value={formatCurrency(engineStats?.total_outstanding || 0)} icon={AlertCircle} />
        <StatCard label="Receipts" value={engineStats?.total_receipts || 0} icon={Receipt} />
      </div>

      <div className="flex gap-1 overflow-x-auto border-b pb-px">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-1.5 px-3 py-2 text-sm whitespace-nowrap border-b-2 transition-colors ${
                activeTab === tab.id
                  ? "border-primary text-primary font-medium"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === "bill-create" && <BillCreation />}
      {activeTab === "bill-list" && (
        <BillList
          initialBillNumber={initialBillNumber}
          initialStatus={initialStatus}
          initialCategory={initialCategory}
        />
      )}
      {activeTab === "receipts" && <ReceiptList />}
      {activeTab === "concessions" && <ConcessionManager />}
      {activeTab === "refund-tracker" && <RefundTracker />}
      {activeTab === "exception-dashboard" && <ExceptionDashboard />}
      {activeTab === "appt-billing" && <AppointmentBillingQueue />}
      {activeTab === "path-billing" && <PathologyBillingQueue />}
      {activeTab === "rad-billing" && <RadiologyBillingQueue />}
      {activeTab === "ot-advances" && <OTAdvanceTracker />}
      {activeTab === "price-list" && <PriceList />}
      {activeTab === "rates" && <ServiceRateMaster />}
      {activeTab === "doctor-rates" && <DoctorRateCard />}
      {activeTab === "category-matrix" && <PatientCategoryMatrix />}
      {activeTab === "advance-rules" && <AdvanceDepositRules />}
      {activeTab === "surgery-rules" && <SurgeryAdvanceRules />}
      {activeTab === "packages" && <HealthCheckupPackages />}
      {activeTab === "hc-billing" && <HealthCheckupBilling />}
      {activeTab === "hc-tracker" && <HealthCheckupTracker />}
      {activeTab === "hc-reports" && <HealthCheckupReports />}
      {activeTab === "tax" && <TaxConfiguration />}
      {activeTab === "payment-gate" && <PaymentGate />}
      {activeTab === "rate-history" && <RateHistoryView />}
      {activeTab === "counter-mgmt" && <CounterManagement />}
      {activeTab === "shift-mgmt" && <ShiftManagement />}
      {activeTab === "counter-dashboard" && <CounterDashboard />}
    </div>
  );
}

function StatCard({ label, value, icon: Icon }: { label: string; value: number | string; icon: any }) {
  return (
    <Card>
      <CardContent className="p-3">
        <div className="flex items-center gap-2">
          <Icon className="h-4 w-4 text-muted-foreground" />
          <span className="text-xs text-muted-foreground">{label}</span>
        </div>
        <p className="text-xl font-semibold mt-1">{value}</p>
      </CardContent>
    </Card>
  );
}


function PriceList() {
  const [tab, setTab] = useState<"radiology" | "pathology">("radiology");
  const [search, setSearch] = useState("");
  const [modalityFilter, setModalityFilter] = useState<string>("all");
  const [deptFilter, setDeptFilter] = useState<string>("all");

  const { data: radiology = [], isLoading: radLoading } = useQuery<any[]>({
    queryKey: ["price-list-radiology"],
    queryFn: () => apiFetch("/radiology/investigations?active_only=true"),
    enabled: tab === "radiology",
    staleTime: 60_000,
  });

  const { data: pathology = [], isLoading: pathLoading } = useQuery<any[]>({
    queryKey: ["price-list-pathology"],
    queryFn: () => apiFetch("/pathology/test-master?active=true"),
    enabled: tab === "pathology",
    staleTime: 60_000,
  });

  const q = search.trim().toLowerCase();

  const filteredRad = radiology.filter((r: any) => {
    if (modalityFilter !== "all" && r.modality !== modalityFilter) return false;
    if (!q) return true;
    return [r.investigation_name, r.investigation_code, r.modality, r.body_region]
      .some((v) => String(v || "").toLowerCase().includes(q));
  });

  const filteredPath = pathology.filter((t: any) => {
    if (deptFilter !== "all" && t.department !== deptFilter) return false;
    if (!q) return true;
    return [t.name, t.department, t.code, t.short_name]
      .some((v) => String(v || "").toLowerCase().includes(q));
  });

  const modalities = Array.from(new Set(radiology.map((r: any) => r.modality).filter(Boolean))).sort();
  const departments = Array.from(new Set(pathology.map((t: any) => t.department).filter(Boolean))).sort();

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <CardTitle className="text-lg">Price List</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              Read-only catalog of every active investigation and lab test with its current rate.
              Edit prices from their respective module pages (Radiology → Investigation Master, Pathology → Test Catalog).
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 mt-3 flex-wrap">
          <div className="flex border rounded-md">
            <Button
              variant={tab === "radiology" ? "default" : "ghost"}
              size="sm"
              className="h-8 text-xs rounded-r-none"
              onClick={() => setTab("radiology")}
              data-testid="tab-price-list-radiology"
            >
              <Zap className="h-3.5 w-3.5 mr-1" /> Radiology Investigations
            </Button>
            <Button
              variant={tab === "pathology" ? "default" : "ghost"}
              size="sm"
              className="h-8 text-xs rounded-l-none"
              onClick={() => setTab("pathology")}
              data-testid="tab-price-list-pathology"
            >
              <FileText className="h-3.5 w-3.5 mr-1" /> Lab Tests
            </Button>
          </div>
          <div className="relative">
            <Search className="h-3.5 w-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              placeholder="Search by name or code…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-[260px] h-8 pl-7 text-sm"
              data-testid="input-price-list-search"
            />
          </div>
          {tab === "radiology" && modalities.length > 0 && (
            <Select value={modalityFilter} onValueChange={setModalityFilter}>
              <SelectTrigger className="w-[140px] h-8 text-xs" data-testid="select-price-list-modality">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Modalities</SelectItem>
                {modalities.map((m) => (
                  <SelectItem key={m as string} value={m as string}>{m as string}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {tab === "pathology" && departments.length > 0 && (
            <Select value={deptFilter} onValueChange={setDeptFilter}>
              <SelectTrigger className="w-[180px] h-8 text-xs" data-testid="select-price-list-department">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Departments</SelectItem>
                {departments.map((d) => (
                  <SelectItem key={d as string} value={d as string}>{d as string}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {tab === "radiology" ? (
          radLoading ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Loading investigations…</p>
          ) : filteredRad.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center" data-testid="text-price-list-empty-radiology">
              No investigations match your filter.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Investigation</TableHead>
                  <TableHead>Modality</TableHead>
                  <TableHead>Body Region</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead className="text-right">Duration</TableHead>
                  <TableHead className="text-right">Base Price</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredRad.map((r: any) => (
                  <TableRow key={r.id} data-testid={`row-price-radiology-${r.id}`}>
                    <TableCell className="font-mono text-xs">{r.investigation_code || "--"}</TableCell>
                    <TableCell className="text-sm font-medium">{r.investigation_name}</TableCell>
                    <TableCell className="text-xs">{r.modality || "--"}</TableCell>
                    <TableCell className="text-xs">{r.body_region || "--"}</TableCell>
                    <TableCell className="text-xs capitalize">{r.category || "--"}</TableCell>
                    <TableCell className="text-right text-xs">
                      {r.standard_duration_mins ? `${r.standard_duration_mins} min` : "--"}
                    </TableCell>
                    <TableCell className="text-right font-medium" data-testid={`text-price-radiology-${r.id}`}>
                      {r.base_price != null ? formatCurrency(r.base_price) : "--"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )
        ) : pathLoading ? (
          <p className="text-sm text-muted-foreground py-6 text-center">Loading lab tests…</p>
        ) : filteredPath.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center" data-testid="text-price-list-empty-pathology">
            No lab tests match your filter.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Test</TableHead>
                <TableHead>Department</TableHead>
                <TableHead className="text-right">TAT</TableHead>
                <TableHead className="text-right">Price</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredPath.map((t: any) => (
                <TableRow key={t.id} data-testid={`row-price-pathology-${t.id}`}>
                  <TableCell className="font-mono text-xs">{t.code || t.test_code || "--"}</TableCell>
                  <TableCell className="text-sm font-medium">{t.name}</TableCell>
                  <TableCell className="text-xs">{t.department || "--"}</TableCell>
                  <TableCell className="text-right text-xs">
                    {t.tat_minutes ? `${t.tat_minutes} min` : "--"}
                  </TableCell>
                  <TableCell className="text-right font-medium" data-testid={`text-price-pathology-${t.id}`}>
                    {t.price != null ? formatCurrency(t.price) : "--"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <div className="text-xs text-muted-foreground mt-3">
          {tab === "radiology"
            ? `${filteredRad.length} of ${radiology.length} investigations`
            : `${filteredPath.length} of ${pathology.length} lab tests`}
        </div>
      </CardContent>
    </Card>
  );
}


function ServiceRateMaster() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [deptFilter, setDeptFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [showDialog, setShowDialog] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState({
    serviceName: "", department: "OPD", serviceType: "consultation",
    baseRate: "", isGstApplicable: false, gstRate: "", gstHsnCode: "",
    effectiveFrom: new Date().toISOString().split("T")[0], effectiveTo: "",
    serviceCategoryId: "",
  });

  const { data: rates = [], isLoading } = useQuery({
    queryKey: ["billing-rates", deptFilter, typeFilter],
    queryFn: () => {
      const params = new URLSearchParams();
      if (deptFilter !== "all") params.set("department", deptFilter);
      if (typeFilter !== "all") params.set("serviceType", typeFilter);
      return apiFetch(`/billing/config/rates?${params}`);
    },
  });

  const { data: categories = [] } = useQuery({
    queryKey: ["billing-categories"],
    queryFn: () => apiFetch("/billing/config/categories"),
  });

  const saveMutation = useMutation({
    mutationFn: (data: any) =>
      editItem
        ? apiFetch(`/billing/config/rates/${editItem.id}`, { method: "PUT", body: JSON.stringify(data) })
        : apiFetch("/billing/config/rates", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["billing-rates"] });
      qc.invalidateQueries({ queryKey: ["billing-config-stats"] });
      toast({ title: editItem ? "Rate updated" : "Rate created" });
      setShowDialog(false);
      setEditItem(null);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function openCreate() {
    setEditItem(null);
    setForm({
      serviceName: "", department: "OPD", serviceType: "consultation",
      baseRate: "", isGstApplicable: false, gstRate: "", gstHsnCode: "",
      effectiveFrom: new Date().toISOString().split("T")[0], effectiveTo: "",
      serviceCategoryId: "",
    });
    setShowDialog(true);
  }

  function openEdit(item: any) {
    setEditItem(item);
    setForm({
      serviceName: item.serviceName,
      department: item.department,
      serviceType: item.serviceType,
      baseRate: String(item.baseRate),
      isGstApplicable: item.isGstApplicable,
      gstRate: String(item.gstRate || ""),
      gstHsnCode: item.gstHsnCode || "",
      effectiveFrom: item.effectiveFrom || "",
      effectiveTo: item.effectiveTo || "",
      serviceCategoryId: String(item.serviceCategoryId || ""),
    });
    setShowDialog(true);
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg">Service Rate Master</CardTitle>
            <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Service Rate</Button>
          </div>
          <div className="flex gap-2 mt-2">
            <Select value={deptFilter} onValueChange={setDeptFilter}>
              <SelectTrigger className="w-[160px]"><SelectValue placeholder="Department" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Departments</SelectItem>
                {DEPARTMENTS.map((d) => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger className="w-[160px]"><SelectValue placeholder="Type" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                {SERVICE_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Service Name</TableHead>
                <TableHead>Department</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Base Rate</TableHead>
                <TableHead>GST</TableHead>
                <TableHead>Effective</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">Loading...</TableCell></TableRow>
              ) : rates.length === 0 ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">No service rates found</TableCell></TableRow>
              ) : rates.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell className="font-mono text-xs">{r.serviceCode}</TableCell>
                  <TableCell className="font-medium">{r.serviceName}</TableCell>
                  <TableCell><Badge variant="outline">{r.department}</Badge></TableCell>
                  <TableCell className="text-sm capitalize">{r.serviceType?.replace("_", " ")}</TableCell>
                  <TableCell className="text-right font-medium">{formatCurrency(r.baseRate)}</TableCell>
                  <TableCell>{r.isGstApplicable ? `${r.gstRate}%` : "Exempt"}</TableCell>
                  <TableCell className="text-xs">{formatDate(r.effectiveFrom)}</TableCell>
                  <TableCell><Badge variant={r.isActive ? "default" : "secondary"}>{r.isActive ? "Active" : "Inactive"}</Badge></TableCell>
                  <TableCell>
                    <Button variant="ghost" size="sm" onClick={() => openEdit(r)}><Pencil className="h-3.5 w-3.5" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editItem ? "Edit Service Rate" : "Add Service Rate"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Service Name</Label>
              <Input value={form.serviceName} onChange={(e) => setForm({ ...form, serviceName: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Department</Label>
                <Select value={form.department} onValueChange={(v) => setForm({ ...form, department: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {DEPARTMENTS.map((d) => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Service Type</Label>
                <Select value={form.serviceType} onValueChange={(v) => setForm({ ...form, serviceType: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SERVICE_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Category</Label>
              <Select value={form.serviceCategoryId || "none"} onValueChange={(v) => setForm({ ...form, serviceCategoryId: v === "none" ? "" : v })}>
                <SelectTrigger><SelectValue placeholder="Select category" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">-- None --</SelectItem>
                  {categories.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Base Rate (INR)</Label>
                <Input type="number" value={form.baseRate} onChange={(e) => setForm({ ...form, baseRate: e.target.value })} />
              </div>
              <div className="flex items-center gap-2 mt-6">
                <Switch checked={form.isGstApplicable} onCheckedChange={(v) => setForm({ ...form, isGstApplicable: v })} />
                <Label>GST Applicable</Label>
              </div>
            </div>
            {form.isGstApplicable && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>GST Rate (%)</Label>
                  <Input type="number" value={form.gstRate} onChange={(e) => setForm({ ...form, gstRate: e.target.value })} />
                </div>
                <div>
                  <Label>HSN/SAC Code</Label>
                  <Input value={form.gstHsnCode} onChange={(e) => setForm({ ...form, gstHsnCode: e.target.value })} />
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Effective From</Label>
                <Input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} />
              </div>
              <div>
                <Label>Effective To (optional)</Label>
                <Input type="date" value={form.effectiveTo} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowDialog(false)}>Cancel</Button>
              <Button
                onClick={() => saveMutation.mutate({
                  ...form,
                  serviceCategoryId: form.serviceCategoryId || null,
                  effectiveTo: form.effectiveTo || null,
                })}
                disabled={!form.serviceName || !form.baseRate}
              >
                <Save className="h-4 w-4 mr-1" /> {editItem ? "Update" : "Create"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function DoctorRateCard() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showDialog, setShowDialog] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState({
    doctorId: "", visitType: "new", patientCategory: "general",
    rate: "", validFrom: new Date().toISOString().split("T")[0], validTo: "",
  });

  const { data: rates = [] } = useQuery({
    queryKey: ["doctor-consultation-rates"],
    queryFn: () => apiFetch("/billing/config/doctor-rates"),
  });

  const { data: doctors = [] } = useQuery({
    queryKey: ["doctors-list"],
    queryFn: () => apiFetch("/doctors"),
  });

  const saveMutation = useMutation({
    mutationFn: (data: any) =>
      editItem
        ? apiFetch(`/billing/config/doctor-rates/${editItem.id}`, { method: "PUT", body: JSON.stringify(data) })
        : apiFetch("/billing/config/doctor-rates", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["doctor-consultation-rates"] });
      qc.invalidateQueries({ queryKey: ["billing-config-stats"] });
      toast({ title: editItem ? "Rate updated" : "Rate added" });
      setShowDialog(false);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/billing/config/doctor-rates/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["doctor-consultation-rates"] });
      toast({ title: "Rate deleted" });
    },
  });

  function openCreate() {
    setEditItem(null);
    setForm({
      doctorId: "", visitType: "new", patientCategory: "general",
      rate: "", validFrom: new Date().toISOString().split("T")[0], validTo: "",
    });
    setShowDialog(true);
  }

  function openEdit(item: any) {
    setEditItem(item);
    setForm({
      doctorId: String(item.doctor_id),
      visitType: item.visit_type,
      patientCategory: item.patient_category,
      rate: String(item.rate),
      validFrom: item.valid_from || "",
      validTo: item.valid_to || "",
    });
    setShowDialog(true);
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg">Doctor Consultation Rates</CardTitle>
            <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Rate</Button>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Doctor</TableHead>
                <TableHead>Visit Type</TableHead>
                <TableHead>Patient Category</TableHead>
                <TableHead className="text-right">Rate</TableHead>
                <TableHead>Valid From</TableHead>
                <TableHead>Valid To</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rates.length === 0 ? (
                <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground">No doctor rates configured</TableCell></TableRow>
              ) : rates.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.doctor_name || `Doctor #${r.doctor_id}`}</TableCell>
                  <TableCell className="capitalize">{r.visit_type?.replace("_", " ")}</TableCell>
                  <TableCell className="capitalize">{r.patient_category?.replace("_", " ")}</TableCell>
                  <TableCell className="text-right font-medium">{formatCurrency(r.rate)}</TableCell>
                  <TableCell className="text-xs">{formatDate(r.valid_from)}</TableCell>
                  <TableCell className="text-xs">{formatDate(r.valid_to)}</TableCell>
                  <TableCell><Badge variant={r.is_active ? "default" : "secondary"}>{r.is_active ? "Active" : "Inactive"}</Badge></TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button variant="ghost" size="sm" onClick={() => openEdit(r)}><Pencil className="h-3.5 w-3.5" /></Button>
                      <Button variant="ghost" size="sm" onClick={() => deleteMutation.mutate(r.id)}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editItem ? "Edit Doctor Rate" : "Add Doctor Rate"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Doctor</Label>
              <Select value={form.doctorId || "none"} onValueChange={(v) => setForm({ ...form, doctorId: v === "none" ? "" : v })}>
                <SelectTrigger><SelectValue placeholder="Select doctor" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">-- Select --</SelectItem>
                  {doctors.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.firstName} {d.lastName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Visit Type</Label>
                <Select value={form.visitType} onValueChange={(v) => setForm({ ...form, visitType: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {VISIT_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Patient Category</Label>
                <Select value={form.patientCategory} onValueChange={(v) => setForm({ ...form, patientCategory: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PATIENT_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Rate (INR)</Label>
              <Input type="number" value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Valid From</Label>
                <Input type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} />
              </div>
              <div>
                <Label>Valid To (optional)</Label>
                <Input type="date" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowDialog(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate({ ...form, validTo: form.validTo || null })} disabled={!form.doctorId || !form.rate}>
                <Save className="h-4 w-4 mr-1" /> {editItem ? "Update" : "Create"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function PatientCategoryMatrix() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: allRates = [] } = useQuery({
    queryKey: ["billing-rates-all"],
    queryFn: () => apiFetch("/billing/config/rates"),
  });

  const { data: categoryRates = [] } = useQuery({
    queryKey: ["patient-category-rates"],
    queryFn: () => apiFetch("/billing/config/patient-category-rates"),
  });

  const bulkMutation = useMutation({
    mutationFn: (rates: any[]) => apiFetch("/billing/config/patient-category-rates/bulk", { method: "POST", body: JSON.stringify({ rates }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["patient-category-rates"] });
      toast({ title: "Rates saved" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const grouped: Record<number, Record<string, any>> = {};
  for (const cr of categoryRates) {
    if (!grouped[cr.service_rate_id]) grouped[cr.service_rate_id] = {};
    grouped[cr.service_rate_id][cr.patient_category] = cr;
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Patient Category Rate Matrix</CardTitle>
        <p className="text-sm text-muted-foreground">View service rates across patient categories. Edit individual rates in the Service Rate Master tab.</p>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="sticky left-0 bg-background z-10">Service</TableHead>
                <TableHead className="text-right">Base Rate</TableHead>
                {PATIENT_CATEGORIES.map((c) => (
                  <TableHead key={c.value} className="text-right">{c.label}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {allRates.slice(0, 20).map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell className="sticky left-0 bg-background z-10 font-medium text-sm">{r.serviceName}</TableCell>
                  <TableCell className="text-right">{formatCurrency(r.baseRate)}</TableCell>
                  {PATIENT_CATEGORIES.map((c) => {
                    const cr = grouped[r.id]?.[c.value];
                    return (
                      <TableCell key={c.value} className="text-right text-sm">
                        {cr ? (
                          <div>
                            <span className="font-medium">{formatCurrency(cr.rate)}</span>
                            {Number(cr.discount_percent) > 0 && (
                              <span className="text-xs text-muted-foreground ml-1">({cr.discount_percent}%)</span>
                            )}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">--</span>
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {allRates.length > 20 && (
          <p className="text-xs text-muted-foreground mt-2">Showing 20 of {allRates.length} services</p>
        )}
      </CardContent>
    </Card>
  );
}


function AdvanceDepositRules() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showDialog, setShowDialog] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState({
    admissionType: "general", depositType: "fixed_amount",
    fixedAmount: "", percentage: "", minimumDeposit: "", topUpTriggerPercent: "80",
  });

  const { data: rules = [] } = useQuery({
    queryKey: ["advance-deposit-rules"],
    queryFn: () => apiFetch("/billing/config/advance-rules"),
  });

  const saveMutation = useMutation({
    mutationFn: (data: any) =>
      editItem
        ? apiFetch(`/billing/config/advance-rules/${editItem.id}`, { method: "PUT", body: JSON.stringify(data) })
        : apiFetch("/billing/config/advance-rules", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["advance-deposit-rules"] });
      toast({ title: editItem ? "Rule updated" : "Rule added" });
      setShowDialog(false);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function openCreate() {
    setEditItem(null);
    setForm({ admissionType: "general", depositType: "fixed_amount", fixedAmount: "", percentage: "", minimumDeposit: "", topUpTriggerPercent: "80" });
    setShowDialog(true);
  }

  function openEdit(item: any) {
    setEditItem(item);
    setForm({
      admissionType: item.admissionType,
      depositType: item.depositType,
      fixedAmount: item.fixedAmount || "",
      percentage: item.percentage || "",
      minimumDeposit: String(item.minimumDeposit || ""),
      topUpTriggerPercent: String(item.topUpTriggerPercent || "80"),
    });
    setShowDialog(true);
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg">Advance Deposit Rules</CardTitle>
            <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Rule</Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {rules.map((r: any) => (
              <Card key={r.id} className={!r.isActive ? "opacity-50" : ""}>
                <CardContent className="p-4">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-semibold capitalize">{r.admissionType} Admission</h3>
                    <Button variant="ghost" size="sm" onClick={() => openEdit(r)}><Pencil className="h-3.5 w-3.5" /></Button>
                  </div>
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Deposit Type</span>
                      <span className="capitalize">{r.depositType?.replace("_", " ")}</span>
                    </div>
                    {r.depositType === "fixed_amount" && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Fixed Amount</span>
                        <span className="font-medium">{formatCurrency(r.fixedAmount || 0)}</span>
                      </div>
                    )}
                    {r.depositType === "percentage_of_estimate" && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Percentage</span>
                        <span className="font-medium">{r.percentage}%</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Minimum Deposit</span>
                      <span>{formatCurrency(r.minimumDeposit || 0)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Top-up Trigger</span>
                      <span>{r.topUpTriggerPercent}% utilized</span>
                    </div>
                  </div>
                  <Badge variant={r.isActive ? "default" : "secondary"} className="mt-2">
                    {r.isActive ? "Active" : "Inactive"}
                  </Badge>
                </CardContent>
              </Card>
            ))}
          </div>
        </CardContent>
      </Card>

      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editItem ? "Edit Deposit Rule" : "Add Deposit Rule"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Admission Type</Label>
              <Select value={form.admissionType} onValueChange={(v) => setForm({ ...form, admissionType: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ADMISSION_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Deposit Type</Label>
              <Select value={form.depositType} onValueChange={(v) => setForm({ ...form, depositType: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="fixed_amount">Fixed Amount</SelectItem>
                  <SelectItem value="percentage_of_estimate">Percentage of Estimate</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {form.depositType === "fixed_amount" && (
              <div>
                <Label>Fixed Amount (INR)</Label>
                <Input type="number" value={form.fixedAmount} onChange={(e) => setForm({ ...form, fixedAmount: e.target.value })} />
              </div>
            )}
            {form.depositType === "percentage_of_estimate" && (
              <div>
                <Label>Percentage (%)</Label>
                <Input type="number" value={form.percentage} onChange={(e) => setForm({ ...form, percentage: e.target.value })} />
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Minimum Deposit (INR)</Label>
                <Input type="number" value={form.minimumDeposit} onChange={(e) => setForm({ ...form, minimumDeposit: e.target.value })} />
              </div>
              <div>
                <Label>Top-up Trigger (%)</Label>
                <Input type="number" value={form.topUpTriggerPercent} onChange={(e) => setForm({ ...form, topUpTriggerPercent: e.target.value })} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowDialog(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate(form)}>
                <Save className="h-4 w-4 mr-1" /> {editItem ? "Update" : "Create"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function SurgeryAdvanceRules() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showDialog, setShowDialog] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState({
    procedureName: "", icd10Code: "", cptCode: "",
    advancePercent: "50", minimumAdvance: "",
    cancellationPolicy: [{ hours_before: 48, refund_percent: 100 }, { hours_before: 24, refund_percent: 75 }, { hours_before: 0, refund_percent: 50 }] as Array<{ hours_before: number; refund_percent: number }>,
  });

  const { data: rules = [] } = useQuery({
    queryKey: ["surgery-advance-rules"],
    queryFn: () => apiFetch("/billing/config/surgery-rules"),
  });

  const saveMutation = useMutation({
    mutationFn: (data: any) =>
      editItem
        ? apiFetch(`/billing/config/surgery-rules/${editItem.id}`, { method: "PUT", body: JSON.stringify(data) })
        : apiFetch("/billing/config/surgery-rules", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["surgery-advance-rules"] });
      toast({ title: editItem ? "Rule updated" : "Rule added" });
      setShowDialog(false);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function openCreate() {
    setEditItem(null);
    setForm({
      procedureName: "", icd10Code: "", cptCode: "",
      advancePercent: "50", minimumAdvance: "",
      cancellationPolicy: [{ hours_before: 48, refund_percent: 100 }, { hours_before: 24, refund_percent: 75 }, { hours_before: 0, refund_percent: 50 }],
    });
    setShowDialog(true);
  }

  function openEdit(item: any) {
    setEditItem(item);
    setForm({
      procedureName: item.procedureName,
      icd10Code: item.icd10Code || "",
      cptCode: item.cptCode || "",
      advancePercent: String(item.advancePercent),
      minimumAdvance: String(item.minimumAdvance || ""),
      cancellationPolicy: item.cancellationPolicy || [],
    });
    setShowDialog(true);
  }

  function addCancellationTier() {
    setForm({ ...form, cancellationPolicy: [...form.cancellationPolicy, { hours_before: 0, refund_percent: 0 }] });
  }

  function removeCancellationTier(index: number) {
    const updated = form.cancellationPolicy.filter((_, i) => i !== index);
    setForm({ ...form, cancellationPolicy: updated });
  }

  function updateCancellationTier(index: number, field: string, value: number) {
    const updated = [...form.cancellationPolicy];
    (updated[index] as any)[field] = value;
    setForm({ ...form, cancellationPolicy: updated });
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg">Surgery Advance Rules</CardTitle>
            <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Rule</Button>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Procedure</TableHead>
                <TableHead>ICD-10</TableHead>
                <TableHead>CPT</TableHead>
                <TableHead className="text-right">Advance %</TableHead>
                <TableHead className="text-right">Min Advance</TableHead>
                <TableHead>Cancellation Tiers</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rules.length === 0 ? (
                <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground">No surgery rules configured</TableCell></TableRow>
              ) : rules.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.procedureName}</TableCell>
                  <TableCell className="font-mono text-xs">{r.icd10Code || "--"}</TableCell>
                  <TableCell className="font-mono text-xs">{r.cptCode || "--"}</TableCell>
                  <TableCell className="text-right">{r.advancePercent}%</TableCell>
                  <TableCell className="text-right">{formatCurrency(r.minimumAdvance)}</TableCell>
                  <TableCell>
                    <div className="flex gap-1 flex-wrap">
                      {(r.cancellationPolicy || []).map((t: any, i: number) => (
                        <Badge key={i} variant="outline" className="text-xs">
                          {t.hours_before > 0 ? `${t.hours_before}h` : "Same day"}: {t.refund_percent}%
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell><Badge variant={r.isActive ? "default" : "secondary"}>{r.isActive ? "Active" : "Inactive"}</Badge></TableCell>
                  <TableCell>
                    <Button variant="ghost" size="sm" onClick={() => openEdit(r)}><Pencil className="h-3.5 w-3.5" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editItem ? "Edit Surgery Rule" : "Add Surgery Rule"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Procedure Name</Label>
              <Input value={form.procedureName} onChange={(e) => setForm({ ...form, procedureName: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>ICD-10 Code</Label>
                <Input value={form.icd10Code} onChange={(e) => setForm({ ...form, icd10Code: e.target.value })} />
              </div>
              <div>
                <Label>CPT Code</Label>
                <Input value={form.cptCode} onChange={(e) => setForm({ ...form, cptCode: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Advance Percentage (%)</Label>
                <Input type="number" value={form.advancePercent} onChange={(e) => setForm({ ...form, advancePercent: e.target.value })} />
              </div>
              <div>
                <Label>Minimum Advance (INR)</Label>
                <Input type="number" value={form.minimumAdvance} onChange={(e) => setForm({ ...form, minimumAdvance: e.target.value })} />
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between mb-2">
                <Label>Cancellation Policy Tiers</Label>
                <Button variant="outline" size="sm" onClick={addCancellationTier}><Plus className="h-3 w-3 mr-1" /> Add Tier</Button>
              </div>
              <div className="space-y-2">
                {form.cancellationPolicy.map((tier, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <div className="flex-1">
                      <Input
                        type="number"
                        placeholder="Hours before"
                        value={tier.hours_before}
                        onChange={(e) => updateCancellationTier(i, "hours_before", parseInt(e.target.value) || 0)}
                      />
                    </div>
                    <span className="text-sm text-muted-foreground">hrs =</span>
                    <div className="flex-1">
                      <Input
                        type="number"
                        placeholder="Refund %"
                        value={tier.refund_percent}
                        onChange={(e) => updateCancellationTier(i, "refund_percent", parseInt(e.target.value) || 0)}
                      />
                    </div>
                    <span className="text-sm text-muted-foreground">% refund</span>
                    <Button variant="ghost" size="sm" onClick={() => removeCancellationTier(i)}><X className="h-3.5 w-3.5" /></Button>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowDialog(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate(form)} disabled={!form.procedureName}>
                <Save className="h-4 w-4 mr-1" /> {editItem ? "Update" : "Create"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function HealthCheckupPackages() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showDialog, setShowDialog] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState({
    packageName: "", description: "", packageRate: "",
    validForDays: "365", includedServices: [] as number[],
  });

  const { data: packages = [] } = useQuery({
    queryKey: ["health-checkup-packages"],
    queryFn: () => apiFetch("/billing/config/packages"),
  });

  const { data: allRates = [] } = useQuery({
    queryKey: ["billing-rates-all"],
    queryFn: () => apiFetch("/billing/config/rates"),
  });

  const saveMutation = useMutation({
    mutationFn: (data: any) =>
      editItem
        ? apiFetch(`/billing/config/packages/${editItem.id}`, { method: "PUT", body: JSON.stringify(data) })
        : apiFetch("/billing/config/packages", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["health-checkup-packages"] });
      qc.invalidateQueries({ queryKey: ["billing-config-stats"] });
      toast({ title: editItem ? "Package updated" : "Package created" });
      setShowDialog(false);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function openCreate() {
    setEditItem(null);
    setForm({ packageName: "", description: "", packageRate: "", validForDays: "365", includedServices: [] });
    setShowDialog(true);
  }

  function openEdit(item: any) {
    setEditItem(item);
    setForm({
      packageName: item.packageName,
      description: item.description || "",
      packageRate: String(item.packageRate),
      validForDays: String(item.validForDays || 365),
      includedServices: item.includedServices || [],
    });
    setShowDialog(true);
  }

  function toggleService(serviceId: number) {
    const current = form.includedServices;
    const updated = current.includes(serviceId) ? current.filter((id) => id !== serviceId) : [...current, serviceId];
    setForm({ ...form, includedServices: updated });
  }

  const individualTotal = form.includedServices.reduce((sum, svcId) => {
    const rate = allRates.find((r: any) => r.id === svcId);
    return sum + (rate ? Number(rate.baseRate) : 0);
  }, 0);

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg">Health Checkup Packages</CardTitle>
            <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> New Package</Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {packages.map((p: any) => (
              <Card key={p.id} className={!p.isActive ? "opacity-50" : ""}>
                <CardContent className="p-4">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <h3 className="font-semibold">{p.packageName}</h3>
                      <span className="text-xs font-mono text-muted-foreground">{p.packageCode}</span>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => openEdit(p)}><Pencil className="h-3.5 w-3.5" /></Button>
                  </div>
                  <p className="text-sm text-muted-foreground mb-2">{p.description || "No description"}</p>
                  <div className="flex justify-between items-end">
                    <div>
                      <span className="text-xs text-muted-foreground">Package Rate</span>
                      <p className="text-lg font-bold">{formatCurrency(p.packageRate)}</p>
                    </div>
                    <div className="text-right">
                      <span className="text-xs text-muted-foreground">{(p.includedServices || []).length} services</span>
                      <br />
                      <span className="text-xs">Valid: {p.validForDays} days</span>
                    </div>
                  </div>
                  <Badge variant={p.isActive ? "default" : "secondary"} className="mt-2">
                    {p.isActive ? "Active" : "Inactive"}
                  </Badge>
                </CardContent>
              </Card>
            ))}
          </div>
        </CardContent>
      </Card>

      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editItem ? "Edit Package" : "Create Package"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Package Name</Label>
              <Input value={form.packageName} onChange={(e) => setForm({ ...form, packageName: e.target.value })} />
            </div>
            <div>
              <Label>Description</Label>
              <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Package Rate (INR)</Label>
                <Input type="number" value={form.packageRate} onChange={(e) => setForm({ ...form, packageRate: e.target.value })} />
              </div>
              <div>
                <Label>Valid For (days)</Label>
                <Input type="number" value={form.validForDays} onChange={(e) => setForm({ ...form, validForDays: e.target.value })} />
              </div>
            </div>

            <div>
              <Label className="mb-2 block">Included Services ({form.includedServices.length} selected)</Label>
              {individualTotal > 0 && (
                <div className="flex gap-2 mb-2 text-sm">
                  <span>Individual total: {formatCurrency(individualTotal)}</span>
                  {Number(form.packageRate) > 0 && (
                    <span className="text-green-600">
                      Savings: {formatCurrency(individualTotal - Number(form.packageRate))} ({Math.round((1 - Number(form.packageRate) / individualTotal) * 100)}%)
                    </span>
                  )}
                </div>
              )}
              <div className="max-h-48 overflow-y-auto border rounded p-2 space-y-1">
                {allRates.map((r: any) => (
                  <label key={r.id} className="flex items-center gap-2 py-0.5 cursor-pointer hover:bg-muted px-1 rounded text-sm">
                    <input
                      type="checkbox"
                      checked={form.includedServices.includes(r.id)}
                      onChange={() => toggleService(r.id)}
                    />
                    <span className="flex-1">{r.serviceName}</span>
                    <span className="text-muted-foreground">{formatCurrency(r.baseRate)}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowDialog(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate(form)} disabled={!form.packageName || !form.packageRate}>
                <Save className="h-4 w-4 mr-1" /> {editItem ? "Update" : "Create"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function TaxConfiguration() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showDialog, setShowDialog] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState({
    serviceCategory: "", isExempt: true, gstRate: "0", hsnSacCode: "",
    effectiveFrom: new Date().toISOString().split("T")[0],
  });

  const { data: configs = [] } = useQuery({
    queryKey: ["tax-configuration"],
    queryFn: () => apiFetch("/billing/config/tax"),
  });

  const saveMutation = useMutation({
    mutationFn: (data: any) =>
      editItem
        ? apiFetch(`/billing/config/tax/${editItem.id}`, { method: "PUT", body: JSON.stringify(data) })
        : apiFetch("/billing/config/tax", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tax-configuration"] });
      toast({ title: editItem ? "Config updated" : "Config added" });
      setShowDialog(false);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function openCreate() {
    setEditItem(null);
    setForm({ serviceCategory: "", isExempt: true, gstRate: "0", hsnSacCode: "", effectiveFrom: new Date().toISOString().split("T")[0] });
    setShowDialog(true);
  }

  function openEdit(item: any) {
    setEditItem(item);
    setForm({
      serviceCategory: item.serviceCategory,
      isExempt: item.isExempt,
      gstRate: String(item.gstRate || "0"),
      hsnSacCode: item.hsnSacCode || "",
      effectiveFrom: item.effectiveFrom || "",
    });
    setShowDialog(true);
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg">GST / Tax Configuration</CardTitle>
            <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Config</Button>
          </div>
          <p className="text-sm text-muted-foreground">Most hospital services are GST-exempt. Configure taxable services (cosmetic, non-medical) separately.</p>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Service Category</TableHead>
                <TableHead>Tax Status</TableHead>
                <TableHead>GST Rate</TableHead>
                <TableHead>HSN/SAC Code</TableHead>
                <TableHead>Effective From</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {configs.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground">No tax configs</TableCell></TableRow>
              ) : configs.map((c: any) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">{c.serviceCategory}</TableCell>
                  <TableCell>
                    <Badge variant={c.isExempt ? "default" : "destructive"}>
                      {c.isExempt ? "Exempt" : "Taxable"}
                    </Badge>
                  </TableCell>
                  <TableCell>{c.isExempt ? "--" : `${c.gstRate}%`}</TableCell>
                  <TableCell className="font-mono text-xs">{c.hsnSacCode || "--"}</TableCell>
                  <TableCell className="text-xs">{formatDate(c.effectiveFrom)}</TableCell>
                  <TableCell>
                    <Button variant="ghost" size="sm" onClick={() => openEdit(c)}><Pencil className="h-3.5 w-3.5" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editItem ? "Edit Tax Config" : "Add Tax Config"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Service Category</Label>
              <Input value={form.serviceCategory} onChange={(e) => setForm({ ...form, serviceCategory: e.target.value })} />
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={form.isExempt} onCheckedChange={(v) => setForm({ ...form, isExempt: v, gstRate: v ? "0" : form.gstRate })} />
              <Label>GST Exempt</Label>
            </div>
            {!form.isExempt && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>GST Rate (%)</Label>
                  <Input type="number" value={form.gstRate} onChange={(e) => setForm({ ...form, gstRate: e.target.value })} />
                </div>
                <div>
                  <Label>HSN/SAC Code</Label>
                  <Input value={form.hsnSacCode} onChange={(e) => setForm({ ...form, hsnSacCode: e.target.value })} />
                </div>
              </div>
            )}
            <div>
              <Label>Effective From</Label>
              <Input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowDialog(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate(form)} disabled={!form.serviceCategory}>
                <Save className="h-4 w-4 mr-1" /> {editItem ? "Update" : "Create"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function PaymentGate() {
  const { toast } = useToast();
  const [serviceType, setServiceType] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [gateResult, setGateResult] = useState<any>(null);
  const [checking, setChecking] = useState(false);
  const [showOverride, setShowOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");

  async function checkGate() {
    if (!serviceType || !serviceId) return;
    setChecking(true);
    try {
      const result = await apiFetch(`/billing/gate/check/${serviceType}/${serviceId}`);
      setGateResult(result);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setChecking(false);
    }
  }

  async function submitOverride() {
    if (!overrideReason.trim()) return;
    try {
      await apiFetch("/billing/gate/override", {
        method: "POST",
        body: JSON.stringify({ serviceType, serviceId, reason: overrideReason }),
      });
      toast({ title: "Override granted" });
      setShowOverride(false);
      setOverrideReason("");
      checkGate();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Central Payment Gate Check</CardTitle>
          <p className="text-sm text-muted-foreground">
            Every department must call this gate before allowing service access.
            Enter a service type and ID to check payment status.
          </p>
        </CardHeader>
        <CardContent>
          <div className="flex gap-3 items-end mb-4">
            <div className="flex-1">
              <Label>Service Type</Label>
              <Select value={serviceType || "none"} onValueChange={(v) => setServiceType(v === "none" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="Select type" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">-- Select --</SelectItem>
                  <SelectItem value="opd">OPD</SelectItem>
                  <SelectItem value="ipd">IPD</SelectItem>
                  <SelectItem value="lab">Laboratory</SelectItem>
                  <SelectItem value="radiology">Radiology</SelectItem>
                  <SelectItem value="pharmacy">Pharmacy</SelectItem>
                  <SelectItem value="ot">Operation Theater</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex-1">
              <Label>Service / Bill ID</Label>
              <Input type="number" value={serviceId} onChange={(e) => setServiceId(e.target.value)} />
            </div>
            <Button onClick={checkGate} disabled={!serviceType || !serviceId || checking}>
              <ShieldCheck className="h-4 w-4 mr-1" /> Check Gate
            </Button>
          </div>

          {gateResult && (
            <Card className={gateResult.access_granted ? "border-green-500" : "border-red-500"}>
              <CardContent className="p-4">
                <div className="flex items-center gap-3 mb-3">
                  <div className={`h-10 w-10 rounded-full flex items-center justify-center ${gateResult.access_granted ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="font-semibold">{gateResult.access_granted ? "ACCESS GRANTED" : "PAYMENT REQUIRED"}</h3>
                    <p className="text-sm text-muted-foreground">{gateResult.gate_message}</p>
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div>
                    <span className="text-xs text-muted-foreground">Payment Status</span>
                    <Badge variant={gateResult.payment_status === "PAID" ? "default" : "destructive"} className="block mt-0.5">
                      {gateResult.payment_status}
                    </Badge>
                  </div>
                  <div>
                    <span className="text-xs text-muted-foreground">Paid Amount</span>
                    <p className="font-medium">{formatCurrency(gateResult.paid_amount)}</p>
                  </div>
                  <div>
                    <span className="text-xs text-muted-foreground">Balance Due</span>
                    <p className="font-medium">{formatCurrency(gateResult.balance_due)}</p>
                  </div>
                  <div>
                    <span className="text-xs text-muted-foreground">Receipt</span>
                    <p className="font-mono text-sm">{gateResult.receipt_number || "--"}</p>
                  </div>
                </div>
                {!gateResult.access_granted && (
                  <Button variant="outline" size="sm" className="mt-3" onClick={() => setShowOverride(true)}>
                    Emergency Override (Manager Only)
                  </Button>
                )}
              </CardContent>
            </Card>
          )}
        </CardContent>
      </Card>

      <Dialog open={showOverride} onOpenChange={setShowOverride}>
        <DialogContent>
          <DialogHeader><DialogTitle>Emergency Override</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            Only billing managers can grant emergency overrides. Override reason is mandatory and will be logged.
          </p>
          <div className="space-y-3">
            <div>
              <Label>Override Reason</Label>
              <Textarea value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} placeholder="Explain why payment gate is being overridden..." />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowOverride(false)}>Cancel</Button>
              <Button variant="destructive" onClick={submitOverride} disabled={!overrideReason.trim()}>
                Grant Override
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function RateHistoryView() {
  const { data: rates = [] } = useQuery({
    queryKey: ["billing-rates-all"],
    queryFn: () => apiFetch("/billing/config/rates"),
  });

  const [selectedService, setSelectedService] = useState<number | null>(null);

  const { data: history = [] } = useQuery({
    queryKey: ["rate-history", selectedService],
    queryFn: () => selectedService ? apiFetch(`/billing/config/rates/${selectedService}/history`) : Promise.resolve([]),
    enabled: !!selectedService,
  });

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Rate Change History</CardTitle>
        <p className="text-sm text-muted-foreground">Select a service to view its rate change timeline.</p>
      </CardHeader>
      <CardContent>
        <div className="mb-4">
          <Label>Service</Label>
          <Select value={String(selectedService || "none")} onValueChange={(v) => setSelectedService(v === "none" ? null : parseInt(v))}>
            <SelectTrigger className="w-[400px]"><SelectValue placeholder="Select a service" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">-- Select Service --</SelectItem>
              {rates.map((r: any) => (
                <SelectItem key={r.id} value={String(r.id)}>{r.serviceCode} - {r.serviceName}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {selectedService && (
          <div>
            {history.length === 0 ? (
              <p className="text-sm text-muted-foreground">No rate changes recorded for this service.</p>
            ) : (
              <div className="space-y-3">
                {history.map((h: any, i: number) => (
                  <div key={h.id} className="flex items-start gap-3">
                    <div className="flex flex-col items-center">
                      <div className="h-3 w-3 rounded-full bg-primary" />
                      {i < history.length - 1 && <div className="w-px h-8 bg-border" />}
                    </div>
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm line-through text-muted-foreground">{formatCurrency(h.old_rate)}</span>
                        <span className="text-sm">{"-->"}</span>
                        <span className="text-sm font-semibold">{formatCurrency(h.new_rate)}</span>
                        {Number(h.new_rate) > Number(h.old_rate) ? (
                          <Badge variant="destructive" className="text-xs">+{((Number(h.new_rate) - Number(h.old_rate)) / Number(h.old_rate) * 100).toFixed(1)}%</Badge>
                        ) : (
                          <Badge variant="default" className="text-xs">{((Number(h.new_rate) - Number(h.old_rate)) / Number(h.old_rate) * 100).toFixed(1)}%</Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {h.changed_by_name || "System"} | {formatDate(h.changed_at)}
                        {h.change_reason && ` | ${h.change_reason}`}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}


function BillCreation() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [searchQuery, setSearchQuery] = useState("");
  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [patientCategory, setPatientCategory] = useState("general");
  const [billType, setBillType] = useState("OPD_consultation");
  const [lineItems, setLineItems] = useState<Array<{
    serviceId: number | null; serviceName: string; quantity: number;
    unitRate: number; discountPercent: number; gstRate: number;
    isAutoConsultation?: boolean;
  }>>([]);
  const [selectedDoctor, setSelectedDoctor] = useState<any>(null);
  const [doctorSearch, setDoctorSearch] = useState("");
  const [concessionAmount, setConcessionAmount] = useState("");
  const [concessionReason, setConcessionReason] = useState("");
  const [showPayment, setShowPayment] = useState(false);
  const [createdBill, setCreatedBill] = useState<any>(null);
  const [patientContext, setPatientContext] = useState<any>(null);
  const [referralPartner, setReferralPartner] = useState<any>(null);
  const [referralSearch, setReferralSearch] = useState("");
  const [showAddReferrer, setShowAddReferrer] = useState(false);
  const [newReferrer, setNewReferrer] = useState({ doctor_name: "", phone: "", city: "", specialisation: "", registration_number: "", is_rmp: false });
  const [addingReferrer, setAddingReferrer] = useState(false);
  const [referrerError, setReferrerError] = useState("");

  const patientIdRef = React.useRef<number | null>(null);

  useEffect(() => {
    if (!selectedPatient) {
      setPatientContext(null);
      setSelectedDoctor(null);
      setDoctorSearch("");
      setReferralPartner(null);
      setReferralSearch("");
      patientIdRef.current = null;
      return;
    }
    const pid = selectedPatient.id;
    patientIdRef.current = pid;
    setSelectedDoctor(null);
    setDoctorSearch("");
    setReferralPartner(null);
    setReferralSearch("");
    setPatientContext(null);

    const today = new Date().toISOString().slice(0, 10);
    (async () => {
      try {
        const [visits, appointments] = await Promise.all([
          apiFetch(`/opd/visits?patient_id=${pid}&date=${today}`),
          apiFetch(`/opd/appointments?patient_id=${pid}&date=${today}`),
        ]);
        if (patientIdRef.current !== pid) return;

        const activeVisit = (visits || []).find((v: any) =>
          v.visit_status === "registered_unpaid" || v.visit_status === "registered_paid"
        ) || (visits || [])[0];
        const activeAppt = (appointments || []).find((a: any) =>
          a.status === "booked" || a.status === "confirmed" || a.status === "checked_in"
        ) || (appointments || [])[0];

        const ctx: any = { visits: visits || [], appointments: appointments || [] };

        if (activeVisit) {
          ctx.visitId = activeVisit.id;
          ctx.visitStatus = activeVisit.visit_status;
          ctx.doctorId = activeVisit.doctor_id;
          ctx.doctorName = activeVisit.doctor_name;
        }
        if (activeAppt) {
          ctx.appointmentId = activeAppt.id;
          ctx.appointmentNumber = activeAppt.appointment_number;
          ctx.tokenNumber = activeAppt.token_number;
          if (!ctx.doctorId) {
            ctx.doctorId = activeAppt.doctor_id;
            ctx.doctorName = `${activeAppt.doctor_first_name || ""} ${activeAppt.doctor_last_name || ""}`.trim();
          }
          ctx.specialization = activeAppt.specialization;
          ctx.departmentName = activeAppt.department_name;
        }

        if (patientIdRef.current !== pid) return;
        setPatientContext(ctx);

        if (ctx.doctorId && (doctors as any[]).length > 0) {
          const matchedDoctor = (doctors as any[]).find((d: any) => d.id === ctx.doctorId);
          if (matchedDoctor) {
            setSelectedDoctor(matchedDoctor);
            setDoctorSearch("");
          }
        }
        if (ctx.visitStatus === "registered_unpaid" || ctx.visitStatus === "registered_paid") {
          setBillType("OPD_consultation");
        }

        try {
          const params = new URLSearchParams();
          if (ctx.visitId) params.set("visitId", ctx.visitId);
          if (ctx.appointmentId) params.set("appointmentId", ctx.appointmentId);
          params.set("patientId", String(pid));
          const refCtx = await apiFetch(`/billing/engine/referral-context?${params}`);
          if (patientIdRef.current === pid) {
            if (refCtx && refCtx.referred_by_partner_id) {
              setReferralPartner({
                id: refCtx.referred_by_partner_id,
                partner_name: refCtx.partner_name,
                partner_type: refCtx.partner_type,
                partner_code: refCtx.partner_code,
              });
            } else {
              setReferralPartner(null);
            }
          }
        } catch {
          if (patientIdRef.current === pid) setReferralPartner(null);
        }
      } catch (e) {
        if (patientIdRef.current === pid) setPatientContext(null);
      }
    })();
  }, [selectedPatient]);

  const { data: doctors = [] } = useQuery({
    queryKey: ["doctors-list"],
    queryFn: () => apiFetch("/doctors"),
  });

  useEffect(() => {
    if (patientContext?.doctorId && !selectedDoctor && (doctors as any[]).length > 0) {
      const matchedDoctor = (doctors as any[]).find((d: any) => d.id === patientContext.doctorId);
      if (matchedDoctor) {
        setSelectedDoctor(matchedDoctor);
        setDoctorSearch("");
      }
    }
  }, [doctors, patientContext, selectedDoctor]);

  const filteredDoctors = (doctors as any[]).filter((d: any) => {
    if (d.isAvailable === false) return false;
    if (!doctorSearch || doctorSearch.length < 1) return true;
    const name = `${d.firstName || ""} ${d.lastName || ""}`.toLowerCase();
    return name.includes(doctorSearch.toLowerCase());
  });

  const { data: doctorRates, isFetched: doctorRatesFetched } = useQuery({
    queryKey: ["doctor-rates-for-bill", selectedDoctor?.id],
    queryFn: () => apiFetch(`/billing/config/doctor-rates?doctorId=${selectedDoctor.id}`),
    enabled: !!selectedDoctor,
  });

  const { data: defaultOpdServices } = useQuery({
    queryKey: ["default-opd-consultation-rate"],
    queryFn: () => apiFetch(`/billing/engine/services/search?q=consultation&patientCategory=general`),
  });

  const isConsultationType = billType === "OPD_consultation";

  const getVisitType = useCallback((bt: string): string => {
    if (bt === "OPD_consultation") return "new";
    return "new";
  }, []);

  const getDefaultConsultationRate = useCallback((): number => {
    if (Array.isArray(defaultOpdServices) && defaultOpdServices.length > 0) {
      const opdSvc = defaultOpdServices.find((s: any) => s.department === "OPD" && s.service_type === "consultation");
      if (opdSvc) return Number(opdSvc.effectiveRate || opdSvc.base_rate) || 0;
      return Number(defaultOpdServices[0].effectiveRate || defaultOpdServices[0].base_rate) || 0;
    }
    return 0;
  }, [defaultOpdServices]);

  useEffect(() => {
    if (!selectedDoctor || !isConsultationType) {
      setLineItems(prev => {
        const hasAuto = prev.some(item => item.isAutoConsultation);
        return hasAuto ? prev.filter(item => !item.isAutoConsultation) : prev;
      });
      return;
    }

    if (!doctorRatesFetched) return;

    const visitType = getVisitType(billType);
    const rates = Array.isArray(doctorRates) ? doctorRates : [];
    const today = new Date().toISOString().split("T")[0];
    const validRates = rates.filter((r: any) =>
      r.visit_type === visitType &&
      r.patient_category === patientCategory &&
      r.is_active !== false &&
      r.valid_from <= today &&
      (!r.valid_to || r.valid_to >= today)
    );
    validRates.sort((a: any, b: any) => (b.valid_from || "").localeCompare(a.valid_from || ""));
    const matchedRate = validRates.length > 0 ? validRates[0] : null;
    const consultationRate = matchedRate ? Number(matchedRate.rate) : getDefaultConsultationRate();
    const consultationName = `${visitType.charAt(0).toUpperCase() + visitType.slice(1)} Consultation`;

    setLineItems(prev => {
      const idx = prev.findIndex(item => item.isAutoConsultation);
      const newItem = {
        serviceId: null as number | null,
        serviceName: consultationName,
        quantity: 1,
        unitRate: consultationRate,
        discountPercent: 0,
        gstRate: 0,
        isAutoConsultation: true as const,
      };

      if (idx >= 0) {
        if (prev[idx].unitRate === consultationRate && prev[idx].serviceName === consultationName) {
          return prev;
        }
        const updated = [...prev];
        updated[idx] = newItem;
        return updated;
      }
      return [newItem, ...prev];
    });
  }, [selectedDoctor, doctorRates, doctorRatesFetched, billType, patientCategory, isConsultationType, getVisitType, getDefaultConsultationRate]);

  const { data: patients = [] } = useQuery({
    queryKey: ["patients-search", patientSearch],
    queryFn: () => patientSearch.length >= 2 ? apiFetch(`/patients?search=${encodeURIComponent(patientSearch)}`) : Promise.resolve([]),
    enabled: patientSearch.length >= 2,
  });

  const { data: services = [] } = useQuery({
    queryKey: ["service-search", searchQuery, patientCategory],
    queryFn: () => searchQuery.length >= 2 ? apiFetch(`/billing/engine/services/search?q=${encodeURIComponent(searchQuery)}&patientCategory=${patientCategory}`) : Promise.resolve([]),
    enabled: searchQuery.length >= 2,
  });

  const { data: referralPartners = [] } = useQuery({
    queryKey: ["referral-partner-search", referralSearch],
    queryFn: () => referralSearch.length >= 2 ? apiFetch(`/referral/partners/search?q=${encodeURIComponent(referralSearch)}`) : Promise.resolve([]),
    enabled: referralSearch.length >= 2,
  });

  const quickAddReferrer = async () => {
    if (!newReferrer.doctor_name.trim() || !newReferrer.phone.trim()) {
      setReferrerError("Doctor name and phone are required");
      return;
    }
    try {
      setAddingReferrer(true);
      setReferrerError("");
      const res = await authFetch(`${API}/referral/partners/quick-add`, {
        method: "POST",
        headers: { ...authHeaders() },
        body: JSON.stringify(newReferrer),
      });
      const d = await res.json();
      if (res.ok && d.id) {
        setReferralPartner(d);
        setShowAddReferrer(false);
        setNewReferrer({ doctor_name: "", phone: "", city: "", specialisation: "", registration_number: "", is_rmp: false });
        setReferralSearch("");
      } else if (res.status === 409 && d.existing) {
        setReferralPartner(d.existing);
        setShowAddReferrer(false);
        setNewReferrer({ doctor_name: "", phone: "", city: "", specialisation: "", registration_number: "", is_rmp: false });
        setReferralSearch("");
        toast({ title: "Existing partner selected", description: d.error });
      } else {
        setReferrerError(d.error || "Failed to add referrer");
      }
    } catch (e: any) { setReferrerError(e.message || "Network error"); } finally { setAddingReferrer(false); }
  };

  const createMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/engine/bills", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: (bill: any) => {
      qc.invalidateQueries({ queryKey: ["billing-engine-stats"] });
      setCreatedBill(bill);
      toast({ title: `Bill ${bill.bill_number} created` });
      setShowPayment(true);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function addService(svc: any) {
    setLineItems([...lineItems, {
      serviceId: svc.id,
      serviceName: svc.service_name,
      quantity: 1,
      unitRate: svc.effectiveRate || Number(svc.base_rate),
      discountPercent: svc.categoryDiscount || 0,
      gstRate: svc.is_gst_applicable ? Number(svc.gst_rate) : 0,
    }]);
    setSearchQuery("");
  }

  function updateLineItem(index: number, field: string, value: any) {
    const updated = [...lineItems];
    (updated[index] as any)[field] = value;
    setLineItems(updated);
  }

  function removeLineItem(index: number) {
    setLineItems(lineItems.filter((_, i) => i !== index));
  }

  const subtotal = lineItems.reduce((sum, item) => sum + item.quantity * item.unitRate, 0);
  const totalDiscount = lineItems.reduce((sum, item) => {
    const line = item.quantity * item.unitRate;
    return sum + line * (item.discountPercent / 100);
  }, 0);
  const taxable = subtotal - totalDiscount;
  const totalGst = lineItems.reduce((sum, item) => {
    const line = item.quantity * item.unitRate;
    const disc = line * (item.discountPercent / 100);
    return sum + (line - disc) * (item.gstRate / 100);
  }, 0);
  const conc = Number(concessionAmount) || 0;
  const netAmount = taxable + totalGst - conc;

  function handleCreateBill(isDraft: boolean) {
    if (!selectedPatient) { toast({ title: "Select a patient" }); return; }
    if (lineItems.length === 0) { toast({ title: "Add at least one service" }); return; }

    createMutation.mutate({
      patientId: selectedPatient.id,
      doctorId: selectedDoctor?.id || null,
      visitId: patientContext?.visitId || null,
      billType,
      patientCategory,
      items: lineItems.map((item) => ({
        serviceId: item.serviceId,
        serviceName: item.serviceName,
        quantity: item.quantity,
        unitRate: item.unitRate,
        discountPercent: item.discountPercent,
        gstRate: item.gstRate,
      })),
      concessionAmount: conc,
      concessionReason: concessionReason || null,
      isDraft,
      referralPartnerId: referralPartner?.id || null,
    });
  }

  return (
    <>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-lg">Bill Creation</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <Label>Patient</Label>
                  {selectedPatient ? (
                    <div className="flex items-center gap-2 border rounded px-3 py-2">
                      <span className="font-medium">{selectedPatient.firstName} {selectedPatient.lastName}</span>
                      <Badge variant="outline" className="text-xs">{selectedPatient.mrn}</Badge>
                      <Button variant="ghost" size="sm" className="ml-auto" onClick={() => { setSelectedPatient(null); setSelectedDoctor(null); setDoctorSearch(""); setPatientContext(null); setLineItems(prev => prev.filter(i => !i.isAutoConsultation)); }}>
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <div className="relative">
                      <Input
                        placeholder="Search patient name or MRN..."
                        value={patientSearch}
                        onChange={(e) => setPatientSearch(e.target.value)}
                      />
                      {patients.length > 0 && patientSearch.length >= 2 && (
                        <div className="absolute z-20 top-full left-0 right-0 bg-background border rounded-md shadow-lg max-h-48 overflow-y-auto mt-1">
                          {patients.map((p: any) => (
                            <button
                              key={p.id}
                              className="w-full text-left px-3 py-2 hover:bg-muted text-sm"
                              onClick={() => { setSelectedPatient(p); setPatientSearch(""); }}
                            >
                              {p.firstName} {p.lastName} <span className="text-muted-foreground">({p.mrn})</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div className="relative z-10">
                  <Label>Doctor</Label>
                  {selectedDoctor ? (
                    <div className="flex items-center gap-1 border rounded px-2 py-2 min-w-0">
                      <Stethoscope className="h-4 w-4 text-muted-foreground shrink-0" />
                      <span className="font-medium text-sm truncate">{selectedDoctor.firstName} {selectedDoctor.lastName}</span>
                      {selectedDoctor.specialization && <Badge variant="outline" className="text-xs shrink-0 hidden sm:inline-flex">{selectedDoctor.specialization}</Badge>}
                      <Button variant="ghost" size="sm" className="ml-auto shrink-0 h-6 w-6 p-0" onClick={() => { setSelectedDoctor(null); setDoctorSearch(""); }}>
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <div className="relative">
                      <Input
                        placeholder="Search doctor name..."
                        value={doctorSearch}
                        onChange={(e) => setDoctorSearch(e.target.value)}
                      />
                      {doctorSearch.length >= 1 && filteredDoctors.length > 0 && (
                        <div className="absolute z-20 top-full left-0 right-0 bg-background border rounded-md shadow-lg max-h-48 overflow-y-auto mt-1">
                          {filteredDoctors.slice(0, 20).map((d: any) => (
                            <button
                              key={d.id}
                              className="w-full text-left px-3 py-2 hover:bg-muted text-sm"
                              onClick={() => { setSelectedDoctor(d); setDoctorSearch(""); }}
                            >
                              {d.firstName} {d.lastName}
                              {d.specialization && <span className="text-muted-foreground ml-1">({d.specialization})</span>}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label>Bill Type</Label>
                    <Select value={billType} onValueChange={setBillType}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="OPD_consultation">OPD Consultation</SelectItem>
                        <SelectItem value="OPD_services">OPD Services</SelectItem>
                        <SelectItem value="lab">Laboratory</SelectItem>
                        <SelectItem value="radiology">Radiology</SelectItem>
                        <SelectItem value="IPD_advance">IPD Advance</SelectItem>
                        <SelectItem value="IPD_running">IPD Running</SelectItem>
                        <SelectItem value="IPD_final">IPD Final</SelectItem>
                        <SelectItem value="OT_advance">OT Advance</SelectItem>
                        <SelectItem value="health_checkup">Health Checkup</SelectItem>
                        <SelectItem value="pharmacy_OPD">Pharmacy OPD</SelectItem>
                        <SelectItem value="other">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Patient Category</Label>
                    <Select value={patientCategory} onValueChange={setPatientCategory}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {PATIENT_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>

              {patientContext && (patientContext.visitId || patientContext.appointmentId) && (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                  <p className="text-xs font-semibold text-blue-800 mb-1">Auto-populated from today's records</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-blue-700">
                    {patientContext.appointmentNumber && (
                      <span>Appointment: <strong>{patientContext.appointmentNumber}</strong></span>
                    )}
                    {patientContext.tokenNumber && (
                      <span>Token: <strong>{patientContext.tokenNumber}</strong></span>
                    )}
                    {patientContext.doctorName && (
                      <span>Doctor: <strong>{patientContext.doctorName}</strong></span>
                    )}
                    {patientContext.specialization && (
                      <span>Specialization: <strong>{patientContext.specialization}</strong></span>
                    )}
                    {patientContext.departmentName && (
                      <span>Department: <strong>{patientContext.departmentName}</strong></span>
                    )}
                    {patientContext.visitStatus && (
                      <span>Visit Status: <strong>{patientContext.visitStatus.replace(/_/g, " ")}</strong></span>
                    )}
                  </div>
                </div>
              )}

              <div>
                <Label>Add Services</Label>
                <div className="relative">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    className="pl-9"
                    placeholder="Search services from rate master..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  {services.length > 0 && searchQuery.length >= 2 && (
                    <div className="absolute z-20 top-full left-0 right-0 bg-background border rounded-md shadow-lg max-h-48 overflow-y-auto mt-1">
                      {services.map((s: any) => (
                        <button
                          key={s.id}
                          className="w-full text-left px-3 py-2 hover:bg-muted text-sm flex justify-between"
                          onClick={() => addService(s)}
                        >
                          <span>{s.service_name} <span className="text-muted-foreground">({s.department})</span></span>
                          <span className="font-medium">{formatCurrency(s.effectiveRate)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Service</TableHead>
                    <TableHead className="w-20">Qty</TableHead>
                    <TableHead className="w-28">Unit Rate</TableHead>
                    <TableHead className="w-24">Disc %</TableHead>
                    <TableHead className="w-20">GST %</TableHead>
                    <TableHead className="text-right w-28">Net</TableHead>
                    <TableHead className="w-10"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lineItems.length === 0 ? (
                    <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground">No services added</TableCell></TableRow>
                  ) : lineItems.map((item, i) => {
                    const lineTotal = item.quantity * item.unitRate;
                    const disc = lineTotal * (item.discountPercent / 100);
                    const tax = (lineTotal - disc) * (item.gstRate / 100);
                    const net = lineTotal - disc + tax;
                    return (
                      <TableRow key={i}>
                        <TableCell className="text-sm">{item.serviceName}</TableCell>
                        <TableCell>
                          <Input type="number" min={1} className="h-8" value={item.quantity} onChange={(e) => updateLineItem(i, "quantity", parseInt(e.target.value) || 1)} />
                        </TableCell>
                        <TableCell>
                          <Input type="number" className="h-8" value={item.unitRate} onChange={(e) => updateLineItem(i, "unitRate", parseFloat(e.target.value) || 0)} />
                        </TableCell>
                        <TableCell>
                          <Input type="number" className="h-8" value={item.discountPercent} onChange={(e) => updateLineItem(i, "discountPercent", parseFloat(e.target.value) || 0)} />
                        </TableCell>
                        <TableCell className="text-sm text-center">{item.gstRate}%</TableCell>
                        <TableCell className="text-right font-medium">{formatCurrency(net)}</TableCell>
                        <TableCell>
                          <Button variant="ghost" size="sm" onClick={() => removeLineItem(i)}><X className="h-3.5 w-3.5" /></Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Bill Summary</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Subtotal</span>
                <span>{formatCurrency(subtotal)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Discount</span>
                <span className="text-red-600">-{formatCurrency(totalDiscount)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">GST</span>
                <span>+{formatCurrency(totalGst)}</span>
              </div>
              {conc > 0 && (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Concession</span>
                  <span className="text-red-600">-{formatCurrency(conc)}</span>
                </div>
              )}
              <div className="border-t pt-2 flex justify-between font-semibold">
                <span>Net Amount</span>
                <span className="text-lg">{formatCurrency(netAmount)}</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Concession</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Input type="number" placeholder="Amount" value={concessionAmount} onChange={(e) => setConcessionAmount(e.target.value)} />
              <Select value={concessionReason || "none"} onValueChange={(v) => setConcessionReason(v === "none" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="Reason" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">-- Select Reason --</SelectItem>
                  <SelectItem value="Doctor's discretion">Doctor's discretion</SelectItem>
                  <SelectItem value="BPL">BPL</SelectItem>
                  <SelectItem value="Staff">Staff</SelectItem>
                  <SelectItem value="Hardship">Hardship</SelectItem>
                  <SelectItem value="Management">Management</SelectItem>
                </SelectContent>
              </Select>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Referral Source</CardTitle>
            </CardHeader>
            <CardContent>
              {referralPartner ? (
                <div className="flex items-center gap-2 bg-green-50 border border-green-200 rounded-lg px-3 py-2">
                  <div className="flex-1">
                    <div className="text-sm font-medium text-green-900">{referralPartner.partner_name}</div>
                    <div className="text-xs text-green-700">{referralPartner.partner_type?.replace(/_/g, " ")}{referralPartner.partner_code ? ` | ${referralPartner.partner_code}` : ""}</div>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => { setReferralPartner(null); setReferralSearch(""); }} className="text-xs h-7">Clear</Button>
                </div>
              ) : showAddReferrer ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">Add Referring Doctor</span>
                    <Button variant="ghost" size="sm" onClick={() => { setShowAddReferrer(false); setReferrerError(""); }} className="text-xs h-6">Back</Button>
                  </div>
                  {referrerError && <div className="text-xs text-red-600 bg-red-50 px-2 py-1 rounded">{referrerError}</div>}
                  <Input placeholder="Doctor Name *" value={newReferrer.doctor_name}
                    onChange={(e) => setNewReferrer({ ...newReferrer, doctor_name: e.target.value })} />
                  <Input placeholder="Phone *" value={newReferrer.phone}
                    onChange={(e) => setNewReferrer({ ...newReferrer, phone: e.target.value })} />
                  <div className="grid grid-cols-2 gap-2">
                    <Input placeholder="City" value={newReferrer.city}
                      onChange={(e) => setNewReferrer({ ...newReferrer, city: e.target.value })} />
                    <Input placeholder="Specialisation" value={newReferrer.specialisation}
                      onChange={(e) => setNewReferrer({ ...newReferrer, specialisation: e.target.value })} />
                  </div>
                  <Input placeholder="Registration No." value={newReferrer.registration_number}
                    onChange={(e) => setNewReferrer({ ...newReferrer, registration_number: e.target.value })} />
                  <label className="flex items-center gap-2 text-xs text-gray-600">
                    <input type="checkbox" checked={newReferrer.is_rmp}
                      onChange={(e) => setNewReferrer({ ...newReferrer, is_rmp: e.target.checked })} />
                    Registered Medical Practitioner (RMP)
                  </label>
                  {newReferrer.is_rmp && (
                    <div className="text-xs text-amber-700 bg-amber-50 px-2 py-1 rounded">
                      Per NMC regulations, incentive payments to RMPs are permanently blocked.
                    </div>
                  )}
                  <Button onClick={quickAddReferrer} disabled={addingReferrer} className="w-full" size="sm">
                    {addingReferrer ? "Adding..." : "Add & Select Doctor"}
                  </Button>
                </div>
              ) : (
                <div className="relative">
                  <Input type="text" value={referralSearch} placeholder="Search referral partner..."
                    onChange={(e) => setReferralSearch(e.target.value)} />
                  {referralSearch.length >= 2 && (referralPartners as any[]).length > 0 && (
                    <div className="absolute z-30 top-full left-0 right-0 bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto mt-1">
                      {(referralPartners as any[]).map((p: any) => (
                        <button key={p.id}
                          onClick={() => { setReferralPartner(p); setReferralSearch(""); }}
                          className="w-full text-left px-3 py-2 hover:bg-blue-50 transition-colors border-b border-gray-100 last:border-b-0">
                          <div className="font-medium text-sm text-gray-900">{p.partner_name}</div>
                          <div className="text-xs text-gray-500">{p.partner_code} | {p.partner_type?.replace(/_/g, " ")}{p.city ? ` | ${p.city}` : ""}</div>
                        </button>
                      ))}
                    </div>
                  )}
                  <button onClick={() => setShowAddReferrer(true)}
                    className="mt-1.5 text-xs text-blue-600 hover:underline">
                    + Add New Referring Doctor
                  </button>
                </div>
              )}
            </CardContent>
          </Card>

          <div className="flex gap-2">
            <Button variant="outline" className="flex-1" onClick={() => handleCreateBill(true)} disabled={lineItems.length === 0}>
              Save Draft
            </Button>
            <Button className="flex-1" onClick={() => handleCreateBill(false)} disabled={lineItems.length === 0 || !selectedPatient}>
              Create Bill
            </Button>
          </div>
        </div>
      </div>

      {showPayment && createdBill && (
        <PaymentCollectionDialog
          bill={createdBill}
          onClose={() => { setShowPayment(false); setCreatedBill(null); setLineItems([]); setSelectedPatient(null); setSelectedDoctor(null); setDoctorSearch(""); }}
        />
      )}
    </>
  );
}


function PaymentCollectionDialog({ bill, onClose }: { bill: any; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [paymentMode, setPaymentMode] = useState("cash");
  const [amount, setAmount] = useState(String(bill.balance_due || bill.net_amount || 0));
  const [paymentRef, setPaymentRef] = useState("");
  const [upiId, setUpiId] = useState("");
  const [cardLast4, setCardLast4] = useState("");
  const [bankName, setBankName] = useState("");
  const [amountTendered, setAmountTendered] = useState("");
  const [splitPayments, setSplitPayments] = useState<Array<{ mode: string; amount: string; ref: string }>>([]);
  const [inlineIntent, setInlineIntent] = useState<CreateIntentResponse | null>(null);
  const [checkoutPhase, setCheckoutPhase] = useState<CheckoutPhase>("idle");

  const payMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/engine/payments", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: (result: any) => {
      qc.invalidateQueries({ queryKey: ["billing-engine"] });
      qc.invalidateQueries({ queryKey: ["billing-engine-stats"] });
      toast({ title: `Payment collected. Status: ${result.paymentStatus}` });
      onClose();
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const onlinePayMutation = useMutation({
    mutationFn: async () => {
      const intent = await createPaymentIntent({
        amount: Math.round(Number(amount) * 100),
        currency: "INR",
        patientId: bill.patient_id,
        description: `Bill ${bill.bill_number}`,
        patient: { id: bill.patient_id, name: bill.patient_name },
        linkedEntity: { type: "bill", id: bill.id },
        metadata: { billNumber: bill.bill_number },
      });
      return intent;
    },
    onSuccess: (intent) => {
      setInlineIntent(intent);
    },
    onError: (err: Error) =>
      toast({ title: "Could not start online payment", description: err.message, variant: "destructive" }),
  });

  function addSplitPayment() {
    setSplitPayments([...splitPayments, { mode: "upi", amount: "", ref: "" }]);
  }

  function handleCollect() {
    const payments: any[] = [];

    if (splitPayments.length > 0) {
      payments.push({
        paymentMode,
        amount: Number(amount),
        paymentReference: paymentRef || upiId || cardLast4 || null,
        upiId: paymentMode === "upi" ? upiId : null,
        cardLast4: paymentMode === "card" ? cardLast4 : null,
        bankName: ["neft", "rtgs", "cheque"].includes(paymentMode) ? bankName : null,
      });
      for (const sp of splitPayments) {
        if (Number(sp.amount) > 0) {
          payments.push({ paymentMode: sp.mode, amount: Number(sp.amount), paymentReference: sp.ref || null });
        }
      }
    } else {
      payments.push({
        paymentMode,
        amount: Number(amount),
        paymentReference: paymentRef || upiId || cardLast4 || null,
        upiId: paymentMode === "upi" ? upiId : null,
        cardLast4: paymentMode === "card" ? cardLast4 : null,
        bankName: ["neft", "rtgs", "cheque"].includes(paymentMode) ? bankName : null,
      });
    }

    payMutation.mutate({ billId: bill.id, payments });
  }

  const changeAmount = paymentMode === "cash" && Number(amountTendered) > Number(amount)
    ? Number(amountTendered) - Number(amount) : 0;

  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Collect Payment for {formatBillPurpose(bill.bill_type)} – {bill.bill_number}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="rounded border bg-primary/5 px-3 py-2">
            <span className="text-xs uppercase tracking-wide text-muted-foreground">Purpose</span>
            <p className="font-semibold" data-testid="text-bill-purpose">{formatBillPurpose(bill.bill_type)}</p>
            {Array.isArray(bill.item_lines) && bill.item_lines.length > 0 && (
              <ul
                className="mt-1 list-disc list-inside text-xs text-foreground/80 space-y-0.5"
                data-testid="list-bill-items"
              >
                {bill.item_lines.map((line: string, i: number) => (
                  <li key={i} data-testid={`text-bill-item-${i}`}>{line}</li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex justify-between p-3 bg-muted rounded">
            <div>
              <span className="text-sm text-muted-foreground">Net Amount</span>
              <p className="font-semibold">{formatCurrency(bill.net_amount)}</p>
            </div>
            <div>
              <span className="text-sm text-muted-foreground">Paid</span>
              <p className="font-semibold">{formatCurrency(bill.amount_paid || 0)}</p>
            </div>
            <div>
              <span className="text-sm text-muted-foreground">Balance Due</span>
              <p className="font-semibold text-red-600">{formatCurrency(bill.balance_due || bill.net_amount)}</p>
            </div>
          </div>

          <div>
            <Label>Payment Mode</Label>
            <div className="flex gap-1 mt-1 flex-wrap">
              {[
                { value: "cash", label: "Cash" },
                { value: "upi", label: "UPI" },
                { value: "card", label: "Card" },
                { value: "neft", label: "NEFT" },
                { value: "cheque", label: "Cheque" },
                // "online" routes through the configured payment gateway
                // (Razorpay / Stripe / PayU / PhonePe). Server-side gateway
                // router picks the adapter; the patient is redirected to
                // the gateway's hosted checkout for PayU/PhonePe.
                { value: "online", label: "Online" },
              ].map((m) => (
                <Button
                  key={m.value}
                  variant={paymentMode === m.value ? "default" : "outline"}
                  size="sm"
                  onClick={() => setPaymentMode(m.value)}
                >
                  {m.value === "online" ? <Globe className="h-3.5 w-3.5 mr-1" /> : null}
                  {m.label}
                </Button>
              ))}
            </div>
          </div>

          <div>
            <Label>Amount</Label>
            <Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>

          {paymentMode === "cash" && (
            <div>
              <Label>Amount Tendered</Label>
              <Input type="number" value={amountTendered} onChange={(e) => setAmountTendered(e.target.value)} />
              {changeAmount > 0 && (
                <p className="text-sm mt-1">Change to return: <span className="font-semibold text-green-600">{formatCurrency(changeAmount)}</span></p>
              )}
            </div>
          )}

          {paymentMode === "upi" && (
            <div>
              <Label>UPI Reference / UTR</Label>
              <Input value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="Enter UTR number" />
            </div>
          )}

          {paymentMode === "card" && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>Card Last 4 Digits</Label>
                <Input maxLength={4} value={cardLast4} onChange={(e) => setCardLast4(e.target.value)} />
              </div>
              <div>
                <Label>Approval Code</Label>
                <Input value={paymentRef} onChange={(e) => setPaymentRef(e.target.value)} />
              </div>
            </div>
          )}

          {(paymentMode === "neft" || paymentMode === "rtgs" || paymentMode === "cheque") && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>{paymentMode === "cheque" ? "Cheque No." : "UTR Number"}</Label>
                <Input value={paymentRef} onChange={(e) => setPaymentRef(e.target.value)} />
              </div>
              <div>
                <Label>Bank Name</Label>
                <Input value={bankName} onChange={(e) => setBankName(e.target.value)} />
              </div>
            </div>
          )}

          {splitPayments.length > 0 && (
            <div className="space-y-2 border-t pt-2">
              <Label>Split Payments</Label>
              {splitPayments.map((sp, i) => (
                <div key={i} className="flex gap-2">
                  <Select value={sp.mode} onValueChange={(v) => {
                    const u = [...splitPayments]; u[i].mode = v; setSplitPayments(u);
                  }}>
                    <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="cash">Cash</SelectItem>
                      <SelectItem value="upi">UPI</SelectItem>
                      <SelectItem value="card">Card</SelectItem>
                      <SelectItem value="neft">NEFT</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input type="number" placeholder="Amount" value={sp.amount} className="flex-1"
                    onChange={(e) => { const u = [...splitPayments]; u[i].amount = e.target.value; setSplitPayments(u); }} />
                  <Input placeholder="Ref" value={sp.ref} className="flex-1"
                    onChange={(e) => { const u = [...splitPayments]; u[i].ref = e.target.value; setSplitPayments(u); }} />
                  <Button variant="ghost" size="sm" onClick={() => setSplitPayments(splitPayments.filter((_, j) => j !== i))}><X className="h-3.5 w-3.5" /></Button>
                </div>
              ))}
            </div>
          )}

          {paymentMode === "online" && (
            <>
              <div className="rounded border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900 flex items-start gap-2">
                <Globe className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Depending on the configured gateway you'll either
                  be redirected to a hosted page (PayU, PhonePe) or
                  complete the payment in-page (Razorpay, Stripe).
                  The bill will be marked paid once the gateway confirms
                  — split payments are not used in this mode.
                </span>
              </div>
              <PatientGatewayCheckout
                intent={inlineIntent}
                onResolved={() => {
                  qc.invalidateQueries({ queryKey: ["billing-engine"] });
                  qc.invalidateQueries({ queryKey: ["billing-engine-stats"] });
                  toast({ title: "Online payment confirmed" });
                  onClose();
                }}
                onDismiss={() => {
                  setInlineIntent(null);
                  toast({ title: "Checkout dismissed", description: "No charge has been made." });
                }}
                onRedirected={(gw) => toast({ title: `Redirecting to ${gw}…` })}
                onPhaseChange={setCheckoutPhase}
                razorpayName={`Bill ${bill.bill_number}`}
                razorpayDescription={bill.patient_name ? `Patient ${bill.patient_name}` : undefined}
                razorpayPrefill={{ name: bill.patient_name }}
                formatAmount={(v) => formatCurrency(v)}
              />
            </>
          )}

          {paymentMode !== "online" && (
            <Button variant="outline" size="sm" onClick={addSplitPayment}>
              <Plus className="h-3.5 w-3.5 mr-1" /> Add Split Payment
            </Button>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose}>Skip Payment</Button>
            {paymentMode === "online" ? (
              <Button
                onClick={() => onlinePayMutation.mutate()}
                disabled={
                  !amount || Number(amount) <= 0 ||
                  onlinePayMutation.isPending ||
                  checkoutPhase === "polling" ||
                  (inlineIntent?.gateway === "razorpay" && checkoutPhase !== "idle")
                }
              >
                <Globe className="h-4 w-4 mr-1" />
                {onlinePayMutation.isPending
                  ? "Starting checkout…"
                  : checkoutPhase === "polling"
                    ? "Confirming with the gateway…"
                    : `Pay ${formatCurrency(amount)} online`}
              </Button>
            ) : (
              <Button onClick={handleCollect} disabled={!amount || Number(amount) <= 0}>
                <Banknote className="h-4 w-4 mr-1" /> Collect {formatCurrency(amount)}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}


// Pretty label for a cancellation_category slug. The persisted value is a
// lower_snake slug (built-in or admin-defined) which works well as a
// machine-readable filter token but reads as line noise in the UI. We
// title-case and replace underscores so "appointment_cancelled" surfaces
// as "Appointment cancelled" and arbitrary admin slugs like "patient_left"
// still display sensibly without us hard-coding a translation table.
function formatCancellationCategory(c: string | null | undefined) {
  if (!c) return "";
  const spaced = String(c).replace(/_/g, " ").trim();
  if (!spaced) return "";
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function BillList({
  initialBillNumber = "",
  initialStatus = "",
  initialCategory = "",
}: {
  initialBillNumber?: string;
  initialStatus?: string;
  initialCategory?: string;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  // Seed from the deep-link (?status=cancelled&category=…) when present so the
  // finance dashboard tile lands directly on the filtered cancelled view.
  const [statusFilter, setStatusFilter] = useState(
    initialStatus === "cancelled" ? "cancelled" : "all",
  );
  const [typeFilter, setTypeFilter] = useState("all");
  // The cancellation-category filter is only relevant when status=cancelled;
  // it's reset to "all" whenever the user leaves that view so a stale slug
  // doesn't accidentally narrow the next listing.
  const [categoryFilter, setCategoryFilter] = useState(
    initialStatus === "cancelled" && initialCategory ? initialCategory : "all",
  );
  // Task #829 — cancelled-date range for finance reconciliation. Only used on
  // the cancelled view; cleared when leaving it so a stale window can't narrow
  // the next listing. Both bounds are inclusive (the server treats `toDate` as
  // end-of-day).
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  // Task #929 — bill-number search box. Seeded from the `?bill=…` URL
  // param when admins jump in from the cancellation-mapping drill-down
  // (Cancellation Mappings → matched bills). When non-empty, the
  // server-side filter ignores is_cancelled / payment_status so the
  // bill is found regardless of state.
  const [billNumberFilter, setBillNumberFilter] = useState(initialBillNumber);
  const [selectedBill, setSelectedBill] = useState<any>(null);
  const [showPayment, setShowPayment] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  // The per-bill detail dialog. We keep the row object the user clicked
  // (for an instant render) and refetch the full bill by id so the modal
  // always reflects the canonical server payload — including line items
  // and the cancelledByName/cancellation_category resolved server-side.
  const [viewBillId, setViewBillId] = useState<number | null>(null);

  const isCancelledView = statusFilter === "cancelled" && billNumberFilter.trim() === "";

  const {
    data: viewBill,
    isLoading: isViewBillLoading,
    isError: isViewBillError,
    refetch: refetchViewBill,
  } = useQuery({
    queryKey: ["billing-engine-bill-detail", viewBillId],
    queryFn: () => apiFetch(`/billing/engine/bills/${viewBillId}`),
    enabled: viewBillId != null,
  });

  // Vocabulary for the category dropdown — built-ins plus any per-org
  // custom categories admins have added via Cancellation Mappings. Only
  // fetched while the cancelled view is active so the dropdown stays
  // empty (and quiet) on the normal bills tab.
  const { data: categoryVocab } = useQuery<{ builtin: string[]; custom: string[] }>({
    queryKey: ["billing-cancellation-categories"],
    queryFn: () => apiFetch("/billing/engine/cancellation-categories"),
    enabled: isCancelledView,
    staleTime: 60_000,
  });

  const trimmedBillNumber = billNumberFilter.trim();
  // Build the shared filter querystring so the listing and the CSV export
  // stay in lockstep — the file always reflects exactly what's on screen.
  const buildBillsParams = () => {
    const params = new URLSearchParams({
      status: statusFilter,
      billType: typeFilter,
    });
    if (isCancelledView && categoryFilter !== "all") {
      params.set("category", categoryFilter);
    }
    if (isCancelledView && fromDate) params.set("fromDate", fromDate);
    if (isCancelledView && toDate) params.set("toDate", toDate);
    if (trimmedBillNumber !== "") {
      params.set("billNumber", trimmedBillNumber);
    }
    return params;
  };

  const { data, isLoading } = useQuery({
    queryKey: [
      "billing-engine-bills",
      statusFilter,
      typeFilter,
      categoryFilter,
      fromDate,
      toDate,
      trimmedBillNumber,
    ],
    queryFn: () => apiFetch(`/billing/engine/bills?${buildBillsParams().toString()}`),
  });

  // CSV export — downloads the full filtered cancelled-bill history (not just
  // the current page) via an authenticated blob fetch so the Bearer token and
  // branch header travel with the request.
  const handleExportCsv = async () => {
    setIsExporting(true);
    try {
      const params = buildBillsParams();
      params.set("format", "csv");
      const res = await authFetch(`${API}/billing/engine/bills?${params.toString()}`, {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const stamp = new Date().toISOString().slice(0, 10);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cancelled-bills-${stamp}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast({ title: "Export failed", description: err.message, variant: "destructive" });
    } finally {
      setIsExporting(false);
    }
  };

  const bills = data?.bills || [];

  const cancelMutation = useMutation({
    mutationFn: (data: { id: number; reason: string }) =>
      apiFetch(`/billing/engine/bills/${data.id}/cancel`, { method: "POST", body: JSON.stringify({ reason: data.reason }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["billing-engine"] });
      qc.invalidateQueries({ queryKey: ["billing-engine-stats"] });
      toast({ title: "Bill cancelled" });
      setShowCancel(false);
      setSelectedBill(null);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const statusColor: Record<string, string> = {
    pending: "destructive",
    partial: "secondary",
    paid: "default",
    waived: "outline",
    refunded: "destructive",
  };

  // Opens a print-only window for the bill receipt. Mirrors the cancelled
  // history columns: when is_cancelled, the resolved cancellation_category
  // (humanised) prints alongside the free-text reason and the canceller's
  // name so a printed copy carries the same audit context as the on-screen
  // detail dialog.
  const handlePrintBill = (bill: any) => {
    if (!bill) return;
    const printWindow = window.open("", "_blank");
    if (!printWindow) return;
    const escHtml = (v: unknown) =>
      String(v ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    let items: any[] = [];
    try {
      items = Array.isArray(bill.items)
        ? bill.items
        : typeof bill.items === "string"
          ? JSON.parse(bill.items || "[]")
          : [];
    } catch {
      items = [];
    }
    const cancelledByName = bill.cancelledByName || bill.cancelled_by_name || "";
    const cancelledAt = bill.cancelled_at
      ? new Date(bill.cancelled_at).toLocaleString("en-IN")
      : "";
    const categoryLabel = formatCancellationCategory(bill.cancellation_category);
    const cancelledBlock = bill.is_cancelled
      ? `
        <div class="cancel-box">
          <div class="cancel-title">CANCELLED</div>
          <div><span>Category:</span> <strong>${escHtml(categoryLabel || "Uncategorised")}</strong></div>
          <div><span>Reason:</span> ${escHtml(bill.cancellation_reason || "--")}</div>
          ${cancelledByName ? `<div><span>Cancelled by:</span> ${escHtml(cancelledByName)}</div>` : ""}
          ${cancelledAt ? `<div><span>Cancelled at:</span> ${escHtml(cancelledAt)}</div>` : ""}
        </div>`
      : "";
    printWindow.document.write(`
      <html><head><title>Bill - ${escHtml(bill.bill_number)}</title>
      <style>
        body { font-family: 'Segoe UI', sans-serif; padding: 40px; max-width: 800px; margin: 0 auto; color: #1a1a1a; }
        h1 { font-size: 20px; text-align: center; border-bottom: 2px solid #333; padding-bottom: 10px; }
        .info { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 16px 0; font-size: 13px; }
        .info span { color: #666; }
        table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
        th { background: #f0f0f0; text-align: left; padding: 8px; font-weight: 600; border: 1px solid #ddd; }
        td { padding: 8px; border: 1px solid #ddd; }
        .totals { text-align: right; margin: 16px 0; font-size: 14px; font-weight: 700; }
        .cancel-box { border: 1px solid #dc2626; background: #fef2f2; color: #991b1b; padding: 12px; border-radius: 6px; margin: 16px 0; font-size: 13px; }
        .cancel-box .cancel-title { font-weight: 700; letter-spacing: 1px; margin-bottom: 6px; }
        .cancel-box span { color: #b91c1c; }
        .footer { margin-top: 40px; text-align: center; font-size: 12px; color: #666; }
        @media print { body { padding: 20px; } }
      </style></head><body>
      <h1>MedCore HIMS — Bill Receipt</h1>
      <div class="info">
        <div><span>Bill No:</span> <strong>${escHtml(bill.bill_number)}</strong></div>
        <div><span>Date:</span> ${escHtml(bill.bill_date ? new Date(bill.bill_date).toLocaleDateString("en-IN") : "")}</div>
        <div><span>Patient:</span> ${escHtml(bill.patient_name)}</div>
        <div><span>MRN:</span> ${escHtml(bill.patient_mrn)}</div>
        <div><span>Purpose:</span> ${escHtml(formatBillPurpose(bill.bill_type))}</div>
        <div><span>Status:</span> ${escHtml(bill.payment_status)}</div>
      </div>
      ${cancelledBlock}
      <table>
        <thead><tr><th>#</th><th>Service</th><th>Qty</th><th>Amount</th></tr></thead>
        <tbody>${items
          .map(
            (it: any, i: number) =>
              `<tr><td>${i + 1}</td><td>${escHtml(it.serviceName ?? it.service_name ?? "Service")}</td><td>${escHtml(it.quantity ?? 1)}</td><td>${escHtml(formatCurrency(it.netAmount ?? it.net_amount ?? 0))}</td></tr>`,
          )
          .join("")}</tbody>
      </table>
      <div class="totals">Net Amount: ${escHtml(formatCurrency(bill.net_amount ?? 0))}</div>
      <div class="footer">Thank you for choosing MedCore Hospital</div>
      </body></html>
    `);
    printWindow.document.close();
    printWindow.print();
  };

  const colCount = 9;

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Bills and Payments</CardTitle>
          <div className="flex gap-2 mt-2 flex-wrap">
            <Input
              type="search"
              placeholder="Search by Bill #"
              value={billNumberFilter}
              onChange={(e) => setBillNumberFilter(e.target.value)}
              className="w-[200px]"
              data-testid="input-bill-number-search"
            />
            <Select
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v);
                if (v !== "cancelled") {
                  setCategoryFilter("all");
                  setFromDate("");
                  setToDate("");
                }
              }}
            >
              <SelectTrigger className="w-[140px]" data-testid="select-bill-status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="partial">Partial</SelectItem>
                <SelectItem value="paid">Paid</SelectItem>
                <SelectItem value="waived">Waived</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="OPD_consultation">OPD Consultation</SelectItem>
                <SelectItem value="lab">Laboratory</SelectItem>
                <SelectItem value="radiology">Radiology</SelectItem>
                <SelectItem value="IPD_advance">IPD Advance</SelectItem>
                <SelectItem value="IPD_final">IPD Final</SelectItem>
                <SelectItem value="pharmacy_OPD">Pharmacy OPD</SelectItem>
              </SelectContent>
            </Select>
            {isCancelledView && (
              <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                <SelectTrigger className="w-[200px]" data-testid="select-cancellation-category">
                  <SelectValue placeholder="All categories" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Categories</SelectItem>
                  {(categoryVocab?.builtin || []).map((c) => (
                    <SelectItem key={`b-${c}`} value={c}>{formatCancellationCategory(c)}</SelectItem>
                  ))}
                  {(categoryVocab?.custom || []).map((c) => (
                    <SelectItem key={`c-${c}`} value={c}>{formatCancellationCategory(c)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {isCancelledView && (
              <>
                <Input
                  type="date"
                  value={fromDate}
                  max={toDate || undefined}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="w-[150px]"
                  aria-label="Cancelled from date"
                  data-testid="input-cancelled-from-date"
                />
                <Input
                  type="date"
                  value={toDate}
                  min={fromDate || undefined}
                  onChange={(e) => setToDate(e.target.value)}
                  className="w-[150px]"
                  aria-label="Cancelled to date"
                  data-testid="input-cancelled-to-date"
                />
                <Button
                  variant="outline"
                  onClick={handleExportCsv}
                  disabled={isExporting}
                  data-testid="button-export-cancelled-csv"
                >
                  <Download className="h-4 w-4 mr-2" />
                  {isExporting ? "Exporting…" : "Download CSV"}
                </Button>
              </>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Bill #</TableHead>
                <TableHead>Patient</TableHead>
                <TableHead>Purpose</TableHead>
                <TableHead>{isCancelledView ? "Cancelled" : "Date"}</TableHead>
                <TableHead className="text-right">Net Amount</TableHead>
                {isCancelledView ? (
                  <TableHead colSpan={2}>Reason &amp; Category</TableHead>
                ) : (
                  <>
                    <TableHead className="text-right">Paid</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                  </>
                )}
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={colCount} className="text-center text-muted-foreground">Loading...</TableCell></TableRow>
              ) : bills.length === 0 ? (
                <TableRow><TableCell colSpan={colCount} className="text-center text-muted-foreground">No bills found</TableCell></TableRow>
              ) : bills.map((b: any) => (
                <TableRow key={b.id} data-testid={`row-bill-${b.id}`}>
                  <TableCell className="font-mono text-xs">{b.bill_number}</TableCell>
                  <TableCell>
                    <div className="text-sm font-medium">{b.patient_name}</div>
                    <div className="text-xs text-muted-foreground">{b.patient_mrn}</div>
                  </TableCell>
                  <TableCell className="text-xs" data-testid={`text-purpose-${b.id}`}>{formatBillPurpose(b.bill_type)}</TableCell>
                  <TableCell className="text-xs">
                    {isCancelledView ? formatDate(b.cancelled_at || b.bill_date) : formatDate(b.bill_date)}
                  </TableCell>
                  <TableCell className="text-right font-medium">{formatCurrency(b.net_amount)}</TableCell>
                  {isCancelledView ? (
                    <TableCell colSpan={2}>
                      <div className="flex items-start gap-2">
                        {b.cancellation_category ? (
                          <Badge
                            variant="outline"
                            className="shrink-0 text-[11px]"
                            data-testid={`badge-cancellation-category-${b.id}`}
                          >
                            {formatCancellationCategory(b.cancellation_category)}
                          </Badge>
                        ) : (
                          <Badge
                            variant="secondary"
                            className="shrink-0 text-[11px]"
                            data-testid={`badge-cancellation-category-${b.id}`}
                          >
                            Uncategorised
                          </Badge>
                        )}
                        <span
                          className="text-xs text-muted-foreground line-clamp-2"
                          title={b.cancellation_reason || ""}
                          data-testid={`text-cancellation-reason-${b.id}`}
                        >
                          {b.cancellation_reason || "--"}
                        </span>
                      </div>
                      {b.cancelled_by_name && (
                        <div className="text-[11px] text-muted-foreground mt-1">
                          by {b.cancelled_by_name}
                        </div>
                      )}
                    </TableCell>
                  ) : (
                    <>
                      <TableCell className="text-right">{formatCurrency(b.amount_paid)}</TableCell>
                      <TableCell className="text-right text-red-600">{formatCurrency(b.balance_due)}</TableCell>
                    </>
                  )}
                  <TableCell>
                    <Badge variant={statusColor[b.payment_status] as any || "secondary"}>{b.payment_status}</Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setViewBillId(Number(b.id))}
                        data-testid={`button-view-bill-${b.id}`}
                        title="View bill details"
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </Button>
                      {!isCancelledView && (
                        <>
                          {(b.payment_status === "pending" || b.payment_status === "partial") && (
                            <Button variant="outline" size="sm" onClick={() => { setSelectedBill(b); setShowPayment(true); }}>
                              <Banknote className="h-3.5 w-3.5 mr-1" /> Pay
                            </Button>
                          )}
                          {b.payment_status !== "paid" && (
                            <Button variant="ghost" size="sm" onClick={() => { setSelectedBill(b); setShowCancel(true); }}>
                              <XCircle className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {showPayment && selectedBill && (
        <PaymentCollectionDialog
          bill={selectedBill}
          onClose={() => {
            setShowPayment(false);
            setSelectedBill(null);
            qc.invalidateQueries({ queryKey: ["billing-engine-bills"] });
          }}
        />
      )}

      <Dialog open={showCancel} onOpenChange={setShowCancel}>
        <DialogContent>
          <DialogHeader><DialogTitle>Cancel Bill</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">This action requires billing manager approval.</p>
          <div>
            <Label>Cancellation Reason</Label>
            <Textarea value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowCancel(false)}>Close</Button>
            <Button variant="destructive" onClick={() => selectedBill && cancelMutation.mutate({ id: selectedBill.id, reason: cancelReason })} disabled={!cancelReason.trim()}>
              Cancel Bill
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={viewBillId != null} onOpenChange={(o) => { if (!o) setViewBillId(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Bill Details</DialogTitle></DialogHeader>
          {viewBill ? (
            <div className="space-y-3 text-sm" data-testid="bill-detail-content">
              <div className="grid grid-cols-2 gap-y-2 gap-x-4">
                <span className="text-muted-foreground">Bill #</span><span className="font-mono">{viewBill.bill_number}</span>
                <span className="text-muted-foreground">Patient</span><span className="font-medium">{viewBill.patient_name}</span>
                <span className="text-muted-foreground">MRN</span><span className="font-mono">{viewBill.patient_mrn || "--"}</span>
                <span className="text-muted-foreground">Purpose</span><span>{formatBillPurpose(viewBill.bill_type)}</span>
                <span className="text-muted-foreground">Date</span><span>{formatDate(viewBill.bill_date)}</span>
                <span className="text-muted-foreground">Status</span><span><Badge variant={statusColor[viewBill.payment_status] as any || "secondary"}>{viewBill.payment_status}</Badge></span>
                <span className="text-muted-foreground">Net Amount</span><span className="font-semibold">{formatCurrency(viewBill.net_amount)}</span>
              </div>

              {viewBill.is_cancelled && (
                <div className="bg-red-50 p-3 rounded-md space-y-2 mt-1" data-testid="bill-detail-cancellation">
                  <p className="font-medium text-red-700">Cancellation Details</p>
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground w-24 shrink-0">Category</span>
                    {viewBill.cancellation_category ? (
                      <Badge
                        variant="outline"
                        className="text-[11px]"
                        data-testid="badge-detail-cancellation-category"
                      >
                        {formatCancellationCategory(viewBill.cancellation_category)}
                      </Badge>
                    ) : (
                      <Badge
                        variant="secondary"
                        className="text-[11px]"
                        data-testid="badge-detail-cancellation-category"
                      >
                        Uncategorised
                      </Badge>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <span className="text-muted-foreground w-24 shrink-0">Reason</span>
                    <span data-testid="text-detail-cancellation-reason">{viewBill.cancellation_reason || "--"}</span>
                  </div>
                  <div className="flex gap-2">
                    <span className="text-muted-foreground w-24 shrink-0">Cancelled by</span>
                    <span>{viewBill.cancelledByName || "--"}</span>
                  </div>
                  <div className="flex gap-2">
                    <span className="text-muted-foreground w-24 shrink-0">Cancelled at</span>
                    <span>{viewBill.cancelled_at ? new Date(viewBill.cancelled_at).toLocaleString("en-IN") : "--"}</span>
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 border-t pt-3">
                <Button variant="outline" onClick={() => setViewBillId(null)}>Close</Button>
                <Button onClick={() => handlePrintBill(viewBill)} data-testid="button-print-bill">
                  <Printer className="h-4 w-4 mr-1" /> Print
                </Button>
              </div>
            </div>
          ) : isViewBillError ? (
            <div className="py-6 text-center space-y-3" data-testid="bill-detail-error">
              <p className="text-sm text-destructive">Couldn't load bill details.</p>
              <Button variant="outline" size="sm" onClick={() => refetchViewBill()}>Retry</Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground py-6 text-center">
              {isViewBillLoading ? "Loading..." : ""}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}


function ReceiptList() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedReceipt, setSelectedReceipt] = useState<any>(null);
  const [showReverse, setShowReverse] = useState(false);
  const [reverseReason, setReverseReason] = useState("");
  const [reverseId, setReverseId] = useState<number | null>(null);

  const { data: receipts = [], isLoading } = useQuery({
    queryKey: ["billing-engine-receipts"],
    queryFn: () => apiFetch("/billing/engine/receipts"),
  });

  const { data: receiptDetail } = useQuery({
    queryKey: ["receipt-detail", selectedReceipt],
    queryFn: () => selectedReceipt ? apiFetch(`/billing/engine/receipts/${selectedReceipt}`) : Promise.resolve(null),
    enabled: !!selectedReceipt,
  });

  const reverseMutation = useMutation({
    mutationFn: (data: { id: number; reason: string }) =>
      apiFetch(`/billing/engine/receipts/${data.id}/cancel`, { method: "POST", body: JSON.stringify({ reason: data.reason }) }),
    onSuccess: (result: any) => {
      qc.invalidateQueries({ queryKey: ["billing-engine"] });
      qc.invalidateQueries({ queryKey: ["billing-engine-stats"] });
      toast({ title: `Payment reversed. Reversal receipt: ${result.reversalReceipt}` });
      setShowReverse(false);
      setReverseId(null);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Payment Receipts</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Receipt #</TableHead>
                <TableHead>Bill #</TableHead>
                <TableHead>Patient</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead>Cashier</TableHead>
                <TableHead>Date</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">Loading...</TableCell></TableRow>
              ) : receipts.length === 0 ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">No receipts found</TableCell></TableRow>
              ) : receipts.map((r: any) => (
                <TableRow key={r.id} className={Number(r.amount) < 0 ? "text-red-600" : ""}>
                  <TableCell className="font-mono text-xs">{r.receipt_number}</TableCell>
                  <TableCell className="font-mono text-xs">{r.bill_number}</TableCell>
                  <TableCell className="text-sm">{r.patient_name}</TableCell>
                  <TableCell className="capitalize text-sm">{r.payment_mode}</TableCell>
                  <TableCell className="text-right font-medium">{formatCurrency(r.amount)}</TableCell>
                  <TableCell className="text-xs">{r.payment_reference || "--"}</TableCell>
                  <TableCell className="text-sm">{r.cashier_name || "--"}</TableCell>
                  <TableCell className="text-xs">{formatDate(r.receipt_date)}</TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button variant="ghost" size="sm" onClick={() => setSelectedReceipt(r.id)}>
                        <Eye className="h-3.5 w-3.5" />
                      </Button>
                      {Number(r.amount) > 0 && (
                        <Button variant="ghost" size="sm" onClick={() => { setReverseId(r.id); setShowReverse(true); }}>
                          <XCircle className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={!!receiptDetail} onOpenChange={() => setSelectedReceipt(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Receipt Details</DialogTitle></DialogHeader>
          {receiptDetail && (
            <div className="space-y-3">
              <div className="text-center border-b pb-3">
                <h3 className="font-bold text-lg">{receiptDetail.org_name || "MedCore Hospital"}</h3>
                <p className="text-xs text-muted-foreground">{receiptDetail.org_address}, {receiptDetail.org_city}</p>
                {receiptDetail.gstin && <p className="text-xs">GSTIN: {receiptDetail.gstin}</p>}
              </div>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div><span className="text-muted-foreground">Receipt #:</span> {receiptDetail.receipt_number}</div>
                <div><span className="text-muted-foreground">Date:</span> {formatDate(receiptDetail.receipt_date)}</div>
                <div><span className="text-muted-foreground">Bill #:</span> {receiptDetail.bill_number}</div>
                <div><span className="text-muted-foreground">Purpose:</span> <span className="font-medium">{formatBillPurpose(receiptDetail.bill_type)}</span></div>
                <div><span className="text-muted-foreground">Patient:</span> {receiptDetail.patient_name}</div>
                <div><span className="text-muted-foreground">MRN:</span> {receiptDetail.patient_mrn}</div>
                <div><span className="text-muted-foreground">Mode:</span> <span className="capitalize">{receiptDetail.payment_mode}</span></div>
              </div>

              {receiptDetail.items && (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Service</TableHead>
                      <TableHead className="text-xs text-right">Amount</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(receiptDetail.items as any[]).map((item: any, i: number) => (
                      <TableRow key={i}>
                        <TableCell className="text-xs">{item.serviceName} x{item.quantity}</TableCell>
                        <TableCell className="text-xs text-right">{formatCurrency(item.netAmount)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}

              <div className="border-t pt-2 flex justify-between font-bold">
                <span>Amount Paid</span>
                <span>{formatCurrency(receiptDetail.amount)}</span>
              </div>
              <p className="text-xs text-muted-foreground">Cashier: {receiptDetail.cashier_name || "System"}</p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={showReverse} onOpenChange={setShowReverse}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reverse Payment</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">This creates a mirror negative entry. Original receipt is preserved for audit. Requires billing manager role.</p>
          <div>
            <Label>Reversal Reason</Label>
            <Textarea value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowReverse(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => reverseId && reverseMutation.mutate({ id: reverseId, reason: reverseReason })} disabled={!reverseReason.trim()}>
              Reverse Payment
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function ConcessionManager() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("all");
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({ billId: "", requestedAmount: "", justification: "", concessionType: "bill_level" });
  const [rejectId, setRejectId] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  const { data: requests = [], isLoading } = useQuery({
    queryKey: ["concession-requests", statusFilter],
    queryFn: () => apiFetch(`/billing/engine/concession-requests?status=${statusFilter}`),
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/engine/concession-requests", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: ["concession-requests"] });
      toast({ title: data.auto_approved ? "Concession auto-approved" : "Concession request created" });
      setShowCreate(false);
      setCreateForm({ billId: "", requestedAmount: "", justification: "", concessionType: "bill_level" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const approveMutation = useMutation({
    mutationFn: ({ id, comment }: { id: number; comment?: string }) =>
      apiFetch(`/billing/engine/concession-requests/${id}/approve`, { method: "POST", body: JSON.stringify({ comment }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["concession-requests"] });
      qc.invalidateQueries({ queryKey: ["billing-engine"] });
      toast({ title: "Concession approved" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const rejectMutation = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) =>
      apiFetch(`/billing/engine/concession-requests/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["concession-requests"] });
      toast({ title: "Concession rejected" });
      setRejectId(null);
      setRejectReason("");
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-lg">Concession Approval Queue</CardTitle>
              <p className="text-sm text-muted-foreground">Review and approve concession requests. Role-based limits apply for auto-approval.</p>
            </div>
            <Button size="sm" onClick={() => setShowCreate(true)}><Plus className="h-4 w-4 mr-1" /> New Request</Button>
          </div>
          <div className="flex gap-2 mt-2">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="approved">Approved</SelectItem>
                <SelectItem value="rejected">Rejected</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Bill #</TableHead>
                <TableHead>Patient</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">%</TableHead>
                <TableHead>Justification</TableHead>
                <TableHead>Requested By</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">Loading...</TableCell></TableRow>
              ) : requests.length === 0 ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">No concession requests found</TableCell></TableRow>
              ) : requests.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell className="font-mono text-xs">{r.bill_number}</TableCell>
                  <TableCell className="text-sm">{r.patient_name}<br /><span className="text-xs text-muted-foreground">{r.patient_mrn}</span></TableCell>
                  <TableCell><Badge variant="outline">{r.concession_type === "line_item" ? "Line Item" : "Bill Level"}</Badge></TableCell>
                  <TableCell className="text-right font-medium text-red-600">{formatCurrency(r.requested_amount)}</TableCell>
                  <TableCell className="text-right">{Number(r.requested_percent).toFixed(1)}%</TableCell>
                  <TableCell className="text-sm max-w-[200px] truncate">{r.justification}</TableCell>
                  <TableCell className="text-sm">{r.requested_by_name}<br /><span className="text-xs text-muted-foreground">{r.requested_by_role}</span></TableCell>
                  <TableCell>
                    <Badge variant={r.status === "approved" ? "default" : r.status === "pending" ? "destructive" : "secondary"}>
                      {r.auto_approved ? "Auto-approved" : r.status}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {r.status === "pending" && (
                      <div className="flex gap-1">
                        <Button size="sm" variant="outline" onClick={() => approveMutation.mutate({ id: r.id })}>
                          <CheckCircle className="h-3.5 w-3.5 mr-1" /> Approve
                        </Button>
                        <Button size="sm" variant="ghost" className="text-red-600" onClick={() => setRejectId(r.id)}>
                          <XCircle className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>New Concession Request</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Bill ID</Label>
              <Input type="number" value={createForm.billId} onChange={(e) => setCreateForm({ ...createForm, billId: e.target.value })} placeholder="Enter bill ID" />
            </div>
            <div>
              <Label>Concession Type</Label>
              <Select value={createForm.concessionType} onValueChange={(v) => setCreateForm({ ...createForm, concessionType: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="bill_level">Bill Level</SelectItem>
                  <SelectItem value="line_item">Line Item</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Concession Amount (INR)</Label>
              <Input type="number" value={createForm.requestedAmount} onChange={(e) => setCreateForm({ ...createForm, requestedAmount: e.target.value })} />
            </div>
            <div>
              <Label>Justification</Label>
              <Textarea value={createForm.justification} onChange={(e) => setCreateForm({ ...createForm, justification: e.target.value })} rows={3} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button onClick={() => createMutation.mutate({ billId: parseInt(createForm.billId), requestedAmount: parseFloat(createForm.requestedAmount), justification: createForm.justification, concessionType: createForm.concessionType })} disabled={!createForm.billId || !createForm.requestedAmount || !createForm.justification}>
                <Save className="h-4 w-4 mr-1" /> Submit
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={rejectId !== null} onOpenChange={() => { setRejectId(null); setRejectReason(""); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Reject Concession</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Rejection Reason</Label>
              <Textarea value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} rows={3} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => { setRejectId(null); setRejectReason(""); }}>Cancel</Button>
              <Button variant="destructive" onClick={() => rejectId && rejectMutation.mutate({ id: rejectId, reason: rejectReason })} disabled={!rejectReason}>Reject</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function RefundTracker() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("all");
  const [showCreate, setShowCreate] = useState(false);
  const [showProcess, setShowProcess] = useState<any>(null);
  const [showUnclaimed, setShowUnclaimed] = useState(false);
  const [createForm, setCreateForm] = useState({ billId: "", patientId: "", refundReason: "overpayment", refundAmount: "", description: "" });
  const [processForm, setProcessForm] = useState({ refundMode: "cash", bankAccountName: "", bankAccountNumber: "", bankIfsc: "", utrNumber: "", chequeNumber: "" });

  const { data: refunds = [], isLoading } = useQuery({
    queryKey: ["refund-requests", statusFilter],
    queryFn: () => apiFetch(`/billing/engine/refund-requests?status=${statusFilter}`),
  });

  const { data: unclaimedRefunds = [] } = useQuery({
    queryKey: ["unclaimed-refunds"],
    queryFn: () => apiFetch("/billing/engine/refund-requests/unclaimed"),
    enabled: showUnclaimed,
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/engine/refund-requests", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["refund-requests"] });
      toast({ title: "Refund request created" });
      setShowCreate(false);
      setCreateForm({ billId: "", patientId: "", refundReason: "overpayment", refundAmount: "", description: "" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const approveMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/billing/engine/refund-requests/${id}/approve`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["refund-requests"] });
      toast({ title: "Refund approved" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const rejectMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/billing/engine/refund-requests/${id}/reject`, { method: "POST", body: JSON.stringify({ reason: "Rejected" }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["refund-requests"] });
      toast({ title: "Refund rejected" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const processMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiFetch(`/billing/engine/refund-requests/${id}/process`, { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["refund-requests"] });
      toast({ title: "Refund processed" });
      setShowProcess(null);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const collectMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/billing/engine/refund-requests/${id}/collect`, { method: "POST", body: JSON.stringify({ patientAcknowledgement: true }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["refund-requests"] });
      qc.invalidateQueries({ queryKey: ["unclaimed-refunds"] });
      toast({ title: "Refund collected" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const writeOffMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/billing/engine/refund-requests/${id}/write-off`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["refund-requests"] });
      qc.invalidateQueries({ queryKey: ["unclaimed-refunds"] });
      toast({ title: "Refund written off" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const REFUND_REASONS = [
    { value: "cancellation", label: "Cancellation" },
    { value: "overpayment", label: "Overpayment" },
    { value: "discharge_surplus", label: "Discharge Surplus" },
    { value: "insurance_settlement", label: "Insurance Settlement" },
    { value: "duplicate_payment", label: "Duplicate Payment" },
  ];

  const statusColor = (s: string) => {
    switch (s) {
      case "pending": return "destructive" as const;
      case "approved": return "default" as const;
      case "processing": return "secondary" as const;
      case "ready": return "outline" as const;
      case "collected": return "default" as const;
      case "cancelled": case "rejected": return "secondary" as const;
      case "written_off": return "secondary" as const;
      default: return "secondary" as const;
    }
  };

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-lg">Refund Tracker</CardTitle>
              <p className="text-sm text-muted-foreground">Track refund requests through approval, processing, and collection pipeline.</p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setShowUnclaimed(!showUnclaimed)}>
                <Clock className="h-4 w-4 mr-1" /> {showUnclaimed ? "Hide" : "Show"} Unclaimed
              </Button>
              <Button size="sm" onClick={() => setShowCreate(true)}><Plus className="h-4 w-4 mr-1" /> New Refund</Button>
            </div>
          </div>
          <div className="flex gap-2 mt-2">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="approved">Approved</SelectItem>
                <SelectItem value="processing">Processing</SelectItem>
                <SelectItem value="ready">Ready</SelectItem>
                <SelectItem value="collected">Collected</SelectItem>
                <SelectItem value="written_off">Written Off</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          {showUnclaimed && unclaimedRefunds.length > 0 && (
            <div className="mb-4 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
              <h4 className="font-medium text-yellow-800 mb-2">Unclaimed Cash Refunds ({unclaimedRefunds.length})</h4>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Refund #</TableHead>
                    <TableHead>Patient</TableHead>
                    <TableHead>Phone</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Days Unclaimed</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {unclaimedRefunds.map((u: any) => (
                    <TableRow key={u.id}>
                      <TableCell className="font-mono text-xs">{u.refund_number}</TableCell>
                      <TableCell>{u.patient_name}</TableCell>
                      <TableCell>{u.patient_phone || "--"}</TableCell>
                      <TableCell className="text-right font-medium">{formatCurrency(u.refund_amount)}</TableCell>
                      <TableCell>
                        <Badge variant={Number(u.days_unclaimed) > 30 ? "destructive" : Number(u.days_unclaimed) > 7 ? "secondary" : "outline"}>
                          {Math.floor(Number(u.days_unclaimed))} days
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button size="sm" variant="outline" onClick={() => collectMutation.mutate(u.id)}>Collected</Button>
                          {Number(u.days_unclaimed) >= 90 && (
                            <Button size="sm" variant="ghost" className="text-red-600" onClick={() => writeOffMutation.mutate(u.id)}>Write Off</Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Refund #</TableHead>
                <TableHead>Patient</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Bill #</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Date</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">Loading...</TableCell></TableRow>
              ) : refunds.length === 0 ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">No refund requests found</TableCell></TableRow>
              ) : refunds.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell className="font-mono text-xs">{r.refund_number}</TableCell>
                  <TableCell className="text-sm">{r.patient_name}<br /><span className="text-xs text-muted-foreground">{r.patient_mrn}</span></TableCell>
                  <TableCell><Badge variant="outline">{r.refund_reason?.replace("_", " ")}</Badge></TableCell>
                  <TableCell className="font-mono text-xs">{r.bill_number || "--"}</TableCell>
                  <TableCell className="text-right font-medium">{formatCurrency(r.refund_amount)}</TableCell>
                  <TableCell className="text-sm">{r.refund_mode || "--"}</TableCell>
                  <TableCell><Badge variant={statusColor(r.status)}>{r.status}</Badge></TableCell>
                  <TableCell className="text-xs">{formatDate(r.created_at)}</TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      {r.status === "pending" && (
                        <>
                          <Button size="sm" variant="outline" onClick={() => approveMutation.mutate(r.id)}>Approve</Button>
                          <Button size="sm" variant="ghost" className="text-red-600" onClick={() => rejectMutation.mutate(r.id)}>
                            <XCircle className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}
                      {r.status === "approved" && (
                        <Button size="sm" variant="outline" onClick={() => { setShowProcess(r); setProcessForm({ refundMode: "cash", bankAccountName: "", bankAccountNumber: "", bankIfsc: "", utrNumber: "", chequeNumber: "" }); }}>Process</Button>
                      )}
                      {r.status === "ready" && (
                        <Button size="sm" variant="outline" onClick={() => collectMutation.mutate(r.id)}>Collected</Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>New Refund Request</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Patient ID</Label>
              <Input type="number" value={createForm.patientId} onChange={(e) => setCreateForm({ ...createForm, patientId: e.target.value })} />
            </div>
            <div>
              <Label>Bill ID (optional)</Label>
              <Input type="number" value={createForm.billId} onChange={(e) => setCreateForm({ ...createForm, billId: e.target.value })} />
            </div>
            <div>
              <Label>Refund Reason</Label>
              <Select value={createForm.refundReason} onValueChange={(v) => setCreateForm({ ...createForm, refundReason: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {REFUND_REASONS.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Refund Amount (INR)</Label>
              <Input type="number" value={createForm.refundAmount} onChange={(e) => setCreateForm({ ...createForm, refundAmount: e.target.value })} />
            </div>
            <div>
              <Label>Description</Label>
              <Textarea value={createForm.description} onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })} rows={2} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button onClick={() => createMutation.mutate({ patientId: parseInt(createForm.patientId), billId: createForm.billId ? parseInt(createForm.billId) : null, refundReason: createForm.refundReason, refundAmount: parseFloat(createForm.refundAmount), description: createForm.description })} disabled={!createForm.patientId || !createForm.refundAmount}>
                <Save className="h-4 w-4 mr-1" /> Submit
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showProcess !== null} onOpenChange={() => setShowProcess(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Process Refund - {showProcess?.refund_number}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="p-2 bg-muted rounded text-sm">
              <p>Patient: {showProcess?.patient_name}</p>
              <p>Amount: {formatCurrency(showProcess?.refund_amount || 0)}</p>
            </div>
            <div>
              <Label>Refund Mode</Label>
              <Select value={processForm.refundMode} onValueChange={(v) => setProcessForm({ ...processForm, refundMode: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">Cash</SelectItem>
                  <SelectItem value="upi">UPI</SelectItem>
                  <SelectItem value="neft">NEFT</SelectItem>
                  <SelectItem value="cheque">Cheque</SelectItem>
                  <SelectItem value="store_credit">Store Credit</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {(processForm.refundMode === "neft" || processForm.refundMode === "upi") && (
              <>
                <div>
                  <Label>Account Holder Name</Label>
                  <Input value={processForm.bankAccountName} onChange={(e) => setProcessForm({ ...processForm, bankAccountName: e.target.value })} />
                </div>
                {processForm.refundMode === "neft" && (
                  <>
                    <div>
                      <Label>Account Number</Label>
                      <Input value={processForm.bankAccountNumber} onChange={(e) => setProcessForm({ ...processForm, bankAccountNumber: e.target.value })} />
                    </div>
                    <div>
                      <Label>IFSC Code</Label>
                      <Input value={processForm.bankIfsc} onChange={(e) => setProcessForm({ ...processForm, bankIfsc: e.target.value })} />
                    </div>
                  </>
                )}
                <div>
                  <Label>UTR Number</Label>
                  <Input value={processForm.utrNumber} onChange={(e) => setProcessForm({ ...processForm, utrNumber: e.target.value })} />
                </div>
              </>
            )}
            {processForm.refundMode === "cheque" && (
              <div>
                <Label>Cheque Number</Label>
                <Input value={processForm.chequeNumber} onChange={(e) => setProcessForm({ ...processForm, chequeNumber: e.target.value })} />
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowProcess(null)}>Cancel</Button>
              <Button onClick={() => showProcess && processMutation.mutate({ id: showProcess.id, data: processForm })}>
                <Save className="h-4 w-4 mr-1" /> Process Refund
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ExceptionDashboard() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("active");
  const [showCreate, setShowCreate] = useState(false);
  const [showExtend, setShowExtend] = useState<any>(null);
  const [createForm, setCreateForm] = useState({ patientId: "", billId: "", exceptionType: "emergency_bypass", reason: "", amount: "", deadline: "" });
  const [extendForm, setExtendForm] = useState({ newDeadline: "", reason: "" });

  const { data: exceptions = [], isLoading } = useQuery({
    queryKey: ["payment-exceptions", statusFilter],
    queryFn: () => apiFetch(`/billing/engine/payment-exceptions?status=${statusFilter}`),
    refetchInterval: 60000,
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/engine/payment-exceptions", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payment-exceptions"] });
      toast({ title: "Exception granted" });
      setShowCreate(false);
      setCreateForm({ patientId: "", billId: "", exceptionType: "emergency_bypass", reason: "", amount: "", deadline: "" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const receiveMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/billing/engine/payment-exceptions/${id}/receive`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payment-exceptions"] });
      toast({ title: "Payment received" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const expireMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/billing/engine/payment-exceptions/${id}/expire`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payment-exceptions"] });
      toast({ title: "Exception expired" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const writeOffMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/billing/engine/payment-exceptions/${id}/write-off`, { method: "POST", body: JSON.stringify({ reason: "Write-off" }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payment-exceptions"] });
      toast({ title: "Exception written off" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const extendMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiFetch(`/billing/engine/payment-exceptions/${id}/extend`, { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payment-exceptions"] });
      toast({ title: "Deadline extended" });
      setShowExtend(null);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const escalateMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/billing/engine/payment-exceptions/${id}/escalate`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payment-exceptions"] });
      toast({ title: "Exception escalated" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const EXCEPTION_TYPES = [
    { value: "emergency_bypass", label: "Emergency Bypass" },
    { value: "stat_bypass", label: "STAT Bypass" },
    { value: "credit_extension", label: "Credit Extension" },
    { value: "deposit_overdraft", label: "Deposit Overdraft" },
    { value: "insurance_pending", label: "Insurance Pending" },
  ];

  function formatCountdown(hours: number) {
    if (hours <= 0) return "EXPIRED";
    if (hours < 1) return `${Math.round(hours * 60)}m`;
    if (hours < 24) return `${Math.round(hours)}h`;
    return `${Math.floor(hours / 24)}d ${Math.round(hours % 24)}h`;
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-lg">Payment Exception Dashboard</CardTitle>
              <p className="text-sm text-muted-foreground">Active exceptions with countdown timers and follow-up actions.</p>
            </div>
            <Button size="sm" onClick={() => setShowCreate(true)}><Plus className="h-4 w-4 mr-1" /> Grant Exception</Button>
          </div>
          <div className="flex gap-2 mt-2">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="expired">Expired</SelectItem>
                <SelectItem value="resolved">Resolved</SelectItem>
                <SelectItem value="written_off">Written Off</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Patient</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Bill #</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Deadline</TableHead>
                <TableHead>Countdown</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">Loading...</TableCell></TableRow>
              ) : exceptions.length === 0 ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">No exceptions found</TableCell></TableRow>
              ) : exceptions.map((e: any) => {
                const hoursLeft = Number(e.hours_remaining) || 0;
                const isExpired = hoursLeft <= 0 && e.status === "active";
                const isUrgent = hoursLeft > 0 && hoursLeft < 24;
                return (
                  <TableRow key={e.id} className={isExpired ? "bg-red-50" : isUrgent ? "bg-yellow-50" : ""}>
                    <TableCell className="text-sm">{e.patient_name}<br /><span className="text-xs text-muted-foreground">{e.patient_mrn}</span></TableCell>
                    <TableCell><Badge variant="outline">{e.exception_type?.replace(/_/g, " ")}</Badge></TableCell>
                    <TableCell className="text-sm max-w-[200px] truncate">{e.reason}</TableCell>
                    <TableCell className="font-mono text-xs">{e.bill_number || "--"}</TableCell>
                    <TableCell className="text-right font-medium">{e.amount ? formatCurrency(e.amount) : "--"}</TableCell>
                    <TableCell className="text-xs">{formatDate(e.effective_deadline)}</TableCell>
                    <TableCell>
                      <Badge variant={isExpired ? "destructive" : isUrgent ? "secondary" : "outline"}>
                        {e.status === "active" ? formatCountdown(hoursLeft) : "--"}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Badge variant={e.status === "active" ? "default" : e.status === "resolved" ? "default" : "secondary"}>
                        {e.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {e.status === "active" && (
                        <div className="flex gap-1 flex-wrap">
                          <Button size="sm" variant="outline" onClick={() => receiveMutation.mutate(e.id)}>
                            <CheckCircle className="h-3.5 w-3.5 mr-1" /> Received
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => { setShowExtend(e); setExtendForm({ newDeadline: "", reason: "" }); }}>Extend</Button>
                          {isExpired && (
                            <>
                              <Button size="sm" variant="ghost" className="text-red-600" onClick={() => writeOffMutation.mutate(e.id)}>Write Off</Button>
                              <Button size="sm" variant="ghost" onClick={() => escalateMutation.mutate(e.id)}>Escalate</Button>
                            </>
                          )}
                        </div>
                      )}
                      {e.status === "expired" && (
                        <div className="flex gap-1">
                          <Button size="sm" variant="ghost" onClick={() => { setShowExtend(e); setExtendForm({ newDeadline: "", reason: "" }); }}>Extend</Button>
                          <Button size="sm" variant="ghost" className="text-red-600" onClick={() => writeOffMutation.mutate(e.id)}>Write Off</Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Grant Payment Exception</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Patient ID</Label>
              <Input type="number" value={createForm.patientId} onChange={(e) => setCreateForm({ ...createForm, patientId: e.target.value })} />
            </div>
            <div>
              <Label>Bill ID (optional)</Label>
              <Input type="number" value={createForm.billId} onChange={(e) => setCreateForm({ ...createForm, billId: e.target.value })} />
            </div>
            <div>
              <Label>Exception Type</Label>
              <Select value={createForm.exceptionType} onValueChange={(v) => setCreateForm({ ...createForm, exceptionType: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {EXCEPTION_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Reason</Label>
              <Textarea value={createForm.reason} onChange={(e) => setCreateForm({ ...createForm, reason: e.target.value })} rows={2} />
            </div>
            <div>
              <Label>Amount (optional)</Label>
              <Input type="number" value={createForm.amount} onChange={(e) => setCreateForm({ ...createForm, amount: e.target.value })} />
            </div>
            <div>
              <Label>Deadline</Label>
              <Input type="datetime-local" value={createForm.deadline} onChange={(e) => setCreateForm({ ...createForm, deadline: e.target.value })} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button onClick={() => createMutation.mutate({ patientId: parseInt(createForm.patientId), billId: createForm.billId ? parseInt(createForm.billId) : null, exceptionType: createForm.exceptionType, reason: createForm.reason, amount: createForm.amount ? parseFloat(createForm.amount) : null, deadline: createForm.deadline })} disabled={!createForm.patientId || !createForm.reason || !createForm.deadline}>
                <Save className="h-4 w-4 mr-1" /> Grant Exception
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showExtend !== null} onOpenChange={() => setShowExtend(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Extend Deadline</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="p-2 bg-muted rounded text-sm">
              <p>Patient: {showExtend?.patient_name}</p>
              <p>Current Deadline: {formatDate(showExtend?.effective_deadline)}</p>
            </div>
            <div>
              <Label>New Deadline</Label>
              <Input type="datetime-local" value={extendForm.newDeadline} onChange={(e) => setExtendForm({ ...extendForm, newDeadline: e.target.value })} />
            </div>
            <div>
              <Label>Reason</Label>
              <Textarea value={extendForm.reason} onChange={(e) => setExtendForm({ ...extendForm, reason: e.target.value })} rows={2} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowExtend(null)}>Cancel</Button>
              <Button onClick={() => showExtend && extendMutation.mutate({ id: showExtend.id, data: extendForm })} disabled={!extendForm.newDeadline}>
                <Save className="h-4 w-4 mr-1" /> Extend
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function AppointmentBillingQueue() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showPayment, setShowPayment] = useState(false);
  const [selectedBill, setSelectedBill] = useState<any>(null);

  const { data: pendingAppts = [], isLoading } = useQuery({
    queryKey: ["appointment-billing-pending"],
    queryFn: () => apiFetch("/billing/appointment/pending"),
    refetchInterval: 30000,
  });

  const { data: overdueAppts = [] } = useQuery({
    queryKey: ["appointment-billing-overdue"],
    queryFn: () => apiFetch("/billing/appointment/overdue"),
    refetchInterval: 30000,
  });

  function handlePayClick(appt: any) {
    const docLabel = appt.doctor_name
      ? `Consultation with Dr. ${appt.doctor_name}${appt.specialization ? ` (${appt.specialization})` : ""} — ${formatCurrency(appt.net_amount)}`
      : null;
    setSelectedBill({
      id: appt.bill_id,
      bill_number: appt.bill_number,
      bill_type: appt.bill_type || "opd",
      net_amount: appt.net_amount,
      amount_paid: appt.amount_paid,
      balance_due: appt.balance_due,
      appointmentId: appt.appointment_id,
      item_lines: docLabel ? [docLabel] : [],
    });
    setShowPayment(true);
  }

  function formatTime(d: string | null) {
    if (!d) return "--";
    return new Date(d).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  }

  function getDeadlineStatus(deadline: string | null) {
    if (!deadline) return null;
    const diff = new Date(deadline).getTime() - Date.now();
    if (diff <= 0) return { label: "OVERDUE", color: "destructive" as const };
    const mins = Math.round(diff / 60000);
    if (mins <= 30) return { label: `${mins}m left`, color: "destructive" as const };
    return { label: `${Math.round(mins / 60)}h ${mins % 60}m`, color: "secondary" as const };
  }

  return (
    <>
      {overdueAppts.length > 0 && (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="py-3">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-5 w-5 text-red-600" />
              <span className="font-semibold text-red-800">
                {overdueAppts.length} overdue payment{overdueAppts.length > 1 ? "s" : ""}
              </span>
              <span className="text-sm text-red-600">
                Appointments with unpaid bills past deadline or 30-minute window
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">OPD Appointment Billing Queue</CardTitle>
          <p className="text-sm text-muted-foreground">
            Pending consultation payments. Collect payment to confirm appointments.
          </p>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Bill #</TableHead>
                <TableHead>Patient</TableHead>
                <TableHead>Doctor</TableHead>
                <TableHead>Visit Type</TableHead>
                <TableHead>Appointment</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Deadline</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">Loading...</TableCell></TableRow>
              ) : pendingAppts.length === 0 ? (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">No pending appointment payments</TableCell></TableRow>
              ) : pendingAppts.map((a: any) => {
                const deadline = getDeadlineStatus(a.payment_deadline);
                return (
                  <TableRow key={a.id} className={deadline?.label === "OVERDUE" ? "bg-red-50" : ""}>
                    <TableCell className="font-mono text-xs">{a.bill_number}</TableCell>
                    <TableCell>
                      <div className="text-sm font-medium">{a.patient_name}</div>
                      <div className="text-xs text-muted-foreground">{a.patient_mrn}</div>
                    </TableCell>
                    <TableCell>
                      <div className="text-sm">{a.doctor_name}</div>
                      <div className="text-xs text-muted-foreground">{a.specialization}</div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="capitalize text-xs">{a.visit_type}</Badge>
                    </TableCell>
                    <TableCell className="text-xs">
                      {formatDate(a.appointment_date)} {formatTime(a.appointment_date)}
                    </TableCell>
                    <TableCell className="text-right font-medium">{formatCurrency(a.balance_due)}</TableCell>
                    <TableCell>
                      {deadline ? (
                        <Badge variant={deadline.color}>{deadline.label}</Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">--</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={
                        a.appt_payment_status === "emergency_pending" ? "destructive" :
                        a.payment_status === "partial" ? "secondary" : "outline"
                      }>
                        {a.appt_payment_status === "emergency_pending" ? "Emergency" : a.payment_status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Button size="sm" onClick={() => handlePayClick(a)}>
                        <Banknote className="h-3.5 w-3.5 mr-1" /> Collect
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {showPayment && selectedBill && (
        <PaymentCollectionDialog
          bill={selectedBill}
          onClose={() => {
            const apptId = selectedBill?.appointmentId;
            setShowPayment(false);
            setSelectedBill(null);
            qc.invalidateQueries({ queryKey: ["appointment-billing-pending"] });
            qc.invalidateQueries({ queryKey: ["appointment-billing-overdue"] });
            qc.invalidateQueries({ queryKey: ["billing-engine-stats"] });
            if (apptId) {
              apiFetch("/opd/appointment/payment-confirm", {
                method: "POST",
                body: JSON.stringify({ appointmentId: apptId }),
              }).catch(() => {});
            }
          }}
        />
      )}
    </>
  );
}


function RadiologyBillingQueue() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showPayment, setShowPayment] = useState(false);
  const [selectedBill, setSelectedBill] = useState<any>(null);
  const [expandedRow, setExpandedRow] = useState<number | null>(null);
  const [contrastDialog, setContrastDialog] = useState<{ billId: number; invId: string; invName: string } | null>(null);
  const [contrastRate, setContrastRate] = useState("");
  const [slotDialog, setSlotDialog] = useState<{ billId: number } | null>(null);
  const [slotDatetime, setSlotDatetime] = useState("");

  const { data: pendingBills = [] } = useQuery({
    queryKey: ["radiology-billing-pending"],
    queryFn: () => apiFetch("/billing/radiology/pending"),
    refetchInterval: 15000,
  });

  const { data: overdueBills = [] } = useQuery({
    queryKey: ["radiology-billing-overdue"],
    queryFn: () => apiFetch("/billing/radiology/overdue"),
    refetchInterval: 30000,
  });

  const contrastMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/radiology/add-contrast", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["radiology-billing-pending"] });
      toast({ title: "Contrast charges added" });
      setContrastDialog(null);
      setContrastRate("");
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const slotMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/radiology/book-slot", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["radiology-billing-pending"] });
      toast({ title: "Slot booked" });
      setSlotDialog(null);
      setSlotDatetime("");
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function handlePayClick(bill: any) {
    const rawInv = bill.investigations;
    const invArr: any[] = Array.isArray(rawInv)
      ? rawInv
      : typeof rawInv === "string"
        ? (() => { try { const v = JSON.parse(rawInv); return Array.isArray(v) ? v : []; } catch { return []; } })()
        : [];
    const item_lines = invArr
      .map((inv: any) => {
        const name = inv?.name || inv?.investigation_name || inv?.serviceName;
        if (!name) return null;
        const modality = inv?.modality ? ` [${inv.modality}]` : "";
        const contrast = inv?.contrast_required ? " + contrast" : "";
        const rate = Number(inv?.rate ?? 0) + (inv?.contrast_required ? Number(inv?.contrast_rate ?? 0) : 0);
        const priceTag = rate > 0 ? ` — ${formatCurrency(rate)}` : "";
        return `${name}${modality}${contrast}${priceTag}`;
      })
      .filter(Boolean) as string[];
    setSelectedBill({
      id: bill.bill_id,
      bill_number: bill.bill_number,
      bill_type: bill.bill_type || "radiology",
      net_amount: bill.net_amount,
      amount_paid: bill.amount_paid,
      balance_due: bill.balance_due,
      radiologyBillId: bill.id,
      item_lines,
    });
    setShowPayment(true);
  }

  function formatDeadline(d: string | null) {
    if (!d) return null;
    const deadline = new Date(d);
    const now = new Date();
    const diff = deadline.getTime() - now.getTime();
    if (diff < 0) return "OVERDUE";
    const mins = Math.floor(diff / 60000);
    if (mins < 60) return `${mins}m remaining`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m remaining`;
  }

  return (
    <>
      {overdueBills.length > 0 && (
        <Card className="border-red-200 bg-red-50 mb-4">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-2">
              <AlertCircle className="h-4 w-4 text-red-600" />
              <span className="font-semibold text-red-700">{overdueBills.length} Overdue Radiology Bill{overdueBills.length > 1 ? "s" : ""}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {overdueBills.map((b: any) => (
                <Badge key={b.id} variant="destructive" className="text-xs">
                  {b.patient_name} - {b.bill_number} ({formatCurrency(b.balance_due)})
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg flex items-center gap-2">
              <Zap className="h-5 w-5" />
              Radiology Billing Queue
            </CardTitle>
            <Badge variant="outline">{pendingBills.length} pending</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {pendingBills.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground text-sm">No pending radiology bills</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8"></TableHead>
                  <TableHead>Patient</TableHead>
                  <TableHead>Bill #</TableHead>
                  <TableHead>Doctor</TableHead>
                  <TableHead>Investigations</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Deadline</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pendingBills.map((bill: any) => {
                  const investigations = bill.investigations as any[] || [];
                  const deadlineText = formatDeadline(bill.payment_deadline);
                  const isOverdue = deadlineText === "OVERDUE";
                  return (
                    <React.Fragment key={bill.id}>
                      <TableRow className={isOverdue ? "bg-red-50" : bill.is_emergency ? "bg-amber-50" : ""}>
                        <TableCell>
                          <Button variant="ghost" size="sm" onClick={() => setExpandedRow(expandedRow === bill.id ? null : bill.id)}>
                            {expandedRow === bill.id ? <XCircle className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                          </Button>
                        </TableCell>
                        <TableCell>
                          <div className="font-medium text-sm">{bill.patient_name}</div>
                          <div className="text-xs text-muted-foreground">{bill.mrn}</div>
                        </TableCell>
                        <TableCell className="font-mono text-xs">{bill.bill_number}</TableCell>
                        <TableCell className="text-sm">{bill.doctor_name || "--"}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {investigations.slice(0, 3).map((inv: any, i: number) => (
                              <Badge key={i} variant="outline" className="text-xs">
                                {inv.name?.length > 20 ? inv.name.substring(0, 20) + "..." : inv.name}
                                {inv.contrast_required && <span className="ml-1 text-amber-600">+C</span>}
                              </Badge>
                            ))}
                            {investigations.length > 3 && <Badge variant="secondary" className="text-xs">+{investigations.length - 3}</Badge>}
                          </div>
                        </TableCell>
                        <TableCell className="text-right font-medium">{formatCurrency(bill.net_amount)}</TableCell>
                        <TableCell className="text-right font-medium text-red-600">{formatCurrency(bill.balance_due)}</TableCell>
                        <TableCell>
                          {bill.is_emergency ? (
                            <Badge variant="destructive">Emergency</Badge>
                          ) : bill.payment_status === "partial" ? (
                            <Badge variant="secondary">Partial</Badge>
                          ) : (
                            <Badge variant="outline">Pending</Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          {deadlineText && (
                            <span className={`text-xs font-medium ${isOverdue ? "text-red-600" : "text-amber-600"}`}>
                              {deadlineText}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          <Button size="sm" onClick={() => handlePayClick(bill)}>
                            <DollarSign className="h-3.5 w-3.5 mr-1" /> Collect
                          </Button>
                        </TableCell>
                      </TableRow>
                      {expandedRow === bill.id && (
                        <TableRow>
                          <TableCell colSpan={10} className="bg-muted/30 p-4">
                            <div className="space-y-2">
                              <h4 className="text-sm font-semibold mb-2">Investigation Details</h4>
                              <Table>
                                <TableHeader>
                                  <TableRow>
                                    <TableHead>Investigation</TableHead>
                                    <TableHead>Modality</TableHead>
                                    <TableHead className="text-right">Rate</TableHead>
                                    <TableHead>Contrast</TableHead>
                                    <TableHead className="text-right">Contrast Rate</TableHead>
                                    <TableHead className="text-right">Total</TableHead>
                                    <TableHead>Status</TableHead>
                                    <TableHead></TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {investigations.map((inv: any, i: number) => (
                                    <TableRow key={i}>
                                      <TableCell className="text-sm font-medium">{inv.name}</TableCell>
                                      <TableCell className="text-xs">{inv.modality || "--"}</TableCell>
                                      <TableCell className="text-right">{formatCurrency(inv.rate)}</TableCell>
                                      <TableCell>
                                        {inv.contrast_required ? (
                                          <Badge variant="secondary" className="text-xs">Yes</Badge>
                                        ) : (
                                          <Button
                                            variant="ghost"
                                            size="sm"
                                            className="text-xs h-6"
                                            onClick={() => setContrastDialog({ billId: bill.bill_id, invId: String(inv.investigation_id), invName: inv.name })}
                                          >
                                            + Add Contrast
                                          </Button>
                                        )}
                                      </TableCell>
                                      <TableCell className="text-right">{inv.contrast_required ? formatCurrency(inv.contrast_rate) : "--"}</TableCell>
                                      <TableCell className="text-right font-medium">{formatCurrency(inv.rate + (inv.contrast_required ? inv.contrast_rate : 0))}</TableCell>
                                      <TableCell>
                                        <Badge variant={inv.status === "paid" ? "default" : inv.status === "waived" ? "secondary" : "outline"} className="text-xs capitalize">{inv.status}</Badge>
                                      </TableCell>
                                      <TableCell>
                                        {(inv.modality === "MRI" || inv.modality === "CT") && inv.status === "paid" && !bill.slot_blocked && (
                                          <Button variant="outline" size="sm" className="text-xs h-6" onClick={() => setSlotDialog({ billId: bill.bill_id })}>
                                            Book Slot
                                          </Button>
                                        )}
                                      </TableCell>
                                    </TableRow>
                                  ))}
                                </TableBody>
                              </Table>
                              {bill.slot_blocked && bill.slot_datetime && (
                                <div className="flex items-center gap-2 mt-2 p-2 bg-green-50 rounded text-sm">
                                  <CheckCircle className="h-4 w-4 text-green-600" />
                                  <span>Slot booked: {new Date(bill.slot_datetime).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                                </div>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </React.Fragment>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {contrastDialog && (
        <Dialog open={true} onOpenChange={() => { setContrastDialog(null); setContrastRate(""); }}>
          <DialogContent>
            <DialogHeader><DialogTitle>Add Contrast Charges</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">Adding contrast for: <strong>{contrastDialog.invName}</strong></p>
              <div>
                <Label>Contrast Rate (INR)</Label>
                <Input type="number" value={contrastRate} onChange={(e) => setContrastRate(e.target.value)} placeholder="e.g. 1500" />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => { setContrastDialog(null); setContrastRate(""); }}>Cancel</Button>
                <Button
                  disabled={!contrastRate || Number(contrastRate) <= 0}
                  onClick={() => contrastMutation.mutate({
                    billId: contrastDialog.billId,
                    investigationId: contrastDialog.invId,
                    contrastRate: Number(contrastRate),
                  })}
                >
                  Add Charges
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {slotDialog && (
        <Dialog open={true} onOpenChange={() => { setSlotDialog(null); setSlotDatetime(""); }}>
          <DialogContent>
            <DialogHeader><DialogTitle>Book Investigation Slot</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div>
                <Label>Slot Date and Time</Label>
                <Input type="datetime-local" value={slotDatetime} onChange={(e) => setSlotDatetime(e.target.value)} />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => { setSlotDialog(null); setSlotDatetime(""); }}>Cancel</Button>
                <Button
                  disabled={!slotDatetime}
                  onClick={() => slotMutation.mutate({ billId: slotDialog.billId, slotDatetime })}
                >
                  Confirm Slot
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {showPayment && selectedBill && (
        <PaymentCollectionDialog
          bill={selectedBill}
          onClose={() => {
            const radBillId = selectedBill?.radiologyBillId;
            setShowPayment(false);
            setSelectedBill(null);
            qc.invalidateQueries({ queryKey: ["radiology-billing-pending"] });
            qc.invalidateQueries({ queryKey: ["radiology-billing-overdue"] });
            qc.invalidateQueries({ queryKey: ["billing-engine-stats"] });
            if (selectedBill?.id) {
              apiFetch("/billing/radiology/payment-confirm", {
                method: "POST",
                body: JSON.stringify({ billId: selectedBill.id }),
              }).catch(() => {});
            }
          }}
        />
      )}
    </>
  );
}


function PathologyBillingQueue() {
  const qc = useQueryClient();
  const [showPayment, setShowPayment] = useState(false);
  const [selectedBill, setSelectedBill] = useState<any>(null);

  const { data: pendingBills = [] } = useQuery({
    queryKey: ["pathology-billing-pending"],
    queryFn: () => apiFetch("/billing/lab/pending"),
    refetchInterval: 15000,
  });

  function handlePayClick(bill: any) {
    const rawItems = bill.items;
    const itemArr: any[] = Array.isArray(rawItems)
      ? rawItems
      : typeof rawItems === "string"
        ? (() => { try { const v = JSON.parse(rawItems); return Array.isArray(v) ? v : []; } catch { return []; } })()
        : [];
    const item_lines = itemArr
      .map((it: any) => {
        // Lab bill items are persisted with snake_case keys (see
        // billing-engine.ts createLabBill at line ~2506: service_name,
        // net_amount, unit_rate, quantity), but some legacy / cross-module
        // bills use camelCase (serviceName/netAmount). Accept both so the
        // dialog renders correctly regardless of which path produced the bill.
        const name = it?.service_name || it?.serviceName || it?.name || it?.test_name || it?.description;
        if (!name) return null;
        const qty = Number(it?.quantity) > 1 ? ` ×${Number(it.quantity)}` : "";
        const amt = Number(
          it?.net_amount ?? it?.netAmount ?? it?.amount ?? it?.unit_rate ?? it?.unitRate ?? it?.price ?? 0,
        );
        const priceTag = amt > 0 ? ` — ${formatCurrency(amt)}` : "";
        return `${name}${qty}${priceTag}`;
      })
      .filter(Boolean) as string[];
    setSelectedBill({
      id: bill.bill_id,
      bill_number: bill.bill_number,
      bill_type: bill.bill_type || "lab",
      net_amount: bill.net_amount,
      amount_paid: bill.amount_paid,
      balance_due: bill.balance_due,
      item_lines,
    });
    setShowPayment(true);
  }

  function formatDeadline(d: string | null) {
    if (!d) return null;
    const deadline = new Date(d);
    const now = new Date();
    const overdue = deadline < now;
    return { text: deadline.toLocaleString(), overdue };
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Pathology Billing Queue</CardTitle>
          <p className="text-sm text-muted-foreground">Lab bills awaiting payment. Collecting payment here clears the pathology sample-collection gate automatically.</p>
        </CardHeader>
        <CardContent>
          {pendingBills.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">No pending pathology bills.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Bill #</TableHead>
                  <TableHead>Patient</TableHead>
                  <TableHead>Doctor</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="text-right">Paid</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Deadline</TableHead>
                  <TableHead>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pendingBills.map((b: any) => {
                  const dl = formatDeadline(b.payment_deadline);
                  return (
                    <TableRow key={b.id} className={b.is_emergency ? "bg-red-50" : ""}>
                      <TableCell className="font-mono text-xs">{b.bill_number}</TableCell>
                      <TableCell>
                        <div className="font-medium">{b.patient_name}</div>
                        <div className="text-xs text-muted-foreground">{b.mrn}</div>
                      </TableCell>
                      <TableCell>{b.doctor_name || "--"}</TableCell>
                      <TableCell className="text-right">{formatCurrency(b.net_amount)}</TableCell>
                      <TableCell className="text-right">{formatCurrency(b.amount_paid)}</TableCell>
                      <TableCell className="text-right font-medium">{formatCurrency(b.balance_due)}</TableCell>
                      <TableCell>
                        <Badge variant={b.payment_status === "partial" ? "secondary" : "outline"}>
                          {b.payment_status}
                        </Badge>
                      </TableCell>
                      <TableCell className={dl?.overdue ? "text-red-600" : ""}>
                        {dl ? dl.text : "--"}
                      </TableCell>
                      <TableCell>
                        <Button size="sm" onClick={() => handlePayClick(b)}>Collect</Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {showPayment && selectedBill && (
        <PaymentCollectionDialog
          bill={selectedBill}
          onClose={() => {
            setShowPayment(false);
            setSelectedBill(null);
            qc.invalidateQueries({ queryKey: ["pathology-billing-pending"] });
            qc.invalidateQueries({ queryKey: ["billing-engine-stats"] });
          }}
        />
      )}
    </>
  );
}


function OTAdvanceTracker() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [cancelDialog, setCancelDialog] = useState<any>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [refundPreview, setRefundPreview] = useState<any>(null);
  const [loadingRefund, setLoadingRefund] = useState(false);
  const [payDialog, setPayDialog] = useState<any>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState("cash");
  const [payRef, setPayRef] = useState("");
  const [detailDialog, setDetailDialog] = useState<any>(null);
  const [viewMode, setViewMode] = useState<"pending" | "all">("pending");

  const { data: pendingAdvances = [] } = useQuery({
    queryKey: ["ot-pending-advances"],
    queryFn: () => apiFetch("/billing/ot/pending-advances"),
    refetchInterval: 15000,
  });

  const { data: overdueAdvances = [] } = useQuery({
    queryKey: ["ot-overdue-advances"],
    queryFn: () => apiFetch("/billing/ot/overdue-advances"),
    refetchInterval: 30000,
  });

  const { data: allRequests = [] } = useQuery({
    queryKey: ["ot-all-requests"],
    queryFn: () => apiFetch("/billing/ot/all-requests"),
    enabled: viewMode === "all",
  });

  const payMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/ot/pay-advance", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: (result: any) => {
      qc.invalidateQueries({ queryKey: ["ot-pending-advances"] });
      qc.invalidateQueries({ queryKey: ["ot-overdue-advances"] });
      qc.invalidateQueries({ queryKey: ["ot-all-requests"] });
      toast({ title: result.message || "Advance payment recorded" });
      setPayDialog(null);
      setPayAmount("");
      setPayRef("");
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const cancelMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/ot/cancel", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: (result: any) => {
      qc.invalidateQueries({ queryKey: ["ot-pending-advances"] });
      qc.invalidateQueries({ queryKey: ["ot-overdue-advances"] });
      qc.invalidateQueries({ queryKey: ["ot-all-requests"] });
      toast({ title: result.message || "Surgery cancelled" });
      setCancelDialog(null);
      setCancelReason("");
      setRefundPreview(null);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  async function fetchRefundPreview(advanceRequestId: number) {
    setLoadingRefund(true);
    try {
      const result = await apiFetch("/billing/ot/calculate-refund", { method: "POST", body: JSON.stringify({ advanceRequestId }) });
      setRefundPreview(result);
    } catch { setRefundPreview(null); }
    setLoadingRefund(false);
  }

  function formatDeadline(d: string | null) {
    if (!d) return null;
    const deadline = new Date(d);
    const now = new Date();
    const diff = deadline.getTime() - now.getTime();
    if (diff < 0) return "OVERDUE";
    const hrs = Math.floor(diff / 3600000);
    const mins = Math.floor((diff % 3600000) / 60000);
    if (hrs > 24) return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
    return `${hrs}h ${mins}m`;
  }

  function statusBadge(status: string) {
    switch (status) {
      case "pending_payment": return <Badge variant="outline">Pending Payment</Badge>;
      case "advance_paid": return <Badge className="bg-amber-100 text-amber-800">Partial Advance</Badge>;
      case "slot_blocked": return <Badge className="bg-green-100 text-green-800">Slot Confirmed</Badge>;
      case "completed": return <Badge className="bg-blue-100 text-blue-800">Completed</Badge>;
      case "cancelled": return <Badge variant="destructive">Cancelled</Badge>;
      default: return <Badge variant="secondary">{status}</Badge>;
    }
  }

  const displayList = viewMode === "pending" ? pendingAdvances : allRequests;

  return (
    <>
      {overdueAdvances.length > 0 && (
        <Card className="border-red-200 bg-red-50 mb-4">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-2">
              <AlertCircle className="h-4 w-4 text-red-600" />
              <span className="font-semibold text-red-700">{overdueAdvances.length} Overdue OT Advance{overdueAdvances.length > 1 ? "s" : ""}</span>
            </div>
            <p className="text-xs text-red-600 mb-2">These surgery slots may be released if advance is not received.</p>
            <div className="flex flex-wrap gap-2">
              {overdueAdvances.map((a: any) => (
                <Badge key={a.id} variant="destructive" className="text-xs">
                  {a.patient_name} - {a.procedure_name} ({formatCurrency(a.advance_required)})
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg flex items-center gap-2">
              <Scissors className="h-5 w-5" />
              OT Surgery Advance Tracker
            </CardTitle>
            <div className="flex items-center gap-2">
              <Badge variant="outline">{pendingAdvances.length} pending</Badge>
              <div className="flex border rounded-md">
                <Button variant={viewMode === "pending" ? "default" : "ghost"} size="sm" className="h-7 text-xs rounded-r-none" onClick={() => setViewMode("pending")}>Pending</Button>
                <Button variant={viewMode === "all" ? "default" : "ghost"} size="sm" className="h-7 text-xs rounded-l-none" onClick={() => setViewMode("all")}>All</Button>
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {displayList.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground text-sm">
              {viewMode === "pending" ? "No pending OT advance requests" : "No OT advance requests found"}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Patient</TableHead>
                  <TableHead>Procedure</TableHead>
                  <TableHead>Surgeon</TableHead>
                  <TableHead>OT / Date</TableHead>
                  <TableHead className="text-right">Est. Cost</TableHead>
                  <TableHead className="text-right">Advance Req.</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Deadline</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayList.map((adv: any) => {
                  const deadlineText = formatDeadline(adv.payment_deadline);
                  const isOverdue = deadlineText === "OVERDUE";
                  const balance = Number(adv.advance_required) - Number(adv.advance_received);
                  const isPending = adv.ot_slot_status === "pending_payment" || adv.ot_slot_status === "advance_paid";
                  return (
                    <TableRow key={adv.id} className={isOverdue && isPending ? "bg-red-50" : ""}>
                      <TableCell>
                        <div className="font-medium text-sm">{adv.patient_name}</div>
                        <div className="text-xs text-muted-foreground">{adv.mrn}</div>
                      </TableCell>
                      <TableCell>
                        <div className="text-sm font-medium">{adv.procedure_name}</div>
                        {adv.cpt_code && <div className="text-xs text-muted-foreground">CPT: {adv.cpt_code}</div>}
                      </TableCell>
                      <TableCell className="text-sm">{adv.surgeon_name || "--"}</TableCell>
                      <TableCell>
                        <div className="text-sm">{adv.ot_room_name || "OT"}</div>
                        <div className="text-xs text-muted-foreground">{formatDate(adv.scheduled_date)} {adv.scheduled_time || ""}</div>
                      </TableCell>
                      <TableCell className="text-right">{formatCurrency(adv.estimated_procedure_cost)}</TableCell>
                      <TableCell className="text-right font-medium">{formatCurrency(adv.advance_required)}</TableCell>
                      <TableCell className="text-right">
                        {Number(adv.advance_received) > 0 ? (
                          <span className="text-green-700 font-medium">{formatCurrency(adv.advance_received)}</span>
                        ) : (
                          <span className="text-muted-foreground">--</span>
                        )}
                      </TableCell>
                      <TableCell>{statusBadge(adv.ot_slot_status)}</TableCell>
                      <TableCell>
                        {isPending && deadlineText && (
                          <span className={`text-xs font-medium ${isOverdue ? "text-red-600" : "text-amber-600"}`}>{deadlineText}</span>
                        )}
                        {adv.ot_slot_status === "cancelled" && adv.refund_status === "pending" && (
                          <span className="text-xs text-amber-600">Refund Pending</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          {isPending && (
                            <>
                              <Button size="sm" className="h-7 text-xs" onClick={() => { setPayDialog(adv); setPayAmount(String(balance > 0 ? balance : adv.advance_required)); }}>
                                <DollarSign className="h-3 w-3 mr-1" />Pay
                              </Button>
                              <Button size="sm" variant="outline" className="h-7 text-xs text-red-600" onClick={() => { setCancelDialog(adv); fetchRefundPreview(adv.id); }}>
                                <X className="h-3 w-3 mr-1" />Cancel
                              </Button>
                            </>
                          )}
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setDetailDialog(adv)}>
                            <Eye className="h-3 w-3" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {payDialog && (
        <Dialog open={true} onOpenChange={() => { setPayDialog(null); setPayAmount(""); setPayRef(""); }}>
          <DialogContent>
            <DialogHeader><DialogTitle>Collect OT Advance</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="bg-muted/50 p-3 rounded-md space-y-1 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Patient</span><span className="font-medium">{payDialog.patient_name}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Procedure</span><span className="font-medium">{payDialog.procedure_name}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Surgery Date</span><span>{formatDate(payDialog.scheduled_date)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Estimated Cost</span><span>{formatCurrency(payDialog.estimated_procedure_cost)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Advance Required</span><span className="font-semibold text-red-600">{formatCurrency(payDialog.advance_required)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Already Received</span><span className="text-green-700">{formatCurrency(payDialog.advance_received)}</span></div>
              </div>
              <div>
                <Label>Amount to Collect (INR)</Label>
                <Input type="number" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
              </div>
              <div>
                <Label>Payment Method</Label>
                <select className="w-full border rounded px-3 py-2 text-sm" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                  <option value="cash">Cash</option>
                  <option value="card">Card</option>
                  <option value="upi">UPI</option>
                  <option value="neft">NEFT/RTGS</option>
                  <option value="cheque">Cheque</option>
                </select>
              </div>
              {payMethod !== "cash" && (
                <div>
                  <Label>Reference Number</Label>
                  <Input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="Transaction/Cheque reference" />
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => { setPayDialog(null); setPayAmount(""); setPayRef(""); }}>Cancel</Button>
                <Button
                  disabled={!payAmount || Number(payAmount) <= 0}
                  onClick={() => payMutation.mutate({ advanceRequestId: payDialog.id, amountPaid: Number(payAmount), paymentMethod: payMethod, referenceNumber: payRef || undefined })}
                >
                  Collect Advance
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {cancelDialog && (
        <Dialog open={true} onOpenChange={() => { setCancelDialog(null); setCancelReason(""); setRefundPreview(null); }}>
          <DialogContent>
            <DialogHeader><DialogTitle>Cancel Surgery</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="bg-muted/50 p-3 rounded-md space-y-1 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Patient</span><span className="font-medium">{cancelDialog.patient_name}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Procedure</span><span className="font-medium">{cancelDialog.procedure_name}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Surgery Date</span><span>{formatDate(cancelDialog.scheduled_date)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Advance Received</span><span>{formatCurrency(cancelDialog.advance_received)}</span></div>
              </div>
              {loadingRefund ? (
                <div className="text-center py-2 text-sm text-muted-foreground">Calculating refund...</div>
              ) : refundPreview && (
                <div className="bg-amber-50 border border-amber-200 p-3 rounded-md space-y-1 text-sm">
                  <h4 className="font-semibold text-amber-800">Refund Calculator</h4>
                  <div className="flex justify-between"><span>Hours before surgery</span><span className="font-medium">{refundPreview.hoursBeforeSurgery}h</span></div>
                  <div className="flex justify-between"><span>Refund percentage</span><span className="font-medium">{refundPreview.refundPercent}%</span></div>
                  <div className="flex justify-between text-base"><span className="font-medium">Refund Amount</span><span className="font-bold text-green-700">{formatCurrency(refundPreview.refundAmount)}</span></div>
                  {refundPreview.policyTiers && (
                    <div className="mt-2 pt-2 border-t border-amber-200">
                      <p className="text-xs text-amber-700 font-medium mb-1">Cancellation Policy Tiers:</p>
                      {refundPreview.policyTiers.map((tier: any, i: number) => (
                        <div key={i} className="text-xs text-amber-700">
                          {">"}{tier.hours_before}h before: {tier.refund_percent}% refund
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div>
                <Label>Cancellation Reason</Label>
                <Textarea value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Reason for cancellation" rows={2} />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => { setCancelDialog(null); setCancelReason(""); setRefundPreview(null); }}>Go Back</Button>
                <Button variant="destructive" onClick={() => cancelMutation.mutate({ advanceRequestId: cancelDialog.id, cancellationReason: cancelReason || undefined })}>
                  Confirm Cancellation
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {detailDialog && (
        <Dialog open={true} onOpenChange={() => setDetailDialog(null)}>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle>OT Advance Details</DialogTitle></DialogHeader>
            <div className="space-y-2 text-sm">
              <div className="grid grid-cols-2 gap-y-2 gap-x-4">
                <span className="text-muted-foreground">Patient</span><span className="font-medium">{detailDialog.patient_name}</span>
                <span className="text-muted-foreground">MRN</span><span className="font-mono">{detailDialog.mrn}</span>
                <span className="text-muted-foreground">Procedure</span><span className="font-medium">{detailDialog.procedure_name}</span>
                <span className="text-muted-foreground">CPT Code</span><span>{detailDialog.cpt_code || "--"}</span>
                <span className="text-muted-foreground">Surgeon</span><span>{detailDialog.surgeon_name || "--"}</span>
                <span className="text-muted-foreground">OT Room</span><span>{detailDialog.ot_room_name || "--"}</span>
                <span className="text-muted-foreground">Scheduled</span><span>{formatDate(detailDialog.scheduled_date)} {detailDialog.scheduled_time || ""}</span>
                <span className="text-muted-foreground">Duration</span><span>{detailDialog.expected_duration_mins || 60} mins</span>
                <span className="text-muted-foreground">Estimated Cost</span><span className="font-medium">{formatCurrency(detailDialog.estimated_procedure_cost)}</span>
                <span className="text-muted-foreground">Advance Required</span><span className="font-semibold text-red-600">{formatCurrency(detailDialog.advance_required)}</span>
                <span className="text-muted-foreground">Advance Received</span><span className="font-semibold text-green-700">{formatCurrency(detailDialog.advance_received)}</span>
                <span className="text-muted-foreground">Receipt #</span><span className="font-mono">{detailDialog.advance_receipt_number || "--"}</span>
                <span className="text-muted-foreground">Status</span><span>{statusBadge(detailDialog.ot_slot_status)}</span>
              </div>
              {detailDialog.ot_slot_status === "cancelled" && (
                <div className="bg-red-50 p-3 rounded-md space-y-1 mt-3">
                  <p className="font-medium text-red-700">Cancellation Details</p>
                  <div className="flex justify-between"><span className="text-muted-foreground">Reason</span><span>{detailDialog.cancellation_reason || "--"}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Cancelled At</span><span>{detailDialog.cancelled_at ? new Date(detailDialog.cancelled_at).toLocaleString("en-IN") : "--"}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Refund Amount</span><span className="font-medium">{formatCurrency(detailDialog.refund_amount)}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Refund Status</span><span className="capitalize">{detailDialog.refund_status}</span></div>
                </div>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}


function HealthCheckupBilling() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [selectedPackage, setSelectedPackage] = useState<any>(null);
  const [showPayDialog, setShowPayDialog] = useState(false);
  const [createdBill, setCreatedBill] = useState<any>(null);
  const [paymentMode, setPaymentMode] = useState("cash");

  const { data: patients = [] } = useQuery({
    queryKey: ["patients-search-hc", patientSearch],
    queryFn: () => patientSearch.length >= 2 ? apiFetch(`/patients?search=${encodeURIComponent(patientSearch)}`) : Promise.resolve([]),
    enabled: patientSearch.length >= 2,
  });

  const { data: packages = [] } = useQuery({
    queryKey: ["health-checkup-packages"],
    queryFn: () => apiFetch("/billing/config/packages"),
  });

  const { data: allRates = [] } = useQuery({
    queryKey: ["billing-rates-all"],
    queryFn: () => apiFetch("/billing/config/rates"),
  });

  const createBillMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/health-checkup", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: (data) => {
      setCreatedBill(data);
      setShowPayDialog(true);
      toast({ title: "Health checkup bill created" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const payMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/engine/payments", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      toast({ title: "Payment recorded successfully" });
      qc.invalidateQueries({ queryKey: ["hc-bills"] });
      setShowPayDialog(false);
      setSelectedPackage(null);
      setSelectedPatient(null);
      setCreatedBill(null);
    },
    onError: (err: Error) => toast({ title: "Payment error", description: err.message, variant: "destructive" }),
  });

  const unlockMutation = useMutation({
    mutationFn: (checkupId: number) => apiFetch(`/billing/health-checkup/unlock-all/${checkupId}`, { method: "POST" }),
    onSuccess: (data) => {
      toast({ title: `${data.ordersCreated?.length || 0} service orders created` });
      qc.invalidateQueries({ queryKey: ["hc-bills"] });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function getServiceNames(serviceIds: number[]) {
    return serviceIds.map((id) => {
      const rate = allRates.find((r: any) => r.id === id);
      return rate ? { ...rate, selected: true } : null;
    }).filter(Boolean);
  }

  function handleCreateBill() {
    if (!selectedPatient || !selectedPackage) return;
    createBillMutation.mutate({ patientId: selectedPatient.id, packageId: selectedPackage.id });
  }

  function handlePayAndUnlock() {
    if (!createdBill?.bill) return;
    payMutation.mutate({
      billId: createdBill.bill.id,
      payments: [{ amount: Number(createdBill.bill.net_amount), paymentMode }],
    }, {
      onSuccess: () => {
        unlockMutation.mutate(createdBill.id);
      },
    });
  }

  const individualTotal = selectedPackage
    ? (selectedPackage.includedServices || []).reduce((sum: number, svcId: number) => {
        const rate = allRates.find((r: any) => r.id === svcId);
        return sum + (rate ? Number(rate.baseRate) : 0);
      }, 0)
    : 0;

  const packageRate = selectedPackage ? Number(selectedPackage.packageRate) : 0;
  const savingsAmount = individualTotal - packageRate;
  const savingsPercent = individualTotal > 0 ? Math.round((savingsAmount / individualTotal) * 100) : 0;

  return (
    <>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-1 space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-lg">Select Patient</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="relative">
                <Search className="h-4 w-4 absolute left-3 top-3 text-muted-foreground" />
                <Input
                  placeholder="Search by name, MRN, phone..."
                  className="pl-9"
                  value={patientSearch}
                  onChange={(e) => { setPatientSearch(e.target.value); setSelectedPatient(null); }}
                />
              </div>
              {patients.length > 0 && !selectedPatient && (
                <div className="mt-2 border rounded max-h-48 overflow-y-auto">
                  {(Array.isArray(patients) ? patients : []).map((p: any) => (
                    <button
                      key={p.id}
                      className="w-full text-left px-3 py-2 hover:bg-muted text-sm border-b last:border-b-0"
                      onClick={() => { setSelectedPatient(p); setPatientSearch(""); }}
                    >
                      <span className="font-medium">{p.firstName} {p.lastName}</span>
                      <span className="text-muted-foreground ml-2">MRN: {p.mrn}</span>
                    </button>
                  ))}
                </div>
              )}
              {selectedPatient && (
                <div className="mt-3 p-3 bg-muted rounded-md">
                  <div className="flex justify-between items-center">
                    <div>
                      <p className="font-semibold">{selectedPatient.firstName} {selectedPatient.lastName}</p>
                      <p className="text-sm text-muted-foreground">MRN: {selectedPatient.mrn} | Phone: {selectedPatient.phone || "--"}</p>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => setSelectedPatient(null)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {selectedPackage && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-lg">Billing Summary</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Package</span>
                  <span className="font-medium">{selectedPackage.packageName}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Individual Total</span>
                  <span className="line-through text-muted-foreground">{formatCurrency(individualTotal)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Package Price</span>
                  <span className="font-bold text-lg">{formatCurrency(packageRate)}</span>
                </div>
                {savingsAmount > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-green-600">You Save</span>
                    <span className="text-green-600 font-semibold">{formatCurrency(savingsAmount)} ({savingsPercent}%)</span>
                  </div>
                )}
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Validity</span>
                  <span>{selectedPackage.validForDays || 7} days</span>
                </div>
                <Button
                  className="w-full mt-2"
                  onClick={handleCreateBill}
                  disabled={!selectedPatient || createBillMutation.isPending}
                >
                  {createBillMutation.isPending ? "Creating..." : "Generate Bill"}
                </Button>
              </CardContent>
            </Card>
          )}
        </div>

        <div className="lg:col-span-2">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-lg">Available Packages</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {packages.filter((p: any) => p.isActive).map((pkg: any) => {
                  const svcs = getServiceNames(pkg.includedServices || []);
                  const indTotal = svcs.reduce((sum: number, s: any) => sum + Number(s.baseRate), 0);
                  const pkgRate = Number(pkg.packageRate);
                  const save = indTotal - pkgRate;
                  const isSelected = selectedPackage?.id === pkg.id;

                  return (
                    <Card
                      key={pkg.id}
                      className={`cursor-pointer transition-all ${isSelected ? "ring-2 ring-primary" : "hover:shadow-md"}`}
                      onClick={() => setSelectedPackage(isSelected ? null : pkg)}
                    >
                      <CardContent className="p-4">
                        <div className="flex justify-between items-start mb-2">
                          <div>
                            <h3 className="font-semibold">{pkg.packageName}</h3>
                            <span className="text-xs font-mono text-muted-foreground">{pkg.packageCode}</span>
                          </div>
                          {isSelected && <CheckCircle className="h-5 w-5 text-primary" />}
                        </div>
                        <p className="text-sm text-muted-foreground mb-3">{pkg.description || "Health checkup package"}</p>

                        <div className="space-y-1 mb-3 max-h-32 overflow-y-auto">
                          {svcs.map((s: any, idx: number) => (
                            <div key={idx} className="flex justify-between text-xs">
                              <span className="flex items-center gap-1">
                                <CheckCircle className="h-3 w-3 text-green-500" />
                                {s.serviceName}
                              </span>
                              <span className="text-muted-foreground">{formatCurrency(s.baseRate)}</span>
                            </div>
                          ))}
                        </div>

                        <div className="border-t pt-2 space-y-1">
                          <div className="flex justify-between text-sm">
                            <span className="text-muted-foreground">Individual Total</span>
                            <span className="line-through text-muted-foreground">{formatCurrency(indTotal)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="font-semibold">Package Price</span>
                            <span className="font-bold text-lg">{formatCurrency(pkgRate)}</span>
                          </div>
                          {save > 0 && (
                            <Badge variant="secondary" className="bg-green-100 text-green-700">
                              Save {formatCurrency(save)} ({Math.round((save / indTotal) * 100)}%)
                            </Badge>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={showPayDialog} onOpenChange={setShowPayDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Process Payment & Unlock Services</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {createdBill && (
              <>
                <div className="bg-muted p-3 rounded-md space-y-1">
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Bill Number</span>
                    <span className="font-mono">{createdBill.bill?.bill_number}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Patient</span>
                    <span>{createdBill.patient_name}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Package</span>
                    <span>{createdBill.packageName}</span>
                  </div>
                  <div className="flex justify-between font-semibold">
                    <span>Amount Due</span>
                    <span>{formatCurrency(createdBill.bill?.net_amount || 0)}</span>
                  </div>
                </div>
                <div>
                  <Label>Payment Mode</Label>
                  <Select value={paymentMode} onValueChange={setPaymentMode}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="cash">Cash</SelectItem>
                      <SelectItem value="card">Card</SelectItem>
                      <SelectItem value="upi">UPI</SelectItem>
                      <SelectItem value="bank_transfer">Bank Transfer</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  className="w-full"
                  onClick={handlePayAndUnlock}
                  disabled={payMutation.isPending || unlockMutation.isPending}
                >
                  {payMutation.isPending ? "Processing Payment..." : unlockMutation.isPending ? "Unlocking Services..." : `Pay ${formatCurrency(createdBill.bill?.net_amount || 0)} & Unlock All Services`}
                </Button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}


function HealthCheckupTracker() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedCheckup, setSelectedCheckup] = useState<any>(null);

  const { data: checkupData, isLoading } = useQuery({
    queryKey: ["hc-bills", statusFilter],
    queryFn: () => {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      return apiFetch(`/billing/health-checkup?${params}`);
    },
  });

  const checkups = checkupData?.checkups || [];

  const updateServiceMutation = useMutation({
    mutationFn: ({ checkupId, serviceIndex, status }: { checkupId: number; serviceIndex: number; status: string }) =>
      apiFetch(`/billing/health-checkup/${checkupId}/service-status`, {
        method: "PATCH",
        body: JSON.stringify({ serviceIndex, status }),
      }),
    onSuccess: () => {
      toast({ title: "Service status updated" });
      qc.invalidateQueries({ queryKey: ["hc-bills"] });
      if (selectedCheckup) {
        apiFetch(`/billing/health-checkup/${selectedCheckup.id}`).then(setSelectedCheckup);
      }
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function getProgressColor(pct: number) {
    if (pct === 100) return "bg-green-500";
    if (pct >= 50) return "bg-blue-500";
    if (pct > 0) return "bg-yellow-500";
    return "bg-gray-300";
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg">Health Checkup Progress Tracker</CardTitle>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Checkups</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="expired">Expired</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <p className="text-center text-muted-foreground py-8">Loading...</p>
          ) : checkups.length === 0 ? (
            <p className="text-center text-muted-foreground py-8">No health checkup bills found</p>
          ) : (
            <div className="space-y-3">
              {checkups.map((c: any) => {
                const services = (typeof c.services_unlocked === 'string' ? JSON.parse(c.services_unlocked) : c.services_unlocked) || [];
                const pct = c.completion_percentage || 0;
                const isExpired = new Date(c.valid_until) < new Date();

                return (
                  <Card
                    key={c.id}
                    className={`cursor-pointer hover:shadow-md transition-all ${isExpired ? "opacity-60" : ""}`}
                    onClick={() => setSelectedCheckup(c)}
                  >
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between mb-2">
                        <div>
                          <h3 className="font-semibold">{c.patient_name}</h3>
                          <span className="text-xs text-muted-foreground">MRN: {c.patient_mrn} | Bill: {c.bill_number}</span>
                        </div>
                        <div className="text-right">
                          <Badge variant={pct === 100 ? "default" : isExpired ? "destructive" : "secondary"}>
                            {pct === 100 ? "Completed" : isExpired ? "Expired" : `${pct}%`}
                          </Badge>
                          <p className="text-xs text-muted-foreground mt-1">
                            Valid until: {formatDate(c.valid_until)}
                          </p>
                        </div>
                      </div>

                      <div className="mb-2">
                        <div className="flex justify-between text-xs text-muted-foreground mb-1">
                          <span>{c.package_name}</span>
                          <span>{c.completed_services}/{c.total_services} services</span>
                        </div>
                        <div className="w-full bg-gray-200 rounded-full h-2">
                          <div className={`${getProgressColor(pct)} h-2 rounded-full transition-all`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>

                      <div className="flex gap-1 flex-wrap">
                        {services.map((svc: any, idx: number) => (
                          <Badge
                            key={idx}
                            variant={svc.status === "completed" ? "default" : "outline"}
                            className={`text-xs ${svc.status === "completed" ? "bg-green-100 text-green-800" : ""}`}
                          >
                            {svc.status === "completed" ? <CheckCircle className="h-3 w-3 mr-1" /> : <Clock className="h-3 w-3 mr-1" />}
                            {svc.serviceName}
                          </Badge>
                        ))}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {selectedCheckup && (
        <Dialog open={!!selectedCheckup} onOpenChange={() => setSelectedCheckup(null)}>
          <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Checkup Details — {selectedCheckup.patient_name}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="bg-muted p-3 rounded-md">
                  <p className="text-xs text-muted-foreground">Package</p>
                  <p className="font-semibold">{selectedCheckup.package_name}</p>
                </div>
                <div className="bg-muted p-3 rounded-md">
                  <p className="text-xs text-muted-foreground">Payment</p>
                  <p className="font-semibold">{formatCurrency(selectedCheckup.package_rate)} <Badge variant={selectedCheckup.payment_status === "paid" ? "default" : "secondary"} className="ml-1">{selectedCheckup.payment_status}</Badge></p>
                </div>
                <div className="bg-muted p-3 rounded-md">
                  <p className="text-xs text-muted-foreground">Progress</p>
                  <p className="font-semibold">{selectedCheckup.completed_services}/{selectedCheckup.total_services} ({selectedCheckup.completion_percentage}%)</p>
                </div>
                <div className="bg-muted p-3 rounded-md">
                  <p className="text-xs text-muted-foreground">Valid Until</p>
                  <p className="font-semibold">{formatDate(selectedCheckup.valid_until)}</p>
                </div>
              </div>

              <div>
                <h4 className="font-semibold mb-2">Services Checklist</h4>
                <div className="space-y-2">
                  {((typeof selectedCheckup.services_unlocked === 'string' ? JSON.parse(selectedCheckup.services_unlocked) : selectedCheckup.services_unlocked) || []).map((svc: any, idx: number) => (
                    <div key={idx} className="flex items-center justify-between border rounded-md p-3">
                      <div className="flex items-center gap-3">
                        <div className={`w-8 h-8 rounded-full flex items-center justify-center ${svc.status === "completed" ? "bg-green-100 text-green-600" : "bg-gray-100 text-gray-400"}`}>
                          {svc.status === "completed" ? <CheckCircle className="h-5 w-5" /> : <Clock className="h-5 w-5" />}
                        </div>
                        <div>
                          <p className="font-medium text-sm">{svc.serviceName}</p>
                          <p className="text-xs text-muted-foreground">
                            <Badge variant="outline" className="text-xs mr-1">{svc.department}</Badge>
                            {formatCurrency(svc.rate)}
                            {svc.completedAt && ` — Completed: ${formatDate(svc.completedAt)}`}
                          </p>
                        </div>
                      </div>
                      {svc.status !== "completed" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateServiceMutation.mutate({
                              checkupId: selectedCheckup.id,
                              serviceIndex: idx,
                              status: "completed",
                            });
                          }}
                        >
                          Mark Complete
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {selectedCheckup.savings && Number(selectedCheckup.savings) > 0 && (
                <div className="bg-green-50 p-3 rounded-md">
                  <p className="text-sm text-green-700">
                    Patient saved <span className="font-bold">{formatCurrency(selectedCheckup.savings)}</span> with this package
                    (Individual total: {formatCurrency(selectedCheckup.individual_total)} vs Package: {formatCurrency(selectedCheckup.package_rate)})
                  </p>
                </div>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}


function HealthCheckupReports() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedReport, setSelectedReport] = useState<any>(null);

  const { data: checkupData, isLoading } = useQuery({
    queryKey: ["hc-bills", "all"],
    queryFn: () => apiFetch("/billing/health-checkup"),
  });

  const allCheckups = checkupData?.checkups || [];
  const readyForReport = allCheckups.filter((c: any) => c.completion_percentage === 100);
  const reportGenerated = allCheckups.filter((c: any) => c.report_status === "generated");
  const pending = readyForReport.filter((c: any) => c.report_status !== "generated");

  const generateReportMutation = useMutation({
    mutationFn: (checkupId: number) =>
      apiFetch(`/billing/health-checkup/${checkupId}/generate-report`, { method: "POST" }),
    onSuccess: (data) => {
      setSelectedReport(data);
      toast({ title: "Report compiled successfully" });
      qc.invalidateQueries({ queryKey: ["hc-bills"] });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-yellow-500" />
              <span className="text-xs text-muted-foreground">Pending Compilation</span>
            </div>
            <p className="text-xl font-semibold mt-1">{pending.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-2">
              <CheckCircle className="h-4 w-4 text-green-500" />
              <span className="text-xs text-muted-foreground">Reports Generated</span>
            </div>
            <p className="text-xl font-semibold mt-1">{reportGenerated.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-blue-500" />
              <span className="text-xs text-muted-foreground">Total Completed</span>
            </div>
            <p className="text-xl font-semibold mt-1">{readyForReport.length}</p>
          </CardContent>
        </Card>
      </div>

      {pending.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-lg">Pending Report Compilation</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Patient</TableHead>
                  <TableHead>MRN</TableHead>
                  <TableHead>Package</TableHead>
                  <TableHead>Services</TableHead>
                  <TableHead>Completed</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pending.map((c: any) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-medium">{c.patient_name}</TableCell>
                    <TableCell className="font-mono text-xs">{c.patient_mrn}</TableCell>
                    <TableCell>{c.package_name}</TableCell>
                    <TableCell>{c.total_services}</TableCell>
                    <TableCell>{formatDate(c.updated_at)}</TableCell>
                    <TableCell>
                      <Button
                        size="sm"
                        onClick={() => generateReportMutation.mutate(c.id)}
                        disabled={generateReportMutation.isPending}
                      >
                        <FileText className="h-3.5 w-3.5 mr-1" />
                        Compile Report
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {reportGenerated.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-lg">Generated Reports</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Patient</TableHead>
                  <TableHead>MRN</TableHead>
                  <TableHead>Package</TableHead>
                  <TableHead>Report Status</TableHead>
                  <TableHead>Generated At</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {reportGenerated.map((c: any) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-medium">{c.patient_name}</TableCell>
                    <TableCell className="font-mono text-xs">{c.patient_mrn}</TableCell>
                    <TableCell>{c.package_name}</TableCell>
                    <TableCell><Badge variant="default" className="bg-green-100 text-green-800">Generated</Badge></TableCell>
                    <TableCell>{formatDate(c.report_generated_at)}</TableCell>
                    <TableCell>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => generateReportMutation.mutate(c.id)}
                        disabled={generateReportMutation.isPending}
                      >
                        <Eye className="h-3.5 w-3.5 mr-1" />
                        View
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {selectedReport && (
        <Dialog open={!!selectedReport} onOpenChange={() => setSelectedReport(null)}>
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Consolidated Health Checkup Report</DialogTitle>
            </DialogHeader>
            <div className="space-y-4" id="hc-report-content">
              <div className="text-center border-b pb-4">
                <h2 className="text-xl font-bold">Health Checkup Report</h2>
                <p className="text-muted-foreground">Generated: {new Date(selectedReport.generatedAt).toLocaleString("en-IN")}</p>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="bg-muted p-3 rounded-md">
                  <p className="text-xs text-muted-foreground">Patient</p>
                  <p className="font-semibold">{selectedReport.patient?.name}</p>
                  <p className="text-sm">MRN: {selectedReport.patient?.mrn}</p>
                </div>
                <div className="bg-muted p-3 rounded-md">
                  <p className="text-xs text-muted-foreground">Package</p>
                  <p className="font-semibold">{selectedReport.packageName}</p>
                  <p className="text-sm">Rate: {formatCurrency(selectedReport.packageRate)}</p>
                </div>
              </div>

              <div>
                <h3 className="font-semibold mb-2">Services Summary</h3>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Service</TableHead>
                      <TableHead>Department</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Completed</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(selectedReport.services || []).map((svc: any, idx: number) => (
                      <TableRow key={idx}>
                        <TableCell className="font-medium">{svc.serviceName}</TableCell>
                        <TableCell><Badge variant="outline">{svc.department}</Badge></TableCell>
                        <TableCell>
                          <Badge variant={svc.status === "completed" ? "default" : "secondary"}>
                            {svc.status}
                          </Badge>
                        </TableCell>
                        <TableCell>{svc.completedAt ? formatDate(svc.completedAt) : "--"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {selectedReport.labReports?.length > 0 && (
                <div>
                  <h3 className="font-semibold mb-2">Lab Reports ({selectedReport.labReports.length})</h3>
                  {selectedReport.labReports.map((report: any, idx: number) => (
                    <Card key={idx} className="mb-2">
                      <CardContent className="p-3">
                        <div className="flex justify-between">
                          <span className="font-medium">{report.test_name}</span>
                          <Badge variant={report.status === "completed" ? "default" : "secondary"}>{report.status}</Badge>
                        </div>
                        {report.results && <p className="text-sm text-muted-foreground mt-1">Result: {typeof report.results === 'object' ? JSON.stringify(report.results) : report.results}</p>}
                        {report.remarks && <p className="text-sm text-muted-foreground">Remarks: {report.remarks}</p>}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}

              {selectedReport.radiologyReports?.length > 0 && (
                <div>
                  <h3 className="font-semibold mb-2">Radiology Reports ({selectedReport.radiologyReports.length})</h3>
                  {selectedReport.radiologyReports.map((report: any, idx: number) => (
                    <Card key={idx} className="mb-2">
                      <CardContent className="p-3">
                        <div className="flex justify-between">
                          <span className="font-medium">{report.test_name}</span>
                          <Badge variant={report.status === "completed" ? "default" : "secondary"}>{report.status}</Badge>
                        </div>
                        {report.results && <p className="text-sm text-muted-foreground mt-1">Findings: {typeof report.results === 'object' ? JSON.stringify(report.results) : report.results}</p>}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}

              {selectedReport.consultationNotes?.length > 0 && (
                <div>
                  <h3 className="font-semibold mb-2">Consultation Notes ({selectedReport.consultationNotes.length})</h3>
                  {selectedReport.consultationNotes.map((note: any, idx: number) => (
                    <Card key={idx} className="mb-2">
                      <CardContent className="p-3">
                        <div className="flex justify-between">
                          <span className="font-medium">Consultation</span>
                          <Badge variant={note.status === "completed" ? "default" : "secondary"}>{note.status}</Badge>
                        </div>
                        {note.notes && <p className="text-sm text-muted-foreground mt-1">{note.notes}</p>}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t pt-4">
                <Button variant="outline" onClick={() => setSelectedReport(null)}>Close</Button>
                <Button onClick={() => {
                  window.print();
                }}>
                  <Printer className="h-4 w-4 mr-1" /> Print Report
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
