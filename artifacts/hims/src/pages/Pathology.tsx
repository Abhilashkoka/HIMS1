import { useState } from "react";
import {
  useListPathTestMaster,
  useCreatePathTestMaster,
  useUpdatePathTestMaster,
  useListPathOrders,
  useCreatePathOrder,
  useGetPathOrder,
  useUpdatePathOrder,
  useListPathSamples,
  useCreatePathSample,
  useUpdatePathSample,
  useListPathWorkQueue,
  useListPathResults,
  useCreatePathResults,
  useListPathReferenceRanges,
  useGetPathDeltaCheck,
  useSubmitPathResult,
  useApprovePathResult,
  useRejectPathResult,
  useRerunPathResult,
  useListPathBilling,
  useCreatePathBill,
  useUpdatePathBill,
  useListPathReports,
  useCreatePathReport,
  useListPathQcLog,
  useCreatePathQcLog,
  useListPathCriticalAlerts,
  useAcknowledgePathCriticalAlert,
  useRegeneratePathReport,
  useGetPathTatSummary,
  useCheckPathTatBreaches,
  useListPatients,
  useListDoctors,
  useListCases,
  useGetPathologyAnalytics,
  useListLabReports,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  Search,
  FlaskConical,
  FileText,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Plus,
  TestTubes,
  ClipboardList,
  Receipt,
  Shield,
  Activity,
  Layers,
  User,
  Timer,
  Download,
  ExternalLink,
  RefreshCw,
  BarChart3,
  TrendingUp,
  DollarSign,
  XCircle,
  ShieldCheck,
  Filter,
  Target,
} from "lucide-react";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, BarChart, Bar, PieChart, Pie, Cell, Legend } from "recharts";

const statusColors: Record<string, string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  sample_collected: "bg-blue-50 text-blue-700 border-blue-200",
  processing: "bg-indigo-50 text-indigo-700 border-indigo-200",
  completed: "bg-green-50 text-green-700 border-green-200",
  cancelled: "bg-red-50 text-red-700 border-red-200",
  result_entered: "bg-purple-50 text-purple-700 border-purple-200",
  paid: "bg-green-50 text-green-700 border-green-200",
  unpaid: "bg-red-50 text-red-700 border-red-200",
  partial: "bg-amber-50 text-amber-700 border-amber-200",
  pass: "bg-green-50 text-green-700 border-green-200",
  fail: "bg-red-50 text-red-700 border-red-200",
};

function fmt(d: string | null | undefined) {
  if (!d) return "--";
  return format(new Date(d), "MMM d, yyyy HH:mm");
}

function mutOpts(toast: any, qc: any, successMsg: string, keys: string[], extra?: { onSuccess?: () => void }) {
  return {
    onSuccess: () => {
      keys.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast({ title: successMsg });
      extra?.onSuccess?.();
    },
    onError: (err: any) => {
      const msg = err?.response?.data?.error || err?.message || "Operation failed";
      toast({ title: msg, variant: "destructive" as const });
    },
  };
}

