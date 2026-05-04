import { useState, useEffect, useCallback } from "react";
import { mchApi, type MchFertilityCycle, type MchEmbryology as EmbryoData, type MchCryopreservation } from "../../lib/mch-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Microscope, Snowflake, Plus } from "lucide-react";

export default function MchEmbryology() {
  const [cycles, setCycles] = useState<MchFertilityCycle[]>([]);
  const [selectedCycle, setSelectedCycle] = useState<MchFertilityCycle | null>(null);
  const [embryo, setEmbryo] = useState<EmbryoData | null>(null);
  const [cryo, setCryo] = useState<MchCryopreservation[]>([]);
  const [showEmbryoForm, setShowEmbryoForm] = useState(false);
  const [showCryoForm, setShowCryoForm] = useState(false);
  const [tab, setTab] = useState<"lab" | "cryo">("lab");
  const [loading, setLoading] = useState(true);

  const [cryoSampleType, setCryoSampleType] = useState("");

  const load = useCallback(async () => {
    try {
      const [c, cr] = await Promise.all([mchApi.listCycles(), mchApi.listCryo()]);
      setCycles(c);
      setCryo(cr);
    } catch { /* */ } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const selectCycle = async (cy: MchFertilityCycle) => {
    setSelectedCycle(cy);
    try {
      const e = await mchApi.getEmbryology(cy.id);
      setEmbryo(e);
    } catch { setEmbryo(null); }
  };

  const handleSaveEmbryo = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedCycle) return;
    const fd = new FormData(e.currentTarget);
    const n = (k: string) => { const v = fd.get(k) as string; return v ? Number(v) : null; };
    try {
      await mchApi.saveEmbryology(selectedCycle.id, {
        retrievalDate: (fd.get("retrievalDate") as string) || null,
        totalOocytesRetrieved: n("totalOocytesRetrieved"),
        miiOocytes: n("miiOocytes"), miOocytes: n("miOocytes"), gvOocytes: n("gvOocytes"),
        fertilizationMethod: (fd.get("fertilizationMethod") as string) || null,
        oocytesInseminated: n("oocytesInseminated"),
        day1_2pn: n("day1_2pn"), day3Embryos: n("day3Embryos"), day5Blastocysts: n("day5Blastocysts"),
        transferredEmbryos: n("transferredEmbryos"), frozenEmbryos: n("frozenEmbryos"),
        labNotes: (fd.get("labNotes") as string) || null,
      });
      setShowEmbryoForm(false);
      selectCycle(selectedCycle);
    } catch { /* */ }
  };

  const handleCryo = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!cryoSampleType) return;
    const fd = new FormData(e.currentTarget);
    try {
      await mchApi.createCryo({
        sampleType: cryoSampleType,
        sampleCount: Number(fd.get("sampleCount") || 1),
        grade: (fd.get("grade") as string) || null,
        tankId: (fd.get("tankId") as string) || null,
        canePosition: (fd.get("canePosition") as string) || null,
        storageDate: fd.get("storageDate") as string,
        consentUntil: (fd.get("consentUntil") as string) || null,
        notes: (fd.get("notes") as string) || null,
      });
      setShowCryoForm(false);
      setCryoSampleType("");
      load();
    } catch { /* */ }
  };

  if (loading) return <div className="p-6 text-muted-foreground">Loading...</div>;

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center gap-2">
        <Microscope className="h-5 w-5 text-indigo-600" />
        <h1 className="text-xl font-semibold">Embryology Lab</h1>
      </div>

      <div className="flex gap-2">
        <Button variant={tab === "lab" ? "default" : "outline"} size="sm" onClick={() => setTab("lab")}>
          <Microscope className="h-4 w-4 mr-1" /> Lab Records
        </Button>
        <Button variant={tab === "cryo" ? "default" : "outline"} size="sm" onClick={() => setTab("cryo")}>
          <Snowflake className="h-4 w-4 mr-1" /> Cryopreservation
        </Button>
      </div>

      {tab === "lab" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="space-y-2">
            <h2 className="text-sm font-medium text-muted-foreground">Select Cycle</h2>
            {cycles.filter(c => ["IVF", "ICSI"].includes(c.cycle_type)).map(cy => (
              <div
                key={cy.id}
                onClick={() => selectCycle(cy)}
                className={`p-3 rounded-lg border cursor-pointer transition text-sm ${selectedCycle?.id === cy.id ? "border-indigo-500 bg-indigo-50" : "bg-white hover:border-indigo-200"}`}
              >
                <div className="font-medium">{cy.cycle_number}</div>
                <div className="text-xs text-muted-foreground">{cy.cycle_type} · {cy.status}</div>
              </div>
            ))}
            {cycles.filter(c => ["IVF", "ICSI"].includes(c.cycle_type)).length === 0 && (
              <p className="text-sm text-muted-foreground">No IVF/ICSI cycles found.</p>
            )}
          </div>

          <div className="lg:col-span-2">
            {selectedCycle ? (
              <div className="rounded-lg border bg-white p-4">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="font-semibold">Embryology — {selectedCycle.cycle_number}</h2>
                  <Button size="sm" variant="outline" onClick={() => setShowEmbryoForm(!showEmbryoForm)}>
                    {embryo ? "Edit" : "Record"}
                  </Button>
                </div>

                {showEmbryoForm ? (
                  <form onSubmit={handleSaveEmbryo} className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
                    <div><Label className="text-xs">Retrieval Date</Label><Input name="retrievalDate" type="date" defaultValue={embryo?.retrieval_date || ""} /></div>
                    <div><Label className="text-xs">Total Oocytes</Label><Input name="totalOocytesRetrieved" type="number" defaultValue={embryo?.total_oocytes_retrieved ?? ""} /></div>
                    <div><Label className="text-xs">MII</Label><Input name="miiOocytes" type="number" defaultValue={embryo?.mii_oocytes ?? ""} /></div>
                    <div><Label className="text-xs">MI</Label><Input name="miOocytes" type="number" defaultValue={embryo?.mi_oocytes ?? ""} /></div>
                    <div><Label className="text-xs">GV</Label><Input name="gvOocytes" type="number" defaultValue={embryo?.gv_oocytes ?? ""} /></div>
                    <div><Label className="text-xs">Fert. Method</Label><Input name="fertilizationMethod" defaultValue={embryo?.fertilization_method || ""} /></div>
                    <div><Label className="text-xs">Inseminated</Label><Input name="oocytesInseminated" type="number" defaultValue={embryo?.oocytes_inseminated ?? ""} /></div>
                    <div><Label className="text-xs">Day 1 (2PN)</Label><Input name="day1_2pn" type="number" defaultValue={embryo?.day1_2pn ?? ""} /></div>
                    <div><Label className="text-xs">Day 3 Embryos</Label><Input name="day3Embryos" type="number" defaultValue={embryo?.day3_embryos ?? ""} /></div>
                    <div><Label className="text-xs">Day 5 Blasts</Label><Input name="day5Blastocysts" type="number" defaultValue={embryo?.day5_blastocysts ?? ""} /></div>
                    <div><Label className="text-xs">Transferred</Label><Input name="transferredEmbryos" type="number" defaultValue={embryo?.transferred_embryos ?? ""} /></div>
                    <div><Label className="text-xs">Frozen</Label><Input name="frozenEmbryos" type="number" defaultValue={embryo?.frozen_embryos ?? ""} /></div>
                    <div className="col-span-full"><Label className="text-xs">Lab Notes</Label><Input name="labNotes" defaultValue={embryo?.lab_notes || ""} /></div>
                    <div className="col-span-full flex gap-2">
                      <Button type="submit" size="sm">Save</Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setShowEmbryoForm(false)}>Cancel</Button>
                    </div>
                  </form>
                ) : embryo ? (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                    <div><span className="text-muted-foreground">Retrieval:</span> {embryo.retrieval_date || "—"}</div>
                    <div><span className="text-muted-foreground">Total Oocytes:</span> {embryo.total_oocytes_retrieved ?? "—"}</div>
                    <div><span className="text-muted-foreground">MII / MI / GV:</span> {embryo.mii_oocytes ?? 0} / {embryo.mi_oocytes ?? 0} / {embryo.gv_oocytes ?? 0}</div>
                    <div><span className="text-muted-foreground">Method:</span> {embryo.fertilization_method || "—"}</div>
                    <div><span className="text-muted-foreground">Day 1 (2PN):</span> {embryo.day1_2pn ?? "—"}</div>
                    <div><span className="text-muted-foreground">Day 3:</span> {embryo.day3_embryos ?? "—"}</div>
                    <div><span className="text-muted-foreground">Day 5 Blasts:</span> {embryo.day5_blastocysts ?? "—"}</div>
                    <div><span className="text-muted-foreground">Transferred:</span> {embryo.transferred_embryos ?? "—"}</div>
                    <div><span className="text-muted-foreground">Frozen:</span> {embryo.frozen_embryos ?? "—"}</div>
                    {embryo.lab_notes && <div className="col-span-full text-muted-foreground">{embryo.lab_notes}</div>}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">No embryology record yet. Click "Record" to add one.</p>
                )}
              </div>
            ) : (
              <div className="rounded-lg border bg-white p-8 text-center text-muted-foreground">
                Select an IVF/ICSI cycle to view or record embryology data.
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "cryo" && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <Button size="sm" onClick={() => setShowCryoForm(!showCryoForm)}>
              <Plus className="h-4 w-4 mr-1" /> Add Sample
            </Button>
          </div>

          {showCryoForm && (
            <form onSubmit={handleCryo} className="rounded-lg border bg-white p-4 grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <Label>Sample Type</Label>
                <Select value={cryoSampleType} onValueChange={setCryoSampleType} required>
                  <SelectTrigger><SelectValue placeholder="Type" /></SelectTrigger>
                  <SelectContent>
                    {["embryo", "oocyte", "sperm"].map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Count</Label><Input name="sampleCount" type="number" min={1} defaultValue={1} /></div>
              <div><Label>Grade</Label><Input name="grade" placeholder="e.g. 4AA" /></div>
              <div><Label>Tank ID</Label><Input name="tankId" /></div>
              <div><Label>Cane Position</Label><Input name="canePosition" /></div>
              <div><Label>Storage Date</Label><Input name="storageDate" type="date" required /></div>
              <div><Label>Consent Until</Label><Input name="consentUntil" type="date" /></div>
              <div><Label>Notes</Label><Input name="notes" /></div>
              <div className="col-span-full flex gap-2">
                <Button type="submit" size="sm" disabled={!cryoSampleType}>Store</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => { setShowCryoForm(false); setCryoSampleType(""); }}>Cancel</Button>
              </div>
            </form>
          )}

          <div className="rounded-lg border bg-white overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b bg-gray-50 text-left text-muted-foreground">
                <th className="p-3">Type</th><th className="p-3">Count</th><th className="p-3">Grade</th>
                <th className="p-3">Tank</th><th className="p-3">Cane</th><th className="p-3">Stored</th>
                <th className="p-3">Consent Until</th><th className="p-3">Status</th>
              </tr></thead>
              <tbody>
                {cryo.length === 0 && <tr><td colSpan={8} className="p-4 text-center text-muted-foreground">No samples in storage.</td></tr>}
                {cryo.map(c => (
                  <tr key={c.id} className="border-b">
                    <td className="p-3 capitalize">{c.sample_type}</td>
                    <td className="p-3">{c.sample_count}</td>
                    <td className="p-3">{c.grade || "—"}</td>
                    <td className="p-3">{c.tank_id || "—"}</td>
                    <td className="p-3">{c.cane_position || "—"}</td>
                    <td className="p-3">{c.storage_date}</td>
                    <td className="p-3">{c.consent_until || "—"}</td>
                    <td className="p-3"><Badge variant={c.status === "stored" ? "default" : "secondary"}>{c.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
