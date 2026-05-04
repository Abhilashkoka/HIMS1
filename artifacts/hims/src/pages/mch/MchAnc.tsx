import { useState, useEffect, useCallback } from "react";
import { mchApi, type MchPregnancy, type MchAncVisit, type MchInvestigation } from "../../lib/mch-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Stethoscope, Plus, FileText, AlertTriangle } from "lucide-react";

export default function MchAnc() {
  const [pregnancies, setPregnancies] = useState<MchPregnancy[]>([]);
  const [selectedPreg, setSelectedPreg] = useState<MchPregnancy | null>(null);
  const [visits, setVisits] = useState<MchAncVisit[]>([]);
  const [investigations, setInvestigations] = useState<MchInvestigation[]>([]);
  const [showVisitForm, setShowVisitForm] = useState(false);
  const [showInvForm, setShowInvForm] = useState(false);
  const [loading, setLoading] = useState(true);

  const [formPresentation, setFormPresentation] = useState("");

  const load = useCallback(async () => {
    try { setPregnancies(await mchApi.listPregnancies("active")); }
    catch { /* */ } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const selectPreg = async (p: MchPregnancy) => {
    setSelectedPreg(p);
    try {
      const [v, inv] = await Promise.all([mchApi.listAnc(p.id), mchApi.listInvestigations(p.id)]);
      setVisits(v);
      setInvestigations(inv);
    } catch { setVisits([]); setInvestigations([]); }
  };

  const handleVisit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedPreg) return;
    const fd = new FormData(e.currentTarget);
    const n = (k: string) => { const v = fd.get(k) as string; return v ? Number(v) : null; };
    try {
      await mchApi.createAnc(selectedPreg.id, {
        visitNumber: Number(fd.get("visitNumber")),
        visitDate: fd.get("visitDate") as string,
        gestationalAgeWeeks: n("gestationalAgeWeeks"),
        weightKg: n("weightKg"),
        bpSystolic: n("bpSystolic"),
        bpDiastolic: n("bpDiastolic"),
        fundalHeightCm: n("fundalHeightCm"),
        fetalHeartRate: n("fetalHeartRate"),
        presentation: formPresentation || null,
        complaints: (fd.get("complaints") as string) || null,
        examinationFindings: (fd.get("examinationFindings") as string) || null,
        nextVisitDate: (fd.get("nextVisitDate") as string) || null,
      } as any);
      setShowVisitForm(false);
      setFormPresentation("");
      selectPreg(selectedPreg);
    } catch { /* */ }
  };

  const handleInv = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedPreg) return;
    const fd = new FormData(e.currentTarget);
    try {
      await mchApi.createInvestigation(selectedPreg.id, {
        testName: fd.get("testName") as string,
        testCategory: (fd.get("testCategory") as string) || null,
        orderedDate: (fd.get("orderedDate") as string) || null,
        status: "ordered",
      });
      setShowInvForm(false);
      selectPreg(selectedPreg);
    } catch { /* */ }
  };

  if (loading) return <div className="p-6 text-muted-foreground">Loading...</div>;

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center gap-2">
        <Stethoscope className="h-5 w-5 text-teal-600" />
        <h1 className="text-xl font-semibold">Antenatal Care (ANC)</h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        <div className="space-y-2">
          <h2 className="text-sm font-medium text-muted-foreground">Active Pregnancies</h2>
          {pregnancies.length === 0 && <p className="text-sm text-muted-foreground">No active pregnancies.</p>}
          {pregnancies.map(p => (
            <div
              key={p.id}
              onClick={() => selectPreg(p)}
              className={`p-3 rounded-lg border cursor-pointer transition text-sm ${selectedPreg?.id === p.id ? "border-teal-500 bg-teal-50" : "bg-white hover:border-teal-200"}`}
            >
              <div className="font-medium">{p.mother_name}</div>
              <div className="flex items-center gap-1 mt-1">
                <span className="text-xs text-muted-foreground">{p.pregnancy_number}</span>
                {p.risk_category === "high" && (
                  <Badge variant="destructive" className="text-xs px-1 py-0"><AlertTriangle className="h-3 w-3 mr-0.5" />High</Badge>
                )}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">
                EDD: {p.edd || "—"} · G{p.gravida ?? "?"}P{p.para ?? "?"}
              </div>
            </div>
          ))}
        </div>

        <div className="lg:col-span-3 space-y-4">
          {selectedPreg ? (
            <>
              <div className="rounded-lg border bg-white p-4">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="font-semibold">ANC Visits — {selectedPreg.mother_name}</h2>
                  <Button size="sm" onClick={() => setShowVisitForm(!showVisitForm)}>
                    <Plus className="h-4 w-4 mr-1" /> Add Visit
                  </Button>
                </div>

                {showVisitForm && (
                  <form onSubmit={handleVisit} className="mb-4 grid grid-cols-2 md:grid-cols-4 gap-2 p-3 rounded border bg-gray-50 text-sm">
                    <div><Label className="text-xs">Visit #</Label><Input name="visitNumber" type="number" min={1} defaultValue={visits.length + 1} required /></div>
                    <div><Label className="text-xs">Date</Label><Input name="visitDate" type="date" required /></div>
                    <div><Label className="text-xs">GA (weeks)</Label><Input name="gestationalAgeWeeks" type="number" /></div>
                    <div><Label className="text-xs">Weight (kg)</Label><Input name="weightKg" type="number" step="0.1" /></div>
                    <div><Label className="text-xs">BP Systolic</Label><Input name="bpSystolic" type="number" /></div>
                    <div><Label className="text-xs">BP Diastolic</Label><Input name="bpDiastolic" type="number" /></div>
                    <div><Label className="text-xs">Fundal Ht (cm)</Label><Input name="fundalHeightCm" type="number" step="0.1" /></div>
                    <div><Label className="text-xs">FHR</Label><Input name="fetalHeartRate" type="number" /></div>
                    <div>
                      <Label className="text-xs">Presentation</Label>
                      <Select value={formPresentation} onValueChange={setFormPresentation}>
                        <SelectTrigger className="h-8"><SelectValue placeholder="—" /></SelectTrigger>
                        <SelectContent>
                          {["cephalic", "breech", "transverse"].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div><Label className="text-xs">Complaints</Label><Input name="complaints" /></div>
                    <div><Label className="text-xs">Exam Findings</Label><Input name="examinationFindings" /></div>
                    <div><Label className="text-xs">Next Visit</Label><Input name="nextVisitDate" type="date" /></div>
                    <div className="col-span-full flex gap-2">
                      <Button type="submit" size="sm">Save Visit</Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => { setShowVisitForm(false); setFormPresentation(""); }}>Cancel</Button>
                    </div>
                  </form>
                )}

                {visits.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No ANC visits recorded.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="border-b text-left text-muted-foreground">
                        <th className="py-2 pr-3">#</th><th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">GA</th><th className="py-2 pr-3">Wt (kg)</th>
                        <th className="py-2 pr-3">BP</th><th className="py-2 pr-3">FH</th>
                        <th className="py-2 pr-3">FHR</th><th className="py-2">Findings</th>
                      </tr></thead>
                      <tbody>
                        {visits.map(v => (
                          <tr key={v.id} className="border-b">
                            <td className="py-2 pr-3 font-medium">{v.visit_number}</td>
                            <td className="py-2 pr-3">{v.visit_date}</td>
                            <td className="py-2 pr-3">{v.gestational_age_weeks ?? "—"}w</td>
                            <td className="py-2 pr-3">{v.weight_kg ?? "—"}</td>
                            <td className="py-2 pr-3">
                              {v.bp_systolic && v.bp_diastolic ? (
                                <span className={Number(v.bp_systolic) >= 140 ? "text-red-600 font-medium" : ""}>
                                  {v.bp_systolic}/{v.bp_diastolic}
                                </span>
                              ) : "—"}
                            </td>
                            <td className="py-2 pr-3">{v.fundal_height_cm ?? "—"}</td>
                            <td className="py-2 pr-3">{v.fetal_heart_rate ?? "—"}</td>
                            <td className="py-2 text-muted-foreground truncate max-w-[200px]">{v.examination_findings || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="rounded-lg border bg-white p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-blue-600" />
                    <h3 className="font-semibold text-sm">Investigations</h3>
                    <Badge variant="secondary">{investigations.length}</Badge>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setShowInvForm(!showInvForm)}>
                    <Plus className="h-3 w-3 mr-1" /> Order
                  </Button>
                </div>

                {showInvForm && (
                  <form onSubmit={handleInv} className="mb-3 flex gap-2 items-end">
                    <div className="flex-1"><Label className="text-xs">Test Name</Label><Input name="testName" required placeholder="e.g. CBC, Blood Group" /></div>
                    <div><Label className="text-xs">Category</Label><Input name="testCategory" placeholder="Hematology" /></div>
                    <div><Label className="text-xs">Date</Label><Input name="orderedDate" type="date" /></div>
                    <Button type="submit" size="sm">Order</Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setShowInvForm(false)}>Cancel</Button>
                  </form>
                )}

                {investigations.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No investigations ordered.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="border-b text-left text-muted-foreground">
                        <th className="py-1 pr-3">Test</th><th className="py-1 pr-3">Category</th>
                        <th className="py-1 pr-3">Ordered</th><th className="py-1 pr-3">Result</th>
                        <th className="py-1 pr-3">Value</th><th className="py-1">Status</th>
                      </tr></thead>
                      <tbody>
                        {investigations.map(inv => (
                          <tr key={inv.id} className="border-b">
                            <td className="py-1 pr-3 font-medium">{inv.test_name}</td>
                            <td className="py-1 pr-3 text-muted-foreground">{inv.test_category || "—"}</td>
                            <td className="py-1 pr-3">{inv.ordered_date || "—"}</td>
                            <td className="py-1 pr-3">{inv.result_date || "—"}</td>
                            <td className="py-1 pr-3">
                              {inv.result_value ? (
                                <span className={inv.abnormal_flag ? "text-red-600 font-medium" : ""}>
                                  {inv.result_value} {inv.result_unit || ""}
                                </span>
                              ) : "—"}
                            </td>
                            <td className="py-1"><Badge variant="secondary">{inv.status}</Badge></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="rounded-lg border bg-white p-8 text-center text-muted-foreground">
              Select a pregnancy from the left panel to view ANC visits and investigations.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