export default function Pathology() {
  const initialTab = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tab") || "orders" : "orders";
  const [activeTab, setActiveTab] = useState(initialTab);
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: tests } = useListPathTestMaster();
  const { data: orders } = useListPathOrders();
  const { data: billing } = useListPathBilling();
  const { data: reports } = useListPathReports();
  const { data: qcLog } = useListPathQcLog();
  const { data: alerts } = useListPathCriticalAlerts();

  const pendingOrders = orders?.filter((o) => o.status === "pending").length || 0;
  const processingOrders = orders?.filter((o) => ["sample_collected", "processing"].includes(o.status)).length || 0;
  const completedOrders = orders?.filter((o) => o.status === "completed").length || 0;
  const criticalCount = alerts?.filter((a) => !a.acknowledgedBy).length || 0;

  return (
    <div className="p-6 space-y-6 max-w-[1400px] mx-auto">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Pathology LIS</h1>
        <p className="text-sm text-muted-foreground">
          Laboratory Information System
        </p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-amber-50 flex items-center justify-center">
              <Clock className="h-5 w-5 text-amber-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{pendingOrders}</p>
              <p className="text-xs text-muted-foreground">Pending Orders</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-blue-50 flex items-center justify-center">
              <TestTubes className="h-5 w-5 text-blue-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{processingOrders}</p>
              <p className="text-xs text-muted-foreground">In Progress</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-green-50 flex items-center justify-center">
              <CheckCircle2 className="h-5 w-5 text-green-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{completedOrders}</p>
              <p className="text-xs text-muted-foreground">Completed</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-red-50 flex items-center justify-center">
              <AlertTriangle className="h-5 w-5 text-red-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{criticalCount}</p>
              <p className="text-xs text-muted-foreground">Critical Alerts</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="flex-wrap h-auto gap-1">
          <TabsTrigger value="orders" className="gap-1.5">
            <ClipboardList className="h-3.5 w-3.5" />
            Orders
          </TabsTrigger>
          <TabsTrigger value="samples" className="gap-1.5">
            <TestTubes className="h-3.5 w-3.5" />
            Samples
          </TabsTrigger>
          <TabsTrigger value="workqueue" className="gap-1.5">
            <Layers className="h-3.5 w-3.5" />
            Work Queue
          </TabsTrigger>
          <TabsTrigger value="results" className="gap-1.5">
            <Activity className="h-3.5 w-3.5" />
            Results
          </TabsTrigger>
          <TabsTrigger value="catalog" className="gap-1.5">
            <FlaskConical className="h-3.5 w-3.5" />
            Test Catalog
          </TabsTrigger>
          <TabsTrigger value="billing" className="gap-1.5">
            <Receipt className="h-3.5 w-3.5" />
            Billing
          </TabsTrigger>
          <TabsTrigger value="reports" className="gap-1.5">
            <FileText className="h-3.5 w-3.5" />
            Reports
          </TabsTrigger>
          <TabsTrigger value="qc" className="gap-1.5">
            <Shield className="h-3.5 w-3.5" />
            QC Log
          </TabsTrigger>
          <TabsTrigger value="tat-report" className="gap-1.5">
            <BarChart3 className="h-3.5 w-3.5" />
            TAT Report
          </TabsTrigger>
          <TabsTrigger value="alerts" className="gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5" />
            Critical Alerts
            {criticalCount > 0 && (
              <span className="ml-1 bg-red-500 text-white text-[10px] rounded-full px-1.5 py-0.5 leading-none">
                {criticalCount}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="analytics" className="gap-1.5">
            <TrendingUp className="h-3.5 w-3.5" />
            Analytics
          </TabsTrigger>
        </TabsList>

        <TabsContent value="orders" className="mt-4">
          <OrdersTab toast={toast} qc={qc} orders={orders} tests={tests} />
        </TabsContent>
        <TabsContent value="samples" className="mt-4">
          <SamplesTab toast={toast} qc={qc} orders={orders} />
        </TabsContent>
        <TabsContent value="workqueue" className="mt-4">
          <WorkQueueTab toast={toast} qc={qc} />
        </TabsContent>
        <TabsContent value="results" className="mt-4">
          <ResultsTab toast={toast} qc={qc} orders={orders} tests={tests} />
        </TabsContent>
        <TabsContent value="catalog" className="mt-4">
          <CatalogTab toast={toast} qc={qc} tests={tests} />
        </TabsContent>
        <TabsContent value="billing" className="mt-4">
          <BillingTab toast={toast} qc={qc} billing={billing} orders={orders} />
        </TabsContent>
        <TabsContent value="reports" className="mt-4">
          <ReportsTab toast={toast} qc={qc} reports={reports} orders={orders} />
        </TabsContent>
        <TabsContent value="qc" className="mt-4">
          <QcTab toast={toast} qc={qc} qcLog={qcLog} tests={tests} />
        </TabsContent>
        <TabsContent value="tat-report" className="mt-4">
          <TatReportTab toast={toast} qc={qc} />
        </TabsContent>
        <TabsContent value="alerts" className="mt-4">
          <AlertsTab toast={toast} qc={qc} alerts={alerts} />
        </TabsContent>
        <TabsContent value="analytics" className="mt-4">
          <AnalyticsTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function OrdersTab({ toast, qc, orders, tests }: any) {
  const [showCreate, setShowCreate] = useState(false);
  const [statusFilter, setStatusFilter] = useState("all");
  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatientId, setSelectedPatientId] = useState<number | null>(null);
  const [selectedDoctorId, setSelectedDoctorId] = useState<number | null>(null);
  const [selectedTestIds, setSelectedTestIds] = useState<number[]>([]);
  const [visitType, setVisitType] = useState("opd");
  const [priority, setPriority] = useState("routine");
  const [selectedCaseId, setSelectedCaseId] = useState<number | null>(null);
  const [viewOrderId, setViewOrderId] = useState<number | null>(null);

  const { data: patients } = useListPatients();
  const { data: doctors } = useListDoctors();
  const { data: patientCases } = useListCases(
    { patientId: selectedPatientId || 0 },
    { query: { enabled: !!selectedPatientId } as any }
  );
  const createOrder = useCreatePathOrder();
  const updateOrder = useUpdatePathOrder();
  const { data: orderDetail } = useGetPathOrder(viewOrderId || 0, {
    query: { enabled: !!viewOrderId } as any,
  });

  const filtered = orders?.filter(
    (o: any) => statusFilter === "all" || o.status === statusFilter
  );

  const filteredPatients = patients?.filter(
    (p: any) =>
      patientSearch.length >= 2 &&
      `${p.firstName} ${p.lastName}`.toLowerCase().includes(patientSearch.toLowerCase())
  );

  function handleCreate() {
    if (!selectedPatientId || !selectedDoctorId || selectedTestIds.length === 0) {
      toast({ title: "Please select patient, doctor, and at least one test", variant: "destructive" });
      return;
    }
    createOrder.mutate(
      { data: { patientId: selectedPatientId, doctorId: selectedDoctorId, testIds: selectedTestIds, visitType, priority, caseId: selectedCaseId || undefined } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/orders"] });
          toast({ title: "Lab order created" });
          setShowCreate(false);
          setSelectedPatientId(null);
          setSelectedDoctorId(null);
          setSelectedTestIds([]);
          setSelectedCaseId(null);
          setPatientSearch("");
        },
      }
    );
  }

  function toggleTest(id: number) {
    setSelectedTestIds((prev: number[]) =>
      prev.includes(id) ? prev.filter((t: number) => t !== id) : [...prev, id]
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-3">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="sample_collected">Sample Collected</SelectItem>
              <SelectItem value="processing">Processing</SelectItem>
              <SelectItem value="completed">Completed</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" onClick={() => setShowCreate(true)}>
          <Plus className="h-4 w-4 mr-1" />
          New Order
        </Button>
      </div>

      {!filtered || filtered.length === 0 ? (
        <EmptyState icon={ClipboardList} text="No lab orders found" sub="Create a new order to get started" />
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/40 text-xs text-muted-foreground">
                <th className="text-left py-2.5 px-3 font-medium">Order #</th>
                <th className="text-left py-2.5 px-3 font-medium">Patient</th>
                <th className="text-left py-2.5 px-3 font-medium">Visit / Case</th>
                <th className="text-left py-2.5 px-3 font-medium">Doctor</th>
                <th className="text-left py-2.5 px-3 font-medium">Priority</th>
                <th className="text-left py-2.5 px-3 font-medium">Tests</th>
                <th className="text-left py-2.5 px-3 font-medium">Status</th>
                <th className="text-left py-2.5 px-3 font-medium">Date</th>
                <th className="text-left py-2.5 px-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((order: any) => (
                <tr key={order.id} className="border-t hover:bg-muted/20">
                  <td className="py-2.5 px-3 font-mono text-xs">{order.orderNumber}</td>
                  <td className="py-2.5 px-3 font-medium">{order.patientName || "--"}</td>
                  <td className="py-2.5 px-3">
                    <Badge
                      variant="outline"
                      className={`text-[10px] ${order.visitType === "ipd" ? "bg-violet-50 text-violet-700 border-violet-200" : order.visitType === "emergency" ? "bg-red-50 text-red-700 border-red-200" : "bg-sky-50 text-sky-700 border-sky-200"}`}
                    >
                      {order.visitType?.toUpperCase()}
                    </Badge>
                    {order.caseNumber && (
                      <span className="block text-[10px] text-muted-foreground mt-0.5 font-mono">{order.caseNumber}</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3">{order.doctorName || "--"}</td>
                  <td className="py-2.5 px-3">
                    <Badge
                      variant="outline"
                      className={`text-[10px] ${order.priority === "stat" ? "bg-red-50 text-red-700 border-red-200" : order.priority === "urgent" ? "bg-amber-50 text-amber-700 border-amber-200" : ""}`}
                    >
                      {order.priority}
                    </Badge>
                  </td>
                  <td className="py-2.5 px-3">{order.testCount || 0}</td>
                  <td className="py-2.5 px-3">
                    <Badge variant="outline" className={`text-[10px] ${statusColors[order.status] || ""}`}>
                      {order.status.replace(/_/g, " ")}
                    </Badge>
                  </td>
                  <td className="py-2.5 px-3 text-xs">{fmt(order.createdAt)}</td>
                  <td className="py-2.5 px-3">
                    <Button variant="ghost" size="sm" className="text-xs h-7" onClick={() => setViewOrderId(order.id)}>
                      View
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New Lab Order</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label className="text-xs">Patient</Label>
                <Input
                  placeholder="Search patient by name..."
                  value={patientSearch}
                  onChange={(e) => { setPatientSearch(e.target.value); setSelectedPatientId(null); setSelectedCaseId(null); }}
                />
                {filteredPatients && filteredPatients.length > 0 && !selectedPatientId && (
                  <div className="border rounded max-h-32 overflow-y-auto">
                    {filteredPatients.map((p: any) => (
                      <button
                        key={p.id}
                        className="w-full text-left px-3 py-1.5 text-sm hover:bg-muted/50 border-b last:border-0"
                        onClick={() => { setSelectedPatientId(p.id); setPatientSearch(`${p.firstName} ${p.lastName}`); }}
                      >
                        {p.firstName} {p.lastName} (MRN: {p.mrn || p.id})
                      </button>
                    ))}
                  </div>
                )}
                {selectedPatientId && <p className="text-xs text-green-600">Patient selected</p>}
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Doctor</Label>
                <Select value={selectedDoctorId?.toString() || ""} onValueChange={(v) => setSelectedDoctorId(Number(v))}>
                  <SelectTrigger><SelectValue placeholder="Select doctor" /></SelectTrigger>
                  <SelectContent>
                    {doctors?.map((d: any) => (
                      <SelectItem key={d.id} value={d.id.toString()}>
                        Dr. {d.firstName} {d.lastName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-2">
                <Label className="text-xs">Visit Type</Label>
                <Select value={visitType} onValueChange={(v) => { setVisitType(v); setSelectedCaseId(null); }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="opd">OPD</SelectItem>
                    <SelectItem value="ipd">IPD</SelectItem>
                    <SelectItem value="emergency">Emergency</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Case</Label>
                <Select
                  value={selectedCaseId?.toString() || "none"}
                  onValueChange={(v) => setSelectedCaseId(v === "none" ? null : Number(v))}
                >
                  <SelectTrigger><SelectValue placeholder="Select case..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No case linked</SelectItem>
                    {patientCases?.filter((c: any) => c.type === visitType || !c.type)?.map((c: any) => (
                      <SelectItem key={c.id} value={c.id.toString()}>
                        {c.caseNumber} ({c.type?.toUpperCase()}) - {c.status}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Priority</Label>
                <Select value={priority} onValueChange={setPriority}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="routine">Routine</SelectItem>
                    <SelectItem value="urgent">Urgent</SelectItem>
                    <SelectItem value="stat">STAT</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label className="text-xs">Select Tests ({selectedTestIds.length} selected)</Label>
              <div className="border rounded max-h-48 overflow-y-auto">
                {tests?.map((t: any) => (
                  <label
                    key={t.id}
                    className={`flex items-center gap-3 px-3 py-2 text-sm border-b last:border-0 cursor-pointer hover:bg-muted/30 ${selectedTestIds.includes(t.id) ? "bg-blue-50" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={selectedTestIds.includes(t.id)}
                      onChange={() => toggleTest(t.id)}
                      className="rounded"
                    />
                    <span className="flex-1 font-medium">{t.name}</span>
                    <span className="text-xs text-muted-foreground">{t.department}</span>
                    <span className="text-xs font-medium">{t.price}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button onClick={handleCreate} disabled={createOrder.isPending}>
                {createOrder.isPending ? "Creating..." : "Create Order"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!viewOrderId} onOpenChange={(open) => !open && setViewOrderId(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Order {orderDetail?.orderNumber}</DialogTitle>
          </DialogHeader>
          {orderDetail && (
            <div className="space-y-4 pt-2">
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div><span className="text-muted-foreground">Patient:</span> {orderDetail.patientName}</div>
                <div><span className="text-muted-foreground">Doctor:</span> {orderDetail.doctorName}</div>
                <div>
                  <span className="text-muted-foreground">Visit Type:</span>{" "}
                  <Badge
                    variant="outline"
                    className={`text-[10px] ${orderDetail.visitType === "ipd" ? "bg-violet-50 text-violet-700 border-violet-200" : orderDetail.visitType === "emergency" ? "bg-red-50 text-red-700 border-red-200" : "bg-sky-50 text-sky-700 border-sky-200"}`}
                  >
                    {orderDetail.visitType?.toUpperCase()}
                  </Badge>
                  {orderDetail.caseNumber && (
                    <span className="ml-2 font-mono text-xs">{orderDetail.caseNumber}</span>
                  )}
                </div>
                <div><span className="text-muted-foreground">Priority:</span> {orderDetail.priority}</div>
                <div><span className="text-muted-foreground">Status:</span> {orderDetail.status.replace(/_/g, " ")}</div>
              </div>
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-1">Tests</p>
                <div className="border rounded">
                  {orderDetail.tests?.map((t: any) => (
                    <div key={t.id} className="flex items-center justify-between px-3 py-1.5 border-b last:border-0 text-sm">
                      <span>{t.testName}</span>
                      <Badge variant="outline" className={`text-[10px] ${statusColors[t.status] || ""}`}>
                        {t.status?.replace(/_/g, " ") || "pending"}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
              {orderDetail.samples && orderDetail.samples.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-1">Samples</p>
                  <div className="border rounded">
                    {orderDetail.samples.map((s: any) => (
                      <div key={s.id} className="flex items-center justify-between px-3 py-1.5 border-b last:border-0 text-sm">
                        <span className="font-mono text-xs">{s.sampleNumber}</span>
                        <TubeIndicator colour={s.tubeColour} />
                        <span className="text-xs">{s.accepted === true ? "Accepted" : s.accepted === false ? "Rejected" : "Pending"}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {orderDetail.status === "pending" && (
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    updateOrder.mutate(
                      { id: orderDetail.id, data: { status: "cancelled" } },
                      {
                        onSuccess: () => {
                          qc.invalidateQueries({ queryKey: ["/api/pathology/orders"] });
                          toast({ title: "Order cancelled" });
                          setViewOrderId(null);
                        },
                      }
                    );
                  }}
                >
                  Cancel Order
                </Button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SamplesTab({ toast, qc, orders }: any) {
  const [orderId, setOrderId] = useState<string>("");
  const [collectedBy, setCollectedBy] = useState("");

  const { data: samples } = useListPathSamples(
    orderId ? { orderId: Number(orderId) } : {}
  );
  const createSample = useCreatePathSample();
  const updateSample = useUpdatePathSample();

  const pendingOrders = orders?.filter((o: any) => o.status === "pending") || [];

  function handleCollect(oid: number) {
    createSample.mutate(
      { data: { orderId: oid, collectedBy: collectedBy || "Lab Tech" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/samples"] });
          qc.invalidateQueries({ queryKey: ["/api/pathology/orders"] });
          toast({ title: "Sample collected" });
        },
      }
    );
  }

  function handleAcceptReject(id: number, accepted: boolean, reason?: string) {
    updateSample.mutate(
      { id, data: { accepted, rejectionReason: reason || undefined } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/samples"] });
          qc.invalidateQueries({ queryKey: ["/api/pathology/orders"] });
          toast({ title: accepted ? "Sample accepted" : "Sample rejected" });
        },
      }
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Select value={orderId} onValueChange={setOrderId}>
          <SelectTrigger className="w-64">
            <SelectValue placeholder="Filter by order..." />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Samples</SelectItem>
            {orders?.map((o: any) => (
              <SelectItem key={o.id} value={o.id.toString()}>
                {o.orderNumber} - {o.patientName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          className="w-40"
          placeholder="Collected by..."
          value={collectedBy}
          onChange={(e) => setCollectedBy(e.target.value)}
        />
      </div>

      {pendingOrders.length > 0 && (
        <div>
          <p className="text-xs font-medium text-muted-foreground mb-2">Pending Collection</p>
          <div className="grid gap-2">
            {pendingOrders.map((o: any) => (
              <div key={o.id} className="border rounded-lg p-3 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div>
                    <span className="font-mono text-xs">{o.orderNumber}</span>
                    <span className="ml-2 text-sm font-medium">{o.patientName}</span>
                    <Badge variant="outline" className="ml-2 text-[10px]">
                      {o.priority}
                    </Badge>
                  </div>
                  {o.tubeColours && o.tubeColours.length > 0 && (
                    <div className="flex items-center gap-1.5">
                      {o.tubeColours.map((tc: string, i: number) => (
                        <TubeIndicator key={i} colour={tc} />
                      ))}
                    </div>
                  )}
                </div>
                <Button size="sm" onClick={() => handleCollect(o.id)} disabled={createSample.isPending}>
                  Collect Sample
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {!samples || samples.length === 0 ? (
        <EmptyState icon={TestTubes} text="No samples found" sub="Collect samples from pending orders above" />
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/40 text-xs text-muted-foreground">
                <th className="text-left py-2.5 px-3 font-medium">Sample #</th>
                <th className="text-left py-2.5 px-3 font-medium">Barcode</th>
                <th className="text-left py-2.5 px-3 font-medium">Tube</th>
                <th className="text-left py-2.5 px-3 font-medium">Collected By</th>
                <th className="text-left py-2.5 px-3 font-medium">Collected At</th>
                <th className="text-left py-2.5 px-3 font-medium">Status</th>
                <th className="text-left py-2.5 px-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {samples.map((s: any) => (
                <tr key={s.id} className="border-t hover:bg-muted/20">
                  <td className="py-2.5 px-3 font-mono text-xs">{s.sampleNumber}</td>
                  <td className="py-2.5 px-3 font-mono text-xs">{s.barcode || "--"}</td>
                  <td className="py-2.5 px-3"><TubeIndicator colour={s.tubeColour} /></td>
                  <td className="py-2.5 px-3">{s.collectedBy || "--"}</td>
                  <td className="py-2.5 px-3 text-xs">{fmt(s.collectedAt)}</td>
                  <td className="py-2.5 px-3">
                    {s.accepted === true ? (
                      <Badge variant="outline" className="text-[10px] bg-green-50 text-green-700 border-green-200">Accepted</Badge>
                    ) : s.accepted === false ? (
                      <Badge variant="outline" className="text-[10px] bg-red-50 text-red-700 border-red-200">Rejected</Badge>
                    ) : (
                      <Badge variant="outline" className="text-[10px]">Pending Review</Badge>
                    )}
                  </td>
                  <td className="py-2.5 px-3">
                    {s.accepted === null && (
                      <div className="flex gap-1">
                        <Button variant="outline" size="sm" className="text-xs h-7" onClick={() => handleAcceptReject(s.id, true)}>
                          Accept
                        </Button>
                        <Button variant="outline" size="sm" className="text-xs h-7 text-red-600" onClick={() => handleAcceptReject(s.id, false, "Quality issue")}>
                          Reject
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const TUBE_COLORS: Record<string, string> = {
  red: "#dc2626",
  purple: "#9333ea",
  blue: "#2563eb",
  green: "#16a34a",
  grey: "#6b7280",
  gray: "#6b7280",
  yellow: "#ca8a04",
  black: "#1f2937",
};

function TubeIndicator({ colour }: { colour: string | null | undefined }) {
  if (!colour || colour === "--") return <span className="text-muted-foreground">--</span>;
  const lower = colour.toLowerCase();
  const colorKey = Object.keys(TUBE_COLORS).find((k) => lower.startsWith(k));
  const hex = colorKey ? TUBE_COLORS[colorKey] : undefined;
  const isNA = lower.startsWith("n/a");
  return (
    <span className="inline-flex items-center gap-1.5">
      {hex ? (
        <span
          className="inline-block h-3.5 w-3.5 rounded-sm border border-black/15 shrink-0"
          style={{ backgroundColor: hex }}
        />
      ) : isNA ? (
        <span className="inline-block h-3.5 w-3.5 rounded-sm border border-dashed border-gray-400 shrink-0" />
      ) : null}
      <span className="text-xs">{colour}</span>
    </span>
  );
}

const DEPT_COLORS: Record<string, { bg: string; border: string; text: string; dot: string }> = {
  Biochemistry: { bg: "bg-emerald-50", border: "border-emerald-300", text: "text-emerald-800", dot: "bg-emerald-500" },
  Hematology: { bg: "bg-blue-50", border: "border-blue-300", text: "text-blue-800", dot: "bg-blue-500" },
  Microbiology: { bg: "bg-amber-50", border: "border-amber-300", text: "text-amber-800", dot: "bg-amber-500" },
  Histopathology: { bg: "bg-purple-50", border: "border-purple-300", text: "text-purple-800", dot: "bg-purple-500" },
  Serology: { bg: "bg-teal-50", border: "border-teal-300", text: "text-teal-800", dot: "bg-teal-500" },
  Cytology: { bg: "bg-pink-50", border: "border-pink-300", text: "text-pink-800", dot: "bg-pink-500" },
  "Clinical Pathology": { bg: "bg-indigo-50", border: "border-indigo-300", text: "text-indigo-800", dot: "bg-indigo-500" },
  Immunology: { bg: "bg-orange-50", border: "border-orange-300", text: "text-orange-800", dot: "bg-orange-500" },
};
const DEFAULT_DEPT_COLOR = { bg: "bg-gray-50", border: "border-gray-300", text: "text-gray-800", dot: "bg-gray-500" };

function getTatStatus(createdAt: string, tatMinutes: number | null | undefined) {
  if (!tatMinutes) return { label: "--", color: "text-muted-foreground", pct: 0 };
  const elapsed = Math.floor((Date.now() - new Date(createdAt).getTime()) / 60000);
  const pct = Math.round((elapsed / tatMinutes) * 100);
  if (pct >= 100) return { label: `${elapsed}m / ${tatMinutes}m (overdue)`, color: "text-red-600 font-semibold", pct };
  if (pct >= 75) return { label: `${elapsed}m / ${tatMinutes}m`, color: "text-amber-600", pct };
  return { label: `${elapsed}m / ${tatMinutes}m`, color: "text-emerald-600", pct };
}

function WorkQueueTab({ toast, qc }: any) {
  const [deptFilter, setDeptFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const isStatFilter = deptFilter === "__stat";

  const { data: allItems = [], isLoading } = useListPathWorkQueue({});
  const updateSample = useUpdatePathSample();

  const departments = Object.keys(DEPT_COLORS);
  const deptCounts = allItems.reduce<Record<string, number>>((acc, item: any) => {
    acc[item.department] = (acc[item.department] || 0) + 1;
    return acc;
  }, {});
  const statItems = allItems.filter((i: any) => i.priority === "stat" || i.priority === "urgent");

  const items = allItems.filter((item: any) => {
    if (isStatFilter) {
      if (item.priority !== "stat" && item.priority !== "urgent") return false;
    } else if (deptFilter !== "all") {
      if (item.department !== deptFilter) return false;
    }
    if (statusFilter !== "all" && item.status !== statusFilter) return false;
    return true;
  });

  const handleAssignTechnician = (sampleId: number, tech: string) => {
    updateSample.mutate(
      { id: sampleId, data: { assignedTechnician: tech || null } },
      {
        onSuccess: () => {
          toast({ title: "Technician assigned" });
          qc.invalidateQueries({ queryKey: ["/api/pathology/work-queue"] });
        },
      }
    );
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3">
        {departments.map((dept) => {
          const c = DEPT_COLORS[dept] || DEFAULT_DEPT_COLOR;
          const count = deptCounts[dept] || 0;
          return (
            <button
              key={dept}
              onClick={() => setDeptFilter(deptFilter === dept ? "all" : dept)}
              className={`rounded-lg border p-3 text-left transition-all ${c.border} ${deptFilter === dept ? `${c.bg} ring-2 ring-offset-1 ring-${c.dot.replace("bg-", "")}` : "bg-white hover:shadow-sm"}`}
            >
              <div className="flex items-center gap-2 mb-1">
                <span className={`h-2.5 w-2.5 rounded-full ${c.dot}`} />
                <span className={`text-xs font-medium ${c.text}`}>{dept}</span>
              </div>
              <p className="text-lg font-bold">{count}</p>
              <p className="text-[10px] text-muted-foreground">pending samples</p>
            </button>
          );
        })}
        <button
          onClick={() => setDeptFilter(deptFilter === "__stat" ? "all" : "__stat")}
          className={`rounded-lg border p-3 text-left transition-all border-red-300 ${deptFilter === "__stat" ? "bg-red-50 ring-2 ring-offset-1 ring-red-400" : "bg-white hover:shadow-sm"}`}
        >
          <div className="flex items-center gap-2 mb-1">
            <span className="h-2.5 w-2.5 rounded-full bg-red-500" />
            <span className="text-xs font-medium text-red-800">STAT / Urgent</span>
          </div>
          <p className="text-lg font-bold">{statItems.length}</p>
          <p className="text-[10px] text-muted-foreground">priority samples</p>
        </button>
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-[180px]">
            <SelectValue placeholder="All statuses" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="sample_collected">Sample Collected</SelectItem>
            <SelectItem value="processing">Processing</SelectItem>
            <SelectItem value="result_entered">Result Entered</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
          </SelectContent>
        </Select>
        {deptFilter !== "all" && (
          <Badge variant="secondary" className="gap-1">
            {deptFilter === "__stat" ? "STAT/Urgent" : deptFilter}
            <button onClick={() => setDeptFilter("all")} className="ml-1 hover:text-foreground">x</button>
          </Badge>
        )}
        <span className="text-sm text-muted-foreground ml-auto">{items.length} items</span>
      </div>

      {isLoading ? (
        <p className="text-center py-12 text-muted-foreground">Loading work queue...</p>
      ) : items.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground">
          <Layers className="h-10 w-10 mx-auto mb-3 opacity-40" />
          <p>No samples in queue</p>
          <p className="text-xs mt-1">Create orders and collect samples to populate the work queue</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50 border-b">
                <th className="text-left px-3 py-2.5 font-medium">Sample</th>
                <th className="text-left px-3 py-2.5 font-medium">Patient</th>
                <th className="text-left px-3 py-2.5 font-medium">Department</th>
                <th className="text-left px-3 py-2.5 font-medium">Tube</th>
                <th className="text-left px-3 py-2.5 font-medium">Tests</th>
                <th className="text-left px-3 py-2.5 font-medium">Priority</th>
                <th className="text-left px-3 py-2.5 font-medium">TAT Elapsed</th>
                <th className="text-left px-3 py-2.5 font-medium">Technician</th>
                <th className="text-left px-3 py-2.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item: any, idx: number) => {
                const dc = DEPT_COLORS[item.department] || DEFAULT_DEPT_COLOR;
                const tat = getTatStatus(item.createdAt, item.tatMinutes);
                const isUrgent = item.priority === "stat" || item.priority === "urgent";
                return (
                  <tr key={`${item.id}-${item.department}-${idx}`} className={`border-b last:border-0 hover:bg-muted/30 ${isUrgent ? "bg-red-50/40" : ""}`}>
                    <td className="px-3 py-2.5">
                      <div className="font-mono text-xs">{item.sampleNumber}</div>
                      <div className="text-[10px] text-muted-foreground">{item.orderNumber}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <User className="h-3.5 w-3.5 text-muted-foreground" />
                        <span>{item.patientName}</span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium ${dc.bg} ${dc.text} border ${dc.border}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${dc.dot}`} />
                        {item.department}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <TubeIndicator colour={item.tubeColour} />
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="max-w-[200px]">
                        {item.testNames.slice(0, 2).map((t: string, i: number) => (
                          <span key={i} className="block text-xs truncate">{t}</span>
                        ))}
                        {item.testNames.length > 2 && (
                          <span className="text-[10px] text-muted-foreground">+{item.testNames.length - 2} more</span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      {isUrgent ? (
                        <Badge variant="destructive" className="text-[10px] uppercase">{item.priority}</Badge>
                      ) : (
                        <span className="text-xs capitalize">{item.priority}</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <Timer className="h-3.5 w-3.5 text-muted-foreground" />
                        <span className={`text-xs ${item.tatStatus === "breached" ? "text-red-600 font-semibold" : item.tatStatus === "at_risk" ? "text-amber-600" : "text-emerald-600"}`}>
                          {item.tatElapsed != null ? `${item.tatElapsed}m / ${item.tatMinutes}m${item.tatStatus === "breached" ? " (overdue)" : ""}` : tat.label}
                        </span>
                      </div>
                      {item.tatMinutes && (
                        <div className="flex items-center gap-2 mt-1">
                          <div className="h-1 w-20 bg-gray-200 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all ${(item.tatPct ?? tat.pct) >= 100 ? "bg-red-500" : (item.tatPct ?? tat.pct) >= 75 ? "bg-amber-500" : "bg-emerald-500"}`}
                              style={{ width: `${Math.min(item.tatPct ?? tat.pct, 100)}%` }}
                            />
                          </div>
                          <span className={`text-[9px] px-1.5 py-0.5 rounded font-medium ${item.tatStatus === "breached" ? "bg-red-100 text-red-700" : item.tatStatus === "at_risk" ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"}`}>
                            {item.tatStatus === "breached" ? "BREACHED" : item.tatStatus === "at_risk" ? "AT RISK" : "ON TIME"}
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <Input
                        placeholder="Assign..."
                        className="h-7 text-xs w-28"
                        defaultValue={item.assignedTechnician || ""}
                        onBlur={(e) => {
                          if (e.target.value !== (item.assignedTechnician || "")) {
                            handleAssignTechnician(item.id, e.target.value);
                          }
                        }}
                      />
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge variant="outline" className={`text-[10px] ${statusColors[item.status] || ""}`}>
                        {item.status?.replace(/_/g, " ")}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const FLAG_STYLES: Record<string, { bg: string; text: string; label: string }> = {
  normal: { bg: "bg-emerald-50", text: "text-emerald-700", label: "Normal" },
  low: { bg: "bg-blue-50", text: "text-blue-700", label: "L" },
  high: { bg: "bg-red-50", text: "text-red-700", label: "H" },
  critical_low: { bg: "bg-red-100", text: "text-red-800", label: "C" },
  critical_high: { bg: "bg-red-100", text: "text-red-800", label: "C" },
  L: { bg: "bg-blue-50", text: "text-blue-700", label: "L" },
  H: { bg: "bg-red-50", text: "text-red-700", label: "H" },
  LL: { bg: "bg-red-100", text: "text-red-800", label: "C" },
  HH: { bg: "bg-red-100", text: "text-red-800", label: "C" },
};

const STATUS_FLOW: Record<string, { bg: string; text: string; label: string }> = {
  pending: { bg: "bg-amber-50", text: "text-amber-700", label: "Pending" },
  submitted: { bg: "bg-blue-50", text: "text-blue-700", label: "Submitted" },
  approved: { bg: "bg-emerald-50", text: "text-emerald-700", label: "Approved" },
  rejected: { bg: "bg-red-50", text: "text-red-700", label: "Rejected" },
};

function parseNormalRangeString(rangeStr: string): { low: number | null; high: number | null } {
  if (!rangeStr) return { low: null, high: null };
  const dashMatch = rangeStr.match(/^(\d+\.?\d*)\s*[-\u2013]\s*(\d+\.?\d*)$/);
  if (dashMatch) return { low: parseFloat(dashMatch[1]), high: parseFloat(dashMatch[2]) };
  const ltMatch = rangeStr.match(/^[<]\s*(\d+\.?\d*)$/);
  if (ltMatch) return { low: null, high: parseFloat(ltMatch[1]) };
  const gtMatch = rangeStr.match(/^[>]\s*(\d+\.?\d*)$/);
  if (gtMatch) return { low: parseFloat(gtMatch[1]), high: null };
  return { low: null, high: null };
}

function clientComputeFlag(value: string, refRange: any, fallbackNormalRange?: string): string {
  if (!value) return "";
  const v = parseFloat(value);
  if (isNaN(v)) return "";
  if (refRange) {
    const lc = refRange.lowCritical ? parseFloat(refRange.lowCritical) : null;
    const lo = refRange.low ? parseFloat(refRange.low) : null;
    const hi = refRange.high ? parseFloat(refRange.high) : null;
    const hc = refRange.highCritical ? parseFloat(refRange.highCritical) : null;
    if (lc !== null && v < lc) return "critical_low";
    if (hc !== null && v > hc) return "critical_high";
    if (lo !== null && v < lo) return "low";
    if (hi !== null && v > hi) return "high";
    return "normal";
  }
  if (fallbackNormalRange) {
    const parsed = parseNormalRangeString(fallbackNormalRange);
    if (parsed.low !== null && v < parsed.low) return "low";
    if (parsed.high !== null && v > parsed.high) return "high";
    if (parsed.low !== null || parsed.high !== null) return "normal";
  }
  return "";
}

function ResultsTab({ toast, qc, orders, tests }: any) {
  const [selectedOrderId, setSelectedOrderId] = useState<string>("");
  const [showEntry, setShowEntry] = useState(false);
  const [entrySampleId, setEntrySampleId] = useState<number | null>(null);
  const [entryTestId, setEntryTestId] = useState<number | null>(null);
  const [entryValues, setEntryValues] = useState<{ parameter: string; value: string; unit: string; normalRange: string; flag: string }[]>([]);
  const [showRejectDialog, setShowRejectDialog] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  const { data: orderDetail } = useGetPathOrder(Number(selectedOrderId) || 0, {
    query: { enabled: !!selectedOrderId && selectedOrderId !== "0" } as any,
  });

  const patientId = orderDetail?.patientId;

  const { data: sampleResults } = useListPathResults(
    entrySampleId ? { sampleId: entrySampleId } : { sampleId: 0 },
    { query: { enabled: !!entrySampleId } as any }
  );

  const { data: refRanges } = useListPathReferenceRanges(
    { testId: entryTestId || 0 },
    { query: { enabled: !!entryTestId } as any }
  );

  const { data: deltaData } = useGetPathDeltaCheck(
    entryTestId || 0,
    { patientId: patientId || 0 },
    { query: { enabled: !!entryTestId && !!patientId } as any }
  );

  const createResults = useCreatePathResults();
  const submitResult = useSubmitPathResult();
  const approveResult = useApprovePathResult();
  const rejectResult = useRejectPathResult();
  const rerunResult = useRerunPathResult();

  const processingOrders = orders?.filter((o: any) => ["sample_collected", "processing", "result_entered"].includes(o.status)) || [];

  function openEntry(sampleId: number, testId: number) {
    setEntrySampleId(sampleId);
    setEntryTestId(testId);
    const test = tests?.find((t: any) => t.id === testId);
    if (test?.parameters) {
      setEntryValues(
        test.parameters.map((p: any) => ({
          parameter: p.name,
          value: "",
          unit: p.unit || "",
          normalRange: p.normalRange || "",
          flag: "",
        }))
      );
    } else {
      setEntryValues([{ parameter: test?.name || "Value", value: "", unit: "", normalRange: "", flag: "" }]);
    }
    setShowEntry(true);
  }

  function handleValueChange(index: number, newValue: string) {
    const arr = [...entryValues];
    const ev = arr[index];
    const range = refRanges?.find((r: any) => r.parameter === ev.parameter);
    const flag = clientComputeFlag(newValue, range, ev.normalRange);
    let normalRange = ev.normalRange;
    if (range) {
      const lo = range.low;
      const hi = range.high;
      if (lo && hi) normalRange = `${lo}-${hi}`;
      else if (lo) normalRange = `>${lo}`;
      else if (hi) normalRange = `<${hi}`;
    }
    arr[index] = { ...ev, value: newValue, flag, normalRange, unit: range?.unit || ev.unit };
    setEntryValues(arr);
  }

  function handleSaveResults() {
    if (!entrySampleId || !entryTestId) return;
    createResults.mutate(
      {
        data: {
          sampleId: entrySampleId,
          testId: entryTestId,
          patientId: patientId || undefined,
          results: entryValues.map((v) => ({
            parameter: v.parameter,
            value: v.value,
            unit: v.unit,
            normalRange: v.normalRange,
            flag: v.flag || undefined,
          })),
          enteredBy: "Lab Tech",
        },
      },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/results"] });
          qc.invalidateQueries({ queryKey: ["/api/pathology/orders"] });
          toast({ title: "Results saved (pending review)" });
          setShowEntry(false);
        },
      }
    );
  }

  function handleSubmit(id: number) {
    submitResult.mutate(
      { id, data: { submittedBy: "Lab Tech" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/results"] });
          toast({ title: "Results submitted for pathologist review" });
        },
      }
    );
  }

  function handleApprove(id: number) {
    approveResult.mutate(
      { id, data: { approvedBy: "Pathologist" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/results"] });
          toast({ title: "Result approved" });
        },
      }
    );
  }

  function handleReject() {
    if (!showRejectDialog || !rejectReason.trim()) return;
    rejectResult.mutate(
      { id: showRejectDialog, data: { rejectedReason: rejectReason } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/results"] });
          toast({ title: "Result rejected" });
          setShowRejectDialog(null);
          setRejectReason("");
        },
      }
    );
  }

  function handleRerun(id: number) {
    rerunResult.mutate(
      { id },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/results"] });
          toast({ title: "Re-run created" });
        },
      }
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-3">
        <Select value={selectedOrderId} onValueChange={setSelectedOrderId}>
          <SelectTrigger className="w-72">
            <SelectValue placeholder="Select order to enter results..." />
          </SelectTrigger>
          <SelectContent>
            {processingOrders.map((o: any) => (
              <SelectItem key={o.id} value={o.id.toString()}>
                {o.orderNumber} - {o.patientName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {orderDetail && (
        <div className="space-y-3">
          <div className="text-sm text-muted-foreground">
            Order {orderDetail.orderNumber} | {orderDetail.patientName} | {orderDetail.doctorName}
          </div>
          {orderDetail.tests?.map((t: any) => {
            const sample = orderDetail.samples?.find((s: any) => s.accepted === true);
            return (
              <div key={t.id} className="border rounded-lg p-3 flex items-center justify-between">
                <div>
                  <span className="font-medium text-sm">{t.testName}</span>
                  <Badge variant="outline" className={`ml-2 text-[10px] ${statusColors[t.status] || ""}`}>
                    {t.status?.replace(/_/g, " ") || "pending"}
                  </Badge>
                </div>
                {sample && !["result_entered"].includes(t.status) && (
                  <Button size="sm" onClick={() => openEntry(sample.id, t.testId)}>
                    Enter Results
                  </Button>
                )}
                {sample && t.status === "result_entered" && (
                  <Button variant="outline" size="sm" onClick={() => { setEntrySampleId(sample.id); setEntryTestId(t.testId); }}>
                    View Results
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {!selectedOrderId && (
        <EmptyState icon={Activity} text="Select an order to enter results" sub="Choose a processing order from the dropdown above" />
      )}

      {entrySampleId && sampleResults && sampleResults.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-medium text-muted-foreground">Result Entry -- Two-Level Authorization</p>
            <div className="flex gap-2 text-[10px]">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-500" /> Pending</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-blue-500" /> Submitted</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-500" /> Approved</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-red-500" /> Rejected</span>
            </div>
          </div>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/40 text-xs text-muted-foreground">
                  <th className="text-left py-2 px-3 font-medium">Parameter</th>
                  <th className="text-left py-2 px-3 font-medium">Value</th>
                  <th className="text-left py-2 px-3 font-medium">Unit</th>
                  <th className="text-left py-2 px-3 font-medium">Range</th>
                  <th className="text-left py-2 px-3 font-medium">Flag</th>
                  <th className="text-left py-2 px-3 font-medium">Delta Check</th>
                  <th className="text-left py-2 px-3 font-medium">Status</th>
                  <th className="text-left py-2 px-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {sampleResults.map((r: any) => {
                  const flagStyle = FLAG_STYLES[r.flag] || {};
                  const statusStyle = STATUS_FLOW[r.status] || STATUS_FLOW.pending;
                  const delta = deltaData?.find((d: any) => d.parameter === r.parameter);
                  let deltaDisplay = "--";
                  let deltaWarning = false;
                  if (delta?.previousValue && r.value) {
                    const prev = parseFloat(delta.previousValue);
                    const curr = parseFloat(r.value);
                    if (!isNaN(prev) && !isNaN(curr) && prev !== 0) {
                      const pct = Math.abs(((curr - prev) / prev) * 100);
                      deltaDisplay = `${delta.previousValue} (${pct > 0 ? (curr > prev ? "+" : "") : ""}${pct.toFixed(1)}%)`;
                      if (delta.thresholdPct && pct > delta.thresholdPct) deltaWarning = true;
                    }
                  } else if (delta?.previousValue) {
                    deltaDisplay = `prev: ${delta.previousValue}`;
                  }
                  return (
                    <tr key={r.id} className={`border-t ${r.status === "rejected" ? "bg-red-50/30" : ""} ${r.rerunOf ? "bg-amber-50/30" : ""}`}>
                      <td className="py-2 px-3 font-medium">
                        {r.parameter}
                        {r.rerunOf && <span className="text-[10px] text-amber-600 ml-1">(re-run)</span>}
                      </td>
                      <td className="py-2 px-3 font-mono">{r.value || "--"}</td>
                      <td className="py-2 px-3 text-xs text-muted-foreground">{r.unit || "--"}</td>
                      <td className="py-2 px-3 text-xs text-muted-foreground">{r.normalRange || "--"}</td>
                      <td className="py-2 px-3">
                        {r.flag && flagStyle.label && (
                          <Badge variant="outline" className={`text-[10px] font-semibold ${flagStyle.bg} ${flagStyle.text} border-0`}>
                            {flagStyle.label}
                          </Badge>
                        )}
                      </td>
                      <td className="py-2 px-3">
                        <span className={`text-xs ${deltaWarning ? "text-red-600 font-semibold" : "text-muted-foreground"}`}>
                          {deltaDisplay}
                          {deltaWarning && " !"}
                        </span>
                      </td>
                      <td className="py-2 px-3">
                        <Badge variant="outline" className={`text-[10px] border-0 ${statusStyle.bg} ${statusStyle.text}`}>
                          {statusStyle.label}
                        </Badge>
                        {r.rejectedReason && (
                          <p className="text-[10px] text-red-600 mt-0.5 truncate max-w-[120px]" title={r.rejectedReason}>{r.rejectedReason}</p>
                        )}
                      </td>
                      <td className="py-2 px-3">
                        <div className="flex gap-1">
                          {r.status === "pending" && (
                            <Button variant="outline" size="sm" className="text-xs h-7" onClick={() => handleSubmit(r.id)}>
                              Submit
                            </Button>
                          )}
                          {r.status === "submitted" && (
                            <>
                              <Button variant="default" size="sm" className="text-xs h-7 bg-emerald-600 hover:bg-emerald-700" onClick={() => handleApprove(r.id)}>
                                Approve
                              </Button>
                              <Button variant="outline" size="sm" className="text-xs h-7 text-red-600 border-red-200 hover:bg-red-50" onClick={() => setShowRejectDialog(r.id)}>
                                Reject
                              </Button>
                            </>
                          )}
                          {r.status === "rejected" && (
                            <Button variant="outline" size="sm" className="text-xs h-7" onClick={() => handleRerun(r.id)}>
                              Re-run
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Dialog open={showEntry} onOpenChange={setShowEntry}>
        <DialogContent className="max-w-3xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Enter Results</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-2">
            {entryValues.map((ev, i) => {
              const range = refRanges?.find((r: any) => r.parameter === ev.parameter);
              const flagStyle = FLAG_STYLES[ev.flag] || {};
              const delta = deltaData?.find((d: any) => d.parameter === ev.parameter);
              return (
                <div key={i} className="grid grid-cols-6 gap-2 items-end">
                  <div>
                    <Label className="text-[10px]">Parameter</Label>
                    <Input value={ev.parameter} disabled className="text-xs h-8" />
                  </div>
                  <div>
                    <Label className="text-[10px]">Value</Label>
                    <Input
                      value={ev.value}
                      onChange={(e) => handleValueChange(i, e.target.value)}
                      className={`text-xs h-8 font-mono ${ev.flag && ev.flag !== "normal" ? "border-red-300 bg-red-50/50" : ""}`}
                    />
                  </div>
                  <div>
                    <Label className="text-[10px]">Unit</Label>
                    <Input value={ev.unit} disabled className="text-xs h-8" />
                  </div>
                  <div>
                    <Label className="text-[10px]">Range</Label>
                    <Input value={ev.normalRange} disabled className="text-xs h-8" />
                  </div>
                  <div>
                    <Label className="text-[10px]">Flag</Label>
                    <div className={`h-8 flex items-center px-2 rounded-md border text-xs font-semibold ${flagStyle.bg || "bg-gray-50"} ${flagStyle.text || "text-gray-500"}`}>
                      {flagStyle.label || "--"}
                    </div>
                  </div>
                  <div>
                    <Label className="text-[10px]">Previous</Label>
                    <div className="h-8 flex items-center px-2 rounded-md border bg-gray-50 text-xs text-muted-foreground">
                      {delta?.previousValue || "--"}
                    </div>
                  </div>
                </div>
              );
            })}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setShowEntry(false)}>Cancel</Button>
              <Button onClick={handleSaveResults} disabled={createResults.isPending}>
                {createResults.isPending ? "Saving..." : "Save Results"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!showRejectDialog} onOpenChange={() => { setShowRejectDialog(null); setRejectReason(""); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reject Result</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-2">
            <div>
              <Label>Reason for Rejection</Label>
              <Textarea
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Enter reason for rejecting this result..."
                className="mt-1"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => { setShowRejectDialog(null); setRejectReason(""); }}>Cancel</Button>
              <Button variant="destructive" onClick={handleReject} disabled={!rejectReason.trim()}>
                Reject
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CatalogTab({ toast, qc, tests }: any) {
  const [search, setSearch] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDept, setNewDept] = useState("");
  const [newTube, setNewTube] = useState("");
  const [newTat, setNewTat] = useState("60");
  const [newPrice, setNewPrice] = useState("");

  const createTest = useCreatePathTestMaster();
  const updateTest = useUpdatePathTestMaster();

  const filtered = tests?.filter(
    (t: any) =>
      t.name.toLowerCase().includes(search.toLowerCase()) ||
      t.department.toLowerCase().includes(search.toLowerCase())
  );

  const departments = [...new Set((tests || []).map((t: any) => t.department))];

  function handleAdd() {
    if (!newName || !newDept) {
      toast({ title: "Name and department are required", variant: "destructive" });
      return;
    }
    createTest.mutate(
      {
        data: {
          name: newName,
          department: newDept,
          tubeColour: newTube || null,
          tatMinutes: Number(newTat) || 60,
          price: newPrice || "0.00",
        },
      },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/test-master"] });
          toast({ title: "Test added to catalog" });
          setShowAdd(false);
          setNewName("");
          setNewDept("");
          setNewTube("");
          setNewTat("60");
          setNewPrice("");
        },
      }
    );
  }

  function handleToggleActive(id: number, current: boolean) {
    updateTest.mutate(
      { id, data: { isActive: !current } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/test-master"] });
          toast({ title: current ? "Test deactivated" : "Test activated" });
        },
      }
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="relative max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search tests..."
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Button size="sm" onClick={() => setShowAdd(true)}>
          <Plus className="h-4 w-4 mr-1" />
          Add Test
        </Button>
      </div>

      {departments.map((dept) => {
        const deptTests = filtered?.filter((t: any) => t.department === dept);
        if (!deptTests || deptTests.length === 0) return null;
        return (
          <div key={dept as string}>
            <h3 className="text-xs font-semibold mb-2 uppercase tracking-wider text-muted-foreground">{dept as string}</h3>
            <div className="border rounded-lg overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-muted/40 text-xs text-muted-foreground">
                    <th className="text-left py-2 px-3 font-medium">Name</th>
                    <th className="text-left py-2 px-3 font-medium">Tube</th>
                    <th className="text-left py-2 px-3 font-medium">TAT (min)</th>
                    <th className="text-left py-2 px-3 font-medium">Parameters</th>
                    <th className="text-right py-2 px-3 font-medium">Price</th>
                    <th className="text-center py-2 px-3 font-medium">Active</th>
                  </tr>
                </thead>
                <tbody>
                  {deptTests.map((test: any) => (
                    <tr key={test.id} className="border-t hover:bg-muted/20">
                      <td className="py-2 px-3 font-medium">{test.name}</td>
                      <td className="py-2 px-3"><TubeIndicator colour={test.tubeColour} /></td>
                      <td className="py-2 px-3">{test.tatMinutes}</td>
                      <td className="py-2 px-3 text-xs">{test.parameters?.length || 0}</td>
                      <td className="py-2 px-3 text-right font-medium">{test.price}</td>
                      <td className="py-2 px-3 text-center">
                        <Button
                          variant="ghost"
                          size="sm"
                          className={`text-xs h-7 ${test.isActive ? "text-green-600" : "text-red-600"}`}
                          onClick={() => handleToggleActive(test.id, test.isActive)}
                        >
                          {test.isActive ? "Active" : "Inactive"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Test to Catalog</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-2">
            <div className="space-y-1">
              <Label className="text-xs">Test Name</Label>
              <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Serum Creatinine" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Department</Label>
              <Input value={newDept} onChange={(e) => setNewDept(e.target.value)} placeholder="e.g. Biochemistry" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Tube Colour</Label>
                <Input value={newTube} onChange={(e) => setNewTube(e.target.value)} placeholder="e.g. Red" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">TAT (minutes)</Label>
                <Input type="number" value={newTat} onChange={(e) => setNewTat(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Price</Label>
                <Input value={newPrice} onChange={(e) => setNewPrice(e.target.value)} placeholder="0.00" />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={handleAdd} disabled={createTest.isPending}>Add Test</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function BillingTab({ toast, qc, billing, orders }: any) {
  const [showCreate, setShowCreate] = useState(false);
  const [billOrderId, setBillOrderId] = useState("");
  const [billTotal, setBillTotal] = useState("");
  const [billDiscount, setBillDiscount] = useState("0");
  const [billPayment, setBillPayment] = useState("cash");

  const createBill = useCreatePathBill();
  const updateBill = useUpdatePathBill();

  function handleCreate() {
    if (!billOrderId || !billTotal) {
      toast({ title: "Order and total are required", variant: "destructive" });
      return;
    }
    createBill.mutate(
      { data: { orderId: Number(billOrderId), total: billTotal, discount: billDiscount, paymentMode: billPayment } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/billing"] });
          toast({ title: "Bill created" });
          setShowCreate(false);
        },
      }
    );
  }

  function handleMarkPaid(id: number, total: string) {
    updateBill.mutate(
      { id, data: { paid: total, status: "paid" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/billing"] });
          toast({ title: "Bill marked as paid" });
        },
      }
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button size="sm" onClick={() => setShowCreate(true)}>
          <Plus className="h-4 w-4 mr-1" />
          New Bill
        </Button>
      </div>

      {!billing || billing.length === 0 ? (
        <EmptyState icon={Receipt} text="No bills yet" sub="Generate a bill from a completed order" />
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/40 text-xs text-muted-foreground">
                <th className="text-left py-2.5 px-3 font-medium">Bill #</th>
                <th className="text-left py-2.5 px-3 font-medium">Order</th>
                <th className="text-right py-2.5 px-3 font-medium">Total</th>
                <th className="text-right py-2.5 px-3 font-medium">Discount</th>
                <th className="text-right py-2.5 px-3 font-medium">Paid</th>
                <th className="text-left py-2.5 px-3 font-medium">Mode</th>
                <th className="text-left py-2.5 px-3 font-medium">Status</th>
                <th className="text-left py-2.5 px-3 font-medium">Date</th>
                <th className="text-left py-2.5 px-3 font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {billing.map((b: any) => (
                <tr key={b.id} className="border-t hover:bg-muted/20">
                  <td className="py-2.5 px-3 font-mono text-xs">{b.billNumber}</td>
                  <td className="py-2.5 px-3 text-xs">Order #{b.orderId}</td>
                  <td className="py-2.5 px-3 text-right font-medium">{b.total}</td>
                  <td className="py-2.5 px-3 text-right">{b.discount}</td>
                  <td className="py-2.5 px-3 text-right">{b.paid}</td>
                  <td className="py-2.5 px-3">{b.paymentMode || "--"}</td>
                  <td className="py-2.5 px-3">
                    <Badge variant="outline" className={`text-[10px] ${statusColors[b.status] || ""}`}>
                      {b.status}
                    </Badge>
                  </td>
                  <td className="py-2.5 px-3 text-xs">{fmt(b.createdAt)}</td>
                  <td className="py-2.5 px-3">
                    {b.status !== "paid" && (
                      <Button variant="outline" size="sm" className="text-xs h-7" onClick={() => handleMarkPaid(b.id, b.total)}>
                        Mark Paid
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Generate Bill</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-2">
            <div className="space-y-1">
              <Label className="text-xs">Order</Label>
              <Select value={billOrderId} onValueChange={setBillOrderId}>
                <SelectTrigger><SelectValue placeholder="Select order" /></SelectTrigger>
                <SelectContent>
                  {orders?.map((o: any) => (
                    <SelectItem key={o.id} value={o.id.toString()}>
                      {o.orderNumber} - {o.patientName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Total</Label>
                <Input value={billTotal} onChange={(e) => setBillTotal(e.target.value)} placeholder="0.00" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Discount</Label>
                <Input value={billDiscount} onChange={(e) => setBillDiscount(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Payment Mode</Label>
                <Select value={billPayment} onValueChange={setBillPayment}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="card">Card</SelectItem>
                    <SelectItem value="upi">UPI</SelectItem>
                    <SelectItem value="insurance">Insurance</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button onClick={handleCreate} disabled={createBill.isPending}>Generate Bill</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReportsTab({ toast, qc, reports, orders }: any) {
  const [showCreate, setShowCreate] = useState(false);
  const [reportOrderId, setReportOrderId] = useState("");
  const [dispatchVia, setDispatchVia] = useState("print");

  const createReport = useCreatePathReport();
  const regenerate = useRegeneratePathReport();

  function handleCreate() {
    if (!reportOrderId) {
      toast({ title: "Select an order", variant: "destructive" });
      return;
    }
    createReport.mutate(
      { data: { orderId: Number(reportOrderId), dispatchedVia: dispatchVia } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/reports"] });
          qc.invalidateQueries({ queryKey: ["/api/pathology/orders"] });
          toast({ title: "Report dispatched" });
          setShowCreate(false);
        },
      }
    );
  }

  function handleRegenerate(id: number) {
    regenerate.mutate(
      { id },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/reports"] });
          toast({ title: "Report regenerated" });
        },
        onError: () => {
          toast({ title: "Failed to regenerate report", variant: "destructive" });
        },
      }
    );
  }

  function openPdf(url: string) {
    window.open(url, "_blank");
  }

  const autoReports = reports?.filter((r: any) => r.pdfUrl) || [];
  const manualReports = reports?.filter((r: any) => !r.pdfUrl) || [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          PDF reports are auto-generated when all parameters of a test are approved by a pathologist.
        </p>
        <Button size="sm" onClick={() => setShowCreate(true)}>
          <Plus className="h-4 w-4 mr-1" />
          Dispatch Report
        </Button>
      </div>

      {!reports || reports.length === 0 ? (
        <EmptyState icon={FileText} text="No reports yet" sub="PDF reports are auto-generated after pathologist approval of all parameters in a test" />
      ) : (
        <>
          {autoReports.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-foreground mb-2 flex items-center gap-1">
                <FileText className="h-3.5 w-3.5" />
                Generated Reports ({autoReports.length})
              </p>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-muted/40 text-xs text-muted-foreground">
                      <th className="text-left py-2.5 px-3 font-medium">Report ID</th>
                      <th className="text-left py-2.5 px-3 font-medium">Order</th>
                      <th className="text-left py-2.5 px-3 font-medium">Method</th>
                      <th className="text-left py-2.5 px-3 font-medium">Generated</th>
                      <th className="text-left py-2.5 px-3 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {autoReports.map((r: any) => (
                      <tr key={r.id} className="border-t hover:bg-muted/20">
                        <td className="py-2.5 px-3 font-mono text-xs">RPT-{String(r.id).padStart(5, "0")}</td>
                        <td className="py-2.5 px-3 text-xs">
                          {orders?.find((o: any) => o.id === r.orderId)?.orderNumber || `Order #${r.orderId}`}
                          <span className="ml-1.5 text-muted-foreground">
                            {orders?.find((o: any) => o.id === r.orderId)?.patientName || ""}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <Badge variant="outline" className="text-[10px]">
                            {r.dispatchedVia === "auto" ? "Auto-generated" : r.dispatchedVia || "--"}
                          </Badge>
                        </td>
                        <td className="py-2.5 px-3 text-xs">{fmt(r.dispatchedAt)}</td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-1">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              onClick={() => openPdf(r.pdfUrl)}
                            >
                              <ExternalLink className="h-3 w-3 mr-1" />
                              View PDF
                            </Button>
                            <a
                              href={r.pdfUrl}
                              download
                              className="inline-flex items-center justify-center h-7 px-2 text-xs border rounded-md hover:bg-muted/40"
                            >
                              <Download className="h-3 w-3" />
                            </a>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 w-7 p-0"
                              onClick={() => handleRegenerate(r.id)}
                              disabled={regenerate.isPending}
                              title="Regenerate PDF"
                            >
                              <RefreshCw className={`h-3 w-3 ${regenerate.isPending ? "animate-spin" : ""}`} />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {manualReports.length > 0 && (
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-2">
                Dispatched Reports ({manualReports.length})
              </p>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-muted/40 text-xs text-muted-foreground">
                      <th className="text-left py-2.5 px-3 font-medium">Report ID</th>
                      <th className="text-left py-2.5 px-3 font-medium">Order</th>
                      <th className="text-left py-2.5 px-3 font-medium">Dispatched Via</th>
                      <th className="text-left py-2.5 px-3 font-medium">Dispatched At</th>
                      <th className="text-left py-2.5 px-3 font-medium">Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {manualReports.map((r: any) => (
                      <tr key={r.id} className="border-t hover:bg-muted/20">
                        <td className="py-2.5 px-3 font-mono text-xs">RPT-{String(r.id).padStart(5, "0")}</td>
                        <td className="py-2.5 px-3 text-xs">Order #{r.orderId}</td>
                        <td className="py-2.5 px-3">{r.dispatchedVia || "--"}</td>
                        <td className="py-2.5 px-3 text-xs">{fmt(r.dispatchedAt)}</td>
                        <td className="py-2.5 px-3 text-xs">{fmt(r.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Dispatch Report</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-2">
            <div className="space-y-1">
              <Label className="text-xs">Order</Label>
              <Select value={reportOrderId} onValueChange={setReportOrderId}>
                <SelectTrigger><SelectValue placeholder="Select completed order" /></SelectTrigger>
                <SelectContent>
                  {orders?.filter((o: any) => ["processing", "sample_collected"].includes(o.status)).map((o: any) => (
                    <SelectItem key={o.id} value={o.id.toString()}>
                      {o.orderNumber} - {o.patientName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Dispatch Via</Label>
              <Select value={dispatchVia} onValueChange={setDispatchVia}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="print">Print</SelectItem>
                  <SelectItem value="email">Email</SelectItem>
                  <SelectItem value="sms">SMS</SelectItem>
                  <SelectItem value="whatsapp">WhatsApp</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button onClick={handleCreate} disabled={createReport.isPending}>Dispatch</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <LabReportsSection />
    </div>
  );
}

function LabReportsSection() {
  const [searchTerm, setSearchTerm] = useState("");
  const { data: labReports, isLoading } = useListLabReports();

  const filteredReports = labReports?.filter(report =>
    report.patientName?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    report.testName.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "completed": return <Badge className="bg-green-50 text-green-700 border-green-200 text-[10px]">Completed</Badge>;
      case "processing": return <Badge className="bg-amber-50 text-amber-700 border-amber-200 text-[10px]">Processing</Badge>;
      default: return <Badge variant="secondary" className="text-[10px]">Pending</Badge>;
    }
  };

  return (
    <div className="mt-6 border-t pt-4">
      <div className="flex items-center justify-between mb-3">
        <p className="text-xs font-semibold text-foreground flex items-center gap-1">
          <FlaskConical className="h-3.5 w-3.5" />
          Lab Reports (Legacy)
        </p>
        <div className="relative w-64">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            placeholder="Search by patient or test..."
            className="pl-8 h-8 text-xs"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-muted/40 text-xs text-muted-foreground">
              <th className="text-left py-2.5 px-3 font-medium">Test ID</th>
              <th className="text-left py-2.5 px-3 font-medium">Patient</th>
              <th className="text-left py-2.5 px-3 font-medium">Test Name</th>
              <th className="text-left py-2.5 px-3 font-medium">Category</th>
              <th className="text-left py-2.5 px-3 font-medium">Ordered By</th>
              <th className="text-left py-2.5 px-3 font-medium">Date</th>
              <th className="text-left py-2.5 px-3 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              Array.from({ length: 3 }).map((_, i) => (
                <tr key={i} className="border-t">
                  {Array.from({ length: 7 }).map((_, j) => (
                    <td key={j} className="py-2.5 px-3">
                      <div className="h-4 w-20 rounded bg-muted animate-pulse" />
                    </td>
                  ))}
                </tr>
              ))
            ) : filteredReports?.length === 0 ? (
              <tr>
                <td colSpan={7} className="h-16 text-center text-xs text-muted-foreground">
                  No lab reports found.
                </td>
              </tr>
            ) : (
              filteredReports?.map((report) => (
                <tr key={report.id} className="border-t hover:bg-muted/20">
                  <td className="py-2.5 px-3 font-mono text-xs">LAB-{report.id}</td>
                  <td className="py-2.5 px-3 text-xs font-medium">{report.patientName}</td>
                  <td className="py-2.5 px-3 text-xs">{report.testName}</td>
                  <td className="py-2.5 px-3">
                    <Badge variant="outline" className="text-[10px]">{report.testCategory}</Badge>
                  </td>
                  <td className="py-2.5 px-3 text-xs">Dr. {report.doctorName}</td>
                  <td className="py-2.5 px-3 text-xs">{format(new Date(report.orderedAt), "MMM d, yyyy")}</td>
                  <td className="py-2.5 px-3">{getStatusBadge(report.status)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function autoQcResult(mean: string, sd: string, actual: string): string {
  const m = parseFloat(mean);
  const s = parseFloat(sd);
  const a = parseFloat(actual);
  if (isNaN(m) || isNaN(s) || isNaN(a) || s <= 0) return "";
  const z = Math.abs((a - m) / s);
  if (z <= 2) return "pass";
  return "fail";
}

function QcTab({ toast, qc, qcLog, tests }: any) {
  const [showAdd, setShowAdd] = useState(false);
  const [qcTestId, setQcTestId] = useState("");
  const [qcBatchId, setQcBatchId] = useState("");
  const [qcLevel, setQcLevel] = useState("");
  const [qcParameter, setQcParameter] = useState("");
  const [qcLot, setQcLot] = useState("");
  const [qcMean, setQcMean] = useState("");
  const [qcSd, setQcSd] = useState("");
  const [qcExpected, setQcExpected] = useState("");
  const [qcActual, setQcActual] = useState("");
  const [qcPass, setQcPass] = useState("");

  const createQc = useCreatePathQcLog();

  function handleActualChange(val: string) {
    setQcActual(val);
    const result = autoQcResult(qcMean, qcSd, val);
    if (result) {
      setQcPass(result);
      if (qcMean && qcSd) {
        const m = parseFloat(qcMean);
        const s = parseFloat(qcSd);
        setQcExpected(`${(m - 2 * s).toFixed(2)} - ${(m + 2 * s).toFixed(2)}`);
      }
    }
  }

  function handleAdd() {
    if (!qcTestId) {
      toast({ title: "Select a test", variant: "destructive" });
      return;
    }
    createQc.mutate(
      {
        data: {
          testId: Number(qcTestId),
          batchId: qcBatchId || undefined,
          controlLevel: qcLevel || undefined,
          controlLot: qcLot || undefined,
          parameter: qcParameter || undefined,
          expectedMean: qcMean ? Number(qcMean) : undefined,
          expectedSd: qcSd ? Number(qcSd) : undefined,
          expectedRange: qcExpected || undefined,
          actualValue: qcActual || undefined,
          passFail: qcPass || undefined,
          loggedBy: "QC Supervisor",
        },
      },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/qc-log"] });
          toast({ title: "QC entry logged" });
          setShowAdd(false);
          setQcBatchId(""); setQcLevel(""); setQcParameter(""); setQcLot("");
          setQcMean(""); setQcSd(""); setQcExpected(""); setQcActual(""); setQcPass("");
        },
      }
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button size="sm" onClick={() => setShowAdd(true)}>
          <Plus className="h-4 w-4 mr-1" />
          Log QC Entry
        </Button>
      </div>

      {!qcLog || qcLog.length === 0 ? (
        <EmptyState icon={Shield} text="No QC entries" sub="Log quality control checks for instruments and reagents" />
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/40 text-xs text-muted-foreground">
                <th className="text-left py-2.5 px-3 font-medium">Batch</th>
                <th className="text-left py-2.5 px-3 font-medium">Test</th>
                <th className="text-left py-2.5 px-3 font-medium">Parameter</th>
                <th className="text-left py-2.5 px-3 font-medium">Level</th>
                <th className="text-left py-2.5 px-3 font-medium">Lot</th>
                <th className="text-left py-2.5 px-3 font-medium">Expected</th>
                <th className="text-left py-2.5 px-3 font-medium">Actual</th>
                <th className="text-left py-2.5 px-3 font-medium">Result</th>
                <th className="text-left py-2.5 px-3 font-medium">Logged By</th>
                <th className="text-left py-2.5 px-3 font-medium">Date</th>
              </tr>
            </thead>
            <tbody>
              {qcLog.map((entry: any) => (
                <tr key={entry.id} className={`border-t hover:bg-muted/20 ${entry.passFail === "fail" ? "bg-red-50/30" : ""}`}>
                  <td className="py-2.5 px-3 text-xs font-mono">{entry.batchId || "--"}</td>
                  <td className="py-2.5 px-3 font-medium">{entry.testName || `Test #${entry.testId}`}</td>
                  <td className="py-2.5 px-3 text-xs">{entry.parameter || "--"}</td>
                  <td className="py-2.5 px-3 text-xs">{entry.controlLevel || "--"}</td>
                  <td className="py-2.5 px-3 text-xs">{entry.controlLot || "--"}</td>
                  <td className="py-2.5 px-3 text-xs">{entry.expectedRange || "--"}</td>
                  <td className="py-2.5 px-3 text-xs font-mono">{entry.actualValue || "--"}</td>
                  <td className="py-2.5 px-3">
                    <Badge variant="outline" className={`text-[10px] border-0 ${entry.passFail === "pass" ? "bg-emerald-50 text-emerald-700" : entry.passFail === "fail" ? "bg-red-50 text-red-700" : ""}`}>
                      {entry.passFail || "--"}
                    </Badge>
                  </td>
                  <td className="py-2.5 px-3 text-xs">{entry.loggedBy || "--"}</td>
                  <td className="py-2.5 px-3 text-xs">{fmt(entry.loggedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Log QC Entry</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-2">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Test</Label>
                <Select value={qcTestId} onValueChange={setQcTestId}>
                  <SelectTrigger><SelectValue placeholder="Select test" /></SelectTrigger>
                  <SelectContent>
                    {tests?.map((t: any) => (
                      <SelectItem key={t.id} value={t.id.toString()}>{t.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Batch ID</Label>
                <Input value={qcBatchId} onChange={(e) => setQcBatchId(e.target.value)} placeholder="e.g. B-2026-0405" />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Control Level</Label>
                <Select value={qcLevel} onValueChange={setQcLevel}>
                  <SelectTrigger><SelectValue placeholder="Level" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Level 1">Level 1 (Low)</SelectItem>
                    <SelectItem value="Level 2">Level 2 (Normal)</SelectItem>
                    <SelectItem value="Level 3">Level 3 (High)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Parameter</Label>
                <Input value={qcParameter} onChange={(e) => setQcParameter(e.target.value)} placeholder="e.g. Hemoglobin" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Control Lot #</Label>
                <Input value={qcLot} onChange={(e) => setQcLot(e.target.value)} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Expected Mean</Label>
                <Input type="number" step="0.01" value={qcMean} onChange={(e) => setQcMean(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Expected SD</Label>
                <Input type="number" step="0.01" value={qcSd} onChange={(e) => setQcSd(e.target.value)} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Actual Value</Label>
                <Input type="number" step="0.01" value={qcActual} onChange={(e) => handleActualChange(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Result</Label>
                <div className={`h-9 flex items-center px-3 rounded-md border text-sm font-semibold ${qcPass === "pass" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : qcPass === "fail" ? "bg-red-50 text-red-700 border-red-200" : "bg-gray-50 text-gray-400"}`}>
                  {qcPass ? qcPass.toUpperCase() : "Enter values"}
                </div>
              </div>
            </div>
            {qcExpected && (
              <p className="text-[10px] text-muted-foreground">Acceptable range (Mean +/- 2SD): {qcExpected}</p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={handleAdd} disabled={createQc.isPending}>Log Entry</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TatReportTab({ toast, qc }: any) {
  const { data: summary, isLoading } = useGetPathTatSummary();
  const breachCheck = useCheckPathTatBreaches();
  const [activeView, setActiveView] = useState<"overview" | "byTest" | "byTechnician" | "byDepartment">("overview");

  const handleBreachCheck = () => {
    breachCheck.mutate(undefined as any, {
      onSuccess: (data: any) => {
        qc.invalidateQueries({ queryKey: ["/api/pathology/tat-summary"] });
        qc.invalidateQueries({ queryKey: ["/api/dashboard/activity-log"] });
        toast({
          title: data.breachedCount > 0
            ? `${data.breachedCount} TAT breach(es) detected and logged`
            : "No TAT breaches detected",
        });
      },
      onError: () => {
        toast({ title: "Failed to run breach check", variant: "destructive" });
      },
    });
  };

  if (isLoading) return <p className="text-center py-12 text-muted-foreground">Loading TAT report...</p>;

  const ov: { totalSamples?: number; onTime?: number; atRisk?: number; breached?: number } = summary?.overview || { totalSamples: 0, onTime: 0, atRisk: 0, breached: 0 };
  const compliancePct = (ov.totalSamples ?? 0) > 0 ? Math.round(((ov.onTime || 0) / (ov.totalSamples || 1)) * 100) : 100;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Turnaround Time Report</h3>
        <Button size="sm" variant="outline" onClick={handleBreachCheck} disabled={breachCheck.isPending}>
          <AlertTriangle className="h-3.5 w-3.5 mr-1.5" />
          {breachCheck.isPending ? "Checking..." : "Run Breach Check"}
        </Button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <Card className="border-l-4 border-l-blue-500">
          <CardContent className="p-4">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Total Samples</p>
            <p className="text-2xl font-bold mt-1">{ov.totalSamples}</p>
          </CardContent>
        </Card>
        <Card className="border-l-4 border-l-emerald-500">
          <CardContent className="p-4">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wider">On Time</p>
            <p className="text-2xl font-bold mt-1 text-emerald-600">{ov.onTime}</p>
          </CardContent>
        </Card>
        <Card className="border-l-4 border-l-amber-500">
          <CardContent className="p-4">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wider">At Risk</p>
            <p className="text-2xl font-bold mt-1 text-amber-600">{ov.atRisk}</p>
          </CardContent>
        </Card>
        <Card className="border-l-4 border-l-red-500">
          <CardContent className="p-4">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Breached</p>
            <p className="text-2xl font-bold mt-1 text-red-600">{ov.breached}</p>
          </CardContent>
        </Card>
        <Card className="border-l-4 border-l-indigo-500">
          <CardContent className="p-4">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Compliance</p>
            <div className="flex items-baseline gap-1 mt-1">
              <p className={`text-2xl font-bold ${compliancePct >= 90 ? "text-emerald-600" : compliancePct >= 70 ? "text-amber-600" : "text-red-600"}`}>{compliancePct}%</p>
              <TrendingUp className="h-3.5 w-3.5 text-muted-foreground" />
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="flex gap-2 border-b">
        {(["overview", "byTest", "byTechnician", "byDepartment"] as const).map((v) => (
          <button
            key={v}
            onClick={() => setActiveView(v)}
            className={`px-3 py-2 text-sm font-medium border-b-2 transition-colors ${activeView === v ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            {v === "overview" ? "Overview" : v === "byTest" ? "By Test" : v === "byTechnician" ? "By Technician" : "By Department"}
          </button>
        ))}
      </div>

      {activeView === "overview" && (
        <div className="space-y-3">
          <div className="h-8 w-full bg-gray-100 rounded-full overflow-hidden flex">
            {(ov.totalSamples ?? 0) > 0 && (
              <>
                <div className="h-full bg-emerald-500 transition-all" style={{ width: `${((ov.onTime || 0) / (ov.totalSamples || 1)) * 100}%` }} />
                <div className="h-full bg-amber-400 transition-all" style={{ width: `${((ov.atRisk || 0) / (ov.totalSamples || 1)) * 100}%` }} />
                <div className="h-full bg-red-500 transition-all" style={{ width: `${((ov.breached || 0) / (ov.totalSamples || 1)) * 100}%` }} />
              </>
            )}
          </div>
          <div className="flex gap-6 text-xs">
            <div className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> On Time ({ov.onTime})</div>
            <div className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-amber-400" /> At Risk ({ov.atRisk})</div>
            <div className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-red-500" /> Breached ({ov.breached})</div>
          </div>
        </div>
      )}

      {activeView === "byTest" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50 border-b">
                <th className="text-left px-3 py-2.5 font-medium">Test</th>
                <th className="text-left px-3 py-2.5 font-medium">Department</th>
                <th className="text-right px-3 py-2.5 font-medium">Target (min)</th>
                <th className="text-right px-3 py-2.5 font-medium">Avg TAT (min)</th>
                <th className="text-right px-3 py-2.5 font-medium">Total</th>
                <th className="text-right px-3 py-2.5 font-medium">Breached</th>
                <th className="text-right px-3 py-2.5 font-medium">Compliance</th>
              </tr>
            </thead>
            <tbody>
              {(summary?.byTest || []).map((row: any, i: number) => (
                <tr key={i} className="border-b last:border-0 hover:bg-muted/30">
                  <td className="px-3 py-2.5 font-medium">{row.testName}</td>
                  <td className="px-3 py-2.5 text-muted-foreground">{row.department}</td>
                  <td className="px-3 py-2.5 text-right">{row.tatTarget}</td>
                  <td className={`px-3 py-2.5 text-right font-mono ${row.avgTat > row.tatTarget ? "text-red-600 font-semibold" : "text-emerald-600"}`}>{row.avgTat}</td>
                  <td className="px-3 py-2.5 text-right">{row.total}</td>
                  <td className="px-3 py-2.5 text-right">{row.breached > 0 ? <span className="text-red-600 font-semibold">{row.breached}</span> : "0"}</td>
                  <td className="px-3 py-2.5 text-right">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${row.compliancePct >= 90 ? "bg-emerald-100 text-emerald-700" : row.compliancePct >= 70 ? "bg-amber-100 text-amber-700" : "bg-red-100 text-red-700"}`}>
                      {row.compliancePct}%
                    </span>
                  </td>
                </tr>
              ))}
              {(summary?.byTest || []).length === 0 && (
                <tr><td colSpan={7} className="text-center py-8 text-muted-foreground">No data available</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {activeView === "byTechnician" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50 border-b">
                <th className="text-left px-3 py-2.5 font-medium">Technician</th>
                <th className="text-right px-3 py-2.5 font-medium">Avg TAT (min)</th>
                <th className="text-right px-3 py-2.5 font-medium">Total</th>
                <th className="text-right px-3 py-2.5 font-medium">Breached</th>
                <th className="text-right px-3 py-2.5 font-medium">Compliance</th>
              </tr>
            </thead>
            <tbody>
              {(summary?.byTechnician || []).map((row: any, i: number) => (
                <tr key={i} className="border-b last:border-0 hover:bg-muted/30">
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-1.5">
                      <User className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="font-medium">{row.technician}</span>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">{row.avgTat}</td>
                  <td className="px-3 py-2.5 text-right">{row.total}</td>
                  <td className="px-3 py-2.5 text-right">{row.breached > 0 ? <span className="text-red-600 font-semibold">{row.breached}</span> : "0"}</td>
                  <td className="px-3 py-2.5 text-right">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${row.compliancePct >= 90 ? "bg-emerald-100 text-emerald-700" : row.compliancePct >= 70 ? "bg-amber-100 text-amber-700" : "bg-red-100 text-red-700"}`}>
                      {row.compliancePct}%
                    </span>
                  </td>
                </tr>
              ))}
              {(summary?.byTechnician || []).length === 0 && (
                <tr><td colSpan={5} className="text-center py-8 text-muted-foreground">No data available</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {activeView === "byDepartment" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50 border-b">
                <th className="text-left px-3 py-2.5 font-medium">Department</th>
                <th className="text-right px-3 py-2.5 font-medium">Avg TAT (min)</th>
                <th className="text-right px-3 py-2.5 font-medium">Total</th>
                <th className="text-right px-3 py-2.5 font-medium">Breached</th>
                <th className="text-right px-3 py-2.5 font-medium">Compliance</th>
              </tr>
            </thead>
            <tbody>
              {(summary?.byDepartment || []).map((row: any, i: number) => (
                <tr key={i} className="border-b last:border-0 hover:bg-muted/30">
                  <td className="px-3 py-2.5 font-medium">{row.department}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{row.avgTat}</td>
                  <td className="px-3 py-2.5 text-right">{row.total}</td>
                  <td className="px-3 py-2.5 text-right">{row.breached > 0 ? <span className="text-red-600 font-semibold">{row.breached}</span> : "0"}</td>
                  <td className="px-3 py-2.5 text-right">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${row.compliancePct >= 90 ? "bg-emerald-100 text-emerald-700" : row.compliancePct >= 70 ? "bg-amber-100 text-amber-700" : "bg-red-100 text-red-700"}`}>
                      {row.compliancePct}%
                    </span>
                  </td>
                </tr>
              ))}
              {(summary?.byDepartment || []).length === 0 && (
                <tr><td colSpan={5} className="text-center py-8 text-muted-foreground">No data available</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function AlertsTab({ toast, qc, alerts }: any) {
  const acknowledge = useAcknowledgePathCriticalAlert();

  function handleAcknowledge(id: number) {
    acknowledge.mutate(
      { id, data: { acknowledgedBy: "Pathologist" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["/api/pathology/critical-alerts"] });
          qc.invalidateQueries({ queryKey: ["/api/dashboard/critical-alerts"] });
          toast({ title: "Alert acknowledged" });
        },
      }
    );
  }

  const unacknowledged = alerts?.filter((a: any) => !a.acknowledgedBy) || [];
  const acknowledged = alerts?.filter((a: any) => a.acknowledgedBy) || [];

  return (
    <div className="space-y-4">
      {!alerts || alerts.length === 0 ? (
        <EmptyState icon={AlertTriangle} text="No critical alerts" sub="Critical value alerts will appear here automatically when a result with critical flags is submitted" />
      ) : (
        <>
          {unacknowledged.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-red-700 flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5" />
                {unacknowledged.length} Unacknowledged Alert{unacknowledged.length > 1 ? "s" : ""}
              </p>
              {unacknowledged.map((a: any) => (
                <div key={a.id} className="bg-red-50 border border-red-200 rounded-lg p-4">
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="font-mono text-xs text-red-600">CA-{String(a.id).padStart(4, "0")}</span>
                        <Badge variant="outline" className="text-[10px] bg-red-100 text-red-700 border-0">
                          {a.flag === "critical_high" || a.flag === "HH" ? "Critical High" : a.flag === "critical_low" || a.flag === "LL" ? "Critical Low" : "Critical"}
                        </Badge>
                        <span className="text-[10px] text-red-500">{fmt(a.sentAt)}</span>
                      </div>
                      <p className="text-sm font-semibold text-red-800">
                        {a.testName || "Lab Test"} -- {a.parameter}
                      </p>
                      <p className="text-sm text-red-700 font-mono mt-0.5">
                        Value: <span className="font-bold">{a.criticalValue}</span> {a.unit || ""}
                        {a.normalRange && <span className="text-red-500 ml-2">(range: {a.normalRange})</span>}
                      </p>
                      <div className="flex items-center gap-4 mt-1.5 text-xs text-red-600">
                        <span>Patient: {a.patientName || "--"}</span>
                        <span>Doctor: {a.doctorName || "--"}</span>
                        <span>Notified: {a.sentTo || "--"}</span>
                      </div>
                      <div className="flex items-center gap-3 mt-1 text-[10px] text-red-400">
                        {a.smsPatientPhone && <span>Patient phone: {a.smsPatientPhone}</span>}
                        {a.smsDoctorPhone && <span>Doctor phone: {a.smsDoctorPhone}</span>}
                        <span>SMS: {a.smsStatus === "sent" ? "Sent" : a.smsStatus === "failed" ? "Failed" : "Not configured"}</span>
                      </div>
                    </div>
                    <Button size="sm" className="bg-red-600 hover:bg-red-700 text-white text-xs h-8" onClick={() => handleAcknowledge(a.id)}>
                      Acknowledge
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {acknowledged.length > 0 && (
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-2">
                Previously Acknowledged ({acknowledged.length})
              </p>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-muted/40 text-xs text-muted-foreground">
                      <th className="text-left py-2 px-3 font-medium">Alert</th>
                      <th className="text-left py-2 px-3 font-medium">Test / Parameter</th>
                      <th className="text-left py-2 px-3 font-medium">Critical Value</th>
                      <th className="text-left py-2 px-3 font-medium">Patient</th>
                      <th className="text-left py-2 px-3 font-medium">Notified</th>
                      <th className="text-left py-2 px-3 font-medium">Alert Time</th>
                      <th className="text-left py-2 px-3 font-medium">Acknowledged</th>
                    </tr>
                  </thead>
                  <tbody>
                    {acknowledged.map((a: any) => (
                      <tr key={a.id} className="border-t hover:bg-muted/20">
                        <td className="py-2 px-3 font-mono text-xs">CA-{String(a.id).padStart(4, "0")}</td>
                        <td className="py-2 px-3 text-xs">{a.testName} / {a.parameter}</td>
                        <td className="py-2 px-3 font-mono text-xs">
                          {a.criticalValue} {a.unit}
                          <Badge variant="outline" className="ml-1 text-[9px] bg-red-50 text-red-600 border-0">
                            {a.flag === "critical_high" || a.flag === "HH" ? "H" : "L"}
                          </Badge>
                        </td>
                        <td className="py-2 px-3 text-xs">{a.patientName || "--"}</td>
                        <td className="py-2 px-3 text-xs">{a.sentTo || "--"}</td>
                        <td className="py-2 px-3 text-xs">{fmt(a.sentAt)}</td>
                        <td className="py-2 px-3 text-xs">
                          {a.acknowledgedBy} at {fmt(a.acknowledgedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const ANALYTICS_DEPT_COLORS: Record<string, string> = {
  Biochemistry: "#10b981",
  Hematology: "#3b82f6",
  Microbiology: "#f59e0b",
  Histopathology: "#8b5cf6",
  Serology: "#14b8a6",
  Cytology: "#ec4899",
  "Clinical Pathology": "#6366f1",
  Immunology: "#f97316",
};

function AnalyticsTab() {
  const [analyticsRange, setAnalyticsRange] = useState<string>("daily");
  const { data: pathAnalytics, isLoading: pathLoading } = useGetPathologyAnalytics({ range: analyticsRange as any });

  const pa = pathAnalytics as any;
  const summary = pa?.summary || { totalSamples: 0, pending: 0, completed: 0, rejected: 0 };
  const revenue = pa?.revenue || { totalRevenue: 0, collected: 0, pending: 0, dailyTrend: [] };
  const qcData = pa?.qc || { pass: 0, fail: 0, passPct: 100, trends: [] };
  const rejection = pa?.sampleRejection || { total: 0, rate: 0, reasons: [] };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FlaskConical className="h-5 w-5 text-primary" />
          <h3 className="text-lg font-bold">Pathology Analytics</h3>
        </div>
        <div className="flex gap-1 bg-muted rounded-lg p-0.5">
          {(["daily", "weekly", "monthly"] as const).map((r) => (
            <button
              key={r}
              onClick={() => setAnalyticsRange(r)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${analyticsRange === r ? "bg-white shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              {r.charAt(0).toUpperCase() + r.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {pathLoading ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-28 w-full rounded-lg bg-muted animate-pulse" />
          ))}
        </div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <Card className="border-l-4 border-l-blue-500">
              <CardContent className="p-4">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Samples Received</p>
                  <TestTubes className="h-4 w-4 text-blue-500" />
                </div>
                <p className="text-2xl font-bold mt-1">{summary.totalSamples}</p>
                <div className="flex gap-3 mt-1">
                  <span className="text-[10px] text-amber-600">{summary.pending} pending</span>
                  <span className="text-[10px] text-emerald-600">{summary.completed} done</span>
                  <span className="text-[10px] text-red-600">{summary.rejected} rejected</span>
                </div>
              </CardContent>
            </Card>
            <Card className="border-l-4 border-l-emerald-500">
              <CardContent className="p-4">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Revenue Collected</p>
                  <DollarSign className="h-4 w-4 text-emerald-500" />
                </div>
                <p className="text-2xl font-bold mt-1 text-emerald-600">{revenue.collected.toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 })}</p>
                <div className="flex gap-3 mt-1">
                  <span className="text-[10px] text-muted-foreground">Total: {revenue.totalRevenue.toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 })}</span>
                  {revenue.pending > 0 && <span className="text-[10px] text-amber-600">Pending: {revenue.pending.toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 })}</span>}
                </div>
              </CardContent>
            </Card>
            <Card className="border-l-4 border-l-indigo-500">
              <CardContent className="p-4">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">QC Pass Rate</p>
                  <ShieldCheck className="h-4 w-4 text-indigo-500" />
                </div>
                <p className={`text-2xl font-bold mt-1 ${qcData.passPct >= 90 ? "text-emerald-600" : qcData.passPct >= 70 ? "text-amber-600" : "text-red-600"}`}>{qcData.passPct}%</p>
                <div className="flex gap-3 mt-1">
                  <span className="text-[10px] text-emerald-600">{qcData.pass} passed</span>
                  <span className="text-[10px] text-red-600">{qcData.fail} failed</span>
                </div>
              </CardContent>
            </Card>
            <Card className="border-l-4 border-l-red-500">
              <CardContent className="p-4">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Sample Rejection Rate</p>
                  <XCircle className="h-4 w-4 text-red-500" />
                </div>
                <p className={`text-2xl font-bold mt-1 ${rejection.rate <= 2 ? "text-emerald-600" : rejection.rate <= 5 ? "text-amber-600" : "text-red-600"}`}>{rejection.rate}%</p>
                <p className="text-[10px] text-muted-foreground mt-1">{rejection.total} rejected of {summary.totalSamples} total</p>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <Card>
              <CardContent className="pt-4">
                <p className="text-sm font-semibold mb-2">Sample Trends (7 Days)</p>
                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={pa?.dailySampleTrend || []} margin={{ top: 5, right: 5, left: -10, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                      <XAxis dataKey="date" tickFormatter={(v) => format(new Date(v), "MMM d")} axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                      <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                      <RechartsTooltip contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px', fontSize: 12 }} />
                      <Bar dataKey="received" name="Received" fill="#3b82f6" radius={[3, 3, 0, 0]} />
                      <Bar dataKey="completed" name="Completed" fill="#10b981" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-4">
                <p className="text-sm font-semibold mb-2">Revenue Trend (7 Days)</p>
                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={revenue.dailyTrend || []} margin={{ top: 5, right: 5, left: -10, bottom: 0 }}>
                      <defs>
                        <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                          <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                      <XAxis dataKey="date" tickFormatter={(v) => format(new Date(v), "MMM d")} axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                      <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                      <RechartsTooltip contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px', fontSize: 12 }} />
                      <Area type="monotone" dataKey="collected" name="Collected" stroke="#10b981" strokeWidth={2} fillOpacity={1} fill="url(#colorRevenue)" />
                      <Area type="monotone" dataKey="total" name="Billed" stroke="#6366f1" strokeWidth={1.5} fillOpacity={0} strokeDasharray="4 4" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-4">
                <p className="text-sm font-semibold mb-2">QC Pass/Fail Trend (7 Days)</p>
                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={qcData.trends || []} margin={{ top: 5, right: 5, left: -10, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                      <XAxis dataKey="date" tickFormatter={(v) => format(new Date(v), "MMM d")} axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                      <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10 }} />
                      <RechartsTooltip contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px', fontSize: 12 }} />
                      <Bar dataKey="pass" name="Pass" fill="#10b981" radius={[3, 3, 0, 0]} stackId="qc" />
                      <Bar dataKey="fail" name="Fail" fill="#ef4444" radius={[3, 3, 0, 0]} stackId="qc" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <Card>
              <CardContent className="pt-4">
                <p className="text-sm font-semibold mb-2">TAT Compliance by Department</p>
                {(pa?.tatCompliance || []).length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">No data available</p>
                ) : (
                  <div className="space-y-3">
                    {(pa?.tatCompliance || []).map((dept: any, i: number) => (
                      <div key={i}>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs font-medium">{dept.department}</span>
                          <span className={`text-xs font-bold ${dept.compliancePct >= 90 ? "text-emerald-600" : dept.compliancePct >= 70 ? "text-amber-600" : "text-red-600"}`}>{dept.compliancePct}%</span>
                        </div>
                        <div className="h-2 w-full bg-gray-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${dept.compliancePct >= 90 ? "bg-emerald-500" : dept.compliancePct >= 70 ? "bg-amber-500" : "bg-red-500"}`}
                            style={{ width: `${dept.compliancePct}%` }}
                          />
                        </div>
                        <p className="text-[9px] text-muted-foreground mt-0.5">{dept.compliant}/{dept.total} within target</p>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-4">
                <p className="text-sm font-semibold mb-2">Most Ordered Tests</p>
                {(pa?.testVolume || []).length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">No data available</p>
                ) : (
                  <div className="space-y-2 max-h-[250px] overflow-y-auto">
                    {(pa?.testVolume || []).slice(0, 10).map((test: any, i: number) => {
                      const maxCount = Math.max(...(pa?.testVolume || []).map((t: any) => t.count));
                      return (
                        <div key={i} className="flex items-center gap-2">
                          <span className="text-xs text-muted-foreground w-4 text-right">{i + 1}.</span>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-medium truncate">{test.testName}</span>
                              <span className="text-xs font-bold ml-2">{test.count}</span>
                            </div>
                            <div className="h-1.5 w-full bg-gray-100 rounded-full overflow-hidden mt-0.5">
                              <div
                                className="h-full rounded-full bg-blue-500"
                                style={{ width: `${(test.count / maxCount) * 100}%`, backgroundColor: ANALYTICS_DEPT_COLORS[test.department] || "#6366f1" }}
                              />
                            </div>
                            <span className="text-[9px] text-muted-foreground">{test.department}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-4">
                <p className="text-sm font-semibold mb-2">Sample Rejection Reasons</p>
                {rejection.reasons.length === 0 ? (
                  <div className="text-center py-8">
                    <CheckCircle2 className="h-8 w-8 mx-auto mb-2 text-emerald-500 opacity-40" />
                    <p className="text-sm text-muted-foreground">No rejections</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {rejection.reasons.map((r: any, i: number) => (
                      <div key={i} className="flex items-center justify-between p-2 rounded bg-red-50/50 border border-red-100">
                        <span className="text-xs">{r.reason}</span>
                        <Badge variant="outline" className="text-[10px] bg-red-100 text-red-700 border-0">{r.count}</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardContent className="pt-4">
                <p className="text-sm font-semibold mb-2">Lab Volume by Department</p>
                {(pa?.departmentVolume || []).length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">No data available</p>
                ) : (
                  <div className="h-[220px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={(pa?.departmentVolume || []).map((d: any) => ({ name: d.department, value: d.count }))}
                          cx="50%"
                          cy="50%"
                          innerRadius={50}
                          outerRadius={80}
                          paddingAngle={2}
                          dataKey="value"
                        >
                          {(pa?.departmentVolume || []).map((d: any, i: number) => (
                            <Cell key={i} fill={ANALYTICS_DEPT_COLORS[d.department] || Object.values(ANALYTICS_DEPT_COLORS)[i % Object.values(ANALYTICS_DEPT_COLORS).length]} />
                          ))}
                        </Pie>
                        <RechartsTooltip contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px', fontSize: 12 }} />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-4">
                <p className="text-sm font-semibold mb-2">{analyticsRange === "monthly" ? "Monthly" : analyticsRange === "weekly" ? "Weekly" : "Daily"} Summary</p>
                <div className="space-y-3">
                  <div className="flex items-center justify-between p-3 rounded-lg bg-blue-50 border border-blue-100">
                    <div className="flex items-center gap-2">
                      <TestTubes className="h-4 w-4 text-blue-600" />
                      <span className="text-sm font-medium text-blue-800">Samples Received</span>
                    </div>
                    <span className="text-lg font-bold text-blue-700">{summary.totalSamples}</span>
                  </div>
                  <div className="flex items-center justify-between p-3 rounded-lg bg-amber-50 border border-amber-100">
                    <div className="flex items-center gap-2">
                      <Clock className="h-4 w-4 text-amber-600" />
                      <span className="text-sm font-medium text-amber-800">Pending</span>
                    </div>
                    <span className="text-lg font-bold text-amber-700">{summary.pending}</span>
                  </div>
                  <div className="flex items-center justify-between p-3 rounded-lg bg-emerald-50 border border-emerald-100">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      <span className="text-sm font-medium text-emerald-800">Completed</span>
                    </div>
                    <span className="text-lg font-bold text-emerald-700">{summary.completed}</span>
                  </div>
                  <div className="flex items-center justify-between p-3 rounded-lg bg-red-50 border border-red-100">
                    <div className="flex items-center gap-2">
                      <XCircle className="h-4 w-4 text-red-600" />
                      <span className="text-sm font-medium text-red-800">Rejected</span>
                    </div>
                    <span className="text-lg font-bold text-red-700">{summary.rejected}</span>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function EmptyState({ icon: Icon, text, sub }: { icon: any; text: string; sub: string }) {
  return (
    <div className="text-center py-12">
      <Icon className="h-12 w-12 mx-auto text-muted-foreground/30 mb-3" />
      <p className="text-sm text-muted-foreground">{text}</p>
      <p className="text-xs text-muted-foreground mt-1">{sub}</p>
    </div>
  );
}
