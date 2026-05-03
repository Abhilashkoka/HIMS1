import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Baby, Plus, AlertTriangle } from "lucide-react";
import { mchApi, type MchPregnancy } from "@/lib/mch-api";

export default function MchPregnancies() {
  const [items, setItems] = useState<MchPregnancy[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const reload = async () => {
    try {
      setLoading(true);
      setItems(await mchApi.listPregnancies("active"));
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  };
  useEffect(() => { void reload(); }, []);

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold flex items-center gap-2"><Baby className="h-5 w-5 text-purple-500" /> Pregnancies</h1>
        <button onClick={() => setShowForm(true)} className="inline-flex items-center gap-2 rounded bg-purple-600 px-3 py-1.5 text-sm text-white hover:bg-purple-700">
          <Plus className="h-4 w-4" /> Register Pregnancy
        </button>
      </div>

      {error && <div className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {showForm && <NewPregnancyForm onClose={() => setShowForm(false)} onSaved={() => { setShowForm(false); void reload(); }} />}

      <div className="rounded-lg border bg-white overflow-x-auto">
        {loading ? <div className="p-4 text-sm text-muted-foreground">Loading…</div> : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left">
              <tr>
                <th className="p-3">Pregnancy #</th>
                <th className="p-3">Mother</th>
                <th className="p-3">Conception</th>
                <th className="p-3">G/P</th>
                <th className="p-3">EDD</th>
                <th className="p-3">Risk</th>
                <th className="p-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr><td colSpan={7} className="p-4 text-center text-muted-foreground">No active pregnancies.</td></tr>
              ) : items.map(p => (
                <tr key={p.id} className="border-t hover:bg-gray-50">
                  <td className="p-3 font-mono text-xs">
                    <Link href={`/mch/pregnancies/${p.id}`} className="text-blue-600 hover:underline">{p.pregnancy_number}</Link>
                  </td>
                  <td className="p-3 font-medium">{p.mother_name}</td>
                  <td className="p-3">{p.conception_method}</td>
                  <td className="p-3">G{p.gravida ?? "?"} / P{p.para ?? "?"}</td>
                  <td className="p-3">{p.edd ? new Date(p.edd).toLocaleDateString() : "—"}</td>
                  <td className="p-3">
                    {p.risk_category === "high" ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2 py-0.5 text-xs text-orange-800">
                        <AlertTriangle className="h-3 w-3" /> High
                      </span>
                    ) : (
                      <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-800">{p.risk_category}</span>
                    )}
                  </td>
                  <td className="p-3"><span className="rounded-full bg-purple-100 px-2 py-0.5 text-xs text-purple-800">{p.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function NewPregnancyForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    motherName: "", conceptionMethod: "spontaneous", lmp: "", gravida: "1", para: "0",
    bloodGroup: "", rhFactor: "+", multipleGestation: false, fetusCount: "1", riskCategory: "low",
  });
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true); setErr(null);
    try {
      let edd: string | null = null;
      if (f.lmp) {
        const d = new Date(f.lmp);
        d.setDate(d.getDate() + 280);
        edd = d.toISOString().slice(0, 10);
      }
      await mchApi.createPregnancy({
        motherName: f.motherName,
        conceptionMethod: f.conceptionMethod,
        lmp: f.lmp || null,
        edd,
        gravida: Number(f.gravida),
        para: Number(f.para),
        bloodGroup: f.bloodGroup || null,
        rhFactor: f.rhFactor || null,
        multipleGestation: f.multipleGestation,
        fetusCount: Number(f.fetusCount),
        riskCategory: f.riskCategory,
      } as Partial<MchPregnancy>);
      onSaved();
    } catch (e) { setErr((e as Error).message); }
    finally { setSubmitting(false); }
  };

  return (
    <div className="rounded-lg border bg-white p-4">
      <h2 className="font-medium mb-3">Register New Pregnancy</h2>
      {err && <div className="mb-3 rounded border border-red-300 bg-red-50 p-2 text-sm text-red-700">{err}</div>}
      <form onSubmit={submit} className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
        <L label="Mother Name *"><input required value={f.motherName} onChange={e => setF({...f, motherName: e.target.value})} className="i" /></L>
        <L label="Conception Method">
          <select value={f.conceptionMethod} onChange={e => setF({...f, conceptionMethod: e.target.value})} className="i">
            <option value="spontaneous">Spontaneous</option><option value="iui">IUI</option><option value="ivf">IVF</option>
            <option value="icsi">ICSI</option><option value="fet">FET</option>
          </select>
        </L>
        <L label="LMP"><input type="date" value={f.lmp} onChange={e => setF({...f, lmp: e.target.value})} className="i" /></L>
        <L label="Risk Category">
          <select value={f.riskCategory} onChange={e => setF({...f, riskCategory: e.target.value})} className="i">
            <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
          </select>
        </L>
        <L label="Gravida"><input type="number" min="1" value={f.gravida} onChange={e => setF({...f, gravida: e.target.value})} className="i" /></L>
        <L label="Para"><input type="number" min="0" value={f.para} onChange={e => setF({...f, para: e.target.value})} className="i" /></L>
        <L label="Blood Group">
          <select value={f.bloodGroup} onChange={e => setF({...f, bloodGroup: e.target.value})} className="i">
            <option value="">—</option><option>A</option><option>B</option><option>AB</option><option>O</option>
          </select>
        </L>
        <L label="Rh Factor">
          <select value={f.rhFactor} onChange={e => setF({...f, rhFactor: e.target.value})} className="i">
            <option value="+">+</option><option value="-">-</option>
          </select>
        </L>
        <L label="Multiple Gestation"><input type="checkbox" checked={f.multipleGestation} onChange={e => setF({...f, multipleGestation: e.target.checked})} /></L>
        <L label="Fetus Count"><input type="number" min="1" value={f.fetusCount} onChange={e => setF({...f, fetusCount: e.target.value})} className="i" /></L>
        <div className="md:col-span-2 flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded border px-3 py-1.5">Cancel</button>
          <button disabled={submitting} className="rounded bg-purple-600 px-3 py-1.5 text-white disabled:opacity-50">{submitting ? "Saving…" : "Register"}</button>
        </div>
      </form>
      <style>{`.i{display:block;width:100%;border:1px solid #d1d5db;border-radius:0.375rem;padding:0.375rem 0.5rem;font-size:0.875rem;background:white}`}</style>
    </div>
  );
}
function L({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-1 block text-xs font-medium text-gray-700">{label}</span>{children}</label>;
}
