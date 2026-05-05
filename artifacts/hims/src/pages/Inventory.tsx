import { authFetch } from "@/lib/authFetch";
import { lazy, Suspense, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Package, LayoutDashboard, Box, Truck, FileText, ClipboardList,
  ReceiptText, BookOpen, ArrowLeftRight, Trash2, BarChart3,
  TrendingUp, Bell, ShieldAlert, Handshake, ClipboardCheck,
  QrCode, Monitor, Thermometer, RotateCcw, Brain, Sparkles, X,
} from "lucide-react";
import { API, useFetch } from "./inventory/_shared";

const DashboardTab = lazy(() => import("./inventory/tabs/DashboardTab"));
const ItemsTab = lazy(() => import("./inventory/tabs/ItemsTab"));
const VendorsTab = lazy(() => import("./inventory/tabs/VendorsTab"));
const IndentsTab = lazy(() => import("./inventory/tabs/IndentsTab"));
const PurchaseOrdersTab = lazy(() => import("./inventory/tabs/PurchaseOrdersTab"));
const GrnTab = lazy(() => import("./inventory/tabs/GrnTab"));
const StockLedgerTab = lazy(() => import("./inventory/tabs/StockLedgerTab"));
const TransfersTab = lazy(() => import("./inventory/tabs/TransfersTab"));
const DisposalTab = lazy(() => import("./inventory/tabs/DisposalTab"));
const AssetsTab = lazy(() => import("./inventory/tabs/AssetsTab"));
const ForecastingTab = lazy(() => import("./inventory/tabs/ForecastingTab"));
const StockCountTab = lazy(() => import("./inventory/tabs/StockCountTab"));
const ProcurementTab = lazy(() => import("./inventory/tabs/ProcurementTab"));
const ConsignmentTab = lazy(() => import("./inventory/tabs/ConsignmentTab"));
const DrugRegisterTab = lazy(() => import("./inventory/tabs/DrugRegisterTab"));
const RecallTab = lazy(() => import("./inventory/tabs/RecallTab"));
const ColdChainTab = lazy(() => import("./inventory/tabs/ColdChainTab"));
const ReportsTab = lazy(() => import("./inventory/tabs/ReportsTab"));

const QrTemplatesTab = lazy(() => import("@/components/inventory/QrTemplateDesigner"));
const AiSettingsPanel = lazy(() => import("@/components/inventory/AiSettingsPanel"));
const AiInsightsPanel = lazy(() => import("@/components/inventory/AiInsightsPanel"));

const tabs = [
  { value: "dashboard", label: "Dashboard", icon: <LayoutDashboard className="h-3.5 w-3.5 mr-1" /> },
  { value: "items", label: "Item Master", icon: <Box className="h-3.5 w-3.5 mr-1" /> },
  { value: "vendors", label: "Vendors", icon: <Truck className="h-3.5 w-3.5 mr-1" /> },
  { value: "indents", label: "Indents", icon: <FileText className="h-3.5 w-3.5 mr-1" /> },
  { value: "po", label: "Purchase Orders", icon: <ClipboardList className="h-3.5 w-3.5 mr-1" /> },
  { value: "grn", label: "GRN", icon: <ReceiptText className="h-3.5 w-3.5 mr-1" /> },
  { value: "stock", label: "Stock Ledger", icon: <BookOpen className="h-3.5 w-3.5 mr-1" /> },
  { value: "transfers", label: "Transfers", icon: <ArrowLeftRight className="h-3.5 w-3.5 mr-1" /> },
  { value: "disposal", label: "Disposal", icon: <Trash2 className="h-3.5 w-3.5 mr-1" /> },
  { value: "procurement", label: "Procurement", icon: <Handshake className="h-3.5 w-3.5 mr-1" /> },
  { value: "stockcount", label: "Stock Count", icon: <ClipboardCheck className="h-3.5 w-3.5 mr-1" /> },
  { value: "forecasting", label: "Forecasting", icon: <TrendingUp className="h-3.5 w-3.5 mr-1" /> },
  { value: "assets", label: "Assets", icon: <Monitor className="h-3.5 w-3.5 mr-1" /> },
  { value: "consignment", label: "Consignment", icon: <Package className="h-3.5 w-3.5 mr-1" /> },
  { value: "drugregister", label: "Drug Register", icon: <ShieldAlert className="h-3.5 w-3.5 mr-1" /> },
  { value: "coldchain", label: "Cold Chain", icon: <Thermometer className="h-3.5 w-3.5 mr-1" /> },
  { value: "recalls", label: "Recalls", icon: <RotateCcw className="h-3.5 w-3.5 mr-1" /> },
  { value: "qrtemplates", label: "QR Templates", icon: <QrCode className="h-3.5 w-3.5 mr-1" /> },
  { value: "reports", label: "Reports", icon: <BarChart3 className="h-3.5 w-3.5 mr-1" /> },
  { value: "ai-insights", label: "AI Insights", icon: <Sparkles className="h-3.5 w-3.5 mr-1" /> },
  { value: "ai-settings", label: "AI Settings", icon: <Brain className="h-3.5 w-3.5 mr-1" /> },
];

