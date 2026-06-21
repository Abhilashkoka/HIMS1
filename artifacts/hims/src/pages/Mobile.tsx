import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { BarcodeScanner } from "@/components/BarcodeScanner";
import {
  ScanLine, Package, ClipboardCheck, Thermometer, CheckCircle,
  Search, Bell, ArrowLeft, Send, AlertTriangle, Clock, XCircle,
  ChevronRight, Loader2, WifiOff, Wifi, RefreshCw, Box, Truck,
  Pill, ListChecks, Shield, FileText, ClipboardList,
  Stethoscope, FilePlus, MessageSquare, DollarSign, BarChart3, CreditCard, Camera,
} from "lucide-react";
import { addToQueue, getQueue, syncQueue, isOnline } from "@/lib/offlineQueue";
import { ApiReplicaUptime } from "@/components/ApiReplicaUptime";
import { InboxBellMenu } from "@/components/InboxBellMenu";
import type { InboxRecipientType } from "@/pages/physio/components/PhysioInbox";
import { PrescriptionQueue, QuickDispense, PharmStockLookup, NearExpiryAlerts, NarcoticLogEntry, CounsellingChecklist, PharmTempLog, MyPharmTasks } from "./MobilePharmacy";
import { PreAuthQueue, QuickPreAuthSubmit, QueryAlerts, ClaimStatusLookup, OutstandingSnapshot, SettlementEntry, MobileDocScannerScreen } from "./MobileTPA";

const API = import.meta.env.VITE_API_URL || "/api";

