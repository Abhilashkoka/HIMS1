import { useState, useEffect, useCallback } from "react";
import { mchApi, type MchLaborRecord, type MchPartographEntry, type MchPregnancy } from "../../lib/mch-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Timer, Plus, Activity } from "lucide-react";

export default function MchLabor() {
  const [records, setRecords] = useState<MchLaborRecord[]>([]);
  const [pregnancies, setPregnancies] = useState<MchPregnancy[]>([]);
  const [selected, setSelected] = useState<MchLaborRecord | null>(null);
  const [partograph, setPartograph] = useState<MchPartographEntry[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [showPartoForm, setShowPartoForm] = useState(false);
  const [loading, setLoading] = useState(true);

  const [formPregId, setFormPregId] = useState("");
  const [formOnset, setFormOnset] = useState("");
  const [formStage, setFormStage] = useState("first");

  const load = useCallback(async () => {
    try {
      const [r, p] = await Promise.all([mchApi.listLabor(), mchApi.listPregnancies("active")]);
      setRecords(r);
      setPregnancies(p);
    } catch { /* */ } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const selectRecord = async (lr: MchLaborRecord) => {
    setSelected(lr);
    try { setPartograph(await mchApi.listPartograph(lr.id)); }
    catch { setPartograph([]); }
  };

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!formPregId) return;
    const fd = new FormData(e.currentTarget);
    try {
      await mchApi.createLabor({
        pregnancyId: Number(formPregId),
        admissionDate: fd.get("admissionDate") as string,
        laborOnset: formOnset || null,
        stage: formStage || "first",
        cervixDilationCm: Number(fd.get("cervixDilationCm")) || null,
        notes: (fd.get("notes") as string) || null,
      } as any);
      setShowForm(false);
      setFormPregId("");
      setFormOnset("");
      setFormStage("first");
      load();
    } catch { /* */ }
  };

  const handleParto = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selected) return;
    const fd = new FormData(e.currentTarget);
    const n = (k: string) => { const v = fd.get(k) as string; return v ? Number(v) : null; };
    try {
      await mchApi.createPartograph(selected.id, {
        cervixDilationCm: n("cervixDilationCm"),
        descentStation: (fd.get("descentStation") as string) || null,
        contractionsPer10min: n("contractionsPer10min"),
        contractionDurationSeconds: n("contractionDurationSeconds"),
        fetalHeartRate: n("fetalHeartRate"),
        maternalPulse: n("maternalPulse"),
        maternalBpSystolic: n("maternalBpSystolic"),
        maternalBpDiastolic: n("maternalBpDiastolic"),
        temperature: n("temperature"),
        urineProtein: (fd.get("urineProtein") as string) || null,
        drugsGiven: (fd.get("drugsGiven") as string) || null,
        notes: (fd.get("notes") as string) || null,
      });
      setShowPartoForm(false);
      selectRecord(selected);
    } catch { /* */ }
  };

  if (loading) return <div className="p-6 text-muted-foreground">Loading...</div>;

  const activeLabor = records.filter(r => !r.delivery_time);
  const completed = records.filter(r => r.delivery_time);

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Timer className="h-5 w-5 text-red-600" />
          <h1 className="text-xl font-semibold">Labor & Delivery</h1>
          {activeLabor.length > 0 && <Badge variant="destructive">{activeLabor.length} active</Badge>}
        </div>
        <Button size="sm" onClick={() => setShowForm(!showForm)}>
          <Plus className="h-4 w-4 mr-1" /> Admit
        </Button>
      </div>

      {showForm && (
        <form onSubmit={handleCreate} className="rounded-lg border bg-white p-4 grid grid-cols-2 md:grid-cols-3 gap-3">
          <div>
            <Label>Pregnancy</Label>
            <Select value={formPregId} onValueChange={setFormPregId} required>
              <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
              <SelectContent>
                {pregnancies.map(p => (
                  <SelectItem key={p.id} value={String(p.id)}>{p.mother_name} ({p.pregnancy_number})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Admission Date</Label><Input name="admissionDate" type="datetime-local" required /></div>
          <div>
            <Label>Labor Onset</Label>
            <Select value={formOnset} onValueChange={setFormOnset}>
              <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent>
                {["spontaneous", "induced", "augmented"].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Stage</Label>
            <Select value={formStage} onValueChange={setFormStage}>
              <SelectTrigger><SelectValue placeholder="first" /></SelectTrigger>
              <SelectContent>
                {["first", "second", "third", "fourth"].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Cervix (cm)</Label><Input name="cervixDilationCm" type="number" step="0.5" min={0} max={10} /></div>
          <div><Label>Notes</Label><Input name="notes" /></div>
          <div className="col-span-full flex gap-2">
            <Button type="submit" size="sm" disabled={!formPregId}>Admit</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setShowForm(false); setFormPregId(""); }}>Cancel</Button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="space-y-2">
          {activeLabor.length > 0 && (
            <>
              <h2 className="text-sm font-medium text-red-600">Active Labor</h2>
              {activeLabor.map(lr => (
                <div key={lr.id} onClick={() => selectRecord(lr)}
                  className={`p-3 rounded-lg border cursor-pointer transition ${selected?.id === lr.id ? "border-red-500 bg-red-50" : "bg-white hover:border-red-200"}`}>
                  <div className="font-medium text-sm">{lr.mother_name || "—"}</div>
                  <div className="text-xs text-muted-foreground">{lr.pregnancy_number} · Stage: {lr.stage} · Dilation: {lr.cervix_dilation_cm ?? "?"}cm</div>
                </div>
              ))}
            </>
          )}
          {completed.length > 0 && (
            <>
              <h2 className="text-sm font-medium text-muted-foreground mt-3">Completed</h2>
              {completed.slice(0, 20).map(lr => (
                <div key={lr.id} onClick={() => selectRecord(lr)}
                  className={`p-3 rounded-lg border cursor-pointer transition ${selected?.id === lr.id ? "border-blue-500 bg-blue-50" : "bg-white hover:border-gray-200"}`}>
                  <div className="font-medium text-sm">{lr.mother_name || "—"}</div>
                  <div className="text-xs text-muted-foreground">{lr.delivery_mode || "—"} · {lr.delivery_time?.slice(0, 10)}</div>
                </div>
              ))}
            </>
          )}
          {records.length === 0 && <p className="text-sm text-muted-foreground">No labor records.</p>}
        </div>

        <div className="lg:col-span-2">
          {selected ? (
            <div className="space-y-4">
              <div className="rounded-lg border bg-white p-4">
                <h2 className="font-semibold mb-2">{selected.mother_name} — {selected.pregnancy_number}</h2>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                  <div><span className="text-muted-foreground">Admitted:</span> {selected.admission_date?.slice(0, 16)}</div>
                  <div><span className="text-muted-foreground">Stage:</span> {selected.stage}</div>
                  <div><span className="text-muted-foreground">Dilation:</span> {selected.cervix_dilation_cm ?? "—"} cm</div>
                  <div><span className="text-muted-foreground">Mode:</span> {selected.delivery_mode || "In progress"}</div>
                  <div><span className="text-muted-foreground">Delivered:</span> {selected.delivery_time?.slice(0, 16) || "Not yet"}</div>
                  <div><span className="text-muted-foreground">Blood Loss:</span> {selected.blood_loss_ml ? `${selected.blood_loss_ml} mL` : "—"}</div>
                </div>
              </div>

              <div className="rounded-lg border bg-white p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Activity className="h-4 w-4 text-red-600" />
                    <h3 className="font-semibold text-sm">Partograph</h3>
                    <Badge variant="secondary">{partograph.length}</Badge>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setShowPartoForm(!showPartoForm)}>
                    <Plus className="h-3 w-3 mr-1" /> Add Entry
                  </Button>
                </div>

                {showPartoForm && (
                  <form onSubmit={handleParto} className="mb-4 grid grid-cols-2 md:grid-cols-4 gap-2 p-3 rounded border bg-gray-50 text-sm">
                    <div><Label className="text-xs">Cervix (cm)</Label><Input name="cervixDilationCm" type="number" step="0.5" /></div>
                    <div><Label className="text-xs">Station</Label><Input name="descentStation" placeholder="-3 to +3" /></div>
                    <div><Label className="text-xs">Contr/10min</Label><Input name="contractionsPer10min" type="number" /></div>
                    <div><Label className="text-xs">Contr Dur (s)</Label><Input name="contractionDurationSeconds" type="number" /></div>
                    <div><Label className="text-xs">FHR</Label><Input name="fetalHeartRate" type="number" /></div>
                    <div><Label className="text-xs">Mat. Pulse</Label><Input name="maternalPulse" type="number" /></div>
                    <div><Label className="text-xs">Mat. BP Sys</Label><Input name="maternalBpSystolic" type="number" /></div>
                    <div><Label className="text-xs">Mat. BP Dia</Label><Input name="maternalBpDiastolic" type="number" /></div>
                    <div><Label className="text-xs">Temp</Label><Input name="temperature" type="number" step="0.1" /></div>
                    <div><Label className="text-xs">Urine Protein</Label><Input name="urineProtein" /></div>
                    <div><Label className="text-xs">Drugs</Label><Input name="drugsGiven" /></div>
                    <div><Label className="text-xs">Notes</Label><Input name="notes" /></div>
                    <div className="col-span-full flex gap-2">
                      <Button type="submit" size="sm">Save</Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setShowPartoForm(false)}>Cancel</Button>
                    </div>
                  </form>
                )}

                {partograph.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No entries yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="border-b text-left text-muted-foreground text-xs">
                        <th className="py-1 pr-2">Time</th><th className="py-1 pr-2">Cervix</th>
                        <th className="py-1 pr-2">Station</th><th className="py-1 pr-2">FHR</th>
                        <th className="py-1 pr-2">Contr</th><th className="py-1 pr-2">BP</th>
                        <th className="py-1 pr-2">Temp</th><th className="py-1">Notes</th>
                      </tr></thead>
                      <tbody>
                        {partograph.map(p => (
                          <tr key={p.id} className="border-b">
                            <td className="py-1 pr-2 text-xs">{new Date(p.recorded_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</td>
                            <td className="py-1 pr-2">{p.cervix_dilation_cm ?? "—"}</td>
                            <td className="py-1 pr-2">{p.descent_station || "—"}</td>
                            <td className="py-1 pr-2">
                              <span className={p.fetal_heart_rate && (p.fetal_heart_rate < 110 || p.fetal_heart_rate > 160) ? "text-red-600 font-medium" : ""}>
                                {p.fetal_heart_rate ?? "—"}
                              </span>
                            </td>
                            <td className="py-1 pr-2">{p.contractions_per_10min ?? "—"}/{p.contraction_duration_seconds ? `${p.contraction_duration_seconds}s` : "—"}</td>
                            <td className="py-1 pr-2">{p.maternal_bp_systolic && p.maternal_bp_diastolic ? `${p.maternal_bp_systolic}/${p.maternal_bp_diastolic}` : "—"}</td>
                            <td className="py-1 pr-2">{p.temperature ?? "—"}</td>
                            <td className="py-1 text-xs text-muted-foreground">{p.notes || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-lg border bg-white p-8 text-center text-muted-foreground">
              Select a labor record to view details and partograph.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