function NotificationPanel() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const { data: countData } = useFetch<{ unread: number }>(["inv-notif-count"], "/inventory/notifications/count");
  const { data: notifications = [] } = useFetch<any[]>(["inv-notifications"], "/inventory/notifications?limit=30");

  const markRead = async (id: number) => {
    await authFetch(`${API}/inventory/notifications/${id}/read`, { method: "PATCH" });
    qc.invalidateQueries({ queryKey: ["inv-notifications"] });
    qc.invalidateQueries({ queryKey: ["inv-notif-count"] });
  };

  const markAllRead = async () => {
    await authFetch(`${API}/inventory/notifications/mark-all-read`, { method: "PATCH" });
    qc.invalidateQueries({ queryKey: ["inv-notifications"] });
    qc.invalidateQueries({ queryKey: ["inv-notif-count"] });
  };

  const generateAlerts = async () => {
    await authFetch(`${API}/inventory/expiry-tracking/generate-alerts`, { method: "POST" });
    qc.invalidateQueries({ queryKey: ["inv-notifications"] });
    qc.invalidateQueries({ queryKey: ["inv-notif-count"] });
  };

  const unread = countData?.unread ?? 0;

  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="relative p-2 rounded-md hover:bg-muted transition-colors">
        <Bell className="h-4 w-4 text-muted-foreground" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 flex items-center justify-center bg-red-600 text-white text-[10px] font-bold rounded-full px-1">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 w-96 bg-white border rounded-lg shadow-xl z-50 max-h-[500px] flex flex-col">
          <div className="flex items-center justify-between p-3 border-b">
            <h4 className="text-sm font-semibold">Notifications</h4>
            <div className="flex items-center gap-2">
              <button onClick={generateAlerts} className="text-[10px] text-blue-600 hover:underline">Check Expiries</button>
              {unread > 0 && <button onClick={markAllRead} className="text-[10px] text-muted-foreground hover:underline">Mark all read</button>}
              <button onClick={() => setOpen(false)}><X className="h-3.5 w-3.5 text-muted-foreground" /></button>
            </div>
          </div>
          <div className="overflow-y-auto flex-1">
            {notifications.length === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground">No notifications yet. Click "Check Expiries" to scan for expiring items.</div>
            ) : (
              notifications.map((n: any) => (
                <div key={n.id} className={`p-3 border-b last:border-0 text-xs cursor-pointer hover:bg-muted/20 ${n.isRead ? "opacity-60" : ""}`} onClick={() => !n.isRead && markRead(n.id)}>
                  <div className="flex items-start gap-2">
                    <div className={`mt-0.5 h-2 w-2 rounded-full flex-shrink-0 ${n.severity === "critical" ? "bg-red-500" : n.severity === "warning" ? "bg-orange-500" : "bg-blue-500"}`} />
                    <div className="flex-1 min-w-0">
                      <p className={`font-medium ${n.severity === "critical" ? "text-red-800" : ""}`}>{n.title}</p>
                      <p className="text-muted-foreground mt-0.5 leading-relaxed">{n.message}</p>
                      <p className="text-muted-foreground/60 mt-1">{new Date(n.createdAt).toLocaleString()}</p>
                    </div>
                    {!n.isRead && <span className="h-1.5 w-1.5 rounded-full bg-blue-500 flex-shrink-0 mt-1" />}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function TabFallback() {
  return <div className="text-center py-12 text-sm text-muted-foreground">Loading…</div>;
}

export default function Inventory() {
  const [activeTab, setActiveTab] = useState("dashboard");

  return (
    <div className="flex-1 space-y-4 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Inventory Management</h2>
          <p className="text-sm text-muted-foreground">Stock, Procurement & Supply Chain</p>
        </div>
        <NotificationPanel />
      </div>

      <div className="flex gap-1 overflow-x-auto border-b pb-px">
        {tabs.map(tab => (
          <button
            key={tab.value}
            onClick={() => setActiveTab(tab.value)}
            className={`flex items-center px-3 py-2 text-xs font-medium rounded-t-md whitespace-nowrap transition-colors ${
              activeTab === tab.value
                ? "bg-background border border-b-background -mb-px text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
            }`}
          >
            {tab.icon}{tab.label}
          </button>
        ))}
      </div>

      <div className="pt-2">
        <Suspense fallback={<TabFallback />}>
          {activeTab === "dashboard" && <DashboardTab />}
          {activeTab === "items" && <ItemsTab />}
          {activeTab === "vendors" && <VendorsTab />}
          {activeTab === "indents" && <IndentsTab />}
          {activeTab === "po" && <PurchaseOrdersTab />}
          {activeTab === "grn" && <GrnTab />}
          {activeTab === "stock" && <StockLedgerTab />}
          {activeTab === "transfers" && <TransfersTab />}
          {activeTab === "disposal" && <DisposalTab />}
          {activeTab === "procurement" && <ProcurementTab />}
          {activeTab === "stockcount" && <StockCountTab />}
          {activeTab === "forecasting" && <ForecastingTab />}
          {activeTab === "assets" && <AssetsTab />}
          {activeTab === "consignment" && <ConsignmentTab />}
          {activeTab === "drugregister" && <DrugRegisterTab />}
          {activeTab === "coldchain" && <ColdChainTab />}
          {activeTab === "recalls" && <RecallTab />}
          {activeTab === "qrtemplates" && <QrTemplatesTab />}
          {activeTab === "reports" && <ReportsTab />}
          {activeTab === "ai-insights" && <AiInsightsPanel onOpenSettings={() => setActiveTab("ai-settings")} />}
          {activeTab === "ai-settings" && <AiSettingsPanel />}
        </Suspense>
      </div>
    </div>
  );
}
