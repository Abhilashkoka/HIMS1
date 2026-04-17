import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { TallManText } from "@/components/TallManText";
import {
  Package, Search, ChevronLeft, AlertTriangle, CheckCircle,
  Clock, Printer, ScanBarcode, ClipboardCheck, Pill,
  Users, ArrowRight, Phone, ShieldAlert, XCircle, Eye, Shield
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error(await r.text()); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };

const STATUS_COLORS: Record<string, string> = {
  queued: "bg-blue-100 text-blue-700",
  in_progress: "bg-amber-100 text-amber-700",
  ready_for_pickup: "bg-green-100 text-green-700",
  dispensed: "bg-emerald-100 text-emerald-800",
  partially_dispensed: "bg-orange-100 text-orange-700",
  cancelled: "bg-gray-100 text-gray-500",
};

const PRIORITY_COLORS: Record<string, string> = {
  stat: "bg-red-600 text-white",
  urgent: "bg-amber-500 text-white",
  normal: "bg-gray-100 text-gray-600",
};

const COUNTER_TYPE_COLORS: Record<string, string> = {
  OPD: "bg-blue-100 text-blue-700",
  IPD: "bg-purple-100 text-purple-700",
  emergency: "bg-red-100 text-red-700",
  OTC: "bg-green-100 text-green-700",
};

