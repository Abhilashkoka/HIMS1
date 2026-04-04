import { useState } from "react";
import { useListPathologyTests, useListPathologyReports, useUpdateLabReport } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  Search,
  FlaskConical,
  FileText,
  Clock,
  CheckCircle2,
  AlertCircle,
  Beaker,
  DollarSign,
} from "lucide-react";

const statusColors: Record<string, string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  processing: "bg-blue-50 text-blue-700 border-blue-200",
  completed: "bg-green-50 text-green-700 border-green-200",
};

export default function Pathology() {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [selectedReport, setSelectedReport] = useState<number | null>(null);
  const [resultInput, setResultInput] = useState("");
  const [remarksInput, setRemarksInput] = useState("");
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: tests } = useListPathologyTests();
  const { data: reports } = useListPathologyReports(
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
          queryClient.invalidateQueries({ queryKey: ["/api/pathology/reports"] });
          queryClient.invalidateQueries({ queryKey: ["/api/lab-reports"] });
          toast({ title: `Report ${status}` });
          setSelectedReport(null);
          setResultInput("");
          setRemarksInput("");
        },
      }
    );
  };

  return (
    <div className="p-6 space-y-6 max-w-[1400px] mx-auto">
      <div>
        <h1 className="text-2xl font-bold">Pathology</h1>
        <p className="text-sm text-muted-foreground">Manage pathology tests and reports</p>
      </div>

      <div className="grid grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-teal-50 flex items-center justify-center">
              <FlaskConical className="h-5 w-5 text-teal-600" />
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
              <Beaker className="h-5 w-5 text-blue-600" />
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
              <p className="text-sm text-muted-foreground">No pathology reports found</p>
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
                                  setSelectedReport(report.id);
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
                                    placeholder="Enter test results..."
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
                        <th className="text-left py-2 px-3 font-medium">Sample</th>
                        <th className="text-left py-2 px-3 font-medium">Normal Range</th>
                        <th className="text-left py-2 px-3 font-medium">TAT</th>
                        <th className="text-right py-2 px-3 font-medium">Price</th>
                      </tr>
                    </thead>
                    <tbody>
                      {catTests.map((test) => (
                        <tr key={test.id} className="border-t">
                          <td className="py-2 px-3 text-xs font-mono">{test.testCode}</td>
                          <td className="py-2 px-3 font-medium">{test.testName}</td>
                          <td className="py-2 px-3">{test.sampleType}</td>
                          <td className="py-2 px-3 text-xs">{test.normalRange || "--"}</td>
                          <td className="py-2 px-3 text-xs">{test.turnaroundTime || "--"}</td>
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
      </Tabs>
    </div>
  );
}
