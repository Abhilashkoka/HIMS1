import { useState } from "react";
import { useListRadiologyTests, useListRadiologyReports, useUpdateLabReport } from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  Search,
  ScanLine,
  FileText,
  Clock,
  CheckCircle2,
  Loader2,
  MonitorSmartphone,
  DollarSign,
  AlertCircle,
  ShieldCheck,
  Zap,
} from "lucide-react";

const API = "/api";
function getToken() { return localStorage.getItem("hims_access_token") || ""; }
function radHeaders() { return { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" }; }
async function radApiFetch(url: string) {
  const r = await fetch(`${API}${url}`, { headers: radHeaders() });
  if (r.status === 401) { localStorage.removeItem("hims_access_token"); localStorage.removeItem("hims_refresh_token"); localStorage.removeItem("hims_user"); window.location.href = "/"; throw new Error("Session expired"); }
  if (!r.ok) throw new Error("Failed");
  return r.json();
}

const statusColors: Record<string, string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  processing: "bg-blue-50 text-blue-700 border-blue-200",
  completed: "bg-green-50 text-green-700 border-green-200",
};

export default function Radiology() {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [resultInput, setResultInput] = useState("");
  const [remarksInput, setRemarksInput] = useState("");
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: tests } = useListRadiologyTests();
  const { data: reports } = useListRadiologyReports(
    statusFilter !== "all" ? { status: statusFilter as any } : {}
  );
  const updateReport = useUpdateLabReport();

  const filteredTests = tests?.filter(
    (t) =>
      t.testName.toLowerCase().includes(search.toLowerCase()) ||
      t.testCode.toLowerCase().includes(search.toLowerCase()) ||
      t.category.toLowerCase().includes(search.toLowerCase())
  );

  const categories = [...new Set(tests?.map((t) => t.category) || [])];

  const handleUpdateReport = (id: number, status: string) => {
    updateReport.mutate(
      {
        id,
        data: {
          status: status as any,
          results: resultInput || undefined,
          remarks: remarksInput || undefined,
        },
      },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/radiology/reports"] });
          queryClient.invalidateQueries({ queryKey: ["/api/lab-reports"] });
          toast({ title: `Report ${status}` });
          setResultInput("");
          setRemarksInput("");
        },
      }
    );
  };

  return (
    <div className="p-6 space-y-6 max-w-[1400px] mx-auto">
      <div>
        <h1 className="text-2xl font-bold">Radiology</h1>
        <p className="text-sm text-muted-foreground">Manage radiology examinations and reports</p>
      </div>

      <div className="grid grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-indigo-50 flex items-center justify-center">
              <ScanLine className="h-5 w-5 text-indigo-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{tests?.length || 0}</p>
              <p className="text-xs text-muted-foreground">Test Catalog</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-amber-50 flex items-center justify-center">
              <Clock className="h-5 w-5 text-amber-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{reports?.filter((r) => r.status === "pending").length || 0}</p>
              <p className="text-xs text-muted-foreground">Pending</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-blue-50 flex items-center justify-center">
              <Loader2 className="h-5 w-5 text-blue-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{reports?.filter((r) => r.status === "processing").length || 0}</p>
              <p className="text-xs text-muted-foreground">Processing</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-green-50 flex items-center justify-center">
              <CheckCircle2 className="h-5 w-5 text-green-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{reports?.filter((r) => r.status === "completed").length || 0}</p>
              <p className="text-xs text-muted-foreground">Completed</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="reports">
        <TabsList>
          <TabsTrigger value="reports">Reports</TabsTrigger>
          <TabsTrigger value="payment-queue">Payment Queue</TabsTrigger>
          <TabsTrigger value="catalog">Test Catalog</TabsTrigger>
        </TabsList>

        <TabsContent value="reports" className="mt-4 space-y-4">
          <div className="flex gap-3">
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-40">
                <SelectValue placeholder="Filter status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="processing">Processing</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {!reports || reports.length === 0 ? (
            <div className="text-center py-12">
              <FileText className="h-12 w-12 mx-auto text-muted-foreground/30 mb-3" />
              <p className="text-sm text-muted-foreground">No radiology reports found</p>
              <p className="text-xs text-muted-foreground mt-1">Reports will appear here when tests are ordered from prescriptions</p>
            </div>
          ) : (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-muted/40 text-xs text-muted-foreground">
                    <th className="text-left py-2.5 px-3 font-medium">Test Name</th>
                    <th className="text-left py-2.5 px-3 font-medium">Patient</th>
                    <th className="text-left py-2.5 px-3 font-medium">Doctor</th>
                    <th className="text-left py-2.5 px-3 font-medium">Status</th>
                    <th className="text-left py-2.5 px-3 font-medium">Ordered</th>
                    <th className="text-left py-2.5 px-3 font-medium">Results</th>
                    <th className="text-left py-2.5 px-3 font-medium">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {reports.map((report) => (
                    <tr key={report.id} className="border-t hover:bg-muted/20">
                      <td className="py-2.5 px-3 font-medium">{report.testName}</td>
                      <td className="py-2.5 px-3">{report.patientName}</td>
                      <td className="py-2.5 px-3">{report.doctorName}</td>
                      <td className="py-2.5 px-3">
                        <Badge variant="outline" className={`text-[10px] ${statusColors[report.status]}`}>
                          {report.status}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-3 text-xs">{format(new Date(report.orderedAt), "MMM d, yyyy")}</td>
                      <td className="py-2.5 px-3 text-xs">{report.results || "--"}</td>
                      <td className="py-2.5 px-3">
                        {report.status !== "completed" && (
                          <Dialog>
                            <DialogTrigger asChild>
                              <Button
                                variant="outline"
                                size="sm"
                                className="text-xs h-7"
                                onClick={() => {
                                  setResultInput(report.results || "");
                                  setRemarksInput(report.remarks || "");
                                }}
                              >
                                Update
                              </Button>
                            </DialogTrigger>
                            <DialogContent>
                              <DialogHeader>
                                <DialogTitle>Update Report: {report.testName}</DialogTitle>
                              </DialogHeader>
                              <div className="space-y-3 pt-2">
                                <div className="space-y-1">
                                  <Label className="text-xs">Results</Label>
                                  <Textarea
                                    placeholder="Enter findings..."
                                    value={resultInput}
                                    onChange={(e) => setResultInput(e.target.value)}
                                  />
                                </div>
                                <div className="space-y-1">
                                  <Label className="text-xs">Remarks</Label>
                                  <Textarea
                                    placeholder="Additional remarks..."
                                    value={remarksInput}
                                    onChange={(e) => setRemarksInput(e.target.value)}
                                  />
                                </div>
                                <div className="flex gap-2">
                                  {report.status === "pending" && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleUpdateReport(report.id, "processing")}
                                    >
                                      Mark Processing
                                    </Button>
                                  )}
                                  <Button
                                    size="sm"
                                    onClick={() => handleUpdateReport(report.id, "completed")}
                                  >
                                    Mark Completed
                                  </Button>
                                </div>
                              </div>
                            </DialogContent>
                          </Dialog>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="catalog" className="mt-4 space-y-4">
          <div className="relative max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search tests..."
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {categories.map((cat) => {
            const catTests = filteredTests?.filter((t) => t.category === cat);
            if (!catTests || catTests.length === 0) return null;
            return (
              <div key={cat}>
                <h3 className="text-sm font-semibold mb-2 uppercase tracking-wider text-muted-foreground">{cat}</h3>
                <div className="border rounded-lg overflow-hidden mb-4">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-muted/40 text-xs text-muted-foreground">
                        <th className="text-left py-2 px-3 font-medium">Code</th>
                        <th className="text-left py-2 px-3 font-medium">Test Name</th>
                        <th className="text-left py-2 px-3 font-medium">Modality</th>
                        <th className="text-left py-2 px-3 font-medium">Body Part</th>
                        <th className="text-left py-2 px-3 font-medium">Preparation</th>
                        <th className="text-right py-2 px-3 font-medium">Price</th>
                      </tr>
                    </thead>
                    <tbody>
                      {catTests.map((test) => (
                        <tr key={test.id} className="border-t">
                          <td className="py-2 px-3 text-xs font-mono">{test.testCode}</td>
                          <td className="py-2 px-3 font-medium">{test.testName}</td>
                          <td className="py-2 px-3">{test.modality}</td>
                          <td className="py-2 px-3">{test.bodyPart || "--"}</td>
                          <td className="py-2 px-3 text-xs max-w-[200px] truncate">{test.preparationInstructions || "--"}</td>
                          <td className="py-2 px-3 text-right font-medium">{test.price.toFixed(0)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </TabsContent>

        <TabsContent value="payment-queue" className="mt-4 space-y-4">
          <RadiologyPaymentQueue />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function RadiologyPaymentQueue() {
  const { data: pendingBills = [] } = useQuery({
    queryKey: ["rad-payment-queue"],
    queryFn: () => radApiFetch("/billing/radiology/pending"),
    refetchInterval: 15000,
  });

  const { data: overdueBills = [] } = useQuery({
    queryKey: ["rad-payment-overdue"],
    queryFn: () => radApiFetch("/billing/radiology/overdue"),
    refetchInterval: 30000,
  });

  const allBills = [...pendingBills];

  return (
    <div className="space-y-4">
      {overdueBills.length > 0 && (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <AlertCircle className="h-4 w-4 text-red-600" />
              <span className="font-semibold text-red-700 text-sm">{overdueBills.length} Overdue Payment{overdueBills.length > 1 ? "s" : ""}</span>
            </div>
            <p className="text-xs text-red-600">These emergency radiology orders have exceeded their payment deadline.</p>
          </CardContent>
        </Card>
      )}

      {allBills.length === 0 ? (
        <div className="text-center py-12">
          <ShieldCheck className="h-12 w-12 mx-auto text-muted-foreground/30 mb-3" />
          <p className="text-sm text-muted-foreground">No pending radiology payments</p>
          <p className="text-xs text-muted-foreground mt-1">All radiology orders are paid or no orders have been placed</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/40 text-xs text-muted-foreground">
                <th className="text-left py-2.5 px-3 font-medium">Patient</th>
                <th className="text-left py-2.5 px-3 font-medium">Bill #</th>
                <th className="text-left py-2.5 px-3 font-medium">Investigations</th>
                <th className="text-right py-2.5 px-3 font-medium">Amount</th>
                <th className="text-right py-2.5 px-3 font-medium">Balance</th>
                <th className="text-left py-2.5 px-3 font-medium">Payment</th>
                <th className="text-left py-2.5 px-3 font-medium">Slot</th>
              </tr>
            </thead>
            <tbody>
              {allBills.map((bill: any) => {
                const investigations = bill.investigations as any[] || [];
                const isOverdue = bill.payment_deadline && new Date(bill.payment_deadline) < new Date();
                const needsSlot = investigations.some((inv: any) => inv.modality === "MRI" || inv.modality === "CT");
                return (
                  <tr key={bill.id} className={`border-t hover:bg-muted/20 ${isOverdue ? "bg-red-50" : bill.is_emergency ? "bg-amber-50" : ""}`}>
                    <td className="py-2.5 px-3">
                      <div className="font-medium">{bill.patient_name}</div>
                      <div className="text-xs text-muted-foreground">{bill.mrn}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-xs">{bill.bill_number}</td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap gap-1">
                        {investigations.map((inv: any, i: number) => (
                          <Badge key={i} variant="outline" className="text-xs">
                            {inv.name?.length > 18 ? inv.name.substring(0, 18) + "..." : inv.name}
                            {inv.contrast_required && <span className="ml-1 text-amber-600">+C</span>}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-medium">
                      {new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(bill.net_amount || 0))}
                    </td>
                    <td className="py-2.5 px-3 text-right font-medium text-red-600">
                      {new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(bill.balance_due || 0))}
                    </td>
                    <td className="py-2.5 px-3">
                      {bill.is_emergency ? (
                        <Badge variant="destructive" className="text-xs">Emergency</Badge>
                      ) : bill.payment_status === "partial" ? (
                        <Badge className="bg-amber-100 text-amber-800 text-xs">Partial</Badge>
                      ) : (
                        <Badge variant="outline" className="text-xs">Pending</Badge>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      {needsSlot ? (
                        bill.slot_blocked ? (
                          <Badge className="bg-green-100 text-green-800 text-xs">Slot Booked</Badge>
                        ) : bill.payment_status === "paid" ? (
                          <Badge className="bg-blue-100 text-blue-800 text-xs">Ready for Slot</Badge>
                        ) : (
                          <Badge variant="secondary" className="text-xs">Pay First</Badge>
                        )
                      ) : (
                        <span className="text-xs text-muted-foreground">N/A</span>
                      )}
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
