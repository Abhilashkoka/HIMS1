import { useEffect, useState } from "react";
import { useParams } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PortalLayout, PortalBlocker, PortalError } from "./PortalLayout";
import { portalGet, portalPost, type PortalApiError } from "./portalApi";

/**
 * HR Portal page (Task #962).
 *
 * Token-gated landing page for corporate HR — no HMS user account
 * required. The URL `/vc/hr/:companyToken` is generated when the
 * corporate plan is created and shared once with the HR contact.
 *
 * The page surfaces:
 *   - Plan summary (seats purchased / enrolled, contract dates).
 *   - Monthly consult trend bar list.
 *   - Top specialties (last 90 days).
 *   - Zero-usage employee list (drives renewal conversations).
 *   - Inline form to add a new employee directly from the portal.
 *   - Past consolidated invoice list with status + total.
 *
 * No PHI is rendered — only the HR-shared roster fields and aggregate
 * counts. The token can be rotated by the org admin if it leaks.
 */

interface HrSummary {
  plan: {
    id: number;
    corporateName: string;
    contractCode: string;
    seatsPurchased: number;
    seatsEnrolled: number;
    visitsPerEmployeePerMonth: number | null;
    startDate: string;
    endDate: string | null;
    status: string;
    currency: string;
  };
  companyCode: string | null;
  monthlyConsultations: Array<{ month: string; consults: number }>;
  topSpecialties: Array<{ specialty: string; consults: number }>;
  zeroUsageEmployees: Array<{
    id: number;
    employeeCode: string;
    fullName: string;
    email: string | null;
    department: string | null;
  }>;
}

interface InvoiceRow {
  id: number;
  billingMonth: string;
  invoiceNo: string;
  status: string;
  totalAmount: string;
  currency: string;
}