function useMobileFetch<T>(key: string[], url: string, enabled = true) {
  return useQuery<T>({
    queryKey: key,
    queryFn: () => authFetch(`${API}${url}`).then((r) => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    enabled,
    staleTime: 5 * 60 * 1000,
  });
}

type MobileView = "home" | "grn-scan" | "stock-issue" | "stock-count" | "temp-log" | "approvals" | "stock-lookup" | "notifications" | "rx-queue" | "quick-dispense" | "pharm-stock" | "near-expiry" | "narcotic-log" | "counsel-checklist" | "pharm-temp" | "my-tasks" | "preauth-queue" | "quick-preauth" | "query-alerts" | "claim-lookup" | "outstanding-snapshot" | "settlement-entry" | "doc-scanner";

export default function Mobile() {
  const { user, isAuthenticated, hasRole } = useAuth();
  const [view, setView] = useState<MobileView>("home");
  const [online, setOnline] = useState(navigator.onLine);
  const [offlineCount, setOfflineCount] = useState(getQueue().length);
  // Task #542 — same role gate as the desktop admin chrome (Task #493) so
  // admins triaging from the PWA see the "did this just restart?" tell
  // too. Disabled for staff so we don't issue a guaranteed 401/403 on
  // every page load against the admin-only /public-api/system/uptime.
  const showApiReplicaUptime =
    isAuthenticated && hasRole("org_admin", "super_admin", "branch_admin");

  // Task #1243 — surface the same role-scoped in-app bell the desktop
  // header got in Task #1220 inside the mobile PWA top bar, so on-the-go
  // staff catch alerts in real time too. The role → recipient_type
  // mapping mirrors the desktop chrome exactly (Layout.tsx + the physio
  // sub-nav bell) so each role only ever sees its own bucket:
  //   - physiotherapist                                   → "physio"
  //   - receptionist/front_desk/vc_coordinator/branch_mgr → "coordinator"
  //   - org_admin/super_admin/branch_admin                → "department"
  // A user has a single role, so at most one bell renders.
  let bellRecipientType: InboxRecipientType | null = null;
  let bellSurface: "physio" | "reception" | "admin" = "physio";
  let bellEmptyMessage = "You're all caught up — no new alerts.";
  if (isAuthenticated) {
    if (hasRole("physiotherapist")) {
      bellRecipientType = "physio";
      bellSurface = "physio";
      bellEmptyMessage = "You're all caught up — no new alerts on your caseload.";
    } else if (
      hasRole("receptionist", "front_desk", "vc_coordinator", "branch_manager")
    ) {
      bellRecipientType = "coordinator";
      bellSurface = "reception";
      bellEmptyMessage = "You're all caught up — no new front-desk alerts.";
    } else if (hasRole("org_admin", "super_admin", "branch_admin")) {
      bellRecipientType = "department";
      bellSurface = "admin";
      bellEmptyMessage = "You're all caught up — no new department alerts.";
    }
  }
  const mobileBell = bellRecipientType ? (
    <InboxBellMenu
      recipientType={bellRecipientType}
      surface={bellSurface}
      heading="Notifications"
      emptyMessage={bellEmptyMessage}
      triggerClassName="text-white/90 hover:bg-white/10 hover:text-white"
    />
  ) : null;

  useEffect(() => {
    const hash = window.location.hash.replace("#", "") as MobileView;
    if (hash && hash !== "home") setView(hash);
    const onHashChange = () => {
      const h = window.location.hash.replace("#", "") as MobileView;
      if (h) setView(h);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    const onOnline = () => { setOnline(true); };
    const onOffline = () => { setOnline(false); };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
  }, []);

  useEffect(() => {
    const interval = setInterval(() => setOfflineCount(getQueue().length), 3000);
    return () => clearInterval(interval);
  }, []);

  const syncOffline = async () => {
    const token = localStorage.getItem("hims_access_token") || "";
    const result = await syncQueue(token);
    setOfflineCount(getQueue().length);
    alert(`Synced: ${result.synced}, Failed: ${result.failed}`);
  };

  if (view === "home") {
    return <HomeScreen setView={setView} online={online} offlineCount={offlineCount} syncOffline={syncOffline} user={user} showApiReplicaUptime={showApiReplicaUptime} mobileBell={mobileBell} />;
  }

  const views: Record<MobileView, React.ReactNode> = {
    home: null,
    "grn-scan": <QuickGrnScan />,
    "stock-issue": <StockIssue />,
    "stock-count": <StockCountEntry />,
    "temp-log": <TemperatureLogEntry />,
    approvals: <MyApprovals />,
    "stock-lookup": <StockLookup />,
    notifications: <NotificationCenter />,
    "rx-queue": <PrescriptionQueue />,
    "quick-dispense": <QuickDispense />,
    "pharm-stock": <PharmStockLookup />,
    "near-expiry": <NearExpiryAlerts />,
    "narcotic-log": <NarcoticLogEntry />,
    "counsel-checklist": <CounsellingChecklist />,
    "pharm-temp": <PharmTempLog />,
    "my-tasks": <MyPharmTasks />,
    "preauth-queue": <PreAuthQueue />,
    "quick-preauth": <QuickPreAuthSubmit />,
    "query-alerts": <QueryAlerts />,
    "claim-lookup": <ClaimStatusLookup />,
    "outstanding-snapshot": <OutstandingSnapshot />,
    "settlement-entry": <SettlementEntry />,
    "doc-scanner": <MobileDocScannerScreen />,
  };

  const titles: Record<MobileView, string> = {
    home: "", "grn-scan": "Quick GRN Scan", "stock-issue": "Stock Issue",
    "stock-count": "Stock Count", "temp-log": "Temperature Log",
    approvals: "My Approvals", "stock-lookup": "Stock Lookup",
    notifications: "Notifications",
    "rx-queue": "Prescription Queue", "quick-dispense": "Quick Dispense",
    "pharm-stock": "Drug Stock Lookup", "near-expiry": "Near-Expiry Alerts",
    "narcotic-log": "Narcotic Log", "counsel-checklist": "Counselling Checklist",
    "pharm-temp": "Pharmacy Temp Log", "my-tasks": "My Pharmacy Tasks",
    "preauth-queue": "Pre-Auth Queue", "quick-preauth": "Quick Pre-Auth Submit",
    "query-alerts": "Query Alerts", "claim-lookup": "Claim Status Lookup",
    "outstanding-snapshot": "Outstanding Snapshot", "settlement-entry": "Settlement Entry",
    "doc-scanner": "Document Scanner",
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-slate-900 text-white px-4 py-3 flex items-center gap-3 sticky top-0 z-50">
        <button onClick={() => setView("home")} className="p-1"><ArrowLeft className="h-5 w-5" /></button>
        <span className="font-semibold text-sm flex-1 truncate">{titles[view]}</span>
        {/*
          Task #542 — mirror the desktop admin chrome's API replica
          uptime badge in the PWA shell so on-call admins triaging
          from a phone get the same "did this just restart?" tell.
          Same role gate + hidden-on-error fallback as desktop.
        */}
        <ApiReplicaUptime enabled={showApiReplicaUptime} />
        {mobileBell}
        {!online && <WifiOff className="h-4 w-4 text-amber-400" />}
      </div>
      <div className="p-4 max-w-lg mx-auto">{views[view]}</div>
    </div>
  );
}

function HomeScreen({ setView, online, offlineCount, syncOffline, user, showApiReplicaUptime, mobileBell }: any) {
  const inventoryItems: { id: MobileView; label: string; icon: React.ReactNode; color: string; desc: string }[] = [
    { id: "grn-scan", label: "Quick GRN Scan", icon: <ScanLine className="h-6 w-6" />, color: "bg-blue-500", desc: "Scan and receive items" },
    { id: "stock-issue", label: "Stock Issue", icon: <Package className="h-6 w-6" />, color: "bg-green-500", desc: "Issue items to departments" },
    { id: "stock-count", label: "Stock Count", icon: <ClipboardCheck className="h-6 w-6" />, color: "bg-purple-500", desc: "Physical count entry" },
    { id: "temp-log", label: "Temperature Log", icon: <Thermometer className="h-6 w-6" />, color: "bg-orange-500", desc: "Record zone temperatures" },
    { id: "approvals", label: "My Approvals", icon: <CheckCircle className="h-6 w-6" />, color: "bg-indigo-500", desc: "Pending approvals" },
    { id: "stock-lookup", label: "Stock Lookup", icon: <Search className="h-6 w-6" />, color: "bg-teal-500", desc: "Check stock levels" },
  ];

  const pharmacyItems: { id: MobileView; label: string; icon: React.ReactNode; color: string; desc: string }[] = [
    { id: "rx-queue", label: "Prescription Queue", icon: <ClipboardList className="h-6 w-6" />, color: "bg-blue-600", desc: "Live prescription queue" },
    { id: "quick-dispense", label: "Quick Dispense", icon: <Pill className="h-6 w-6" />, color: "bg-green-600", desc: "Scan & dispense Rx" },
    { id: "pharm-stock", label: "Drug Lookup", icon: <Search className="h-6 w-6" />, color: "bg-teal-600", desc: "Cross-pharmacy stock" },
    { id: "near-expiry", label: "Near-Expiry Alerts", icon: <AlertTriangle className="h-6 w-6" />, color: "bg-red-600", desc: "Expiring drugs alert" },
    { id: "narcotic-log", label: "Narcotic Log", icon: <Shield className="h-6 w-6" />, color: "bg-rose-700", desc: "NDPS register entry" },
    { id: "counsel-checklist", label: "Counselling", icon: <ListChecks className="h-6 w-6" />, color: "bg-purple-600", desc: "Patient checklist" },
    { id: "pharm-temp", label: "Pharm Temp Log", icon: <Thermometer className="h-6 w-6" />, color: "bg-cyan-600", desc: "Cold chain logging" },
    { id: "my-tasks", label: "My Tasks", icon: <FileText className="h-6 w-6" />, color: "bg-slate-600", desc: "Dashboard & pending" },
  ];

  const tpaItems: { id: MobileView; label: string; icon: React.ReactNode; color: string; desc: string }[] = [
    { id: "preauth-queue", label: "Pre-Auth Queue", icon: <Stethoscope className="h-6 w-6" />, color: "bg-blue-700", desc: "Live pre-auth requests" },
    { id: "quick-preauth", label: "Quick Pre-Auth", icon: <FilePlus className="h-6 w-6" />, color: "bg-green-700", desc: "Submit new pre-auth" },
    { id: "query-alerts", label: "Query Alerts", icon: <MessageSquare className="h-6 w-6" />, color: "bg-amber-600", desc: "Open TPA queries" },
    { id: "claim-lookup", label: "Claim Lookup", icon: <Search className="h-6 w-6" />, color: "bg-indigo-600", desc: "Search claim status" },
    { id: "outstanding-snapshot", label: "Outstanding", icon: <BarChart3 className="h-6 w-6" />, color: "bg-red-700", desc: "TPA-wise outstanding" },
    { id: "settlement-entry", label: "Settlement Entry", icon: <CreditCard className="h-6 w-6" />, color: "bg-emerald-700", desc: "Record payment received" },
    { id: "doc-scanner", label: "Doc Scanner", icon: <Camera className="h-6 w-6" />, color: "bg-slate-700", desc: "Scan & attach documents" },
  ];

  const menuItems = [
    { id: "notifications" as MobileView, label: "Notifications", icon: <Bell className="h-6 w-6" />, color: "bg-red-500", desc: "Alerts and notices" },
  ];

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-slate-900 text-white px-4 py-4">
        <div className="max-w-lg mx-auto">
          <div className="flex items-center justify-between gap-2 mb-1">
            <div className="min-w-0">
              <div className="text-lg font-bold">MedCore HIMS</div>
              <div className="text-xs text-slate-300 truncate">{user?.name || "User"} -- {user?.role || ""}</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {/*
                Task #542 — mirror the desktop admin chrome's API
                replica uptime badge on the PWA home screen too so
                admins triaging from a phone get the same "did this
                just restart?" tell. Same role gate + hidden-on-error
                fallback as the desktop indicator (Task #493).
              */}
              <ApiReplicaUptime enabled={showApiReplicaUptime} />
              {mobileBell}
              {online ? <Wifi className="h-4 w-4 text-green-400" /> : <WifiOff className="h-4 w-4 text-amber-400" />}
            </div>
          </div>
        </div>
      </div>

      {offlineCount > 0 && (
        <div className="max-w-lg mx-auto px-4 mt-3">
          <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm text-amber-800">
              <WifiOff className="h-4 w-4" />
              <span>{offlineCount} item{offlineCount > 1 ? "s" : ""} queued offline</span>
            </div>
            {online && (
              <Button size="sm" variant="outline" onClick={syncOffline} className="text-xs">
                <RefreshCw className="h-3 w-3 mr-1" />Sync
              </Button>
            )}
          </div>
        </div>
      )}

      <div className="max-w-lg mx-auto px-4 py-4 space-y-4">
        <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-1">TPA / Insurance</div>
        <div className="grid grid-cols-2 gap-3">
          {tpaItems.map((item) => (
            <button key={item.id} onClick={() => setView(item.id)} className="bg-white rounded-xl border p-4 text-left hover:shadow-md transition active:scale-[0.98]">
              <div className={`${item.color} text-white rounded-lg w-10 h-10 flex items-center justify-center mb-3`}>{item.icon}</div>
              <div className="font-medium text-sm">{item.label}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{item.desc}</div>
            </button>
          ))}
        </div>

        <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-1 pt-2">Pharmacy</div>
        <div className="grid grid-cols-2 gap-3">
          {pharmacyItems.map((item) => (
            <button key={item.id} onClick={() => setView(item.id)} className="bg-white rounded-xl border p-4 text-left hover:shadow-md transition active:scale-[0.98]">
              <div className={`${item.color} text-white rounded-lg w-10 h-10 flex items-center justify-center mb-3`}>{item.icon}</div>
              <div className="font-medium text-sm">{item.label}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{item.desc}</div>
            </button>
          ))}
        </div>

        <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-1 pt-2">Inventory</div>
        <div className="grid grid-cols-2 gap-3">
          {inventoryItems.map((item) => (
            <button key={item.id} onClick={() => setView(item.id)} className="bg-white rounded-xl border p-4 text-left hover:shadow-md transition active:scale-[0.98]">
              <div className={`${item.color} text-white rounded-lg w-10 h-10 flex items-center justify-center mb-3`}>{item.icon}</div>
              <div className="font-medium text-sm">{item.label}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{item.desc}</div>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          {menuItems.map((item) => (
            <button key={item.id} onClick={() => setView(item.id)} className="bg-white rounded-xl border p-4 text-left hover:shadow-md transition active:scale-[0.98]">
              <div className={`${item.color} text-white rounded-lg w-10 h-10 flex items-center justify-center mb-3`}>{item.icon}</div>
              <div className="font-medium text-sm">{item.label}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{item.desc}</div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function QuickGrnScan() {
  const qc = useQueryClient();
  const [scannedCode, setScannedCode] = useState("");
  const [form, setForm] = useState({ itemId: "", batchNo: "", expiryDate: "", qtyReceived: "", unitCost: "" });
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState("");
  const { data: items } = useMobileFetch<any[]>(["m-items"], "/inventory/items");

  const matchedItem = items?.find((i: any) => i.item_code === scannedCode || String(i.id) === form.itemId);

  const handleScan = (code: string) => {
    setScannedCode(code);
    const found = items?.find((i: any) => i.item_code === code);
    if (found) {
      setForm((p) => ({ ...p, itemId: String(found.id) }));
    }
  };

  const submit = async () => {
    if (!form.itemId || !form.batchNo || !form.qtyReceived) return;
    setSubmitting(true);
    const payload = {
      itemId: parseInt(form.itemId),
      batchNo: form.batchNo,
      expiryDate: form.expiryDate || null,
      qtyReceived: parseFloat(form.qtyReceived),
      unitCost: form.unitCost ? parseFloat(form.unitCost) : 0,
    };
    if (!isOnline()) {
      addToQueue({ url: `${API}/inventory/grn/quick-scan`, method: "POST", body: payload, type: "grn-scan" });
      setSuccess("Saved offline -- will sync when connected");
      setForm({ itemId: "", batchNo: "", expiryDate: "", qtyReceived: "", unitCost: "" });
      setScannedCode("");
    } else {
      try {
        const res = await authFetch(`${API}/inventory/grn/quick-scan`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("hims_access_token")}` },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          setSuccess("GRN line submitted successfully");
          setForm({ itemId: "", batchNo: "", expiryDate: "", qtyReceived: "", unitCost: "" });
          setScannedCode("");
          qc.invalidateQueries({ queryKey: ["m-items"] });
        } else {
          const err = await res.json();
          setSuccess(`Error: ${err.error || "Failed"}`);
        }
      } catch {
        addToQueue({ url: `${API}/inventory/grn/quick-scan`, method: "POST", body: payload, type: "grn-scan" });
        setSuccess("Network error -- saved offline");
      }
    }
    setSubmitting(false);
    setTimeout(() => setSuccess(""), 3000);
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-center">
        <BarcodeScanner onScan={handleScan} buttonSize="default" label="Scan Item Barcode" buttonClassName="w-full" />
      </div>
      {scannedCode && (
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-sm">
          <span className="text-blue-600 font-medium">Scanned: </span>
          <span className="font-mono">{scannedCode}</span>
        </div>
      )}
      <div className="space-y-3">
        <div>
          <Label>Item</Label>
          <Select value={form.itemId} onValueChange={(v) => setForm((p) => ({ ...p, itemId: v }))}>
            <SelectTrigger><SelectValue placeholder="Select or scan item" /></SelectTrigger>
            <SelectContent>{items?.map((i: any) => <SelectItem key={i.id} value={String(i.id)}>{i.item_code} - {i.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {matchedItem && (
          <div className="bg-gray-50 rounded-lg p-3 text-sm">
            <div className="font-medium">{matchedItem.name}</div>
            <div className="text-xs text-muted-foreground">{matchedItem.item_code} | {matchedItem.unit_of_measure}</div>
          </div>
        )}
        <div>
          <Label>Batch / Lot Number</Label>
          <Input value={form.batchNo} onChange={(e) => setForm((p) => ({ ...p, batchNo: e.target.value }))} placeholder="Enter batch number" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Expiry Date</Label>
            <Input type="date" value={form.expiryDate} onChange={(e) => setForm((p) => ({ ...p, expiryDate: e.target.value }))} />
          </div>
          <div>
            <Label>Qty Received</Label>
            <Input type="number" min="0" value={form.qtyReceived} onChange={(e) => setForm((p) => ({ ...p, qtyReceived: e.target.value }))} placeholder="0" />
          </div>
        </div>
        <div>
          <Label>Unit Cost</Label>
          <Input type="number" min="0" step="0.01" value={form.unitCost} onChange={(e) => setForm((p) => ({ ...p, unitCost: e.target.value }))} placeholder="0.00" />
        </div>
      </div>
      {success && (
        <div className={`rounded-lg p-3 text-sm ${success.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700"}`}>
          {success}
        </div>
      )}
      <Button className="w-full" onClick={submit} disabled={!form.itemId || !form.batchNo || !form.qtyReceived || submitting}>
        {submitting ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />}
        Submit GRN Line
      </Button>
    </div>
  );
}

function StockIssue() {
  const qc = useQueryClient();
  const [deptId, setDeptId] = useState("");
  const [scannedCode, setScannedCode] = useState("");
  const [form, setForm] = useState({ itemId: "", qty: "" });
  const [batchInfo, setBatchInfo] = useState<any>(null);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState("");
  const { data: departments } = useMobileFetch<any[]>(["m-depts"], "/inventory/departments");
  const { data: items } = useMobileFetch<any[]>(["m-items"], "/inventory/items");

  const handleScan = (code: string) => {
    setScannedCode(code);
    const found = items?.find((i: any) => i.item_code === code);
    if (found) {
      setForm((p) => ({ ...p, itemId: String(found.id) }));
      fetchBatch(found.id);
    }
  };

  const fetchBatch = async (itemId: number) => {
    try {
      const res = await authFetch(`${API}/inventory/stock?itemId=${itemId}`, { headers: { Authorization: `Bearer ${localStorage.getItem("hims_access_token")}` } });
      if (res.ok) {
        const data = await res.json();
        const batches = Array.isArray(data) ? data : data.balances || [];
        const sorted = batches.filter((b: any) => b.current_qty > 0).sort((a: any, b: any) => {
          if (!a.expiry_date) return 1;
          if (!b.expiry_date) return -1;
          return new Date(a.expiry_date).getTime() - new Date(b.expiry_date).getTime();
        });
        setBatchInfo(sorted[0] || null);
      }
    } catch { setBatchInfo(null); }
  };

  useEffect(() => {
    if (form.itemId) fetchBatch(parseInt(form.itemId));
  }, [form.itemId]);

  const selectedItem = items?.find((i: any) => String(i.id) === form.itemId);

  const submit = async () => {
    if (!deptId || !form.itemId || !form.qty) return;
    setSubmitting(true);
    const payload = {
      departmentId: parseInt(deptId),
      issueType: "department",
      issueDate: new Date().toISOString().split("T")[0],
      issuedBy: "Mobile User",
      items: [{ itemId: parseInt(form.itemId), itemName: selectedItem?.name || "", qty: parseFloat(form.qty) }],
    };
    if (!isOnline()) {
      addToQueue({ url: `${API}/inventory/issues`, method: "POST", body: { data: payload }, type: "stock-issue" });
      setSuccess("Saved offline");
    } else {
      try {
        const res = await authFetch(`${API}/inventory/issues`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("hims_access_token")}` },
          body: JSON.stringify({ data: payload }),
        });
        if (res.ok) {
          setSuccess("Issue submitted");
          setForm({ itemId: "", qty: "" });
          setBatchInfo(null);
          setScannedCode("");
        } else {
          const err = await res.json();
          setSuccess(`Error: ${err.error || "Failed"}`);
        }
      } catch {
        addToQueue({ url: `${API}/inventory/issues`, method: "POST", body: { data: payload }, type: "stock-issue" });
        setSuccess("Network error -- saved offline");
      }
    }
    setSubmitting(false);
    setTimeout(() => setSuccess(""), 3000);
  };

  return (
    <div className="space-y-4">
      <div>
        <Label>Department</Label>
        <Select value={deptId} onValueChange={setDeptId}>
          <SelectTrigger><SelectValue placeholder="Select department" /></SelectTrigger>
          <SelectContent>{departments?.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="flex justify-center">
        <BarcodeScanner onScan={handleScan} buttonSize="default" label="Scan Item" buttonClassName="w-full" />
      </div>
      <div>
        <Label>Item</Label>
        <Select value={form.itemId} onValueChange={(v) => setForm((p) => ({ ...p, itemId: v }))}>
          <SelectTrigger><SelectValue placeholder="Select or scan item" /></SelectTrigger>
          <SelectContent>{items?.map((i: any) => <SelectItem key={i.id} value={String(i.id)}>{i.item_code} - {i.name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {batchInfo && (
        <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-sm">
          <div className="font-medium text-green-800">FEFO Auto-pick</div>
          <div className="text-xs mt-1">
            Batch: <span className="font-mono">{batchInfo.batch_no || "N/A"}</span> |
            Expiry: {batchInfo.expiry_date ? new Date(batchInfo.expiry_date).toLocaleDateString() : "N/A"} |
            Available: {batchInfo.current_qty}
          </div>
        </div>
      )}
      <div>
        <Label>Quantity</Label>
        <Input type="number" min="0" value={form.qty} onChange={(e) => setForm((p) => ({ ...p, qty: e.target.value }))} placeholder="Enter quantity" />
      </div>
      {success && <div className={`rounded-lg p-3 text-sm ${success.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700"}`}>{success}</div>}
      <Button className="w-full" onClick={submit} disabled={!deptId || !form.itemId || !form.qty || submitting}>
        {submitting ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />}
        Submit Issue
      </Button>
    </div>
  );
}

function StockCountEntry() {
  const [scheduleId, setScheduleId] = useState("");
  const [scannedCode, setScannedCode] = useState("");
  const [physicalQty, setPhysicalQty] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState("");
  const [entries, setEntries] = useState<any[]>([]);
  const { data: items } = useMobileFetch<any[]>(["m-items"], "/inventory/items");
  const { data: schedules } = useMobileFetch<any[]>(["m-count-schedules"], "/inventory/stock-counts");

  const activeSchedules = schedules?.filter((s: any) => s.status === "in_progress" || s.status === "open") || [];
  const matchedItem = items?.find((i: any) => i.item_code === scannedCode);

  const handleScan = (code: string) => {
    setScannedCode(code);
    setPhysicalQty("");
  };

  const submitEntry = () => {
    if (!matchedItem || !physicalQty) return;
    const entry = {
      itemId: matchedItem.id,
      itemCode: matchedItem.item_code,
      itemName: matchedItem.name,
      physicalQty: parseFloat(physicalQty),
      timestamp: new Date().toISOString(),
    };
    setEntries((p) => [...p, entry]);

    if (!isOnline()) {
      addToQueue({
        url: `${API}/inventory/stock-counts/entry`,
        method: "POST",
        body: { scheduleId: parseInt(scheduleId), ...entry },
        type: "stock-count",
      });
    }

    setSuccess(`Counted: ${matchedItem.name} = ${physicalQty}`);
    setScannedCode("");
    setPhysicalQty("");
    setTimeout(() => setSuccess(""), 2000);
  };

  return (
    <div className="space-y-4">
      <div>
        <Label>Count Schedule</Label>
        <Select value={scheduleId} onValueChange={setScheduleId}>
          <SelectTrigger><SelectValue placeholder="Select active count" /></SelectTrigger>
          <SelectContent>
            {activeSchedules.map((s: any) => (
              <SelectItem key={s.id} value={String(s.id)}>
                {s.count_type} -- {new Date(s.scheduled_date || s.created_at).toLocaleDateString()}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {scheduleId && (
        <>
          <div className="flex justify-center">
            <BarcodeScanner onScan={handleScan} buttonSize="default" label="Scan Next Item" buttonClassName="w-full" />
          </div>
          {matchedItem && (
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
              <div className="font-medium text-sm">{matchedItem.name}</div>
              <div className="text-xs text-muted-foreground">{matchedItem.item_code} | {matchedItem.unit_of_measure}</div>
              <div className="mt-3">
                <Label>Physical Quantity</Label>
                <div className="flex gap-2 mt-1">
                  <Input type="number" min="0" value={physicalQty} onChange={(e) => setPhysicalQty(e.target.value)} placeholder="0" className="flex-1" autoFocus />
                  <Button onClick={submitEntry} disabled={!physicalQty}>
                    <CheckCircle className="h-4 w-4 mr-1" />Next
                  </Button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
      {success && <div className="bg-green-50 text-green-700 rounded-lg p-3 text-sm">{success}</div>}
      {entries.length > 0 && (
        <div>
          <div className="text-xs font-medium text-muted-foreground mb-2">Session: {entries.length} item{entries.length > 1 ? "s" : ""} counted</div>
          <div className="space-y-1 max-h-40 overflow-y-auto">
            {entries.slice(-5).reverse().map((e, i) => (
              <div key={i} className="flex justify-between text-xs bg-white rounded border px-3 py-2">
                <span>{e.itemCode} - {e.itemName}</span>
                <span className="font-medium">{e.physicalQty}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function TemperatureLogEntry() {
  const qc = useQueryClient();
  const [zoneId, setZoneId] = useState("");
  const [form, setForm] = useState({ tempC: "", humidity: "" });
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState("");
  const { data: zones } = useMobileFetch<any[]>(["m-zones"], "/inventory/cold-chain/zones");

  const selectedZone = zones?.find((z: any) => String(z.id) === zoneId);

  const submit = async () => {
    if (!zoneId || !form.tempC) return;
    setSubmitting(true);
    const payload = {
      zoneId: parseInt(zoneId),
      temperatureCelsius: parseFloat(form.tempC),
      humidityPercent: form.humidity ? parseFloat(form.humidity) : null,
      loggedAt: new Date().toISOString(),
      source: "manual",
    };
    if (!isOnline()) {
      addToQueue({ url: `${API}/inventory/cold-chain/temperature-logs`, method: "POST", body: payload, type: "temp-log" });
      setSuccess("Saved offline");
    } else {
      try {
        const res = await authFetch(`${API}/inventory/cold-chain/temperature-logs`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("hims_access_token")}` },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.isBreach) {
            setSuccess("BREACH DETECTED -- Temperature outside acceptable range");
          } else {
            setSuccess("Temperature logged successfully");
          }
          setForm({ tempC: "", humidity: "" });
        } else {
          setSuccess("Error logging temperature");
        }
      } catch {
        addToQueue({ url: `${API}/inventory/cold-chain/temperature-logs`, method: "POST", body: payload, type: "temp-log" });
        setSuccess("Network error -- saved offline");
      }
    }
    setSubmitting(false);
    setTimeout(() => setSuccess(""), 4000);
  };

  return (
    <div className="space-y-4">
      <div>
        <Label>Storage Zone</Label>
        <Select value={zoneId} onValueChange={setZoneId}>
          <SelectTrigger><SelectValue placeholder="Select zone" /></SelectTrigger>
          <SelectContent>{zones?.map((z: any) => <SelectItem key={z.id} value={String(z.id)}>{z.zone_name} ({z.zone_type})</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {selectedZone && (
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-sm">
          <div className="font-medium">{selectedZone.zone_name}</div>
          <div className="text-xs text-muted-foreground mt-1">
            Range: {selectedZone.min_temp_celsius}C to {selectedZone.max_temp_celsius}C
            {selectedZone.min_humidity_percent && ` | Humidity: ${selectedZone.min_humidity_percent}% - ${selectedZone.max_humidity_percent}%`}
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>Temperature (C)</Label>
          <Input type="number" step="0.1" value={form.tempC} onChange={(e) => setForm((p) => ({ ...p, tempC: e.target.value }))} placeholder="0.0" />
        </div>
        <div>
          <Label>Humidity (%)</Label>
          <Input type="number" step="0.1" value={form.humidity} onChange={(e) => setForm((p) => ({ ...p, humidity: e.target.value }))} placeholder="Optional" />
        </div>
      </div>
      {success && (
        <div className={`rounded-lg p-3 text-sm ${success.includes("BREACH") ? "bg-red-50 text-red-700 border border-red-300" : success.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700"}`}>
          {success.includes("BREACH") && <AlertTriangle className="h-4 w-4 inline mr-1" />}
          {success}
        </div>
      )}
      <Button className="w-full" onClick={submit} disabled={!zoneId || !form.tempC || submitting}>
        {submitting ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Thermometer className="h-4 w-4 mr-1" />}
        Log Temperature
      </Button>
    </div>
  );
}

function MyApprovals() {
  const [tab, setTab] = useState<"indents" | "pos" | "adjustments">("indents");
  const [submitting, setSubmitting] = useState<string | null>(null);
  const qc = useQueryClient();

  const { data: indents } = useMobileFetch<any[]>(["m-pending-indents"], "/inventory/indents?status=submitted");
  const { data: pos } = useMobileFetch<any[]>(["m-pending-pos"], "/inventory/purchase-orders?status=submitted");
  const adjustments: any[] = [];

  const approveItem = async (type: string, id: number, action: "approve" | "reject") => {
    setSubmitting(`${type}-${id}`);
    const urlMap: Record<string, string> = {
      indent: `/inventory/indents/${id}`,
      po: `/inventory/purchase-orders/${id}`,
    };
    const bodyMap: Record<string, any> = {
      indent: { status: action === "approve" ? "approved" : "rejected", approvalComments: `${action === "approve" ? "Approved" : "Rejected"} via mobile`, rejectedReason: action === "reject" ? "Rejected via mobile" : undefined },
      po: { status: action === "approve" ? "approved" : "rejected", remarks: `${action === "approve" ? "Approved" : "Rejected"} via mobile` },
    };
    try {
      const res = await authFetch(`${API}${urlMap[type]}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("hims_access_token")}` },
        body: JSON.stringify(bodyMap[type]),
      });
      if (res.ok) {
        qc.invalidateQueries({ queryKey: [`m-pending-${type}s`] });
      }
    } catch {}
    setSubmitting(null);
  };

  const tabs = [
    { id: "indents" as const, label: "Indents", count: indents?.length || 0 },
    { id: "pos" as const, label: "POs", count: pos?.length || 0 },
    { id: "adjustments" as const, label: "Adjustments", count: adjustments?.length || 0 },
  ];

  const renderItem = (item: any, type: string) => (
    <div key={item.id} className="bg-white rounded-lg border p-3 space-y-2">
      <div className="flex justify-between items-start">
        <div>
          <div className="font-medium text-sm">{item.indent_number || item.po_number || item.adjustment_number || `#${item.id}`}</div>
          <div className="text-xs text-muted-foreground">{new Date(item.created_at || item.indent_date || item.po_date).toLocaleDateString()}</div>
        </div>
        <span className="text-[10px] bg-amber-100 text-amber-700 px-2 py-0.5 rounded">PENDING</span>
      </div>
      {item.total_amount && <div className="text-sm font-medium">Total: {parseFloat(item.total_amount).toLocaleString()}</div>}
      <div className="flex gap-2">
        <Button size="sm" className="flex-1 bg-green-600 hover:bg-green-700" onClick={() => approveItem(type, item.id, "approve")} disabled={submitting === `${type}-${item.id}`}>
          <CheckCircle className="h-3.5 w-3.5 mr-1" />Approve
        </Button>
        <Button size="sm" variant="outline" className="flex-1 text-red-600 border-red-300" onClick={() => approveItem(type, item.id, "reject")} disabled={submitting === `${type}-${item.id}`}>
          <XCircle className="h-3.5 w-3.5 mr-1" />Reject
        </Button>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex gap-1 bg-gray-100 rounded-lg p-1">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={`flex-1 text-xs font-medium py-2 rounded-md transition ${tab === t.id ? "bg-white shadow-sm" : "text-muted-foreground"}`}>
            {t.label} {t.count > 0 && <span className="ml-1 bg-red-500 text-white text-[10px] px-1.5 py-0.5 rounded-full">{t.count}</span>}
          </button>
        ))}
      </div>
      <div className="space-y-3">
        {tab === "indents" && (indents?.length ? indents.map((i: any) => renderItem(i, "indent")) : <EmptyState label="No pending indents" />)}
        {tab === "pos" && (pos?.length ? pos.map((i: any) => renderItem(i, "po")) : <EmptyState label="No pending POs" />)}
        {tab === "adjustments" && (adjustments?.length ? adjustments.map((i: any) => renderItem(i, "adjustment")) : <EmptyState label="No pending adjustments" />)}
      </div>
    </div>
  );
}

function StockLookup() {
  const [searchTerm, setSearchTerm] = useState("");
  const [scannedCode, setScannedCode] = useState("");
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const { data: items } = useMobileFetch<any[]>(["m-items"], "/inventory/items");
  const { data: stockData } = useQuery<any>({
    queryKey: ["m-stock-lookup", selectedItemId],
    queryFn: () => authFetch(`${API}/inventory/stock?itemId=${selectedItemId}`, { headers: { Authorization: `Bearer ${localStorage.getItem("hims_access_token")}` } }).then((r) => r.json()),
    enabled: !!selectedItemId,
  });
  const { data: recallData } = useQuery<any>({
    queryKey: ["m-recall-check", selectedItemId],
    queryFn: () => {
      const item = items?.find((i: any) => i.id === selectedItemId);
      if (!item) return { isRecalled: false, recalls: [] };
      return Promise.resolve({ isRecalled: false, recalls: [] });
    },
    enabled: !!selectedItemId,
  });

  const handleScan = (code: string) => {
    setScannedCode(code);
    const found = items?.find((i: any) => i.item_code === code);
    if (found) {
      setSelectedItemId(found.id);
      setSearchTerm(found.name);
    }
  };

  const filtered = items?.filter((i: any) =>
    searchTerm && (i.name?.toLowerCase().includes(searchTerm.toLowerCase()) || i.item_code?.toLowerCase().includes(searchTerm.toLowerCase()))
  )?.slice(0, 10);

  const selectedItem = items?.find((i: any) => i.id === selectedItemId);
  const batches = Array.isArray(stockData) ? stockData : stockData?.balances || [];

  return (
    <div className="space-y-4">
      <div className="flex justify-center">
        <BarcodeScanner onScan={handleScan} buttonSize="default" label="Scan Barcode" buttonClassName="w-full" />
      </div>
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input className="pl-9" value={searchTerm} onChange={(e) => { setSearchTerm(e.target.value); setSelectedItemId(null); }} placeholder="Search by name or code..." />
      </div>
      {!selectedItemId && filtered && filtered.length > 0 && (
        <div className="border rounded-lg overflow-hidden">
          {filtered.map((i: any) => (
            <button key={i.id} onClick={() => { setSelectedItemId(i.id); setSearchTerm(i.name); }} className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50 border-b last:border-0 flex justify-between">
              <span>{i.name}</span>
              <span className="text-xs text-muted-foreground font-mono">{i.item_code}</span>
            </button>
          ))}
        </div>
      )}
      {selectedItem && (
        <div className="space-y-3">
          <div className="bg-white rounded-lg border p-3">
            <div className="font-medium">{selectedItem.name}</div>
            <div className="text-xs text-muted-foreground mt-1">
              {selectedItem.item_code} | {selectedItem.category || "General"} | {selectedItem.unit_of_measure}
            </div>
          </div>
          <div className="text-sm font-medium">Stock by Batch</div>
          {batches.length > 0 ? (
            <div className="space-y-2">
              {batches.filter((b: any) => b.current_qty > 0).map((b: any, i: number) => (
                <div key={i} className={`bg-white rounded-lg border p-3 text-sm ${b.is_recalled ? "border-red-400 bg-red-50" : ""}`}>
                  <div className="flex justify-between">
                    <span className="font-mono text-xs">{b.batch_no || "No batch"}</span>
                    <span className="font-medium">{b.current_qty} {selectedItem.unit_of_measure}</span>
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    {b.expiry_date ? `Exp: ${new Date(b.expiry_date).toLocaleDateString()}` : "No expiry"}
                    {b.branch_name ? ` | ${b.branch_name}` : ""}
                  </div>
                  {b.is_recalled && <div className="text-xs text-red-600 font-medium mt-1">RECALLED</div>}
                </div>
              ))}
            </div>
          ) : (
            <EmptyState label="No stock found" />
          )}
        </div>
      )}
    </div>
  );
}

function NotificationCenter() {
  const { data: notifications } = useMobileFetch<any[]>(["m-notifications"], "/inventory/notifications");
  const { data: recallStats } = useMobileFetch<any>(["m-recall-stats"], "/inventory/recalls/dashboard/stats");
  const { data: expiryAlerts } = useMobileFetch<any[]>(["m-expiry"], "/inventory/reports/expiry");

  const allAlerts: { type: string; severity: string; title: string; desc: string; time: string }[] = [];

  if (recallStats?.criticalRecalls > 0) {
    allAlerts.push({ type: "recall", severity: "critical", title: "Active Product Recalls", desc: `${recallStats.criticalRecalls} critical recall${recallStats.criticalRecalls > 1 ? "s" : ""} require immediate action`, time: "Now" });
  }
  if (recallStats?.activeRecalls > 0 && recallStats?.criticalRecalls === 0) {
    allAlerts.push({ type: "recall", severity: "warning", title: "Active Recalls", desc: `${recallStats.activeRecalls} active recall${recallStats.activeRecalls > 1 ? "s" : ""}`, time: "Now" });
  }

  const expiring = expiryAlerts?.filter((e: any) => {
    if (!e.expiry_date) return false;
    const days = Math.ceil((new Date(e.expiry_date).getTime() - Date.now()) / 86400000);
    return days <= 30 && days > 0;
  }) || [];
  if (expiring.length > 0) {
    allAlerts.push({ type: "expiry", severity: "warning", title: "Expiry Alerts", desc: `${expiring.length} item${expiring.length > 1 ? "s" : ""} expiring within 30 days`, time: "Today" });
  }

  const expired = expiryAlerts?.filter((e: any) => {
    if (!e.expiry_date) return false;
    return new Date(e.expiry_date) < new Date();
  }) || [];
  if (expired.length > 0) {
    allAlerts.push({ type: "expiry", severity: "critical", title: "Expired Items", desc: `${expired.length} item${expired.length > 1 ? "s" : ""} have expired`, time: "Today" });
  }

  if (notifications && notifications.length > 0) {
    notifications.slice(0, 10).forEach((n: any) => {
      allAlerts.push({
        type: n.type || "general",
        severity: n.severity || "info",
        title: n.title || "Notification",
        desc: n.message || "",
        time: n.created_at ? new Date(n.created_at).toLocaleDateString() : "Recent",
      });
    });
  }

  const severityColor: Record<string, string> = {
    critical: "border-l-red-500 bg-red-50",
    warning: "border-l-amber-500 bg-amber-50",
    info: "border-l-blue-500 bg-blue-50",
  };
  const severityIcon: Record<string, React.ReactNode> = {
    critical: <AlertTriangle className="h-4 w-4 text-red-500" />,
    warning: <Clock className="h-4 w-4 text-amber-500" />,
    info: <Bell className="h-4 w-4 text-blue-500" />,
  };

  return (
    <div className="space-y-3">
      {allAlerts.length > 0 ? (
        allAlerts.map((a, i) => (
          <div key={i} className={`rounded-lg border-l-4 p-3 ${severityColor[a.severity] || severityColor.info}`}>
            <div className="flex items-start gap-2">
              {severityIcon[a.severity] || severityIcon.info}
              <div className="flex-1">
                <div className="font-medium text-sm">{a.title}</div>
                <div className="text-xs text-muted-foreground mt-0.5">{a.desc}</div>
              </div>
              <span className="text-[10px] text-muted-foreground">{a.time}</span>
            </div>
          </div>
        ))
      ) : (
        <EmptyState label="No notifications" />
      )}
    </div>
  );
}

function EmptyState({ label }: { label: string }) {
  return (
    <div className="text-center py-8 text-muted-foreground">
      <Box className="h-8 w-8 mx-auto mb-2 opacity-30" />
      <div className="text-sm">{label}</div>
    </div>
  );
}
