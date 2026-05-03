import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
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
import {
  Shield,
  Search,
  Plus,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  FileText,
  Users,
  Building2,
  CreditCard,
  ClipboardCheck,
  ArrowUpDown,
  RefreshCw,
} from "lucide-react";

const API = "/api/patient-insurance";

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

const INSURANCE_TYPES = [
  { value: "tpa", label: "TPA (Third Party Administrator)" },
  { value: "direct_insurer", label: "Direct Insurer" },
  { value: "government_scheme", label: "Government Scheme" },
  { value: "corporate", label: "Corporate" },
  { value: "self_pay", label: "Self Pay" },
];

const ROOM_TYPES = [
  { value: "general", label: "General Ward" },
  { value: "semi_private", label: "Semi-Private" },
  { value: "private", label: "Private" },
  { value: "ICU", label: "ICU" },
];

const RELATIONSHIPS = [
  { value: "self", label: "Self" },
  { value: "spouse", label: "Spouse" },
  { value: "child", label: "Child" },
  { value: "parent", label: "Parent" },
];

const ADMISSION_TYPES = [
  { value: "cashless", label: "Cashless" },
  { value: "reimbursement", label: "Reimbursement" },
  { value: "corporate_credit", label: "Corporate Credit" },
  { value: "government_scheme", label: "Government Scheme" },
  { value: "self_pay", label: "Self Pay" },
];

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

