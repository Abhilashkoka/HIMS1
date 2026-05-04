import { useState, useEffect, useCallback } from "react";
import { mchApi, type MchNewborn } from "../../lib/mch-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Baby, Plus, Check, X } from "lucide-react";

export default function MchNewborns() {
  const [newborns, setNewborns] = useState<MchNewborn[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);

  const [formSex, setFormSex] = useState("");
  const [formDeliveryMode, setFormDeliveryMode] = useState("");

  const load = useCallback(async () => {
    try { setNewborns(await mchApi.listNewborns()); }
    catch { /* */ } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const n = (k: string) => { const v = fd.get(k) as string; return v ? Number(v) : null; };
    try {
      await mchApi.createNewborn({
        motherName: (fd.get("motherName") as string) || null,
        birthDatetime: fd.get("birthDatetime") as string,
        sex: formSex || null,
        birthWeightG: n("birthWeightG"),
        lengthCm: n("lengthCm"),
        headCircumferenceCm: n("headCircumferenceCm"),
        apgar1min: n("apgar1min"),
        apgar5min: n("apgar5min"),
        gestationalAgeWeeks: n("gestationalAgeWeeks"),
        deliveryMode: formDeliveryMode || null,
      } as any);
      setShowForm(false);
      setFormSex("");
      setFormDeliveryMode("");
      load();
    } catch { /* */ }
  };

  const statusColor: Record<string, string> = {
    well: "bg-green-100 text-green-800",
    nicu: "bg-red-100 text-red-800",
    discharged: "bg-blue-100 text-blue-800",
    deceased: "bg-gray-200 text-gray-700",
  };

  const Tick = ({ v }: { v: boolean }) => v
    ? <Check className="h-3.5 w-3.5 text-green-600" />
    : <X className="h-3.5 w-3.5 text-gray-300" />;

  if (loading) return <div className="p-6 text-muted-foreground">Loading...</div>;

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Baby className="h-5 w-5 text-pink-600" />
          <h1 className="text-xl font-semibold">Newborns</h1>
          <Badge variant="secondary">{newborns.length}</Badge>
        </div>
        <Button size="sm" onClick={() => setShowForm(!showForm)}>
          <Plus className="h-4 w-4 mr-1" /> Register Newborn
        </Button>
      </div>

      {showForm && (
        <form onSubmit={handleCreate} className="rounded-lg border bg-white p-4 grid grid-cols-2 md:grid-cols-4 gap-3">
          <div><Label>Mother Name</Label><Input name="motherName" /></div>
          <div><Label>Birth Date/Time</Label><Input name="birthDatetime" type="datetime-local" required /></div>
          <div>
            <Label>Sex</Label>
            <Select value={formSex} onValueChange={setFormSex}>
              <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent>
                {["male", "female", "ambiguous"].map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Weight (g)</Label><Input name="birthWeightG" type="number" placeholder="3000" /></div>
          <div><Label>Length (cm)</Label><Input name="lengthCm" type="number" step="0.1" /></div>
          <div><Label>Head Circ (cm)</Label><Input name="headCircumferenceCm" type="number" step="0.1" /></div>
          <div><Label>APGAR 1 min</Label><Input name="apgar1min" type="number" min={0} max={10} /></div>
          <div><Label>APGAR 5 min</Label><Input name="apgar5min" type="number" min={0} max={10} /></div>
          <div><Label>GA (weeks)</Label><Input name="gestationalAgeWeeks" type="number" /></div>
          <div>
            <Label>Delivery Mode</Label>
            <Select value={formDeliveryMode} onValueChange={setFormDeliveryMode}>
              <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent>
                {["normal_vaginal", "assisted_vaginal", "lscs", "emergency_lscs"].map(v =>
                  <SelectItem key={v} value={v}>{v.replace(/_/g, " ")}</SelectItem>
                )}
              </SelectContent>
            </Select>
          </div>
          <div className="col-span-full flex gap-2">
            <Button type="submit" size="sm">Register</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setShowForm(false); setFormSex(""); setFormDeliveryMode(""); }}>Cancel</Button>
          </div>
        </form>
      )}

      <div className="rounded-lg border bg-white overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-gray-50 text-left text-muted-foreground">
              <th className="p-3">ID</th><th className="p-3">Mother</th><th className="p-3">DOB</th>
              <th className="p-3">Sex</th><th className="p-3">Weight</th><th className="p-3">GA</th>
              <th className="p-3">APGAR</th><th className="p-3">Mode</th>
              <th className="p-3 text-center">Vit K</th><th className="p-3 text-center">BCG</th>
              <th className="p-3 text-center">HepB</th><th className="p-3 text-center">OPV</th>
              <th className="p-3">Status</th>
            </tr>
          </thead>
          <tbody>
            {newborns.length === 0 && <tr><td colSpan={13} className="p-4 text-center text-muted-foreground">No newborns registered.</td></tr>}
            {newborns.map(nb => (
              <tr key={nb.id} className="border-b hover:bg-gray-50">
                <td className="p-3 font-mono text-xs">{nb.newborn_number}</td>
                <td className="p-3 font-medium">{nb.mother_name || "—"}</td>
                <td className="p-3 text-xs">{new Date(nb.birth_datetime).toLocaleDateString()}</td>
                <td className="p-3 capitalize">{nb.sex || "—"}</td>
                <td className="p-3">{nb.birth_weight_g ? `${nb.birth_weight_g}g` : "—"}</td>
                <td className="p-3">{nb.gestational_age_weeks ? `${nb.gestational_age_weeks}w` : "—"}</td>
                <td className="p-3">
                  {nb.apgar_1min != null && nb.apgar_5min != null ? (
                    <span className={nb.apgar_1min < 7 ? "text-red-600 font-medium" : ""}>
                      {nb.apgar_1min}/{nb.apgar_5min}
                    </span>
                  ) : "—"}
                </td>
                <td className="p-3 text-xs">{nb.delivery_mode?.replace(/_/g, " ") || "—"}</td>
                <td className="p-3 text-center"><Tick v={nb.vitamin_k_given} /></td>
                <td className="p-3 text-center"><Tick v={nb.bcg_given} /></td>
                <td className="p-3 text-center"><Tick v={nb.hep_b_given} /></td>
                <td className="p-3 text-center"><Tick v={nb.opv_given} /></td>
                <td className="p-3">
                  <Badge className={statusColor[nb.status] || ""}>{nb.status}</Badge>
                  {nb.nicu_admitted && <Badge variant="destructive" className="ml-1 text-xs">NICU</Badge>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
