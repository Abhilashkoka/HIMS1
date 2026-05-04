import { useState, useEffect, useCallback } from "react";
import { mchApi, type MchFertilityCycle, type MchStimMonitoring, type MchCouple } from "../../lib/mch-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { FlaskConical, Plus, ChevronRight, Activity } from "lucide-react";

export default function MchFertilityCycles() {
  const [cycles, setCycles] = useState<MchFertilityCycle[]>([]);
  const [couples, setCouples] = useState<MchCouple[]>([]);
  const [selectedCycle, setSelectedCycle] = useState<MchFertilityCycle | null>(null);
  const [stims, setStims] = useState<MchStimMonitoring[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [showStimForm, setShowStimForm] = useState(false);
  const [loading, setLoading] = useState(true);

  const [formCoupleId, setFormCoupleId] = useState("");
  const [formCycleType, setFormCycleType] = useState("");

  const load = useCallback(async () => {
    try {
      const [c, cp] = await Promise.all([mchApi.listCycles(), mchApi.listCouples()]);
      setCycles(c);
      setCouples(cp);
    } catch { /* */ } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const selectCycle = async (cy: MchFertilityCycle) => {
    setSelectedCycle(cy);
    try {
      const s = await mchApi.listStimulation(cy.id);
      setStims(s);
    } catch { setStims([]); }
  };

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!formCoupleId || !formCycleType) return;
    const fd = new FormData(e.currentTarget);
    try {
      await mchApi.createCycle({
        coupleId: Number(formCoupleId),
        cycleType: formCycleType,
        protocol: (fd.get("protocol") as string) || null,
        cycleAttempt: Number(fd.get("cycleAttempt") || 1),
        startDate: (fd.get("startDate") as string) || null,
        notes: (fd.get("notes") as string) || null,
      } as any);
      setShowForm(false);
      setFormCoupleId("");
      setFormCycleType("");
      load();
    } catch { /* */ }
  };

  const handleStim = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedCycle) return;
    const fd = new FormData(e.currentTarget);
    try {
      await mchApi.createStimulation(selectedCycle.id, {
        dayOfCycle: Number(fd.get("dayOfCycle")) || null,
        scanDate: fd.get("scanDate") as string,
        endometrialThickness: Number(fd.get("endometrialThickness")) || null,
        e2PgMl: Number(fd.get("e2PgMl")) || null,
        lhMiuMl: Number(fd.get("lhMiuMl")) || null,
        progesterone: Number(fd.get("progesterone")) || null,
        medicationChanges: (fd.get("medicationChanges") as string) || null,
        notes: (fd.get("notes") as string) || null,
      });
      setShowStimForm(false);
      selectCycle(selectedCycle);
    } catch { /* */ }
  };

  const statusColor: Record<string, string> = {
    active: "bg-green-100 text-green-800",
    completed: "bg-blue-100 text-blue-800",
    cancelled: "bg-gray-100 text-gray-600",
    pregnant: "bg-pink-100 text-pink-800",
  };

  if (loading) return <div className="p-6 text-muted-foreground">Loading...</div>;

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FlaskConical className="h-5 w-5 text-purple-600" />
          <h1 className="text-xl font-semibold">Fertility Cycles</h1>
          <Badge variant="secondary">{cycles.length}</Badge>
        </div>
        <Button size="sm" onClick={() => setShowForm(!showForm)}>
          <Plus className="h-4 w-4 mr-1" /> New Cycle
        </Button>
      </div>

      {showForm && (
        <form onSubmit={handleCreate} className="rounded-lg border bg-white p-4 grid grid-cols-2 md:grid-cols-3 gap-3">
          <div>
            <Label>Couple</Label>
            <Select value={formCoupleId} onValueChange={setFormCoupleId} required>
              <SelectTrigger><SelectValue placeholder="Select couple" /></SelectTrigger>
              <SelectContent>
                {couples.map(c => (
                  <SelectItem key={c.id} value={String(c.id)}>{c.female_name} & {c.male_name || "Partner"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Cycle Type</Label>
            <Select value={formCycleType} onValueChange={setFormCycleType} required>
              <SelectTrigger><SelectValue placeholder="Type" /></SelectTrigger>
              <SelectContent>
                {["IUI", "IVF", "ICSI", "FET"].map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Protocol</Label><Input name="protocol" placeholder="e.g. Antagonist" /></div>
          <div><Label>Attempt #</Label><Input name="cycleAttempt" type="number" min={1} defaultValue={1} /></div>
          <div><Label>Start Date</Label><Input name="startDate" type="date" /></div>
          <div><Label>Notes</Label><Input name="notes" placeholder="Optional notes" /></div>
          <div className="col-span-full flex gap-2">
            <Button type="submit" size="sm" disabled={!formCoupleId || !formCycleType}>Create Cycle</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setShowForm(false); setFormCoupleId(""); setFormCycleType(""); }}>Cancel</Button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-1 space-y-2">
          <h2 className="text-sm font-medium text-muted-foreground">All Cycles</h2>
          {cycles.length === 0 && <p className="text-sm text-muted-foreground">No cycles yet.</p>}
          {cycles.map(cy => (
            <div
              key={cy.id}
              onClick={() => selectCycle(cy)}
              className={`p-3 rounded-lg border cursor-pointer transition ${selectedCycle?.id === cy.id ? "border-purple-500 bg-purple-50" : "bg-white hover:border-purple-200"}`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-sm">{cy.cycle_number}</span>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="flex items-center gap-2 mt-1">
                <Badge className={statusColor[cy.status] || ""}>{cy.status}</Badge>
                <span className="text-xs text-muted-foreground">{cy.cycle_type} · Attempt {cy.cycle_attempt}</span>
              </div>
              {cy.protocol && <p className="text-xs text-muted-foreground mt-1">Protocol: {cy.protocol}</p>}
            </div>
          ))}
        </div>

        <div className="lg:col-span-2">
          {selectedCycle ? (
            <div className="space-y-4">
              <div className="rounded-lg border bg-white p-4">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="font-semibold">{selectedCycle.cycle_number} — {selectedCycle.cycle_type}</h2>
                  <Badge className={statusColor[selectedCycle.status] || ""}>{selectedCycle.status}</Badge>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                  <div><span className="text-muted-foreground">Protocol:</span> {selectedCycle.protocol || "—"}</div>
                  <div><span className="text-muted-foreground">Start:</span> {selectedCycle.start_date || "—"}</div>
                  <div><span className="text-muted-foreground">Trigger:</span> {selectedCycle.trigger_date || "—"}</div>
                  <div><span className="text-muted-foreground">Transfer:</span> {selectedCycle.transfer_date || "—"}</div>
                  <div><span className="text-muted-foreground">Outcome:</span> {selectedCycle.outcome || "Pending"}</div>
                  <div><span className="text-muted-foreground">β-hCG:</span> {selectedCycle.beta_hcg_value ?? "—"}</div>
                </div>
              </div>

              <div className="rounded-lg border bg-white p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Activity className="h-4 w-4 text-blue-600" />
                    <h3 className="font-semibold text-sm">Stimulation Monitoring</h3>
                    <Badge variant="secondary">{stims.length}</Badge>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setShowStimForm(!showStimForm)}>
                    <Plus className="h-3 w-3 mr-1" /> Add Scan
                  </Button>
                </div>

                {showStimForm && (
                  <form onSubmit={handleStim} className="mb-4 grid grid-cols-2 md:grid-cols-4 gap-2 p-3 rounded border bg-gray-50">
                    <div><Label className="text-xs">Day</Label><Input name="dayOfCycle" type="number" min={1} /></div>
                    <div><Label className="text-xs">Scan Date</Label><Input name="scanDate" type="date" required /></div>
                    <div><Label className="text-xs">Endo. Thickness (mm)</Label><Input name="endometrialThickness" type="number" step="0.1" /></div>
                    <div><Label className="text-xs">E2 (pg/mL)</Label><Input name="e2PgMl" type="number" step="0.1" /></div>
                    <div><Label className="text-xs">LH (mIU/mL)</Label><Input name="lhMiuMl" type="number" step="0.1" /></div>
                    <div><Label className="text-xs">Progesterone</Label><Input name="progesterone" type="number" step="0.1" /></div>
                    <div><Label className="text-xs">Med Changes</Label><Input name="medicationChanges" /></div>
                    <div><Label className="text-xs">Notes</Label><Input name="notes" /></div>
                    <div className="col-span-full flex gap-2">
                      <Button type="submit" size="sm">Save</Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setShowStimForm(false)}>Cancel</Button>
                    </div>
                  </form>
                )}

                {stims.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No scans recorded yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="border-b text-left text-muted-foreground">
                        <th className="py-1 pr-3">Day</th><th className="py-1 pr-3">Date</th>
                        <th className="py-1 pr-3">Endo (mm)</th><th className="py-1 pr-3">E2</th>
                        <th className="py-1 pr-3">LH</th><th className="py-1 pr-3">P4</th>
                        <th className="py-1">Notes</th>
                      </tr></thead>
                      <tbody>
                        {stims.map(s => (
                          <tr key={s.id} className="border-b">
                            <td className="py-1 pr-3">{s.day_of_cycle ?? "—"}</td>
                            <td className="py-1 pr-3">{s.scan_date}</td>
                            <td className="py-1 pr-3">{s.endometrial_thickness ?? "—"}</td>
                            <td className="py-1 pr-3">{s.e2_pg_ml ?? "—"}</td>
                            <td className="py-1 pr-3">{s.lh_miu_ml ?? "—"}</td>
                            <td className="py-1 pr-3">{s.progesterone ?? "—"}</td>
                            <td className="py-1 text-muted-foreground">{s.notes || "—"}</td>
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
              Select a cycle from the list to view details and stimulation monitoring.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
