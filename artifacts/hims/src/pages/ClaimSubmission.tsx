import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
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
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import {
  FileText,
  Plus,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  Send,
  DollarSign,
  MessageSquare,
  Scale,
  Upload,
  ClipboardList,
} from "lucide-react";

const API = "/api/claims";
const token = () => localStorage.getItem("hims_access_token") || "";

function api(path: string, opts?: RequestInit) {
  return authFetch(API + path, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token()}`,
      ...opts?.headers,
    },
  }).then((r) => {
    if (!r.ok) throw new Error(`API error ${r.status}`);
    return r.json();
  });
}

function formatCurrency(v: number | string | null | undefined) {
  if (v == null) return "--";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(Number(v));
}

function formatDate(d: string | null | undefined) {
  if (!d) return "--";
  return new Date(d).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-800",
  documents_pending: "bg-yellow-100 text-yellow-800",
  submitted: "bg-blue-100 text-blue-800",
  acknowledged: "bg-indigo-100 text-indigo-800",
  under_processing: "bg-purple-100 text-purple-800",
  query_raised: "bg-orange-100 text-orange-800",
  approved: "bg-green-100 text-green-800",
  partially_approved: "bg-lime-100 text-lime-800",
  settled: "bg-emerald-100 text-emerald-800",
  rejected: "bg-red-100 text-red-800",
  disputed: "bg-rose-100 text-rose-800",
};

const DOC_TYPE_LABELS: Record<string, string> = {
  discharge_summary: "Discharge Summary",
  final_bill: "Final Bill",
  preauth_letter: "Pre-Auth Letter",
  investigation_reports: "Investigation Reports",
  pharmacy_bills: "Pharmacy Bills",
  OT_notes: "OT Notes",
  implant_invoice: "Implant Invoice",
  doctor_certificate: "Doctor Certificate",
  id_proof: "ID Proof",
  policy_card: "Policy Card",
  claim_form: "Claim Form",
  custom: "Custom Document",
};

export default function ClaimSubmission() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_claims");
  const [tab, setTab] = useState("dashboard");

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Discharge & Claim Submission
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Document management, claim tracking, settlements, and disputes
        </p>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
          <TabsTrigger value="claims">Claims Board</TabsTrigger>
          <TabsTrigger value="new">New Claim</TabsTrigger>
          <TabsTrigger value="queries">Query Tracker</TabsTrigger>
          <TabsTrigger value="settlements">Settlements</TabsTrigger>
          <TabsTrigger value="disputes">Disputes</TabsTrigger>
        </TabsList>

        <TabsContent value="dashboard">
          <DashboardTab />
        </TabsContent>
        <TabsContent value="claims">
          <ClaimsBoardTab />
        </TabsContent>
        <TabsContent value="new">
          <NewClaimTab />
        </TabsContent>
        <TabsContent value="queries">
          <QueryTrackerTab />
        </TabsContent>
        <TabsContent value="settlements">
          <SettlementsTab />
        </TabsContent>
        <TabsContent value="disputes">
          <DisputesTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function DashboardTab() {
  const { data } = useQuery({
    queryKey: ["claims-dashboard"],
    queryFn: () => api("/dashboard"),
  });

  return (
    <div className="space-y-6 mt-4">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-50 rounded-lg">
                <FileText className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Total Claims</p>
                <p className="text-2xl font-bold">
                  {data?.summary?.total || 0}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-amber-50 rounded-lg">
                <Clock className="h-5 w-5 text-amber-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Active Claims</p>
                <p className="text-2xl font-bold">
                  {data?.summary?.active || 0}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-50 rounded-lg">
                <DollarSign className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Total Amount</p>
                <p className="text-2xl font-bold">
                  {formatCurrency(data?.summary?.total_amount)}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-red-50 rounded-lg">
                <AlertTriangle className="h-5 w-5 text-red-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Outstanding</p>
                <p className="text-2xl font-bold">
                  {formatCurrency(data?.summary?.outstanding_amount)}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Claims by Status</CardTitle>
          </CardHeader>
          <CardContent>
            {data?.byStatus?.length > 0 ? (
              <div className="space-y-2">
                {data.byStatus.map((s: any) => (
                  <div
                    key={s.status}
                    className="flex items-center justify-between p-2 rounded"
                  >
                    <div className="flex items-center gap-2">
                      <Badge
                        className={`${STATUS_COLORS[s.status] || ""} capitalize`}
                      >
                        {s.status?.replace(/_/g, " ")}
                      </Badge>
                      <span className="text-sm font-medium">{s.count}</span>
                    </div>
                    <span className="text-sm text-muted-foreground">
                      {formatCurrency(s.amount)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No claims yet</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Claims Aging</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {[
                { label: "0-30 days", value: data?.aging?.within_30, color: "bg-green-500" },
                { label: "30-60 days", value: data?.aging?.days_30_60, color: "bg-yellow-500" },
                { label: "60-90 days", value: data?.aging?.days_60_90, color: "bg-orange-500" },
                { label: "Over 90 days", value: data?.aging?.over_90, color: "bg-red-500" },
              ].map((b) => (
                <div key={b.label} className="flex items-center gap-3">
                  <div className={`w-3 h-3 rounded-full ${b.color}`} />
                  <span className="text-sm flex-1">{b.label}</span>
                  <span className="text-sm font-medium">{b.value || 0}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      {data?.openQueries?.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <MessageSquare className="h-4 w-4" /> Open Queries
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="pb-2 font-medium">Claim #</th>
                    <th className="pb-2 font-medium">Source</th>
                    <th className="pb-2 font-medium">Type</th>
                    <th className="pb-2 font-medium">Received</th>
                    <th className="pb-2 font-medium">Deadline</th>
                    <th className="pb-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.openQueries.map((q: any) => (
                    <tr key={q.id} className="border-b last:border-0">
                      <td className="py-2 font-medium">{q.claim_number}</td>
                      <td className="py-2">{q.query_source}</td>
                      <td className="py-2 capitalize">{q.query_type}</td>
                      <td className="py-2">{formatDate(q.query_received_at)}</td>
                      <td className="py-2">
                        {q.response_deadline ? (
                          <span
                            className={
                              new Date(q.response_deadline) < new Date()
                                ? "text-red-600 font-medium"
                                : ""
                            }
                          >
                            {formatDate(q.response_deadline)}
                          </span>
                        ) : (
                          "--"
                        )}
                      </td>
                      <td className="py-2">
                        <Badge
                          variant={q.status === "overdue" ? "destructive" : "outline"}
                          className="capitalize"
                        >
                          {q.status}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ClaimsBoardTab() {
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedClaim, setSelectedClaim] = useState<any>(null);
  const [showChecklist, setShowChecklist] = useState(false);

  const { data: claims } = useQuery({
    queryKey: ["claims-list", statusFilter],
    queryFn: () => api(`/list?status=${statusFilter}`),
  });

  return (
    <div className="space-y-4 mt-4">
      <div className="flex items-center gap-4">
        <div className="w-48">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger>
              <SelectValue placeholder="Filter by status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="documents_pending">Documents Pending</SelectItem>
              <SelectItem value="submitted">Submitted</SelectItem>
              <SelectItem value="acknowledged">Acknowledged</SelectItem>
              <SelectItem value="under_processing">Under Processing</SelectItem>
              <SelectItem value="query_raised">Query Raised</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="settled">Settled</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <span className="text-sm text-muted-foreground">
          {claims?.length || 0} claims
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left bg-muted/50">
              <th className="p-3 font-medium">Claim #</th>
              <th className="p-3 font-medium">Patient</th>
              <th className="p-3 font-medium">MRN</th>
              <th className="p-3 font-medium">TPA</th>
              <th className="p-3 font-medium">Type</th>
              <th className="p-3 font-medium">Amount</th>
              <th className="p-3 font-medium">Status</th>
              <th className="p-3 font-medium">Submitted</th>
              <th className="p-3 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {claims?.map((c: any) => (
              <tr
                key={c.id}
                className="border-b last:border-0 hover:bg-muted/30 cursor-pointer"
                onClick={() => setSelectedClaim(c)}
              >
                <td className="p-3 font-medium">{c.claim_number}</td>
                <td className="p-3">
                  {c.first_name} {c.last_name}
                </td>
                <td className="p-3">{c.mrn}</td>
                <td className="p-3">{c.tpa_name || "--"}</td>
                <td className="p-3 capitalize">
                  {c.submission_type?.replace(/_/g, " ")}
                </td>
                <td className="p-3">{formatCurrency(c.claim_amount)}</td>
                <td className="p-3">
                  <Badge
                    className={`${STATUS_COLORS[c.status] || ""} capitalize`}
                  >
                    {c.status?.replace(/_/g, " ")}
                  </Badge>
                </td>
                <td className="p-3">{formatDate(c.submission_date)}</td>
                <td className="p-3">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedClaim(c);
                      setShowChecklist(true);
                    }}
                  >
                    <ClipboardList className="h-4 w-4" />
                  </Button>
                </td>
              </tr>
            ))}
            {(!claims || claims.length === 0) && (
              <tr>
                <td colSpan={9} className="p-6 text-center text-muted-foreground">
                  No claims found
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {selectedClaim && (
        <ClaimDetailDialog
          claim={selectedClaim}
          open={!showChecklist}
          onClose={() => setSelectedClaim(null)}
        />
      )}

      {selectedClaim && showChecklist && (
        <ChecklistDialog
          claimId={selectedClaim.id}
          claimNumber={selectedClaim.claim_number}
          open={showChecklist}
          onClose={() => {
            setShowChecklist(false);
            setSelectedClaim(null);
          }}
        />
      )}
    </div>
  );
}

function ClaimDetailDialog({
  claim,
  open,
  onClose,
}: {
  claim: any;
  open: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [newStatus, setNewStatus] = useState("");
  const [tpaRef, setTpaRef] = useState("");
  const [subMode, setSubMode] = useState("");

  const { data: detail } = useQuery({
    queryKey: ["claim-detail", claim.id],
    queryFn: () => api(`/${claim.id}`),
    enabled: open,
  });

  const statusMut = useMutation({
    mutationFn: (body: any) =>
      api(`/${claim.id}/status`, { method: "PUT", body: JSON.stringify(body) }),
    onSuccess: () => {
      toast({ title: "Claim status updated" });
      qc.invalidateQueries({ queryKey: ["claims-list"] });
      qc.invalidateQueries({ queryKey: ["claims-dashboard"] });
    },
    onError: (e: any) =>
      toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const statusFlow = [
    "draft",
    "documents_pending",
    "submitted",
    "acknowledged",
    "under_processing",
    "approved",
    "settled",
  ];

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Claim {claim.claim_number}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <span className="text-muted-foreground">Patient:</span>{" "}
              {detail?.first_name} {detail?.last_name} ({detail?.mrn})
            </div>
            <div>
              <span className="text-muted-foreground">TPA:</span>{" "}
              {detail?.tpa_name || "--"}
            </div>
            <div>
              <span className="text-muted-foreground">Bill #:</span>{" "}
              {detail?.bill_number || "--"}
            </div>
            <div>
              <span className="text-muted-foreground">Policy:</span>{" "}
              {detail?.policy_number || "--"}
            </div>
            <div>
              <span className="text-muted-foreground">Claim Amount:</span>{" "}
              <span className="font-medium">{formatCurrency(detail?.claim_amount)}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Sum Insured:</span>{" "}
              {formatCurrency(detail?.sum_insured)}
            </div>
            <div>
              <span className="text-muted-foreground">TPA Payable:</span>{" "}
              {formatCurrency(detail?.tpa_payable_amount)}
            </div>
            <div>
              <span className="text-muted-foreground">TPA Reference:</span>{" "}
              {detail?.tpa_claim_reference || "--"}
            </div>
          </div>

          <div>
            <p className="text-sm font-medium mb-2">Status Timeline</p>
            <div className="flex items-center gap-1 flex-wrap">
              {statusFlow.map((s, i) => {
                const idx = statusFlow.indexOf(claim.status);
                const isCurrent = s === claim.status;
                const isPast = i < idx;
                return (
                  <div key={s} className="flex items-center gap-1">
                    <div
                      className={`px-2 py-1 rounded text-xs capitalize ${
                        isCurrent
                          ? "bg-primary text-primary-foreground font-medium"
                          : isPast
                            ? "bg-green-100 text-green-800"
                            : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {s.replace(/_/g, " ")}
                    </div>
                    {i < statusFlow.length - 1 && (
                      <span className="text-muted-foreground">{">"}</span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="border-t pt-4">
            <p className="text-sm font-medium mb-2">Update Status</p>
            <div className="flex gap-2 items-end">
              <div className="flex-1">
                <Select value={newStatus} onValueChange={setNewStatus}>
                  <SelectTrigger>
                    <SelectValue placeholder="New status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="documents_pending">Documents Pending</SelectItem>
                    <SelectItem value="submitted">Submitted</SelectItem>
                    <SelectItem value="acknowledged">Acknowledged</SelectItem>
                    <SelectItem value="under_processing">Under Processing</SelectItem>
                    <SelectItem value="approved">Approved</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Input
                  placeholder="TPA Reference"
                  value={tpaRef}
                  onChange={(e) => setTpaRef(e.target.value)}
                />
              </div>
              <div className="w-32">
                <Select value={subMode} onValueChange={setSubMode}>
                  <SelectTrigger>
                    <SelectValue placeholder="Mode" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="online">Online</SelectItem>
                    <SelectItem value="email">Email</SelectItem>
                    <SelectItem value="courier">Courier</SelectItem>
                    <SelectItem value="hand_delivery">Hand Delivery</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button
                onClick={() =>
                  newStatus &&
                  statusMut.mutate({
                    status: newStatus,
                    tpaClaimReference: tpaRef || undefined,
                    submissionMode: subMode || undefined,
                  })
                }
                disabled={!newStatus || statusMut.isPending}
              >
                Update
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ChecklistDialog({
  claimId,
  claimNumber,
  open,
  onClose,
}: {
  claimId: number;
  claimNumber: string;
  open: boolean;
  onClose: () => void;
}) {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_claims");
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: checklist, refetch } = useQuery({
    queryKey: ["claim-checklist", claimId],
    queryFn: () => api(`/${claimId}/checklist`),
    enabled: open,
  });

  const generateMut = useMutation({
    mutationFn: () =>
      api(`/${claimId}/checklist/generate`, { method: "POST" }),
    onSuccess: () => {
      toast({ title: "Checklist generated" });
      refetch();
    },
  });

  const updateMut = useMutation({
    mutationFn: ({ id, body }: { id: number; body: any }) =>
      api(`/checklist/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    onSuccess: () => refetch(),
  });

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Document Checklist - {claimNumber}</DialogTitle>
        </DialogHeader>

        {(!checklist || checklist.length === 0) && (
          <div className="text-center py-6">
            <p className="text-sm text-muted-foreground mb-3">
              No checklist generated yet
            </p>
            {canWrite && <Button onClick={() => generateMut.mutate()}>
              <ClipboardList className="h-4 w-4 mr-2" />
              Generate Checklist
            </Button>}
          </div>
        )}

        {checklist?.length > 0 && (
          <div className="space-y-2">
            <div className="flex justify-between items-center text-sm mb-2">
              <span>
                {checklist.filter((d: any) => d.is_uploaded).length} /{" "}
                {checklist.length} uploaded
              </span>
              <span>
                {checklist.filter((d: any) => d.is_submitted).length} /{" "}
                {checklist.length} submitted
              </span>
            </div>

            {checklist.map((doc: any) => (
              <div
                key={doc.id}
                className={`p-3 border rounded-lg flex items-center justify-between ${
                  doc.is_required && !doc.is_uploaded
                    ? "border-amber-300 bg-amber-50"
                    : ""
                }`}
              >
                <div className="flex items-center gap-3">
                  {doc.is_submitted ? (
                    <CheckCircle2 className="h-5 w-5 text-green-600" />
                  ) : doc.is_uploaded ? (
                    <Upload className="h-5 w-5 text-blue-600" />
                  ) : (
                    <XCircle className="h-5 w-5 text-gray-300" />
                  )}
                  <div>
                    <p className="text-sm font-medium">
                      {DOC_TYPE_LABELS[doc.document_type] || doc.document_type}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {doc.is_required ? "Required" : "Optional"}
                      {doc.tpa_remarks && ` | TPA: ${doc.tpa_remarks}`}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {!doc.is_uploaded && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        updateMut.mutate({
                          id: doc.id,
                          body: { isUploaded: true },
                        })
                      }
                    >
                      Mark Uploaded
                    </Button>
                  )}
                  {doc.is_uploaded && !doc.is_submitted && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        updateMut.mutate({
                          id: doc.id,
                          body: { isSubmitted: true },
                        })
                      }
                    >
                      Mark Submitted
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function NewClaimTab() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [form, setForm] = useState({
    admissionId: "",
    patientId: "",
    insuranceProfileId: "",
    tpaId: "",
    insuranceBillId: "",
    submissionType: "cashless_final",
    claimAmount: "",
  });

  const { data: options } = useQuery({
    queryKey: ["claims-lookup-options"],
    queryFn: () => api("/lookup-options"),
  });

  const createMut = useMutation({
    mutationFn: (body: any) =>
      api("", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: (data) => {
      toast({
        title: "Claim created",
        description: `Claim number: ${data.claim_number}`,
      });
      qc.invalidateQueries({ queryKey: ["claims-list"] });
      qc.invalidateQueries({ queryKey: ["claims-dashboard"] });
      setForm({
        admissionId: "",
        patientId: "",
        insuranceProfileId: "",
        tpaId: "",
        insuranceBillId: "",
        submissionType: "cashless_final",
        claimAmount: "",
      });
    },
    onError: (e: any) =>
      toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const selectedAdmission = options?.admissions?.find(
    (a: any) => String(a.id) === form.admissionId
  );

  function handleAdmissionSelect(id: string) {
    const adm = options?.admissions?.find((a: any) => String(a.id) === id);
    setForm((p) => ({
      ...p,
      admissionId: id,
      patientId: adm ? String(adm.patient_id) : "",
    }));
  }

  return (
    <div className="space-y-6 mt-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Plus className="h-4 w-4" /> Create New Claim
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <Label>Admission</Label>
              <Select
                value={form.admissionId}
                onValueChange={handleAdmissionSelect}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="Select admission" />
                </SelectTrigger>
                <SelectContent>
                  {options?.admissions?.map((a: any) => (
                    <SelectItem key={a.id} value={String(a.id)}>
                      #{a.id} {a.first_name} {a.last_name} ({a.mrn})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {selectedAdmission && (
              <div className="flex items-center gap-2 pt-6">
                <Badge variant="secondary">
                  {selectedAdmission.first_name} {selectedAdmission.last_name}
                </Badge>
                <span className="text-sm text-muted-foreground">
                  MRN: {selectedAdmission.mrn}
                </span>
              </div>
            )}

            <div>
              <Label>TPA</Label>
              <Select
                value={form.tpaId}
                onValueChange={(v) => setForm((p) => ({ ...p, tpaId: v }))}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="Select TPA (optional)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No TPA</SelectItem>
                  {options?.tpas?.map((t: any) => (
                    <SelectItem key={t.id} value={String(t.id)}>
                      {t.tpa_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Submission Type</Label>
              <Select
                value={form.submissionType}
                onValueChange={(v) =>
                  setForm((p) => ({ ...p, submissionType: v }))
                }
              >
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cashless_final">Cashless Final</SelectItem>
                  <SelectItem value="reimbursement_support">
                    Reimbursement Support
                  </SelectItem>
                  <SelectItem value="interim">Interim</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Claim Amount</Label>
              <Input
                className="mt-1"
                type="number"
                value={form.claimAmount}
                onChange={(e) =>
                  setForm((p) => ({ ...p, claimAmount: e.target.value }))
                }
                placeholder="Total claim amount"
              />
            </div>
          </div>

          <div className="mt-6 flex justify-end">
            <Button
              onClick={() => {
                if (!form.admissionId) {
                  toast({
                    title: "Select an admission",
                    variant: "destructive",
                  });
                  return;
                }
                if (!form.claimAmount) {
                  toast({
                    title: "Enter claim amount",
                    variant: "destructive",
                  });
                  return;
                }
                const adm = options?.admissions?.find(
                  (a: any) => String(a.id) === form.admissionId
                );
                createMut.mutate({
                  admissionId: Number(form.admissionId),
                  patientId: adm?.patient_id || Number(form.patientId),
                  tpaId: form.tpaId && form.tpaId !== "none" ? Number(form.tpaId) : null,
                  insuranceBillId: form.insuranceBillId
                    ? Number(form.insuranceBillId)
                    : null,
                  insuranceProfileId: form.insuranceProfileId
                    ? Number(form.insuranceProfileId)
                    : null,
                  submissionType: form.submissionType,
                  claimAmount: Number(form.claimAmount),
                });
              }}
              disabled={createMut.isPending}
            >
              <Send className="h-4 w-4 mr-2" />
              Create Claim
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function QueryTrackerTab() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedClaimId, setSelectedClaimId] = useState("");
  const [showAddQuery, setShowAddQuery] = useState(false);
  const [queryForm, setQueryForm] = useState({
    querySource: "TPA",
    queryType: "documentation",
    queryText: "",
    responseDeadline: "",
  });
  const [responseText, setResponseText] = useState("");

  const { data: claims } = useQuery({
    queryKey: ["claims-list", "all"],
    queryFn: () => api("/list?status=all"),
  });

  const { data: queries, refetch } = useQuery({
    queryKey: ["claim-queries", selectedClaimId],
    queryFn: () => api(`/${selectedClaimId}/queries`),
    enabled: !!selectedClaimId,
  });

  const addQueryMut = useMutation({
    mutationFn: (body: any) =>
      api(`/${selectedClaimId}/queries`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      toast({ title: "Query recorded" });
      refetch();
      qc.invalidateQueries({ queryKey: ["claims-dashboard"] });
      setShowAddQuery(false);
      setQueryForm({
        querySource: "TPA",
        queryType: "documentation",
        queryText: "",
        responseDeadline: "",
      });
    },
    onError: (e: any) =>
      toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const respondMut = useMutation({
    mutationFn: ({ id, text }: { id: number; text: string }) =>
      api(`/queries/${id}/respond`, {
        method: "PUT",
        body: JSON.stringify({ responseText: text }),
      }),
    onSuccess: () => {
      toast({ title: "Response submitted" });
      refetch();
      setResponseText("");
    },
  });

  return (
    <div className="space-y-6 mt-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Select Claim</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-4 items-end">
            <div className="flex-1 max-w-md">
              <Select value={selectedClaimId} onValueChange={setSelectedClaimId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a claim" />
                </SelectTrigger>
                <SelectContent>
                  {claims?.map((c: any) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.claim_number} - {c.first_name} {c.last_name} (
                      {formatCurrency(c.claim_amount)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {selectedClaimId && (
              <Button
                variant="outline"
                onClick={() => setShowAddQuery(true)}
              >
                <Plus className="h-4 w-4 mr-2" />
                Log Query
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {showAddQuery && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Log TPA Query</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <Label>Source</Label>
                <Select
                  value={queryForm.querySource}
                  onValueChange={(v) =>
                    setQueryForm((p) => ({ ...p, querySource: v }))
                  }
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="TPA">TPA</SelectItem>
                    <SelectItem value="insurer">Insurer</SelectItem>
                    <SelectItem value="third_party_auditor">
                      Third Party Auditor
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Query Type</Label>
                <Select
                  value={queryForm.queryType}
                  onValueChange={(v) =>
                    setQueryForm((p) => ({ ...p, queryType: v }))
                  }
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="clinical">Clinical</SelectItem>
                    <SelectItem value="financial">Financial</SelectItem>
                    <SelectItem value="documentation">Documentation</SelectItem>
                    <SelectItem value="fraud_check">Fraud Check</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Response Deadline</Label>
                <Input
                  className="mt-1"
                  type="date"
                  value={queryForm.responseDeadline}
                  onChange={(e) =>
                    setQueryForm((p) => ({
                      ...p,
                      responseDeadline: e.target.value,
                    }))
                  }
                />
              </div>
              <div className="md:col-span-3">
                <Label>Query Text</Label>
                <Textarea
                  className="mt-1"
                  rows={3}
                  value={queryForm.queryText}
                  onChange={(e) =>
                    setQueryForm((p) => ({ ...p, queryText: e.target.value }))
                  }
                  placeholder="Enter the query from TPA..."
                />
              </div>
            </div>
            <div className="mt-4 flex gap-2 justify-end">
              <Button variant="outline" onClick={() => setShowAddQuery(false)}>
                Cancel
              </Button>
              <Button
                onClick={() => addQueryMut.mutate(queryForm)}
                disabled={!queryForm.queryText || addQueryMut.isPending}
              >
                Record Query
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {queries?.length > 0 && (
        <div className="space-y-3">
          {queries.map((q: any) => (
            <Card key={q.id}>
              <CardContent className="pt-4">
                <div className="flex justify-between items-start">
                  <div className="space-y-1 flex-1">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{q.query_source}</Badge>
                      <Badge variant="outline" className="capitalize">
                        {q.query_type}
                      </Badge>
                      <Badge
                        variant={
                          q.status === "overdue"
                            ? "destructive"
                            : q.status === "responded"
                              ? "default"
                              : "secondary"
                        }
                        className="capitalize"
                      >
                        {q.status}
                      </Badge>
                    </div>
                    <p className="text-sm mt-2">{q.query_text}</p>
                    <p className="text-xs text-muted-foreground">
                      Received: {formatDate(q.query_received_at)}
                      {q.response_deadline && (
                        <>
                          {" "}
                          | Deadline:{" "}
                          <span
                            className={
                              new Date(q.response_deadline) < new Date()
                                ? "text-red-600 font-medium"
                                : ""
                            }
                          >
                            {formatDate(q.response_deadline)}
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                </div>

                {q.response_text && (
                  <div className="mt-3 p-3 bg-green-50 rounded-lg">
                    <p className="text-xs font-medium text-green-800 mb-1">
                      Response ({formatDate(q.response_submitted_at)}):
                    </p>
                    <p className="text-sm text-green-900">{q.response_text}</p>
                  </div>
                )}

                {q.status === "open" && (
                  <div className="mt-3 flex gap-2 items-end">
                    <div className="flex-1">
                      <Textarea
                        rows={2}
                        placeholder="Type response..."
                        value={responseText}
                        onChange={(e) => setResponseText(e.target.value)}
                      />
                    </div>
                    <Button
                      size="sm"
                      onClick={() =>
                        respondMut.mutate({
                          id: q.id,
                          text: responseText,
                        })
                      }
                      disabled={!responseText || respondMut.isPending}
                    >
                      <Send className="h-4 w-4 mr-1" />
                      Respond
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function SettlementsTab() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedClaimId, setSelectedClaimId] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    settlementDate: "",
    paymentMode: "NEFT",
    utrNumber: "",
    chequeNumber: "",
    bankName: "",
    grossSettlementAmount: "",
    tdsDeducted: "0",
    tdsRate: "2",
    totalDeductions: "0",
  });

  const { data: claims } = useQuery({
    queryKey: ["claims-list", "all"],
    queryFn: () => api("/list?status=all"),
  });

  const { data: settlements, refetch } = useQuery({
    queryKey: ["claim-settlements", selectedClaimId],
    queryFn: () => api(`/${selectedClaimId}/settlements`),
    enabled: !!selectedClaimId,
  });

  const createMut = useMutation({
    mutationFn: (body: any) =>
      api(`/${selectedClaimId}/settlements`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      toast({ title: "Settlement recorded" });
      refetch();
      qc.invalidateQueries({ queryKey: ["claims-list"] });
      qc.invalidateQueries({ queryKey: ["claims-dashboard"] });
      setShowForm(false);
    },
    onError: (e: any) =>
      toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const netAmount =
    Number(form.grossSettlementAmount || 0) -
    Number(form.totalDeductions || 0);

  const selectedClaim = claims?.find((c: any) => String(c.id) === selectedClaimId);
  const isShortSettlement =
    selectedClaim && netAmount > 0 && netAmount < Number(selectedClaim.claim_amount) * 0.95;

  return (
    <div className="space-y-6 mt-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Select Claim for Settlement</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-4 items-end">
            <div className="flex-1 max-w-md">
              <Select value={selectedClaimId} onValueChange={setSelectedClaimId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a claim" />
                </SelectTrigger>
                <SelectContent>
                  {claims?.map((c: any) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.claim_number} - {c.first_name} {c.last_name} (
                      {formatCurrency(c.claim_amount)}) [{c.status}]
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {selectedClaimId && (
              <Button variant="outline" onClick={() => setShowForm(true)}>
                <DollarSign className="h-4 w-4 mr-2" />
                Record Settlement
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {showForm && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Record Settlement Payment</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <Label>Settlement Date</Label>
                <Input
                  className="mt-1"
                  type="date"
                  value={form.settlementDate}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, settlementDate: e.target.value }))
                  }
                />
              </div>
              <div>
                <Label>Payment Mode</Label>
                <Select
                  value={form.paymentMode}
                  onValueChange={(v) =>
                    setForm((p) => ({ ...p, paymentMode: v }))
                  }
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NEFT">NEFT</SelectItem>
                    <SelectItem value="RTGS">RTGS</SelectItem>
                    <SelectItem value="cheque">Cheque</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>
                  {form.paymentMode === "cheque" ? "Cheque Number" : "UTR Number"}
                </Label>
                <Input
                  className="mt-1"
                  value={
                    form.paymentMode === "cheque"
                      ? form.chequeNumber
                      : form.utrNumber
                  }
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      [form.paymentMode === "cheque"
                        ? "chequeNumber"
                        : "utrNumber"]: e.target.value,
                    }))
                  }
                />
              </div>
              <div>
                <Label>Bank Name</Label>
                <Input
                  className="mt-1"
                  value={form.bankName}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, bankName: e.target.value }))
                  }
                />
              </div>
              <div>
                <Label>Gross Settlement Amount</Label>
                <Input
                  className="mt-1"
                  type="number"
                  value={form.grossSettlementAmount}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      grossSettlementAmount: e.target.value,
                    }))
                  }
                />
              </div>
              <div>
                <Label>TDS Deducted</Label>
                <Input
                  className="mt-1"
                  type="number"
                  value={form.tdsDeducted}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, tdsDeducted: e.target.value }))
                  }
                />
              </div>
              <div>
                <Label>TDS Rate (%)</Label>
                <Input
                  className="mt-1"
                  type="number"
                  value={form.tdsRate}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, tdsRate: e.target.value }))
                  }
                />
              </div>
              <div>
                <Label>Total Deductions</Label>
                <Input
                  className="mt-1"
                  type="number"
                  value={form.totalDeductions}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      totalDeductions: e.target.value,
                    }))
                  }
                />
              </div>
              <div className="flex items-center pt-6">
                <div>
                  <p className="text-sm text-muted-foreground">Net Amount</p>
                  <p className="text-lg font-bold">
                    {formatCurrency(netAmount)}
                  </p>
                </div>
              </div>
            </div>

            {isShortSettlement && (
              <div className="mt-4 p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-600" />
                <div>
                  <p className="text-sm font-medium text-amber-800">
                    Short Settlement Detected
                  </p>
                  <p className="text-xs text-amber-700">
                    Net amount {formatCurrency(netAmount)} is less than claim
                    amount {formatCurrency(selectedClaim?.claim_amount)}.
                    Consider raising a dispute after recording.
                  </p>
                </div>
              </div>
            )}

            <div className="mt-4 flex gap-2 justify-end">
              <Button variant="outline" onClick={() => setShowForm(false)}>
                Cancel
              </Button>
              <Button
                onClick={() => {
                  if (!form.settlementDate || !form.grossSettlementAmount) {
                    toast({
                      title: "Settlement date and amount are required",
                      variant: "destructive",
                    });
                    return;
                  }
                  createMut.mutate(form);
                }}
                disabled={createMut.isPending}
              >
                Record Settlement
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {settlements?.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Settlement Records</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="pb-2 font-medium">Date</th>
                    <th className="pb-2 font-medium">Mode</th>
                    <th className="pb-2 font-medium">UTR / Cheque</th>
                    <th className="pb-2 font-medium">Gross</th>
                    <th className="pb-2 font-medium">TDS</th>
                    <th className="pb-2 font-medium">Deductions</th>
                    <th className="pb-2 font-medium">Net Received</th>
                  </tr>
                </thead>
                <tbody>
                  {settlements.map((s: any) => (
                    <tr key={s.id} className="border-b last:border-0">
                      <td className="py-2">
                        {formatDate(s.settlement_date)}
                      </td>
                      <td className="py-2">{s.payment_mode}</td>
                      <td className="py-2">
                        {s.utr_number || s.cheque_number || "--"}
                      </td>
                      <td className="py-2">
                        {formatCurrency(s.gross_settlement_amount)}
                      </td>
                      <td className="py-2">
                        {formatCurrency(s.tds_deducted)} ({s.tds_rate}%)
                      </td>
                      <td className="py-2">
                        {formatCurrency(s.total_deductions)}
                      </td>
                      <td className="py-2 font-medium">
                        {formatCurrency(s.net_amount_received)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function DisputesTab() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedClaimId, setSelectedClaimId] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    disputeType: "short_settlement",
    disputeAmount: "",
    disputeDescription: "",
  });

  const { data: claims } = useQuery({
    queryKey: ["claims-list", "all"],
    queryFn: () => api("/list?status=all"),
  });

  const { data: disputes, refetch } = useQuery({
    queryKey: ["claim-disputes", selectedClaimId],
    queryFn: () => api(`/${selectedClaimId}/disputes`),
    enabled: !!selectedClaimId,
  });

  const createMut = useMutation({
    mutationFn: (body: any) =>
      api(`/${selectedClaimId}/disputes`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      toast({ title: "Dispute raised" });
      refetch();
      qc.invalidateQueries({ queryKey: ["claims-list"] });
      qc.invalidateQueries({ queryKey: ["claims-dashboard"] });
      setShowForm(false);
      setForm({
        disputeType: "short_settlement",
        disputeAmount: "",
        disputeDescription: "",
      });
    },
    onError: (e: any) =>
      toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const resolveMut = useMutation({
    mutationFn: ({ id, body }: { id: number; body: any }) =>
      api(`/disputes/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    onSuccess: () => {
      toast({ title: "Dispute updated" });
      refetch();
    },
  });

  return (
    <div className="space-y-6 mt-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Select Claim</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-4 items-end">
            <div className="flex-1 max-w-md">
              <Select value={selectedClaimId} onValueChange={setSelectedClaimId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a claim" />
                </SelectTrigger>
                <SelectContent>
                  {claims?.map((c: any) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.claim_number} - {c.first_name} {c.last_name} (
                      {formatCurrency(c.claim_amount)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {selectedClaimId && (
              <Button variant="outline" onClick={() => setShowForm(true)}>
                <Scale className="h-4 w-4 mr-2" />
                Raise Dispute
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {showForm && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Raise Dispute</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <Label>Dispute Type</Label>
                <Select
                  value={form.disputeType}
                  onValueChange={(v) =>
                    setForm((p) => ({ ...p, disputeType: v }))
                  }
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="short_settlement">
                      Short Settlement
                    </SelectItem>
                    <SelectItem value="wrongful_deduction">
                      Wrongful Deduction
                    </SelectItem>
                    <SelectItem value="unjustified_denial">
                      Unjustified Denial
                    </SelectItem>
                    <SelectItem value="delayed_payment">
                      Delayed Payment
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Dispute Amount</Label>
                <Input
                  className="mt-1"
                  type="number"
                  value={form.disputeAmount}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, disputeAmount: e.target.value }))
                  }
                />
              </div>
              <div className="md:col-span-3">
                <Label>Description</Label>
                <Textarea
                  className="mt-1"
                  rows={3}
                  value={form.disputeDescription}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      disputeDescription: e.target.value,
                    }))
                  }
                  placeholder="Describe the dispute..."
                />
              </div>
            </div>
            <div className="mt-4 flex gap-2 justify-end">
              <Button variant="outline" onClick={() => setShowForm(false)}>
                Cancel
              </Button>
              <Button
                onClick={() => {
                  if (!form.disputeAmount || !form.disputeDescription) {
                    toast({
                      title: "Amount and description required",
                      variant: "destructive",
                    });
                    return;
                  }
                  createMut.mutate({
                    disputeType: form.disputeType,
                    disputeAmount: Number(form.disputeAmount),
                    disputeDescription: form.disputeDescription,
                  });
                }}
                disabled={createMut.isPending}
              >
                Raise Dispute
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {disputes?.length > 0 && (
        <div className="space-y-3">
          {disputes.map((d: any) => (
            <Card key={d.id}>
              <CardContent className="pt-4">
                <div className="flex justify-between items-start">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className="capitalize">
                        {d.dispute_type?.replace(/_/g, " ")}
                      </Badge>
                      <Badge
                        variant={
                          d.status === "resolved"
                            ? "default"
                            : d.status === "escalated"
                              ? "destructive"
                              : "secondary"
                        }
                        className="capitalize"
                      >
                        {d.status}
                      </Badge>
                    </div>
                    <p className="text-sm mt-2">{d.dispute_description}</p>
                    <p className="text-sm font-medium">
                      Dispute Amount: {formatCurrency(d.dispute_amount)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Raised: {formatDate(d.dispute_raised_at)}
                    </p>
                  </div>
                  <div className="text-right space-y-1">
                    {d.resolution && (
                      <Badge className="capitalize">
                        {d.resolution?.replace(/_/g, " ")}
                      </Badge>
                    )}
                    {d.resolved_amount != null && (
                      <p className="text-sm">
                        Resolved: {formatCurrency(d.resolved_amount)}
                      </p>
                    )}
                  </div>
                </div>

                {d.tpa_response && (
                  <div className="mt-3 p-3 bg-blue-50 rounded-lg">
                    <p className="text-xs font-medium text-blue-800 mb-1">
                      TPA Response ({formatDate(d.tpa_response_at)}):
                    </p>
                    <p className="text-sm text-blue-900">{d.tpa_response}</p>
                  </div>
                )}

                {d.status === "open" && (
                  <div className="mt-3 flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        resolveMut.mutate({
                          id: d.id,
                          body: {
                            status: "escalated",
                            resolution: "escalated_to_ombudsman",
                          },
                        })
                      }
                    >
                      Escalate to Ombudsman
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
