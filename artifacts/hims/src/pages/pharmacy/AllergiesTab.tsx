import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Plus } from "lucide-react";
import { apiFetch, apiPost, SEVERITY_COLORS } from "./_shared";
export default function AllergiesTab() {
  const [showAdd, setShowAdd] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: allergies } = useQuery({ queryKey: ["pharm-allergies"], queryFn: () => apiFetch("/pharmacy/allergies") });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="text-lg font-semibold">Drug Allergy Database</h3>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Entry</Button>
      </div>

      <div className="space-y-2">
        {allergies?.map((a: any) => {
          const crossDrugs = typeof a.cross_reactivity_drugs === "string" ? JSON.parse(a.cross_reactivity_drugs) : (a.cross_reactivity_drugs || []);
          return (
            <div key={a.id} className="border rounded-lg p-4">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{a.drug_generic}</span>
                  <span className="text-xs bg-gray-100 px-2 py-0.5 rounded">{a.allergen_class}</span>
                </div>
                <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[a.severity]}`}>{a.severity}</span>
              </div>
              {a.reaction_type && <p className="text-sm text-muted-foreground">Reaction: {a.reaction_type}</p>}
              {crossDrugs.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  <span className="text-xs text-muted-foreground mr-1">Cross-reactive:</span>
                  {crossDrugs.map((d: string) => (
                    <span key={d} className="text-xs bg-red-50 text-red-700 px-1.5 py-0.5 rounded">{d}</span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {showAdd && <AddAllergyDialog onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-allergies"] }); toast({ title: "Allergy entry added" }); }} />}
    </div>
  );
}

function AddAllergyDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ drugGeneric: "", allergenClass: "", crossReactivityDrugs: "", reactionType: "", severity: "moderate" });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.drugGeneric || !form.allergenClass) { toast({ title: "Drug and allergen class required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/allergies", {
        ...form,
        crossReactivityDrugs: form.crossReactivityDrugs ? form.crossReactivityDrugs.split(",").map(s => s.trim()) : [],
      });
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add Drug Allergy Entry</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Drug (Generic) *</Label><Input value={form.drugGeneric} onChange={(e) => setForm({ ...form, drugGeneric: e.target.value })} /></div>
          <div><Label>Allergen Class *</Label><Input value={form.allergenClass} onChange={(e) => setForm({ ...form, allergenClass: e.target.value })} placeholder="e.g. Beta-Lactam, NSAID" /></div>
          <div><Label>Cross-Reactive Drugs (comma-separated)</Label><Input value={form.crossReactivityDrugs} onChange={(e) => setForm({ ...form, crossReactivityDrugs: e.target.value })} placeholder="Drug1, Drug2" /></div>
          <div><Label>Reaction Type</Label><Input value={form.reactionType} onChange={(e) => setForm({ ...form, reactionType: e.target.value })} placeholder="e.g. Anaphylaxis" /></div>
          <div><Label>Severity</Label>
            <Select value={form.severity} onValueChange={(v) => setForm({ ...form, severity: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="mild">Mild</SelectItem>
                <SelectItem value="moderate">Moderate</SelectItem>
                <SelectItem value="severe">Severe</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
