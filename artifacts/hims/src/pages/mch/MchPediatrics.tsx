import { useState, useEffect, useCallback } from "react";
import { mchApi, type MchPediatricVisit, type MchNewborn } from "../../lib/mch-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Ruler, Plus, TrendingUp, ChevronRight } from "lucide-react";

export default function MchPediatrics() {
  const [visits, setVisits] = useState<MchPediatricVisit[]>([]);
  const [newborns, setNewborns] = useState<MchNewborn[]>([]);
  const [selectedNb, setSelectedNb] = useState<MchNewborn | null>(null);
  const [nbVisits, setNbVisits] = useState<MchPediatricVisit[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);

  const [formVisitType, setFormVisitType] = useState("well_child");

  const load = useCallback(async () => {
    try {
      const [v, n] = await Promise.all([mchApi.listPediatricVisits(), mchApi.listNewborns()]);
      setVisits(v);
      setNewborns(n);
    } catch { /* */ } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const selectNb = async (nb: MchNewborn) => {
    setSelectedNb(nb);
    try { setNbVisits(await mchApi.listPediatricVisits(nb.id)); }
    catch { setNbVisits([]); }
  };

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedNb) return;
    const fd = new FormData(e.currentTarget);
    const n = (k: string) => { const v = fd.get(k) as string; return v ? Number(v) : null; };
    try {
      await mchApi.createPediatricVisit({
        newbornId: selectedNb.id,
        visitDate: fd.get("visitDate") as string,
        visitType: formVisitType,
        ageMonths: n("ageMonths"),
        weightKg: n("weightKg"),
        lengthCm: n("lengthCm"),
        headCircumferenceCm: n("headCircumferenceCm"),
        weightPercentile: n("weightPercentile"),
        lengthPercentile: n("lengthPercentile"),
        complaints: (fd.get("complaints") as string) || null,
        examinationFindings: (fd.get("examinationFindings") as string) || null,
        diagnosis: (fd.get("diagnosis") as string) || null,
        treatment: (fd.get("treatment") as string) || null,
        nextVisitDate: (fd.get("nextVisitDate") as string) || null,
      });
      setShowForm(false);
      setFormVisitType("well_child");
      selectNb(selectedNb);
      load();
    } catch { /* */ }
  };

  if (loading) return <div className="p-6 text-muted-foreground">Loading...</div>;

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center gap-2">
        <Ruler className="h-5 w-5 text-green-600" />
        <h1 className="text-xl font-semibold">Pediatric Visits</h1>
        <Badge variant="secondary">{visits.length} total</Badge>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        <div className="space-y-2">
          <h2 className="text-sm font-medium text-muted-foreground">Children</h2>
          {newborns.length === 0 && <p className="text-sm text-muted-foreground">No children registered.</p>}
          {newborns.map(nb => (
            <div
              key={nb.id}
              onClick={() => selectNb(nb)}
              className={`p-3 rounded-lg border cursor-pointer transition text-sm ${selectedNb?.id === nb.id ? "border-green-500 bg-green-50" : "bg-white hover:border-green-200"}`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium">{nb.newborn_number}</span>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">
                {nb.mother_name || "—"} · {nb.sex || "—"} · {nb.birth_weight_g ? `${nb.birth_weight_g}g` : "—"}
              </div>
            </div>
          ))}
        </div>

        <div className="lg:col-span-3 space-y-4">
          {selectedNb ? (
            <>
              <div className="rounded-lg border bg-white p-4">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h2 className="font-semibold">{selectedNb.newborn_number} — {selectedNb.mother_name || "Child"}</h2>
                    <p className="text-xs text-muted-foreground">
                      Born: {new Date(selectedNb.birth_datetime).toLocaleDateString()} · {selectedNb.sex || "—"} · {selectedNb.birth_weight_g ? `${selectedNb.birth_weight_g}g` : "—"} · GA: {selectedNb.gestational_age_weeks ?? "—"}w
                    </p>
                  </div>
                  <Button size="sm" onClick={() => setShowForm(!showForm)}>
                    <Plus className="h-4 w-4 mr-1" /> New Visit
                  </Button>
                </div>

                {showForm && (
                  <form onSubmit={handleCreate} className="mb-4 grid grid-cols-2 md:grid-cols-4 gap-2 p-3 rounded border bg-gray-50 text-sm">
                    <div><Label className="text-xs">Date</Label><Input name="visitDate" type="date" required /></div>
                    <div>
                      <Label className="text-xs">Type</Label>
                      <Select value={formVisitType} onValueChange={setFormVisitType}>
                        <SelectTrigger className="h-8"><SelectValue placeholder="well_child" /></SelectTrigger>
                        <SelectContent>
                          {["well_child", "sick", "follow_up", "emergency"].map(v =>
                            <SelectItem key={v} value={v}>{v.replace(/_/g, " ")}</SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    </div>
                    <div><Label className="text-xs">Age (months)</Label><Input name="ageMonths" type="number" /></div>
                    <div><Label className="text-xs">Weight (kg)</Label><Input name="weightKg" type="number" step="0.01" /></div>
                    <div><Label className="text-xs">Length (cm)</Label><Input name="lengthCm" type="number" step="0.1" /></div>
                    <div><Label className="text-xs">Head Circ (cm)</Label><Input name="headCircumferenceCm" type="number" step="0.1" /></div>
                    <div><Label className="text-xs">Wt %ile</Label><Input name="weightPercentile" type="number" min={0} max={100} /></div>
                    <div><Label className="text-xs">Len %ile</Label><Input name="lengthPercentile" type="number" min={0} max={100} /></div>
                    <div><Label className="text-xs">Complaints</Label><Input name="complaints" /></div>
                    <div><Label className="text-xs">Exam Findings</Label><Input name="examinationFindings" /></div>
                    <div><Label className="text-xs">Diagnosis</Label><Input name="diagnosis" /></div>
                    <div><Label className="text-xs">Treatment</Label><Input name="treatment" /></div>
                    <div><Label className="text-xs">Next Visit</Label><Input name="nextVisitDate" type="date" /></div>
                    <div className="col-span-full flex gap-2">
                      <Button type="submit" size="sm">Save Visit</Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => { setShowForm(false); setFormVisitType("well_child"); }}>Cancel</Button>
                    </div>
                  </form>
                )}
              </div>

              {nbVisits.length > 0 && (
                <div className="rounded-lg border bg-white p-4">
                  <div className="flex items-center gap-2 mb-3">
                    <TrendingUp className="h-4 w-4 text-blue-600" />
                    <h3 className="font-semibold text-sm">Growth & Visit History</h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="border-b text-left text-muted-foreground">
                        <th className="py-2 pr-3">Date</th><th className="py-2 pr-3">Type</th>
                        <th className="py-2 pr-3">Age</th><th className="py-2 pr-3">Weight</th>
                        <th className="py-2 pr-3">Length</th><th className="py-2 pr-3">HC</th>
                        <th className="py-2 pr-3">Wt %ile</th><th className="py-2">Diagnosis</th>
                      </tr></thead>
                      <tbody>
                        {nbVisits.map(v => (
                          <tr key={v.id} className="border-b">
                            <td className="py-2 pr-3">{v.visit_date}</td>
                            <td className="py-2 pr-3"><Badge variant="secondary" className="text-xs">{v.visit_type.replace(/_/g, " ")}</Badge></td>
                            <td className="py-2 pr-3">{v.age_months != null ? `${v.age_months}m` : "—"}</td>
                            <td className="py-2 pr-3">{v.weight_kg ?? "—"} kg</td>
                            <td className="py-2 pr-3">{v.length_cm ?? "—"} cm</td>
                            <td className="py-2 pr-3">{v.head_circumference_cm ?? "—"}</td>
                            <td className="py-2 pr-3">{v.weight_percentile != null ? `${v.weight_percentile}%` : "—"}</td>
                            <td className="py-2 text-muted-foreground truncate max-w-[200px]">{v.diagnosis || v.complaints || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {nbVisits.length === 0 && (
                <p className="text-sm text-muted-foreground">No pediatric visits recorded for this child.</p>
              )}
            </>
          ) : (
            <div className="rounded-lg border bg-white p-8 text-center text-muted-foreground">
              Select a child from the list to view and record pediatric visits.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
