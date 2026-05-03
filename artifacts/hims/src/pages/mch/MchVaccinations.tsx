import { useEffect, useState } from "react";
import { Syringe, Check } from "lucide-react";
import { mchApi, type MchVaccination } from "@/lib/mch-api";

export default function MchVaccinations() {
  const [items, setItems] = useState<MchVaccination[]>([]);
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try {
      setLoading(true);
      setItems(await mchApi.upcomingVaccinations(days));
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [days]);

  const give = async (v: MchVaccination) => {
    const batch = window.prompt(`Batch number for ${v.vaccine_name} dose ${v.dose_number}?`, "") ?? "";
    try {
      await mchApi.giveVaccination(v.id, { batchNumber: batch || undefined });
      await reload();
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold flex items-center gap-2"><Syringe className="h-5 w-5 text-emerald-600" /> Vaccinations Due</h1>
        <select value={days} onChange={e => setDays(Number(e.target.value))} className="rounded border px-2 py-1 text-sm">
          <option value={7}>Next 7 days</option>
          <option value={14}>Next 14 days</option>
          <option value={30}>Next 30 days</option>
          <option value={90}>Next 90 days</option>
        </select>
      </div>
      {error && <div className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <div className="rounded-lg border bg-white overflow-x-auto">
        {loading ? <div className="p-4 text-sm text-muted-foreground">Loading…</div> : items.length === 0 ? (
          <div className="p-4 text-sm text-muted-foreground">No vaccinations due in this window.</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left">
              <tr>
                <th className="p-3">Newborn</th>
                <th className="p-3">Vaccine</th>
                <th className="p-3">Dose</th>
                <th className="p-3">Route / Site</th>
                <th className="p-3">Due</th>
                <th className="p-3"></th>
              </tr>
            </thead>
            <tbody>
              {items.map(v => (
                <tr key={v.id} className="border-t hover:bg-gray-50">
                  <td className="p-3">
                    <div className="font-medium">{v.mother_name ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">{v.newborn_number}</div>
                  </td>
                  <td className="p-3">{v.vaccine_name} <span className="text-xs text-muted-foreground">({v.vaccine_code})</span></td>
                  <td className="p-3">#{v.dose_number}</td>
                  <td className="p-3 text-xs">{v.route} · {v.site}</td>
                  <td className="p-3">{new Date(v.due_date).toLocaleDateString()}</td>
                  <td className="p-3">
                    <button onClick={() => give(v)} className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-xs text-white hover:bg-emerald-700">
                      <Check className="h-3 w-3" /> Mark Given
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
