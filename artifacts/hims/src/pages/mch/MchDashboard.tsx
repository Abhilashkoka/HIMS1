import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Heart, Baby, Activity, Syringe, Stethoscope, AlertTriangle, ArrowRight } from "lucide-react";
import { mchApi, type MchDashboard as Counts, type MchVaccination } from "@/lib/mch-api";

/**
 * Mother & Child Care landing page. Aggregates KPIs across the full
 * Fertility → Pregnancy → Delivery → NICU → Pediatrics journey and
 * highlights upcoming vaccinations as an actionable list.
 */
export default function MchDashboard() {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [upcoming, setUpcoming] = useState<MchVaccination[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [c, v] = await Promise.allSettled([
          mchApi.dashboard(),
          mchApi.upcomingVaccinations(14),
        ]);
        if (cancelled) return;
        if (c.status === "fulfilled") setCounts(c.value);
        else setError((c.reason as Error).message);
        if (v.status === "fulfilled") setUpcoming(v.value);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-3">
        <Heart className="h-6 w-6 text-pink-600" />
        <div>
          <h1 className="text-2xl font-semibold">Mother &amp; Child Care</h1>
          <p className="text-sm text-muted-foreground">Fertility · Pregnancy · Delivery · NICU · Pediatrics</p>
        </div>
      </div>

      {error && (
        <div className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-700">
          Failed to load dashboard: {error}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Kpi label="Active Couples" value={counts?.active_couples ?? "—"} icon={<Heart className="h-5 w-5 text-pink-500" />} href="/mch/couples" />
        <Kpi label="Active Cycles" value={counts?.active_cycles ?? "—"} icon={<Activity className="h-5 w-5 text-fuchsia-500" />} href="/mch/fertility-cycles" />
        <Kpi label="Active Pregnancies" value={counts?.active_pregnancies ?? "—"} icon={<Baby className="h-5 w-5 text-purple-500" />} href="/mch/pregnancies" />
        <Kpi label="High-Risk" value={counts?.high_risk_pregnancies ?? "—"} icon={<AlertTriangle className="h-5 w-5 text-orange-500" />} accent="orange" href="/mch/pregnancies" />
        <Kpi label="In Labor" value={counts?.active_labor ?? "—"} icon={<Activity className="h-5 w-5 text-rose-500" />} href="/mch/labor" />
        <Kpi label="Newborns (30d)" value={counts?.newborns_30d ?? "—"} icon={<Baby className="h-5 w-5 text-blue-500" />} href="/mch/newborns" />
        <Kpi label="NICU Admitted" value={counts?.nicu_active ?? "—"} icon={<Stethoscope className="h-5 w-5 text-cyan-600" />} href="/mch/nicu" />
        <Kpi label="Vaccines Due (14d)" value={counts?.vaccines_due_14d ?? "—"} icon={<Syringe className="h-5 w-5 text-emerald-600" />} href="/mch/vaccinations" />
      </div>

      <div className="rounded-lg border bg-white">
        <div className="flex items-center justify-between p-4 border-b">
          <h2 className="font-medium">Upcoming Vaccinations (next 14 days)</h2>
          <Link href="/mch/vaccinations" className="text-sm text-blue-600 hover:underline flex items-center gap-1">
            View all <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
        {loading ? (
          <div className="p-4 text-sm text-muted-foreground">Loading…</div>
        ) : upcoming.length === 0 ? (
          <div className="p-4 text-sm text-muted-foreground">No vaccinations due in this window.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left">
                <tr>
                  <th className="p-3">Newborn</th>
                  <th className="p-3">Vaccine</th>
                  <th className="p-3">Dose</th>
                  <th className="p-3">Due</th>
                </tr>
              </thead>
              <tbody>
                {upcoming.map(v => (
                  <tr key={v.id} className="border-t hover:bg-gray-50">
                    <td className="p-3">
                      <div className="font-medium">{v.mother_name ?? "—"}</div>
                      <div className="text-xs text-muted-foreground">{v.newborn_number}</div>
                    </td>
                    <td className="p-3">{v.vaccine_name}</td>
                    <td className="p-3">{v.dose_number}</td>
                    <td className="p-3">{new Date(v.due_date).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Kpi({ label, value, icon, href, accent }:
  { label: string; value: number | string; icon: React.ReactNode; href?: string; accent?: "orange" }) {
  const card = (
    <div className={`rounded-lg border bg-white p-4 hover:shadow transition ${accent === "orange" ? "border-orange-200" : ""}`}>
      <div className="flex items-center justify-between">
        <div className="text-xs uppercase tracking-wider text-muted-foreground">{label}</div>
        {icon}
      </div>
      <div className="mt-2 text-2xl font-semibold">{value}</div>
    </div>
  );
  return href ? <Link href={href}>{card}</Link> : card;
}