export default function PatientInsurance() {
  const [tab, setTab] = useState("dashboard");

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Patient Insurance Registration
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Policy verification, eligibility checks, and admission insurance
            linking
          </p>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
          <TabsTrigger value="register">Register Insurance</TabsTrigger>
          <TabsTrigger value="verify">Eligibility Verification</TabsTrigger>
          <TabsTrigger value="admission">Admission Linking</TabsTrigger>
          <TabsTrigger value="history">Profile History</TabsTrigger>
        </TabsList>

        <TabsContent value="dashboard">
          <DashboardTab />
        </TabsContent>
        <TabsContent value="register">
          <RegisterTab />
        </TabsContent>
        <TabsContent value="verify">
          <VerifyTab />
        </TabsContent>
        <TabsContent value="admission">
          <AdmissionTab />
        </TabsContent>
        <TabsContent value="history">
          <HistoryTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function DashboardTab() {
  const { data: summary } = useQuery({
    queryKey: ["patient-insurance-summary"],
    queryFn: () => api("/summary"),
  });

  return (
    <div className="space-y-6 mt-4">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-50 rounded-lg">
                <Shield className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Total Profiles</p>
                <p className="text-2xl font-bold">
                  {summary?.totalProfiles || 0}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-50 rounded-lg">
                <CheckCircle2 className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Active Policies</p>
                <p className="text-2xl font-bold">
                  {summary?.activeProfiles || 0}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-purple-50 rounded-lg">
                <CreditCard className="h-5 w-5 text-purple-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">
                  Insurance Types
                </p>
                <p className="text-2xl font-bold">
                  {summary?.byType?.length || 0}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-amber-50 rounded-lg">
                <ClipboardCheck className="h-5 w-5 text-amber-600" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">
                  Recent Checks
                </p>
                <p className="text-2xl font-bold">
                  {summary?.recentChecks?.length || 0}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {summary?.byType?.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Active Profiles by Type</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex gap-4 flex-wrap">
              {summary.byType.map((t: any) => (
                <div
                  key={t.insurance_type}
                  className="flex items-center gap-2 px-3 py-2 bg-muted rounded-lg"
                >
                  <span className="text-sm font-medium capitalize">
                    {t.insurance_type.replace("_", " ")}
                  </span>
                  <Badge variant="secondary">{t.count}</Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {summary?.recentChecks?.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Recent Eligibility Checks
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="pb-2 font-medium">Patient</th>
                    <th className="pb-2 font-medium">MRN</th>
                    <th className="pb-2 font-medium">Date</th>
                    <th className="pb-2 font-medium">Mode</th>
                    <th className="pb-2 font-medium">Policy Valid</th>
                    <th className="pb-2 font-medium">Network</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.recentChecks.map((c: any) => (
                    <tr key={c.id} className="border-b last:border-0">
                      <td className="py-2">
                        {c.first_name} {c.last_name}
                      </td>
                      <td className="py-2">{c.mrn}</td>
                      <td className="py-2">{formatDate(c.check_date)}</td>
                      <td className="py-2">
                        <Badge variant="outline" className="capitalize">
                          {c.check_mode}
                        </Badge>
                      </td>
                      <td className="py-2">
                        {c.policy_valid ? (
                          <CheckCircle2 className="h-4 w-4 text-green-600" />
                        ) : (
                          <XCircle className="h-4 w-4 text-red-500" />
                        )}
                      </td>
                      <td className="py-2">
                        {c.network_hospital_confirmed ? (
                          <CheckCircle2 className="h-4 w-4 text-green-600" />
                        ) : (
                          <XCircle className="h-4 w-4 text-red-500" />
                        )}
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

function PatientSearchField({
  onSelect,
}: {
  onSelect: (p: any) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<any[]>([]);
  const [showResults, setShowResults] = useState(false);

  const search = useCallback(async (q: string) => {
    if (q.length < 2) {
      setResults([]);
      return;
    }
    try {
      const data = await api(`/patient-search?q=${encodeURIComponent(q)}`);
      setResults(data);
      setShowResults(true);
    } catch {
      setResults([]);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => search(query), 300);
    return () => clearTimeout(t);
  }, [query, search]);

  return (
    <div className="relative">
      <Label>Search Patient</Label>
      <div className="relative mt-1">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          className="pl-9"
          placeholder="Name, MRN, or phone..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => results.length > 0 && setShowResults(true)}
        />
      </div>
      {showResults && results.length > 0 && (
        <div className="absolute z-50 mt-1 w-full bg-white border rounded-lg shadow-lg max-h-60 overflow-y-auto">
          {results.map((p) => (
            <button
              key={p.id}
              type="button"
              className="w-full text-left px-4 py-2 hover:bg-muted text-sm border-b last:border-0"
              onClick={() => {
                onSelect(p);
                setQuery(`${p.first_name} ${p.last_name} (${p.mrn})`);
                setShowResults(false);
              }}
            >
              <div className="font-medium">
                {p.first_name} {p.last_name}
              </div>
              <div className="text-xs text-muted-foreground">
                MRN: {p.mrn} | {p.gender} | {p.phone || "--"}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function RegisterTab() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [form, setForm] = useState({
    insuranceType: "",
    tpaId: "",
    insuranceCompanyId: "",
    governmentSchemeId: "",
    corporateAccountId: "",
    policyNumber: "",
    memberId: "",
    employeeId: "",
    policyHolderName: "",
    relationshipToPatient: "self",
    sumInsured: "",
    balanceSumInsured: "",
    policyStartDate: "",
    policyEndDate: "",
    roomEntitlement: "general",
    copayPercent: "0",
    copayApplicable: false,
    pedWaitingOver: false,
    pedConditions: "",
  });

  const { data: options } = useQuery({
    queryKey: ["insurance-lookup-options"],
    queryFn: () => api("/lookup-options"),
  });

  const { data: existingProfiles } = useQuery({
    queryKey: ["patient-profiles", selectedPatient?.id],
    queryFn: () => api(`/profiles/${selectedPatient.id}`),
    enabled: !!selectedPatient?.id,
  });

  const createMutation = useMutation({
    mutationFn: (body: any) =>
      api("/profiles", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: () => {
      toast({ title: "Insurance profile registered" });
      qc.invalidateQueries({ queryKey: ["patient-profiles"] });
      qc.invalidateQueries({ queryKey: ["patient-insurance-summary"] });
      resetForm();
    },
    onError: (e: any) =>
      toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  function resetForm() {
    setForm({
      insuranceType: "",
      tpaId: "",
      insuranceCompanyId: "",
      governmentSchemeId: "",
      corporateAccountId: "",
      policyNumber: "",
      memberId: "",
      employeeId: "",
      policyHolderName: "",
      relationshipToPatient: "self",
      sumInsured: "",
      balanceSumInsured: "",
      policyStartDate: "",
      policyEndDate: "",
      roomEntitlement: "general",
      copayPercent: "0",
      copayApplicable: false,
      pedWaitingOver: false,
      pedConditions: "",
    });
  }

  function handleSubmit() {
    if (!selectedPatient) {
      toast({
        title: "Select a patient first",
        variant: "destructive",
      });
      return;
    }
    if (!form.insuranceType) {
      toast({
        title: "Select insurance type",
        variant: "destructive",
      });
      return;
    }

    createMutation.mutate({
      patientId: selectedPatient.id,
      insuranceType: form.insuranceType,
      tpaId: form.tpaId ? Number(form.tpaId) : null,
      insuranceCompanyId: form.insuranceCompanyId
        ? Number(form.insuranceCompanyId)
        : null,
      governmentSchemeId: form.governmentSchemeId
        ? Number(form.governmentSchemeId)
        : null,
      corporateAccountId: form.corporateAccountId
        ? Number(form.corporateAccountId)
        : null,
      policyNumber: form.policyNumber || null,
      memberId: form.memberId || null,
      employeeId: form.employeeId || null,
      policyHolderName: form.policyHolderName || null,
      relationshipToPatient: form.relationshipToPatient,
      sumInsured: form.sumInsured ? Number(form.sumInsured) : null,
      balanceSumInsured: form.balanceSumInsured
        ? Number(form.balanceSumInsured)
        : form.sumInsured
          ? Number(form.sumInsured)
          : null,
      policyStartDate: form.policyStartDate || null,
      policyEndDate: form.policyEndDate || null,
      roomEntitlement: form.roomEntitlement,
      copayPercent: Number(form.copayPercent) || 0,
      copayApplicable: form.copayApplicable,
      pedWaitingOver: form.pedWaitingOver,
      pedConditions: form.pedConditions
        ? form.pedConditions.split(",").map((s) => s.trim())
        : null,
    });
  }

  const setField = (k: string, v: any) => setForm((p) => ({ ...p, [k]: v }));

  return (
    <div className="space-y-6 mt-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Search className="h-4 w-4" /> Patient Lookup
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="max-w-md">
            <PatientSearchField onSelect={setSelectedPatient} />
          </div>
          {selectedPatient && (
            <div className="mt-4 p-3 bg-muted rounded-lg flex items-center gap-4">
              <div>
                <p className="font-medium">
                  {selectedPatient.first_name} {selectedPatient.last_name}
                </p>
                <p className="text-sm text-muted-foreground">
                  MRN: {selectedPatient.mrn} | {selectedPatient.gender} |
                  DOB: {formatDate(selectedPatient.date_of_birth)}
                </p>
              </div>
              {existingProfiles?.length > 0 && (
                <Badge variant="secondary">
                  {existingProfiles.length} existing{" "}
                  {existingProfiles.length === 1 ? "profile" : "profiles"}
                </Badge>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {existingProfiles?.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Existing Insurance Profiles
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {existingProfiles.map((p: any) => (
                <ProfileSummaryCard key={p.id} profile={p} />
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Plus className="h-4 w-4" /> Register New Insurance
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <Label>Insurance Type</Label>
              <Select
                value={form.insuranceType}
                onValueChange={(v) => setField("insuranceType", v)}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="Select type" />
                </SelectTrigger>
                <SelectContent>
                  {INSURANCE_TYPES.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {form.insuranceType === "tpa" && (
              <div>
                <Label>TPA</Label>
                <Select
                  value={form.tpaId}
                  onValueChange={(v) => setField("tpaId", v)}
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder="Select TPA" />
                  </SelectTrigger>
                  <SelectContent>
                    {options?.tpas?.map((t: any) => (
                      <SelectItem key={t.id} value={String(t.id)}>
                        {t.tpa_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {form.insuranceType === "direct_insurer" && (
              <div>
                <Label>Insurance Company</Label>
                <Select
                  value={form.insuranceCompanyId}
                  onValueChange={(v) => setField("insuranceCompanyId", v)}
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder="Select insurer" />
                  </SelectTrigger>
                  <SelectContent>
                    {options?.insurers?.map((i: any) => (
                      <SelectItem key={i.id} value={String(i.id)}>
                        {i.company_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {form.insuranceType === "government_scheme" && (
              <div>
                <Label>Government Scheme</Label>
                <Select
                  value={form.governmentSchemeId}
                  onValueChange={(v) => setField("governmentSchemeId", v)}
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder="Select scheme" />
                  </SelectTrigger>
                  <SelectContent>
                    {options?.schemes?.map((s: any) => (
                      <SelectItem key={s.id} value={String(s.id)}>
                        {s.scheme_name} ({s.scheme_type})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {form.insuranceType === "corporate" && (
              <div>
                <Label>Corporate Account</Label>
                <Select
                  value={form.corporateAccountId}
                  onValueChange={(v) => setField("corporateAccountId", v)}
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder="Select corporate" />
                  </SelectTrigger>
                  <SelectContent>
                    {options?.corporates?.map((c: any) => (
                      <SelectItem key={c.id} value={String(c.id)}>
                        {c.company_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div>
              <Label>Policy Number</Label>
              <Input
                className="mt-1"
                value={form.policyNumber}
                onChange={(e) => setField("policyNumber", e.target.value)}
                placeholder="Policy / Card number"
              />
            </div>

            <div>
              <Label>Member ID</Label>
              <Input
                className="mt-1"
                value={form.memberId}
                onChange={(e) => setField("memberId", e.target.value)}
                placeholder="Member / Beneficiary ID"
              />
            </div>

            {(form.insuranceType === "corporate" ||
              form.insuranceType === "government_scheme") && (
              <div>
                <Label>Employee / Card ID</Label>
                <Input
                  className="mt-1"
                  value={form.employeeId}
                  onChange={(e) => setField("employeeId", e.target.value)}
                  placeholder="Employee ID or scheme card ID"
                />
              </div>
            )}

            <div>
              <Label>Policy Holder Name</Label>
              <Input
                className="mt-1"
                value={form.policyHolderName}
                onChange={(e) => setField("policyHolderName", e.target.value)}
              />
            </div>

            <div>
              <Label>Relationship to Patient</Label>
              <Select
                value={form.relationshipToPatient}
                onValueChange={(v) => setField("relationshipToPatient", v)}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RELATIONSHIPS.map((r) => (
                    <SelectItem key={r.value} value={r.value}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Sum Insured</Label>
              <Input
                className="mt-1"
                type="number"
                value={form.sumInsured}
                onChange={(e) => setField("sumInsured", e.target.value)}
                placeholder="Total sum insured"
              />
            </div>

            <div>
              <Label>Balance Sum Insured</Label>
              <Input
                className="mt-1"
                type="number"
                value={form.balanceSumInsured}
                onChange={(e) => setField("balanceSumInsured", e.target.value)}
                placeholder="Remaining balance"
              />
            </div>

            <div>
              <Label>Policy Start Date</Label>
              <Input
                className="mt-1"
                type="date"
                value={form.policyStartDate}
                onChange={(e) => setField("policyStartDate", e.target.value)}
              />
            </div>

            <div>
              <Label>Policy End Date</Label>
              <Input
                className="mt-1"
                type="date"
                value={form.policyEndDate}
                onChange={(e) => setField("policyEndDate", e.target.value)}
              />
            </div>

            <div>
              <Label>Room Entitlement</Label>
              <Select
                value={form.roomEntitlement}
                onValueChange={(v) => setField("roomEntitlement", v)}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROOM_TYPES.map((r) => (
                    <SelectItem key={r.value} value={r.value}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Co-Pay %</Label>
              <Input
                className="mt-1"
                type="number"
                value={form.copayPercent}
                onChange={(e) => setField("copayPercent", e.target.value)}
                min="0"
                max="100"
              />
            </div>

            <div className="flex items-center gap-6 pt-6">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={form.copayApplicable}
                  onCheckedChange={(v) => setField("copayApplicable", !!v)}
                />
                Co-Pay Applicable
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={form.pedWaitingOver}
                  onCheckedChange={(v) => setField("pedWaitingOver", !!v)}
                />
                PED Waiting Over
              </label>
            </div>

            <div className="md:col-span-2">
              <Label>Pre-Existing Disease Conditions (comma-separated)</Label>
              <Input
                className="mt-1"
                value={form.pedConditions}
                onChange={(e) => setField("pedConditions", e.target.value)}
                placeholder="e.g. Diabetes, Hypertension"
              />
            </div>
          </div>

          <div className="mt-6 flex justify-end">
            <Button onClick={handleSubmit} disabled={createMutation.isPending}>
              <Plus className="h-4 w-4 mr-2" />
              Register Insurance Profile
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function ProfileSummaryCard({ profile: p }: { profile: any }) {
  const typeLabel =
    INSURANCE_TYPES.find((t) => t.value === p.insurance_type)?.label ||
    p.insurance_type;
  const providerName =
    p.tpa_name || p.insurer_name || p.scheme_name || p.corporate_name || "--";

  const policyExpired = p.policy_end_date && new Date(p.policy_end_date) < new Date();
  const balanceLow = p.sum_insured && p.balance_sum_insured &&
    Number(p.balance_sum_insured) < Number(p.sum_insured) * 0.2;

  return (
    <div
      className={`p-4 border rounded-lg ${p.is_active ? "bg-white" : "bg-muted/50 opacity-70"}`}
    >
      <div className="flex items-start justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="font-medium">{typeLabel}</span>
            <Badge variant={p.is_active ? "default" : "secondary"}>
              {p.is_active ? "Active" : "Inactive"}
            </Badge>
            {policyExpired && (
              <Badge variant="destructive">Expired</Badge>
            )}
            {balanceLow && !policyExpired && (
              <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">
                Low Balance
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Provider: {providerName}
          </p>
          <p className="text-sm">
            Policy: {p.policy_number || "--"} | Member: {p.member_id || "--"}
          </p>
        </div>
        <div className="text-right space-y-1">
          <p className="text-sm">
            Sum Insured: <span className="font-medium">{formatCurrency(p.sum_insured)}</span>
          </p>
          <p className="text-sm">
            Balance:{" "}
            <span className={`font-medium ${balanceLow ? "text-amber-600" : ""}`}>
              {formatCurrency(p.balance_sum_insured)}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">
            {formatDate(p.policy_start_date)} - {formatDate(p.policy_end_date)}
          </p>
        </div>
      </div>
      <div className="mt-2 flex gap-4 text-xs text-muted-foreground">
        <span>Room: {ROOM_TYPES.find((r) => r.value === p.room_entitlement)?.label || p.room_entitlement}</span>
        <span>Co-Pay: {p.copay_applicable ? `${p.copay_percent}%` : "N/A"}</span>
        <span>PED: {p.ped_waiting_over ? "Cleared" : "Pending"}</span>
        <span>
          Holder: {p.policy_holder_name || "--"} ({p.relationship_to_patient})
        </span>
      </div>
    </div>
  );
}

function VerifyTab() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [selectedProfile, setSelectedProfile] = useState<any>(null);
  const [checkMode, setCheckMode] = useState("manual");
  const [verifyForm, setVerifyForm] = useState({
    policyValid: false,
    networkHospitalConfirmed: false,
    balanceSumInsuredVerified: "",
    roomEntitlementVerified: "",
    pedStatusVerified: "",
    verificationNotes: "",
  });
  const [policyVerifyResult, setPolicyVerifyResult] = useState<any>(null);
  const [pmjayResult, setPmjayResult] = useState<any>(null);

  const { data: profiles } = useQuery({
    queryKey: ["patient-profiles", selectedPatient?.id],
    queryFn: () => api(`/profiles/${selectedPatient.id}`),
    enabled: !!selectedPatient?.id,
  });

  const { data: checks } = useQuery({
    queryKey: ["eligibility-checks", selectedProfile?.id],
    queryFn: () => api(`/eligibility/${selectedProfile.id}`),
    enabled: !!selectedProfile?.id,
  });

  const createCheckMut = useMutation({
    mutationFn: (body: any) =>
      api("/eligibility", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: () => {
      toast({ title: "Eligibility check recorded" });
      qc.invalidateQueries({ queryKey: ["eligibility-checks"] });
      qc.invalidateQueries({ queryKey: ["patient-insurance-summary"] });
    },
    onError: (e: any) =>
      toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  async function handlePolicyVerify() {
    if (!selectedProfile?.tpa_id || !selectedProfile?.policy_number) {
      toast({ title: "TPA and policy number required", variant: "destructive" });
      return;
    }
    try {
      const result = await api(
        `/verify-policy/${selectedProfile.tpa_id}?policy_number=${encodeURIComponent(selectedProfile.policy_number)}`
      );
      setPolicyVerifyResult(result);
      if (result.found) {
        setVerifyForm((prev) => ({
          ...prev,
          policyValid: result.policyValid,
          balanceSumInsuredVerified: String(result.balanceSumInsured || ""),
          roomEntitlementVerified: result.roomEntitlement || "",
        }));
      }
    } catch (e: any) {
      toast({ title: "Verification failed", description: e.message, variant: "destructive" });
    }
  }

  async function handlePmjayVerify() {
    if (!selectedProfile?.member_id) {
      toast({ title: "Beneficiary ID required", variant: "destructive" });
      return;
    }
    try {
      const result = await api("/pmjay/verify-beneficiary", {
        method: "POST",
        body: JSON.stringify({
          beneficiaryId: selectedProfile.member_id,
          patientName: selectedPatient
            ? `${selectedPatient.first_name} ${selectedPatient.last_name}`
            : "",
        }),
      });
      setPmjayResult(result);
      if (result.verified) {
        setVerifyForm((prev) => ({
          ...prev,
          policyValid: true,
          networkHospitalConfirmed: result.networkHospital,
          balanceSumInsuredVerified: String(result.coverage || ""),
        }));
      }
    } catch (e: any) {
      toast({ title: "PMJAY verification failed", description: e.message, variant: "destructive" });
    }
  }

  function submitCheck() {
    if (!selectedPatient || !selectedProfile) return;
    createCheckMut.mutate({
      patientId: selectedPatient.id,
      insuranceProfileId: selectedProfile.id,
      checkMode,
      policyValid: verifyForm.policyValid,
      networkHospitalConfirmed: verifyForm.networkHospitalConfirmed,
      balanceSumInsuredVerified: verifyForm.balanceSumInsuredVerified
        ? Number(verifyForm.balanceSumInsuredVerified)
        : null,
      roomEntitlementVerified: verifyForm.roomEntitlementVerified || null,
      pedStatusVerified: verifyForm.pedStatusVerified || null,
      verificationNotes: verifyForm.verificationNotes || null,
    });
  }

  return (
    <div className="space-y-6 mt-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Select Patient and Insurance Profile
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-md">
            <PatientSearchField onSelect={(p) => { setSelectedPatient(p); setSelectedProfile(null); }} />
          </div>

          {profiles?.length > 0 && (
            <div className="space-y-2">
              <Label>Select Insurance Profile</Label>
              {profiles.map((p: any) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedProfile(p)}
                  className={`w-full text-left p-3 border rounded-lg transition-colors ${
                    selectedProfile?.id === p.id
                      ? "border-primary bg-primary/5"
                      : "hover:bg-muted"
                  }`}
                >
                  <div className="flex justify-between items-center">
                    <span className="font-medium capitalize">
                      {p.insurance_type.replace("_", " ")}
                    </span>
                    <span className="text-sm">
                      {p.policy_number || "No policy #"}
                    </span>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {p.tpa_name || p.insurer_name || p.scheme_name || p.corporate_name || "Self Pay"}{" "}
                    | Sum: {formatCurrency(p.sum_insured)}
                  </p>
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {selectedProfile && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <ClipboardCheck className="h-4 w-4" />
                Eligibility Verification
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-4 items-end">
                <div className="w-48">
                  <Label>Verification Mode</Label>
                  <Select value={checkMode} onValueChange={setCheckMode}>
                    <SelectTrigger className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="manual">Manual</SelectItem>
                      <SelectItem value="portal_lookup">Portal Lookup</SelectItem>
                      <SelectItem value="api">API Verification</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {checkMode === "api" && selectedProfile.insurance_type === "tpa" && (
                  <Button variant="outline" onClick={handlePolicyVerify}>
                    <RefreshCw className="h-4 w-4 mr-2" />
                    Verify via TPA
                  </Button>
                )}

                {checkMode === "api" && selectedProfile.insurance_type === "government_scheme" && (
                  <Button variant="outline" onClick={handlePmjayVerify}>
                    <RefreshCw className="h-4 w-4 mr-2" />
                    Verify PMJAY
                  </Button>
                )}
              </div>

              {policyVerifyResult && (
                <div
                  className={`p-3 rounded-lg text-sm ${
                    policyVerifyResult.found
                      ? "bg-green-50 text-green-800"
                      : "bg-amber-50 text-amber-800"
                  }`}
                >
                  {policyVerifyResult.found
                    ? `Policy verified. Valid: ${policyVerifyResult.policyValid ? "Yes" : "No"}. Balance: ${formatCurrency(policyVerifyResult.balanceSumInsured)}. Room: ${policyVerifyResult.roomEntitlement}.`
                    : policyVerifyResult.message}
                </div>
              )}

              {pmjayResult && (
                <div className="p-3 rounded-lg text-sm bg-green-50 text-green-800">
                  {pmjayResult.message}
                </div>
              )}

              <div className="border rounded-lg p-4 space-y-3">
                <p className="font-medium text-sm">Eligibility Checklist</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="flex items-center gap-3 p-2 rounded border">
                    <Checkbox
                      checked={verifyForm.policyValid}
                      onCheckedChange={(v) =>
                        setVerifyForm((p) => ({ ...p, policyValid: !!v }))
                      }
                    />
                    <div>
                      <p className="text-sm font-medium">Policy Active</p>
                      <p className="text-xs text-muted-foreground">
                        Policy is within validity period
                      </p>
                    </div>
                    {verifyForm.policyValid ? (
                      <CheckCircle2 className="h-5 w-5 text-green-600 ml-auto" />
                    ) : (
                      <XCircle className="h-5 w-5 text-red-400 ml-auto" />
                    )}
                  </label>

                  <label className="flex items-center gap-3 p-2 rounded border">
                    <Checkbox
                      checked={verifyForm.networkHospitalConfirmed}
                      onCheckedChange={(v) =>
                        setVerifyForm((p) => ({
                          ...p,
                          networkHospitalConfirmed: !!v,
                        }))
                      }
                    />
                    <div>
                      <p className="text-sm font-medium">Network Hospital</p>
                      <p className="text-xs text-muted-foreground">
                        Hospital is in TPA/insurer network
                      </p>
                    </div>
                    {verifyForm.networkHospitalConfirmed ? (
                      <CheckCircle2 className="h-5 w-5 text-green-600 ml-auto" />
                    ) : (
                      <XCircle className="h-5 w-5 text-red-400 ml-auto" />
                    )}
                  </label>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <Label className="text-xs">Balance Sum Insured Verified</Label>
                    <Input
                      className="mt-1"
                      type="number"
                      value={verifyForm.balanceSumInsuredVerified}
                      onChange={(e) =>
                        setVerifyForm((p) => ({
                          ...p,
                          balanceSumInsuredVerified: e.target.value,
                        }))
                      }
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Room Entitlement Verified</Label>
                    <Select
                      value={verifyForm.roomEntitlementVerified}
                      onValueChange={(v) =>
                        setVerifyForm((p) => ({
                          ...p,
                          roomEntitlementVerified: v,
                        }))
                      }
                    >
                      <SelectTrigger className="mt-1">
                        <SelectValue placeholder="Select" />
                      </SelectTrigger>
                      <SelectContent>
                        {ROOM_TYPES.map((r) => (
                          <SelectItem key={r.value} value={r.value}>
                            {r.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">PED Status</Label>
                    <Input
                      className="mt-1"
                      value={verifyForm.pedStatusVerified}
                      onChange={(e) =>
                        setVerifyForm((p) => ({
                          ...p,
                          pedStatusVerified: e.target.value,
                        }))
                      }
                      placeholder="e.g. 2-year wait cleared"
                    />
                  </div>
                </div>

                <div>
                  <Label className="text-xs">Verification Notes</Label>
                  <Textarea
                    className="mt-1"
                    value={verifyForm.verificationNotes}
                    onChange={(e) =>
                      setVerifyForm((p) => ({
                        ...p,
                        verificationNotes: e.target.value,
                      }))
                    }
                    rows={2}
                    placeholder="Additional notes..."
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <Button onClick={submitCheck} disabled={createCheckMut.isPending}>
                  <ClipboardCheck className="h-4 w-4 mr-2" />
                  Record Verification
                </Button>
              </div>
            </CardContent>
          </Card>

          {checks?.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Previous Eligibility Checks
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left">
                        <th className="pb-2 font-medium">Date</th>
                        <th className="pb-2 font-medium">Mode</th>
                        <th className="pb-2 font-medium">Policy</th>
                        <th className="pb-2 font-medium">Network</th>
                        <th className="pb-2 font-medium">Balance Verified</th>
                        <th className="pb-2 font-medium">Room</th>
                        <th className="pb-2 font-medium">Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {checks.map((c: any) => (
                        <tr key={c.id} className="border-b last:border-0">
                          <td className="py-2">{formatDate(c.check_date)}</td>
                          <td className="py-2">
                            <Badge variant="outline" className="capitalize">
                              {c.check_mode}
                            </Badge>
                          </td>
                          <td className="py-2">
                            {c.policy_valid ? (
                              <CheckCircle2 className="h-4 w-4 text-green-600" />
                            ) : (
                              <XCircle className="h-4 w-4 text-red-500" />
                            )}
                          </td>
                          <td className="py-2">
                            {c.network_hospital_confirmed ? (
                              <CheckCircle2 className="h-4 w-4 text-green-600" />
                            ) : (
                              <XCircle className="h-4 w-4 text-red-500" />
                            )}
                          </td>
                          <td className="py-2">
                            {formatCurrency(c.balance_sum_insured_verified)}
                          </td>
                          <td className="py-2 capitalize">
                            {c.room_entitlement_verified || "--"}
                          </td>
                          <td className="py-2 max-w-xs truncate">
                            {c.verification_notes || "--"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function AdmissionTab() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [admissionId, setAdmissionId] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [selectedProfile, setSelectedProfile] = useState<any>(null);
  const [form, setForm] = useState({
    admissionType: "cashless",
    preAuthRequired: true,
    initialRoomCategory: "general",
    roomUpgradeFlag: false,
    roomUpgradePatientPayable: "0",
    activeRateCardId: "",
  });

  const { data: profiles } = useQuery({
    queryKey: ["patient-profiles", selectedPatient?.id],
    queryFn: () => api(`/profiles/${selectedPatient.id}`),
    enabled: !!selectedPatient?.id,
  });

  const { data: options } = useQuery({
    queryKey: ["insurance-lookup-options"],
    queryFn: () => api("/lookup-options"),
  });

  const { data: existingLinks } = useQuery({
    queryKey: ["admission-links", admissionId],
    queryFn: () => api(`/admission-links/${admissionId}`),
    enabled: !!admissionId && Number(admissionId) > 0,
  });

  const linkMut = useMutation({
    mutationFn: (body: any) =>
      api("/admission-links", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: () => {
      toast({ title: "Admission linked to insurance profile" });
      qc.invalidateQueries({ queryKey: ["admission-links"] });
    },
    onError: (e: any) =>
      toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  function handleLink() {
    if (!admissionId || !selectedProfile) {
      toast({
        title: "Admission ID and insurance profile required",
        variant: "destructive",
      });
      return;
    }
    const roomEntitled = selectedProfile.room_entitlement || "general";
    const roomActual = form.initialRoomCategory;
    const roomOrder = ["general", "semi_private", "private", "ICU"];
    const upgradeFlag =
      roomOrder.indexOf(roomActual) > roomOrder.indexOf(roomEntitled);

    linkMut.mutate({
      admissionId: Number(admissionId),
      insuranceProfileId: selectedProfile.id,
      admissionType: form.admissionType,
      preAuthRequired: form.preAuthRequired,
      initialRoomCategory: form.initialRoomCategory,
      roomUpgradeFlag: upgradeFlag,
      roomUpgradePatientPayable: upgradeFlag
        ? Number(form.roomUpgradePatientPayable) || 0
        : 0,
      activeRateCardId: form.activeRateCardId
        ? Number(form.activeRateCardId)
        : null,
    });
  }

  const roomEntitled = selectedProfile?.room_entitlement || "general";
  const roomActual = form.initialRoomCategory;
  const roomOrder = ["general", "semi_private", "private", "ICU"];
  const isUpgrade =
    roomOrder.indexOf(roomActual) > roomOrder.indexOf(roomEntitled);

  return (
    <div className="space-y-6 mt-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Building2 className="h-4 w-4" />
            Link Insurance to Admission
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label>IPD Admission ID</Label>
              <Input
                className="mt-1"
                type="number"
                value={admissionId}
                onChange={(e) => setAdmissionId(e.target.value)}
                placeholder="Enter admission ID"
              />
            </div>
            <div>
              <PatientSearchField
                onSelect={(p) => {
                  setSelectedPatient(p);
                  setSelectedProfile(null);
                }}
              />
            </div>
          </div>

          {profiles?.filter((p: any) => p.is_active).length > 0 && (
            <div className="space-y-2">
              <Label>Active Insurance Profiles</Label>
              {profiles
                .filter((p: any) => p.is_active)
                .map((p: any) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedProfile(p)}
                    className={`w-full text-left p-3 border rounded-lg transition-colors ${
                      selectedProfile?.id === p.id
                        ? "border-primary bg-primary/5"
                        : "hover:bg-muted"
                    }`}
                  >
                    <ProfileSummaryCard profile={p} />
                  </button>
                ))}
            </div>
          )}

          {selectedProfile && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <Label>Admission Type</Label>
                  <Select
                    value={form.admissionType}
                    onValueChange={(v) =>
                      setForm((p) => ({ ...p, admissionType: v }))
                    }
                  >
                    <SelectTrigger className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ADMISSION_TYPES.map((a) => (
                        <SelectItem key={a.value} value={a.value}>
                          {a.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label>Admission Room Category</Label>
                  <Select
                    value={form.initialRoomCategory}
                    onValueChange={(v) =>
                      setForm((p) => ({ ...p, initialRoomCategory: v }))
                    }
                  >
                    <SelectTrigger className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ROOM_TYPES.map((r) => (
                        <SelectItem key={r.value} value={r.value}>
                          {r.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label>Rate Card</Label>
                  <Select
                    value={form.activeRateCardId}
                    onValueChange={(v) =>
                      setForm((p) => ({ ...p, activeRateCardId: v }))
                    }
                  >
                    <SelectTrigger className="mt-1">
                      <SelectValue placeholder="Select rate card" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">None</SelectItem>
                      {options?.rateCards?.map((rc: any) => (
                        <SelectItem key={rc.id} value={String(rc.id)}>
                          {rc.card_name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {isUpgrade && (
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg">
                  <div className="flex items-center gap-2 text-amber-800">
                    <AlertTriangle className="h-5 w-5" />
                    <span className="font-medium">Room Upgrade Detected</span>
                  </div>
                  <p className="text-sm text-amber-700 mt-1">
                    Patient is entitled to{" "}
                    <span className="font-medium capitalize">
                      {roomEntitled.replace("_", " ")}
                    </span>{" "}
                    but is being admitted to{" "}
                    <span className="font-medium capitalize">
                      {roomActual.replace("_", " ")}
                    </span>
                    . The daily upgrade difference is patient-payable.
                  </p>
                  <div className="mt-2 max-w-xs">
                    <Label className="text-xs text-amber-800">
                      Daily Room Upgrade Amount (Patient Payable)
                    </Label>
                    <Input
                      className="mt-1"
                      type="number"
                      value={form.roomUpgradePatientPayable}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          roomUpgradePatientPayable: e.target.value,
                        }))
                      }
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={form.preAuthRequired}
                    onCheckedChange={(v) =>
                      setForm((p) => ({ ...p, preAuthRequired: !!v }))
                    }
                  />
                  Pre-Authorization Required
                </label>
              </div>

              <div className="flex justify-end">
                <Button onClick={handleLink} disabled={linkMut.isPending}>
                  <ArrowUpDown className="h-4 w-4 mr-2" />
                  Link to Admission
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {existingLinks?.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Linked Insurance for Admission #{admissionId}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {existingLinks.map((link: any) => (
                <div key={link.id} className="p-4 border rounded-lg space-y-2">
                  <div className="flex justify-between items-center">
                    <div className="flex items-center gap-2">
                      <Badge className="capitalize">
                        {link.admission_type?.replace("_", " ")}
                      </Badge>
                      <span className="text-sm font-medium capitalize">
                        {link.insurance_type?.replace("_", " ")}
                      </span>
                    </div>
                    <span className="text-sm text-muted-foreground">
                      {link.tpa_name || link.insurer_name || link.scheme_name || link.corporate_name}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
                    <div>
                      <span className="text-muted-foreground">Policy:</span>{" "}
                      {link.policy_number || "--"}
                    </div>
                    <div>
                      <span className="text-muted-foreground">Sum Insured:</span>{" "}
                      {formatCurrency(link.sum_insured)}
                    </div>
                    <div>
                      <span className="text-muted-foreground">Balance:</span>{" "}
                      {formatCurrency(link.balance_sum_insured)}
                    </div>
                    <div>
                      <span className="text-muted-foreground">Room:</span>{" "}
                      <span className="capitalize">
                        {link.room_entitlement?.replace("_", " ")}
                      </span>
                    </div>
                  </div>
                  {link.room_upgrade_flag && (
                    <div className="text-sm text-amber-700 bg-amber-50 p-2 rounded">
                      Room upgrade: Patient pays{" "}
                      {formatCurrency(link.room_upgrade_patient_payable)}/day
                    </div>
                  )}
                  {link.pre_auth_required && (
                    <Badge variant="outline" className="text-xs">
                      Pre-auth required
                    </Badge>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function HistoryTab() {
  const [selectedPatient, setSelectedPatient] = useState<any>(null);

  const { data: profiles } = useQuery({
    queryKey: ["patient-profiles", selectedPatient?.id],
    queryFn: () => api(`/profiles/${selectedPatient.id}`),
    enabled: !!selectedPatient?.id,
  });

  return (
    <div className="space-y-6 mt-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <FileText className="h-4 w-4" />
            Insurance Profile History
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="max-w-md">
            <PatientSearchField onSelect={setSelectedPatient} />
          </div>
        </CardContent>
      </Card>

      {selectedPatient && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              All Profiles for {selectedPatient.first_name}{" "}
              {selectedPatient.last_name} ({selectedPatient.mrn})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {profiles?.length === 0 && (
              <p className="text-sm text-muted-foreground">
                No insurance profiles found for this patient.
              </p>
            )}
            <div className="space-y-3">
              {profiles?.map((p: any) => (
                <ProfileSummaryCard key={p.id} profile={p} />
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
