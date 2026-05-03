import { useEffect, useState } from "react";
import { Stethoscope, Activity } from "lucide-react";
import { mchApi, type MchNicuAdmission, type MchNicuVital } from "@/lib/mch-api";

export default function MchNicu() {
  const [admits, setAdmits] = useState<MchNicuAdmission[]>([]);
  const [selected, setSelected] = useState<MchNicuAdmission | null>(null);
  const [vitals, setVitals] = useState<MchNicuVital[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await mchApi.listNicu("admitted");
        if (!cancelled) {
          setAdmits(list);
          if (list.length && !selected) setSelected(list[0]);
        }
      } catch (e) { if (!cancelled) setError((e as Error).message); }
      finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selected) { setVitals([]); return; }
    (async () => {
      try { setVitals(await mchApi.listNicuVitals(selected.id)); }
      catch (e) { setError((e as Error).message); }
    })();
  }, [selected]);

  return (
    <div className="p-6 space-y-4">
      <h1 className="text-2xl font-semibold flex items-center gap-2">
        <Stethoscope className="h-5 w-5 text-cyan-600" /> NICU
      </h1>
      {error && <div className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-1 rounded-lg border bg-white">
          <div className="border-b p-3 font-medium">Admitted ({admits.length})</div>
          {loading ? <div className="p-4 text-sm text-muted-foreground">Loading…</div> : admits.length === 0 ? (
            <div className="p-4 text-sm text-muted-foreground">No active admissions.</div>
          ) : (
            <ul className="divide-y">
              {admits.map(a => (
                <li key={a.id}>
                  <button
                    onClick={() => setSelected(a)}
                    className={`w-full p-3 text-left text-sm hover:bg-gray-50 ${selected?.id === a.id ? "bg-cyan-50" : ""}`}
                  >
                    <div className="font-medium">{a.mother_name ?? "Baby of Patient"}</div>
                    <div className="text-xs text-muted-foreground">
                      {a.admission_number} · Bed {a.bed_number ?? "—"} · L{a.level ?? "—"}
                    </div>
                    <div className="text-xs">
                      {a.admission_diagnosis}
                      {a.ventilator_required && <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-rose-700">Vent</span>}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="lg:col-span-2 rounded-lg border bg-white">
          <div className="border-b p-3 font-medium flex items-center gap-2">
            <Activity className="h-4 w-4 text-cyan-600" />
            Vitals — {selected?.mother_name ?? "—"}
          </div>
          {!selected ? (
            <div className="p-4 text-sm text-muted-foreground">Select an admission to view vitals.</div>
          ) : (
            <>
              {selected && <RecordVitalsBar admissionId={selected.id} onSaved={async () => setVitals(await mchApi.listNicuVitals(selected.id))} />}
              {vitals.length === 0 ? (
                <div className="p-4 text-sm text-muted-foreground">No vitals recorded yet.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-left">
                      <tr>
                        <th className="p-3">Time</th>
                        <th className="p-3">HR</th>
                        <th className="p-3">RR</th>
                        <th className="p-3">Temp</th>
                        <th className="p-3">SpO₂</th>
                        <th className="p-3">Glucose</th>
                        <th className="p-3">Bilirubin</th>
                        <th className="p-3">Feed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vitals.map(v => (
                        <tr key={v.id} className="border-t">
                          <td className="p-3 text-xs">{new Date(v.recorded_at).toLocaleString()}</td>
                          <td className="p-3">{v.heart_rate ?? "—"}</td>
                          <td className="p-3">{v.respiratory_rate ?? "—"}</td>
                          <td className="p-3">{v.temperature ?? "—"}</td>
                          <td className="p-3">{v.spo2 ?? "—"}</td>
                          <td className="p-3">{v.blood_glucose ?? "—"}</td>
                          <td className="p-3">{v.bilirubin ?? "—"}</td>
                          <td className="p-3 text-xs">{v.feed_type ? `${v.feed_type} ${v.feed_volume_ml ?? ""}ml` : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function RecordVitalsBar({ admissionId, onSaved }: { admissionId: number; onSaved: () => void }) {
  const [v, setV] = useState({ hr: "", rr: "", temp: "", spo2: "", gl: "", bili: "", feedType: "", feedMl: "" });
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await mchApi.recordNicuVital(admissionId, {
        heart_rate: v.hr ? Number(v.hr) : null,
        respiratory_rate: v.rr ? Number(v.rr) : null,
        temperature: v.temp ? Number(v.temp) : null,
        spo2: v.spo2 ? Number(v.spo2) : null,
        blood_glucose: v.gl ? Number(v.gl) : null,
        bilirubin: v.bili ? Number(v.bili) : null,
        feed_type: v.feedType || null,
        feed_volume_ml: v.feedMl ? Number(v.feedMl) : null,
      });
      setV({ hr: "", rr: "", temp: "", spo2: "", gl: "", bili: "", feedType: "", feedMl: "" });
      onSaved();
    } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="border-b p-3 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-9 gap-2 text-xs items-end">
      <Mini label="HR"><input value={v.hr} onChange={e => setV({...v, hr: e.target.value})} className="vi" /></Mini>
      <Mini label="RR"><input value={v.rr} onChange={e => setV({...v, rr: e.target.value})} className="vi" /></Mini>
      <Mini label="Temp"><input value={v.temp} onChange={e => setV({...v, temp: e.target.value})} className="vi" /></Mini>
      <Mini label="SpO₂"><input value={v.spo2} onChange={e => setV({...v, spo2: e.target.value})} className="vi" /></Mini>
      <Mini label="Gluc"><input value={v.gl} onChange={e => setV({...v, gl: e.target.value})} className="vi" /></Mini>
      <Mini label="Bili"><input value={v.bili} onChange={e => setV({...v, bili: e.target.value})} className="vi" /></Mini>
      <Mini label="Feed">
        <select value={v.feedType} onChange={e => setV({...v, feedType: e.target.value})} className="vi">
          <option value="">—</option><option>EBM</option><option>Formula</option><option>OGT</option><option>IVF</option>
        </select>
      </Mini>
      <Mini label="ml"><input value={v.feedMl} onChange={e => setV({...v, feedMl: e.target.value})} className="vi" /></Mini>
      <button disabled={busy} className="rounded bg-cyan-600 px-2 py-1.5 text-white disabled:opacity-50">{busy ? "…" : "Record"}</button>
      <style>{`.vi{display:block;width:100%;border:1px solid #d1d5db;border-radius:0.25rem;padding:0.25rem 0.375rem;font-size:0.75rem;background:white}`}</style>
    </form>
  );
}
function Mini({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="block text-[10px] font-medium text-gray-600">{label}</span>{children}</label>;
}
