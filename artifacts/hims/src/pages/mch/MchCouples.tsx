import { useEffect, useState } from "react";
import { Heart, Plus } from "lucide-react";
import { mchApi, type MchCouple } from "@/lib/mch-api";

export default function MchCouples() {
  const [couples, setCouples] = useState<MchCouple[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try {
      setLoading(true);
      setCouples(await mchApi.listCouples());
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  };

  useEffect(() => { void reload(); }, []);

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold flex items-center gap-2">
          <Heart className="h-5 w-5 text-pink-500" /> Couples (Fertility)
        </h1>
        <button onClick={() => setShowForm(true)} className="inline-flex items-center gap-2 rounded bg-pink-600 px-3 py-1.5 text-sm text-white hover:bg-pink-700">
          <Plus className="h-4 w-4" /> New Couple
        </button>
      </div>

      {error && <div className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      {showForm && <NewCoupleForm onClose={() => setShowForm(false)} onSaved={() => { setShowForm(false); void reload(); }} />}

      <div className="rounded-lg border bg-white overflow-x-auto">
        {loading ? <div className="p-4 text-sm text-muted-foreground">Loading…</div> : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left">
              <tr>
                <th className="p-3">Couple #</th>
                <th className="p-3">Female</th>
                <th className="p-3">Male</th>
                <th className="p-3">Infertility</th>
                <th className="p-3">Treatment</th>
                <th className="p-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {couples.length === 0 ? (
                <tr><td colSpan={6} className="p-4 text-center text-muted-foreground">No couples registered yet.</td></tr>
              ) : couples.map(c => (
                <tr key={c.id} className="border-t hover:bg-gray-50">
                  <td className="p-3 font-mono text-xs">{c.couple_number}</td>
                  <td className="p-3">{c.female_name} {c.female_age && <span className="text-muted-foreground">({c.female_age})</span>}</td>
                  <td className="p-3">{c.male_name ?? "—"} {c.male_age && <span className="text-muted-foreground">({c.male_age})</span>}</td>
                  <td className="p-3">{c.infertility_type ?? "—"}{c.infertility_years ? ` · ${c.infertility_years}y` : ""}</td>
                  <td className="p-3">{c.treatment_plan ?? "—"}</td>
                  <td className="p-3"><span className="rounded-full px-2 py-0.5 text-xs bg-pink-100 text-pink-800">{c.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function NewCoupleForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    femaleName: "", femaleAge: "", maleName: "", maleAge: "",
    marriedYears: "", infertilityYears: "", infertilityType: "primary",
    primaryDiagnosis: "", treatmentPlan: "IVF",
  });
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true); setErr(null);
    try {
      await mchApi.createCouple({
        femaleName: form.femaleName,
        femaleAge: form.femaleAge ? Number(form.femaleAge) : null,
        maleName: form.maleName || null,
        maleAge: form.maleAge ? Number(form.maleAge) : null,
        marriedYears: form.marriedYears ? Number(form.marriedYears) : null,
        infertilityYears: form.infertilityYears ? Number(form.infertilityYears) : null,
        infertilityType: form.infertilityType as "primary" | "secondary",
        primaryDiagnosis: form.primaryDiagnosis || null,
        treatmentPlan: form.treatmentPlan || null,
      } as Partial<MchCouple>);
      onSaved();
    } catch (e) { setErr((e as Error).message); }
    finally { setSubmitting(false); }
  };

  return (
    <div className="rounded-lg border bg-white p-4">
      <h2 className="font-medium mb-3">Register New Couple</h2>
      {err && <div className="mb-3 rounded border border-red-300 bg-red-50 p-2 text-sm text-red-700">{err}</div>}
      <form onSubmit={submit} className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
        <Field label="Female Name *"><input required value={form.femaleName} onChange={e => setForm({...form, femaleName: e.target.value})} className="input" /></Field>
        <Field label="Female Age"><input type="number" value={form.femaleAge} onChange={e => setForm({...form, femaleAge: e.target.value})} className="input" /></Field>
        <Field label="Male Name"><input value={form.maleName} onChange={e => setForm({...form, maleName: e.target.value})} className="input" /></Field>
        <Field label="Male Age"><input type="number" value={form.maleAge} onChange={e => setForm({...form, maleAge: e.target.value})} className="input" /></Field>
        <Field label="Married Years"><input type="number" value={form.marriedYears} onChange={e => setForm({...form, marriedYears: e.target.value})} className="input" /></Field>
        <Field label="Infertility Years"><input type="number" value={form.infertilityYears} onChange={e => setForm({...form, infertilityYears: e.target.value})} className="input" /></Field>
        <Field label="Infertility Type">
          <select value={form.infertilityType} onChange={e => setForm({...form, infertilityType: e.target.value})} className="input">
            <option value="primary">Primary</option><option value="secondary">Secondary</option>
          </select>
        </Field>
        <Field label="Treatment Plan">
          <select value={form.treatmentPlan} onChange={e => setForm({...form, treatmentPlan: e.target.value})} className="input">
            <option>IUI</option><option>IVF</option><option>ICSI</option><option>FET</option><option>Investigation</option>
          </select>
        </Field>
        <Field label="Primary Diagnosis" className="md:col-span-2">
          <textarea value={form.primaryDiagnosis} onChange={e => setForm({...form, primaryDiagnosis: e.target.value})} className="input" rows={2} />
        </Field>
        <div className="md:col-span-2 flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded border px-3 py-1.5">Cancel</button>
          <button disabled={submitting} className="rounded bg-pink-600 px-3 py-1.5 text-white disabled:opacity-50">
            {submitting ? "Saving…" : "Register Couple"}
          </button>
        </div>
      </form>
      <style>{`.input{display:block;width:100%;border:1px solid #d1d5db;border-radius:0.375rem;padding:0.375rem 0.5rem;font-size:0.875rem;background:white}`}</style>
    </div>
  );
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block ${className ?? ""}`}>
      <span className="mb-1 block text-xs font-medium text-gray-700">{label}</span>
      {children}
    </label>
  );
}