export default function DispensingCounter() {
  const [selectedOrder, setSelectedOrder] = useState<any>(null);
  const [statusFilter, setStatusFilter] = useState("queued");
  const [counterFilter, setCounterFilter] = useState("all");
  const [showCounselling, setShowCounselling] = useState(false);
  const [showLabel, setShowLabel] = useState<any>(null);
  const [barcodeInput, setBarcodeInput] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: stats } = useQuery({ queryKey: ["disp-stats"], queryFn: () => apiFetch("/pharmacy/dispensing/stats"), refetchInterval: 10000 });
  const { data: orders } = useQuery({
    queryKey: ["disp-orders", statusFilter, counterFilter],
    queryFn: () => apiFetch(`/pharmacy/dispensing/orders?${statusFilter !== 'all' ? `status=${statusFilter}` : ''}${counterFilter !== 'all' ? `&counter_id=${counterFilter}` : ''}`),
    refetchInterval: 10000,
  });
  const { data: counters } = useQuery({ queryKey: ["disp-counters"], queryFn: () => apiFetch("/pharmacy/counters") });
  const { data: orderDetail } = useQuery({
    queryKey: ["disp-order-detail", selectedOrder?.id],
    queryFn: () => apiFetch(`/pharmacy/dispensing/orders/${selectedOrder.id}`),
    enabled: !!selectedOrder,
  });

  const updateOrder = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/dispensing/orders/${id}`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["disp-orders"] }); qc.invalidateQueries({ queryKey: ["disp-order-detail"] }); qc.invalidateQueries({ queryKey: ["disp-stats"] }); },
  });

  const updateItem = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/dispensing/items/${id}`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["disp-order-detail"] }); },
  });

  const printLabel = useMutation({
    mutationFn: (itemId: number) => apiPost(`/pharmacy/dispensing/items/${itemId}/label`, {}),
    onSuccess: (data) => { setShowLabel(data.label_data || data); qc.invalidateQueries({ queryKey: ["disp-order-detail"] }); toast({ title: "Label generated" }); },
  });

  if (selectedOrder && orderDetail) {
    return (
      <DispenseWorkstation
        order={orderDetail}
        onBack={() => setSelectedOrder(null)}
        updateOrder={updateOrder}
        updateItem={updateItem}
        printLabel={printLabel}
        showCounselling={showCounselling}
        setShowCounselling={setShowCounselling}
        showLabel={showLabel}
        setShowLabel={setShowLabel}
        barcodeInput={barcodeInput}
        setBarcodeInput={setBarcodeInput}
        toast={toast}
      />
    );
  }

  return (
    <div className="space-y-4">
      {stats && (
        <div className="grid grid-cols-5 gap-3">
          <StatBox label="Queued" value={stats.queued} color="text-blue-600" onClick={() => setStatusFilter("queued")} active={statusFilter === "queued"} />
          <StatBox label="In Progress" value={stats.in_progress} color="text-amber-600" onClick={() => setStatusFilter("in_progress")} active={statusFilter === "in_progress"} />
          <StatBox label="Ready for Pickup" value={stats.ready_for_pickup} color="text-green-600" onClick={() => setStatusFilter("ready_for_pickup")} active={statusFilter === "ready_for_pickup"} />
          <StatBox label="Partially Dispensed" value={stats.partially_dispensed} color="text-orange-600" onClick={() => setStatusFilter("partially_dispensed")} active={statusFilter === "partially_dispensed"} />
          <StatBox label="Dispensed Today" value={stats.dispensed_today} color="text-emerald-600" onClick={() => setStatusFilter("dispensed")} active={statusFilter === "dispensed"} />
        </div>
      )}

      <div className="flex items-center gap-3">
        <div className="flex gap-1 bg-muted/50 rounded-lg p-1">
          <FilterBtn label="All" active={statusFilter === "all"} onClick={() => setStatusFilter("all")} />
          <FilterBtn label="Queued" active={statusFilter === "queued"} onClick={() => setStatusFilter("queued")} />
          <FilterBtn label="In Progress" active={statusFilter === "in_progress"} onClick={() => setStatusFilter("in_progress")} />
          <FilterBtn label="Ready" active={statusFilter === "ready_for_pickup"} onClick={() => setStatusFilter("ready_for_pickup")} />
          <FilterBtn label="Dispensed" active={statusFilter === "dispensed"} onClick={() => setStatusFilter("dispensed")} />
        </div>
        <select
          data-testid="select-counter-filter"
          className="border rounded-md px-3 py-1.5 text-sm bg-background"
          value={counterFilter}
          onChange={(e) => setCounterFilter(e.target.value)}
        >
          <option value="all">All Counters</option>
          {counters?.map((c: any) => (
            <option key={c.id} value={c.id}>{c.counter_name} ({c.counter_type})</option>
          ))}
        </select>
      </div>

      <div className="space-y-2">
        {!orders || orders.length === 0 ? (
          <div className="text-center py-16 text-muted-foreground border rounded-lg bg-muted/20">
            <Package className="h-10 w-10 mx-auto mb-3 opacity-40" />
            <p className="font-medium">No dispense orders</p>
            <p className="text-sm">Orders will appear here when prescriptions are sent to dispensing.</p>
          </div>
        ) : (
          orders.map((order: any) => (
            <div
              key={order.id}
              data-testid={`dispense-order-${order.id}`}
              className="border rounded-lg p-4 hover:shadow-md transition-shadow cursor-pointer bg-background"
              onClick={() => setSelectedOrder(order)}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className={`px-2 py-0.5 rounded text-xs font-semibold ${PRIORITY_COLORS[order.priority] || PRIORITY_COLORS.normal}`}>
                    {order.priority === 'stat' ? 'STAT' : order.priority === 'urgent' ? 'URGENT' : ''}
                  </div>
                  <div>
                    <p className="font-semibold text-sm">{order.dispense_number}</p>
                    <p className="text-xs text-muted-foreground">{order.prescription_number || 'No Rx'}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {order.counselling_required && !order.counselling_done && (
                    <span className="text-xs bg-amber-100 text-amber-700 px-2 py-0.5 rounded font-medium">Counselling Required</span>
                  )}
                  <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${STATUS_COLORS[order.status] || ""}`}>
                    {order.status?.replace(/_/g, " ")}
                  </span>
                </div>
              </div>
              <div className="mt-2 flex items-center justify-between">
                <div className="flex items-center gap-4 text-sm">
                  <span className="font-medium">{order.patient_name}</span>
                  {order.patient_phone && <span className="text-muted-foreground flex items-center gap-1"><Phone className="h-3 w-3" />{order.patient_phone}</span>}
                  <span className="text-muted-foreground">{order.doctor_name}</span>
                </div>
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  {order.counter_name && (
                    <span className={`px-2 py-0.5 rounded ${COUNTER_TYPE_COLORS[order.counter_type] || ''}`}>
                      {order.counter_name}
                    </span>
                  )}
                  <span>{order.item_count} items</span>
                  <span>{new Date(order.created_at).toLocaleTimeString()}</span>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function StatBox({ label, value, color, onClick, active }: { label: string; value: number | string; color: string; onClick: () => void; active: boolean }) {
  return (
    <button onClick={onClick} className={`bg-background border rounded-lg px-4 py-3 text-center transition-all ${active ? "ring-2 ring-primary shadow-sm" : "hover:shadow-sm"}`}>
      <div className={`text-xl font-bold ${color}`}>{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </button>
  );
}

function FilterBtn({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${active ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
      {label}
    </button>
  );
}

function DispenseWorkstation({
  order, onBack, updateOrder, updateItem, printLabel,
  showCounselling, setShowCounselling, showLabel, setShowLabel,
  barcodeInput, setBarcodeInput, toast,
}: any) {
  const [counsellingChecks, setCounsellingChecks] = useState<Record<string, boolean>>({});
  const [lasaAlerts, setLasaAlerts] = useState<any[]>([]);
  const [lasaVerified, setLasaVerified] = useState<Record<number, boolean>>({});
  const [lasaSecondVerify, setLasaSecondVerify] = useState("");

  const items = order.items || [];
  const allItemsFilled = items.every((it: any) => it.qty_dispensed > 0);
  const someItemsFilled = items.some((it: any) => it.qty_dispensed > 0);
  const allVerified = items.every((it: any) => it.barcode_verified);

  const itemIds = items.map((it: any) => `${it.id}-${it.drug_master_id}-${it.brand_name}`).join(",");

  useEffect(() => {
    const checkLasa = async () => {
      const alerts: any[] = [];
      for (const item of items) {
        if (!item.drug_master_id && !item.brand_name) continue;
        try {
          const params = item.drug_master_id
            ? `drugId=${item.drug_master_id}`
            : `drugName=${encodeURIComponent(item.brand_name || item.generic_name)}`;
          const branchParam = order.branch_id ? `&branchId=${order.branch_id}` : '';
          const res = await apiFetch(`/pharmacy/lasa/check-alert?${params}${branchParam}`);
          if (res.hasAlerts) {
            for (const alert of res.alerts) {
              alerts.push({ ...alert, itemId: item.id, itemName: item.brand_name || item.generic_name });
            }
          }
        } catch (err) {
          console.error("LASA alert check failed for item:", item.brand_name, err);
        }
      }
      setLasaAlerts(alerts);

      if (order.id) {
        try {
          const verStatus = await apiFetch(`/pharmacy/lasa/verification-status?orderId=${order.id}`);
          const verified: Record<number, boolean> = {};
          for (const pid of verStatus.verifiedPairIds || []) {
            verified[pid] = true;
          }
          setLasaVerified(verified);
        } catch (err) {
          console.error("LASA verification status check failed:", err);
        }
      }
    };
    if (items.length > 0) checkLasa();
  }, [itemIds, order.id]);

  const highRiskAlerts = lasaAlerts.filter(a => a.requiresSecondVerification);
  const highRiskUnverified = highRiskAlerts.filter(a => !lasaVerified[a.pairId]);
  const lasaBlocksDispensing = highRiskUnverified.length > 0;

  const handleLasaVerify = async (pairId: number) => {
    if (!lasaSecondVerify.trim()) {
      toast({ title: "Verifier barcode/employee code is required", variant: "destructive" });
      return;
    }
    try {
      await apiPost("/pharmacy/lasa/verify-high-risk", {
        orderId: order.id,
        pairId,
        verifierBarcode: lasaSecondVerify.trim(),
        firstPharmacistId: order.prepared_by_id || undefined,
      });
      setLasaVerified(prev => ({ ...prev, [pairId]: true }));
      setLasaSecondVerify("");
      toast({ title: "LASA high-risk verification confirmed (server recorded)" });
    } catch (e: any) {
      toast({ title: e.message || "Verification failed", variant: "destructive" });
    }
  };

  const handleBarcodeScan = () => {
    if (!barcodeInput.trim()) return;
    const scanned = barcodeInput.trim().toLowerCase();
    const matchItem = items.find((it: any) =>
      (it.brand_name || '').toLowerCase().includes(scanned) ||
      (it.generic_name || '').toLowerCase().includes(scanned) ||
      (it.batch_no || '').toLowerCase() === scanned ||
      String(it.drug_master_id) === scanned
    );
    if (matchItem) {
      updateItem.mutate({ id: matchItem.id, data: { barcode_verified: true } });
      toast({ title: `Verified: ${matchItem.brand_name || matchItem.generic_name}` });
    } else {
      toast({ title: "No match found", description: `Scanned: ${barcodeInput}`, variant: "destructive" });
    }
    setBarcodeInput("");
  };

  const { user: authUser } = useAuth();
  const pharmacistName = authUser?.fullName || 'Pharmacist';

  const handleStatusChange = (newStatus: string) => {
    const data: any = { status: newStatus };
    if (newStatus === 'in_progress') data.prepared_by = pharmacistName;
    if (newStatus === 'ready_for_pickup') data.verified_by = pharmacistName;
    if (newStatus === 'dispensed' || newStatus === 'partially_dispensed') data.dispensed_by = pharmacistName;
    updateOrder.mutate({ id: order.id, data }, {
      onSuccess: () => toast({ title: `Status updated to ${newStatus.replace(/_/g, ' ')}` }),
    });
  };

  const counsellingItems = [
    "Explained dosage and timing",
    "Discussed potential side effects",
    "Reviewed drug interactions",
    "Explained storage requirements",
    "Addressed patient questions",
    "Demonstrated device usage (if applicable)",
  ];

  const handleCounsellingComplete = () => {
    updateOrder.mutate({ id: order.id, data: { counselling_done: true, counselling_notes: Object.entries(counsellingChecks).filter(([,v]) => v).map(([k]) => k).join("; ") } }, {
      onSuccess: () => { setShowCounselling(false); toast({ title: "Counselling recorded" }); },
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}><ChevronLeft className="h-4 w-4 mr-1" />Back to Queue</Button>
        <h2 className="text-lg font-bold">{order.dispense_number}</h2>
        <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${STATUS_COLORS[order.status] || ""}`}>
          {order.status?.replace(/_/g, " ")}
        </span>
        {order.priority !== 'normal' && (
          <span className={`px-2 py-0.5 rounded text-xs font-semibold ${PRIORITY_COLORS[order.priority]}`}>
            {order.priority.toUpperCase()}
          </span>
        )}
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div className="col-span-2 space-y-4">
          <div className="border rounded-lg p-4 bg-background">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-sm flex items-center gap-2"><ClipboardCheck className="h-4 w-4" />Prescription Items</h3>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <ScanBarcode className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
                  <Input
                    data-testid="barcode-scan-input"
                    placeholder="Scan barcode..."
                    className="pl-9 w-64 h-8 text-sm"
                    value={barcodeInput}
                    onChange={(e) => setBarcodeInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleBarcodeScan(); }}
                  />
                </div>
              </div>
            </div>

            <div className="border rounded-md overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="text-left p-2 font-medium">Drug</th>
                    <th className="text-left p-2 font-medium">Strength</th>
                    <th className="text-left p-2 font-medium">Rack</th>
                    <th className="text-center p-2 font-medium">Requested</th>
                    <th className="text-center p-2 font-medium">Dispensed</th>
                    <th className="text-center p-2 font-medium">Batch</th>
                    <th className="text-center p-2 font-medium">Verified</th>
                    <th className="text-center p-2 font-medium">Label</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item: any) => (
                    <tr key={item.id} className="border-t hover:bg-muted/20" data-testid={`dispense-item-${item.id}`}>
                      <td className="p-2">
                        {(() => {
                          const itemAlert = lasaAlerts.find(a => a.itemId === item.id);
                          if (itemAlert) {
                            return <TallManText text={itemAlert.currentDrugTallman} className="font-medium text-xs" />;
                          }
                          return <p className="font-medium text-xs">{item.brand_name}</p>;
                        })()}
                        <p className="text-[11px] text-muted-foreground">{item.generic_name}</p>
                        {item.schedule_type && ['narcotic','psychotropic','X'].includes(item.schedule_type) && (
                          <span className="text-[10px] bg-red-100 text-red-700 px-1.5 rounded mt-0.5 inline-block">
                            Sch. {item.schedule_type}
                          </span>
                        )}
                        {lasaAlerts.some(a => a.itemId === item.id) && (
                          <span className="text-[10px] bg-amber-100 text-amber-800 px-1 rounded mt-0.5 inline-block ml-1">LASA</span>
                        )}
                      </td>
                      <td className="p-2 text-xs">{item.strength || '-'}</td>
                      <td className="p-2">
                        {item.rack_code ? (
                          <span className="text-xs bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded font-mono">{item.rack_code}</span>
                        ) : <span className="text-xs text-muted-foreground">-</span>}
                      </td>
                      <td className="p-2 text-center text-xs font-medium">{item.qty_requested}</td>
                      <td className="p-2 text-center">
                        <Input
                          type="number"
                          min={0}
                          max={item.qty_requested}
                          value={item.qty_dispensed}
                          className="w-16 h-7 text-xs text-center mx-auto"
                          data-testid={`qty-dispensed-${item.id}`}
                          onChange={(e) => {
                            const val = Math.min(parseInt(e.target.value) || 0, item.qty_requested);
                            updateItem.mutate({ id: item.id, data: { qty_dispensed: val } });
                          }}
                        />
                      </td>
                      <td className="p-2 text-center">
                        <Input
                          placeholder="Batch"
                          value={item.batch_no || ''}
                          className="w-24 h-7 text-xs text-center mx-auto"
                          onChange={(e) => updateItem.mutate({ id: item.id, data: { batch_no: e.target.value } })}
                        />
                      </td>
                      <td className="p-2 text-center">
                        {item.barcode_verified ? (
                          <CheckCircle className="h-4 w-4 text-green-600 mx-auto" />
                        ) : (
                          <button
                            className="text-muted-foreground hover:text-green-600"
                            onClick={() => updateItem.mutate({ id: item.id, data: { barcode_verified: true } })}
                            title="Mark as verified"
                          >
                            <XCircle className="h-4 w-4 mx-auto" />
                          </button>
                        )}
                      </td>
                      <td className="p-2 text-center">
                        {item.label_printed ? (
                          <span className="text-xs text-green-600 font-medium flex items-center justify-center gap-0.5">
                            <Printer className="h-3 w-3" />Done
                          </span>
                        ) : (
                          <Button
                            variant="ghost" size="sm" className="h-6 px-2 text-xs"
                            onClick={() => printLabel.mutate(item.id)}
                            disabled={item.qty_dispensed === 0}
                          >
                            <Printer className="h-3 w-3 mr-1" />Print
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {order.notes && (
              <div className="mt-3 p-2 bg-amber-50 border border-amber-200 rounded text-xs text-amber-800">
                <AlertTriangle className="h-3 w-3 inline mr-1" />{order.notes}
              </div>
            )}
          </div>

          {lasaAlerts.length > 0 && (
            <div className="space-y-2">
              {lasaAlerts.map((alert, idx) => (
                <div key={idx} className={`p-3 rounded-lg border-2 ${alert.requiresSecondVerification ? 'bg-red-50 border-red-300' : 'bg-amber-50 border-amber-300'}`}>
                  <div className="flex items-start gap-2">
                    <Shield className={`h-5 w-5 mt-0.5 flex-shrink-0 ${alert.requiresSecondVerification ? 'text-red-600' : 'text-amber-600'}`} />
                    <div className="flex-1">
                      <p className={`text-sm font-semibold ${alert.requiresSecondVerification ? 'text-red-800' : 'text-amber-800'}`}>
                        LASA Alert: <TallManText text={alert.currentDrugTallman} /> looks/sounds like <TallManText text={alert.confusableDrugTallman} />. Verify carefully.
                      </p>
                      <div className="flex items-center gap-2 mt-1">
                        <span className={`text-xs px-1.5 py-0.5 rounded font-semibold ${alert.riskLevel === 'high' ? 'bg-red-200 text-red-800' : 'bg-amber-200 text-amber-800'}`}>
                          {alert.riskLevel.toUpperCase()} RISK
                        </span>
                        <span className="text-xs text-muted-foreground">{alert.similarityType}</span>
                      </div>
                      {alert.requiresSecondVerification && !lasaVerified[alert.pairId] && (
                        <div className="mt-2 space-y-1">
                          <p className="text-xs text-red-700 font-medium">Second pharmacist verification required (scan employee barcode):</p>
                          <div className="flex items-center gap-2">
                            <Input
                              placeholder="Scan verifier employee barcode..."
                              className="h-7 text-xs w-56"
                              value={lasaSecondVerify}
                              onChange={(e) => setLasaSecondVerify(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleLasaVerify(alert.pairId);
                              }}
                            />
                            <Button size="sm" variant="outline" className="h-7 text-xs"
                              onClick={() => handleLasaVerify(alert.pairId)}>
                              Verify
                            </Button>
                          </div>
                        </div>
                      )}
                      {alert.requiresSecondVerification && lasaVerified[alert.pairId] && (
                        <div className="mt-1 flex items-center gap-1 text-xs text-green-700">
                          <CheckCircle className="h-3.5 w-3.5" /> Second pharmacist verification complete
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2 flex-wrap">
            {order.status === 'queued' && (
              <Button size="sm" onClick={() => handleStatusChange('in_progress')} data-testid="btn-start-dispensing">
                <ArrowRight className="h-4 w-4 mr-1" />Start Dispensing
              </Button>
            )}
            {order.status === 'in_progress' && (
              <>
                <Button size="sm" onClick={() => handleStatusChange('ready_for_pickup')} disabled={!someItemsFilled} data-testid="btn-mark-ready">
                  <CheckCircle className="h-4 w-4 mr-1" />Mark Ready for Pickup
                </Button>
              </>
            )}
            {(order.status === 'in_progress' || order.status === 'ready_for_pickup') && (
              <>
                <Button size="sm" variant="default" onClick={() => handleStatusChange(allItemsFilled ? 'dispensed' : 'partially_dispensed')} disabled={!someItemsFilled || lasaBlocksDispensing} data-testid="btn-complete-dispensing">
                  <Package className="h-4 w-4 mr-1" />{lasaBlocksDispensing ? 'LASA Verification Required' : allItemsFilled ? 'Complete Dispensing' : 'Partial Dispense'}
                </Button>
                {order.counselling_required && !order.counselling_done && (
                  <Button size="sm" variant="outline" onClick={() => setShowCounselling(true)} data-testid="btn-counselling">
                    <ShieldAlert className="h-4 w-4 mr-1" />Patient Counselling
                  </Button>
                )}
              </>
            )}
            {order.status !== 'dispensed' && order.status !== 'cancelled' && (
              <Button size="sm" variant="outline" className="text-red-600" onClick={() => handleStatusChange('cancelled')}>
                <XCircle className="h-4 w-4 mr-1" />Cancel
              </Button>
            )}
            {(order.status === 'ready_for_pickup' || order.status === 'in_progress') && (
              <Button size="sm" variant="outline" onClick={() => updateOrder.mutate({ id: order.id, data: { otp_verified: true } }, { onSuccess: () => toast({ title: "Patient handover confirmed" }) })} data-testid="btn-otp-verify">
                <Phone className="h-4 w-4 mr-1" />{order.otp_verified ? 'OTP Verified' : 'Verify Handover (OTP)'}
              </Button>
            )}
          </div>
        </div>

        <div className="space-y-4">
          <div className="border rounded-lg p-4 bg-background">
            <h3 className="font-semibold text-sm mb-3 flex items-center gap-2"><Users className="h-4 w-4" />Patient Info</h3>
            <div className="space-y-2 text-sm">
              <div><Label className="text-xs text-muted-foreground">Name</Label><p className="font-medium">{order.patient_name}</p></div>
              <div><Label className="text-xs text-muted-foreground">Age / Gender</Label><p>{order.patient_age || '-'} / {order.patient_gender || '-'}</p></div>
              {order.patient_phone && <div><Label className="text-xs text-muted-foreground">Phone</Label><p>{order.patient_phone}</p></div>}
              {order.known_allergies && (
                <div className="p-2 bg-red-50 border border-red-200 rounded text-xs text-red-800">
                  <AlertTriangle className="h-3 w-3 inline mr-1" />Allergies: {order.known_allergies}
                </div>
              )}
            </div>
          </div>

          <div className="border rounded-lg p-4 bg-background">
            <h3 className="font-semibold text-sm mb-3 flex items-center gap-2"><Pill className="h-4 w-4" />Prescription</h3>
            <div className="space-y-2 text-sm">
              <div><Label className="text-xs text-muted-foreground">Rx No.</Label><p className="font-medium">{order.prescription_number || 'N/A'}</p></div>
              <div><Label className="text-xs text-muted-foreground">Doctor</Label><p>{order.doctor_name || '-'}</p></div>
              <div><Label className="text-xs text-muted-foreground">Visit Type</Label><p className="uppercase text-xs">{order.visit_type || '-'}</p></div>
              {order.counter_name && (
                <div><Label className="text-xs text-muted-foreground">Counter</Label>
                  <p className={`inline-block px-2 py-0.5 rounded text-xs ${COUNTER_TYPE_COLORS[order.counter_type] || ''}`}>{order.counter_name}</p>
                </div>
              )}
            </div>
          </div>

          <div className="border rounded-lg p-4 bg-background">
            <h3 className="font-semibold text-sm mb-3 flex items-center gap-2"><Clock className="h-4 w-4" />Workflow</h3>
            <div className="space-y-1.5 text-xs">
              <WorkflowStep label="Created" time={order.created_at} done />
              <WorkflowStep label="Prepared" time={order.prepared_at} by={order.prepared_by} done={!!order.prepared_at} />
              <WorkflowStep label="Verified" time={order.verified_at} by={order.verified_by} done={!!order.verified_at} />
              <WorkflowStep label="Dispensed" time={order.dispensed_at} by={order.dispensed_by} done={!!order.dispensed_at} />
              {order.counselling_required && (
                <div className={`flex items-center gap-2 ${order.counselling_done ? 'text-green-600' : 'text-amber-600'}`}>
                  {order.counselling_done ? <CheckCircle className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
                  <span>Counselling {order.counselling_done ? 'Complete' : 'Pending'}</span>
                </div>
              )}
              {order.otp_verified && (
                <div className="flex items-center gap-2 text-green-600">
                  <CheckCircle className="h-3 w-3" /><span>Patient Handover Verified</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <Dialog open={showCounselling} onOpenChange={setShowCounselling}>
        <DialogContent>
          <DialogHeader><DialogTitle>Patient Counselling Checklist</DialogTitle></DialogHeader>
          <div className="space-y-3 pt-2">
            <p className="text-sm text-muted-foreground">Confirm each counselling point has been covered with the patient:</p>
            {counsellingItems.map((item, i) => (
              <label key={i} className="flex items-center gap-3 p-2 border rounded-md hover:bg-muted/30 cursor-pointer">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded"
                  checked={counsellingChecks[item] || false}
                  onChange={(e) => setCounsellingChecks({ ...counsellingChecks, [item]: e.target.checked })}
                />
                <span className="text-sm">{item}</span>
              </label>
            ))}
            <Button className="w-full mt-4" onClick={handleCounsellingComplete} disabled={!Object.values(counsellingChecks).some(Boolean)} data-testid="btn-complete-counselling">
              Record Counselling Complete
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!showLabel} onOpenChange={() => setShowLabel(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Dispensing Label Preview</DialogTitle></DialogHeader>
          {showLabel && (
            <div className="border-2 border-dashed rounded-lg p-4 space-y-2 text-sm font-mono bg-white">
              <div className="text-center border-b pb-2 mb-2">
                <p className="font-bold text-base">MedCore Pharmacy</p>
                <p className="text-xs text-muted-foreground">Dispensing Label</p>
              </div>
              <div className="grid grid-cols-2 gap-1">
                <div><span className="text-muted-foreground text-xs">Patient:</span><p className="font-semibold text-xs">{showLabel.patientName}</p></div>
                <div><span className="text-muted-foreground text-xs">Age:</span><p className="text-xs">{showLabel.patientAge || '-'}</p></div>
              </div>
              <div className="border-t pt-2">
                {showLabel.lasaTallman ? (
                  <div>
                    <TallManText text={showLabel.lasaTallman} className="font-bold" />
                    <p className="text-xs text-muted-foreground">({showLabel.drugName})</p>
                  </div>
                ) : (
                  <p className="font-bold">{showLabel.drugName}</p>
                )}
                <p className="text-xs">{showLabel.strength}</p>
              </div>
              <div className="bg-blue-50 p-2 rounded text-xs">
                <p className="font-semibold">Dose: {showLabel.dose}</p>
                {showLabel.instructions && <p className="mt-1">{showLabel.instructions}</p>}
                {showLabel.duration && <p>Duration: {showLabel.duration}</p>}
              </div>
              <div className="grid grid-cols-2 gap-1 text-xs">
                <div>Qty: {showLabel.qtyDispensed}</div>
                <div>Batch: {showLabel.batchNo || '-'}</div>
                <div>Expiry: {showLabel.expiryDate || '-'}</div>
                <div>Date: {showLabel.dispensingDate}</div>
              </div>
              {showLabel.warnings && showLabel.warnings.length > 0 && (
                <div className="bg-red-50 border border-red-200 rounded p-2">
                  {showLabel.warnings.map((w: string, i: number) => (
                    <p key={i} className="text-xs text-red-700 flex items-center gap-1">
                      <AlertTriangle className="h-3 w-3 flex-shrink-0" />{w}
                    </p>
                  ))}
                </div>
              )}
              <div className="border-t pt-2 text-xs text-muted-foreground text-center">
                <p>Rx: {showLabel.prescriptionNumber} | Dr. {showLabel.doctorName}</p>
                <p>Pharmacist: {showLabel.pharmacistName}</p>
                <p className="font-mono mt-1 text-[10px]">{showLabel.dispenseNumber}</p>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function WorkflowStep({ label, time, by, done }: { label: string; time?: string; by?: string; done: boolean }) {
  return (
    <div className={`flex items-center gap-2 ${done ? 'text-green-600' : 'text-muted-foreground'}`}>
      {done ? <CheckCircle className="h-3 w-3" /> : <Clock className="h-3 w-3" />}
      <span>{label}</span>
      {done && time && <span className="text-muted-foreground">{new Date(time).toLocaleTimeString()}</span>}
      {by && <span className="text-muted-foreground">by {by}</span>}
    </div>
  );
}