export default function HrPortal() {
  const params = useParams<{ companyToken: string }>();
  const token = params.companyToken;
  const [summary, setSummary] = useState<HrSummary | null>(null);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [error, setError] = useState<PortalApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([
      portalGet<HrSummary>(`api/public/vc/hr/${token}/summary`),
      portalGet<{ rows: InvoiceRow[] }>(`api/public/vc/hr/${token}/invoices`),
    ])
      .then(([s, inv]) => {
        if (cancelled) return;
        setSummary(s);
        setInvoices(inv.rows);
      })
      .catch((e: PortalApiError) => {
        if (cancelled) return;
        setError(e);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, refreshKey]);

  if (loading) {
    return (
      <PortalLayout title="Loading HR portal…">
        <div className="flex justify-center py-6" aria-busy="true">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-slate-700" />
        </div>
      </PortalLayout>
    );
  }
  if (error || !summary) {
    return (
      <PortalBlocker
        title="HR portal unavailable"
        message={
          error?.code === "INVALID_HR_TOKEN"
            ? "This link is invalid or has been rotated. Please contact your account manager for a fresh link."
            : error?.code === "PLAN_INACTIVE"
              ? "This corporate plan is currently inactive."
              : "We couldn't load the HR portal. Please try again later."
        }
      />
    );
  }

  const utilisation =
    summary.plan.seatsPurchased > 0
      ? Math.round((summary.plan.seatsEnrolled / summary.plan.seatsPurchased) * 100)
      : 0;

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-5xl px-4 py-8">
        <header className="mb-6">
          <p className="text-xs uppercase tracking-wider text-slate-500">HR Portal</p>
          <h1 className="mt-1 text-3xl font-semibold text-slate-900" data-testid="hr-portal-title">
            {summary.plan.corporateName}
          </h1>
          <p className="text-sm text-slate-600">
            Contract {summary.plan.contractCode} ·{" "}
            {summary.plan.startDate} → {summary.plan.endDate ?? "open"}
          </p>
        </header>

        <section className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <KpiCard
            label="Seats purchased"
            value={summary.plan.seatsPurchased.toString()}
            data-testid="kpi-seats-purchased"
          />
          <KpiCard
            label="Seats enrolled"
            value={`${summary.plan.seatsEnrolled} (${utilisation}%)`}
            data-testid="kpi-seats-enrolled"
          />
          <KpiCard
            label="Visits / employee / month"
            value={
              summary.plan.visitsPerEmployeePerMonth == null
                ? "Unlimited"
                : String(summary.plan.visitsPerEmployeePerMonth)
            }
            data-testid="kpi-visit-cap"
          />
        </section>

        <section className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card title="Monthly consultations (last 12 months)" testId="card-monthly">
            {summary.monthlyConsultations.length === 0 ? (
              <p className="text-sm text-slate-500">No consultations yet.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {summary.monthlyConsultations.map((m) => (
                  <li key={m.month} className="flex items-center justify-between">
                    <span className="text-slate-700">{m.month}</span>
                    <span className="font-medium text-slate-900">{m.consults}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Top specialties (last 90 days)" testId="card-specialties">
            {summary.topSpecialties.length === 0 ? (
              <p className="text-sm text-slate-500">No data.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {summary.topSpecialties.map((s) => (
                  <li key={s.specialty} className="flex items-center justify-between">
                    <span className="text-slate-700">{s.specialty}</span>
                    <span className="font-medium text-slate-900">{s.consults}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>

        <section className="mb-6">
          <Card title="Employees with no consultations yet" testId="card-zero-usage">
            {summary.zeroUsageEmployees.length === 0 ? (
              <p className="text-sm text-slate-500">All enrolled employees have used the plan.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-1">Employee</th>
                    <th className="py-1">Code</th>
                    <th className="py-1">Department</th>
                    <th className="py-1">Email</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.zeroUsageEmployees.map((e) => (
                    <tr key={e.id} className="border-t border-slate-100">
                      <td className="py-1 text-slate-800">{e.fullName}</td>
                      <td className="py-1 text-slate-600">{e.employeeCode}</td>
                      <td className="py-1 text-slate-600">{e.department ?? "—"}</td>
                      <td className="py-1 text-slate-600">{e.email ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </section>

        <section className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <AddEmployeeCard
            token={token}
            onAdded={() => setRefreshKey((k) => k + 1)}
            companyCode={summary.companyCode}
          />
          <Card title="Recent invoices" testId="card-invoices">
            {invoices.length === 0 ? (
              <p className="text-sm text-slate-500">No invoices issued yet.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-1">Month</th>
                    <th className="py-1">Invoice</th>
                    <th className="py-1">Status</th>
                    <th className="py-1 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr
                      key={inv.id}
                      className="border-t border-slate-100"
                      data-testid={`invoice-row-${inv.id}`}
                    >
                      <td className="py-1 text-slate-800">{String(inv.billingMonth).slice(0, 7)}</td>
                      <td className="py-1 text-slate-600">{inv.invoiceNo}</td>
                      <td className="py-1 text-slate-600">{inv.status}</td>
                      <td className="py-1 text-right font-medium text-slate-900">
                        {inv.currency} {Number(inv.totalAmount).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </section>

        <footer className="mt-10 text-center text-xs text-slate-400">
          {summary.companyCode ? (
            <>
              Share employee join code:{" "}
              <span className="font-mono text-slate-600">{summary.companyCode}</span>
            </>
          ) : (
            <>Secure HR portal</>
          )}
        </footer>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  ...rest
}: {
  label: string;
  value: string;
  [key: `data-${string}`]: string;
}) {
  return (
    <div className="rounded-xl bg-white p-4 shadow-sm" {...rest}>
      <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900">{value}</p>
    </div>
  );
}

function Card({
  title,
  children,
  testId,
}: {
  title: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="rounded-xl bg-white p-4 shadow-sm" data-testid={testId}>
      <h2 className="mb-3 text-sm font-semibold text-slate-800">{title}</h2>
      {children}
    </div>
  );
}

function AddEmployeeCard({
  token,
  onAdded,
  companyCode,
}: {
  token: string;
  onAdded: () => void;
  companyCode: string | null;
}) {
  const [employeeCode, setEmployeeCode] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [department, setDepartment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setOk(null);
    setSubmitting(true);
    try {
      await portalPost(`api/public/vc/hr/${token}/employees`, {
        employeeCode,
        fullName,
        email,
        department: department || undefined,
      });
      setOk("Employee added.");
      setEmployeeCode("");
      setFullName("");
      setEmail("");
      setDepartment("");
      onAdded();
    } catch (e) {
      const pe = e as PortalApiError;
      setErr(pe.message ?? pe.code ?? "Failed to add employee.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card title="Add an employee" testId="card-add-employee">
      <form className="space-y-3" onSubmit={submit}>
        <div>
          <Label htmlFor="employee-code">Employee code</Label>
          <Input
            id="employee-code"
            data-testid="input-employee-code"
            value={employeeCode}
            onChange={(e) => setEmployeeCode(e.target.value)}
            required
            maxLength={50}
          />
        </div>
        <div>
          <Label htmlFor="full-name">Full name</Label>
          <Input
            id="full-name"
            data-testid="input-full-name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            required
            maxLength={200}
          />
        </div>
        <div>
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            data-testid="input-email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            maxLength={200}
          />
        </div>
        <div>
          <Label htmlFor="department">Department (optional)</Label>
          <Input
            id="department"
            data-testid="input-department"
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            maxLength={100}
          />
        </div>
        {err ? <PortalError>{err}</PortalError> : null}
        {ok ? (
          <p className="text-sm text-emerald-700" role="status">
            {ok}
          </p>
        ) : null}
        <Button type="submit" disabled={submitting} data-testid="button-add-employee">
          {submitting ? "Adding…" : "Add employee"}
        </Button>
        {companyCode ? (
          <p className="pt-1 text-xs text-slate-500">
            Or share <span className="font-mono">{companyCode}</span> with employees so they can self-enroll.
          </p>
        ) : null}
      </form>
    </Card>
  );
}
