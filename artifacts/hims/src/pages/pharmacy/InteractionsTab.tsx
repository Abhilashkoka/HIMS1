import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Plus, Search, Trash2 } from "lucide-react";
import { apiFetch, apiPost, apiDelete, SEVERITY_COLORS } from "./_shared";
export default function InteractionsTab() {
  const [search, setSearch] = useState("");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [showAdd, setShowAdd] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (severityFilter !== "all") params.set("severity", severityFilter);

  const { data: interactions } = useQuery({
    queryKey: ["pharm-interactions", search, severityFilter],
    queryFn: () => apiFetch(`/pharmacy/interactions?${params.toString()}`),
  });

  const handleDelete = async (id: number) => {
    try {
      await apiDelete(`/pharmacy/interactions/${id}`);
      qc.invalidateQueries({ queryKey: ["pharm-interactions"] });
      qc.invalidateQueries({ queryKey: ["pharm-stats"] });
      toast({ title: "Interaction deleted" });
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search drugs..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={severityFilter} onValueChange={setSeverityFilter}>
          <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Severities</SelectItem>
            <SelectItem value="contraindicated">Contraindicated</SelectItem>
            <SelectItem value="severe">Severe</SelectItem>
            <SelectItem value="moderate">Moderate</SelectItem>
            <SelectItem value="mild">Mild</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Interaction</Button>
      </div>

      <div className="space-y-2">
        {interactions?.map((i: any) => (
          <div key={i.id} className="border rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm">{i.drug_a_generic}</span>
                <span className="text-muted-foreground text-sm">+</span>
                <span className="font-semibold text-sm">{i.drug_b_generic}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[i.severity]}`}>{i.severity}</span>
                <Button variant="ghost" size="sm" onClick={() => handleDelete(i.id)}><Trash2 className="h-4 w-4 text-red-400" /></Button>
              </div>
            </div>
            {i.interaction_description && <p className="text-sm text-muted-foreground">{i.interaction_description}</p>}
            {i.clinical_effect && <p className="text-sm"><span className="font-medium">Clinical Effect:</span> {i.clinical_effect}</p>}
            {i.management_recommendation && <p className="text-sm"><span className="font-medium">Management:</span> {i.management_recommendation}</p>}
          </div>
        ))}
      </div>

      {showAdd && <AddInteractionDialog onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-interactions"] }); qc.invalidateQueries({ queryKey: ["pharm-stats"] }); toast({ title: "Interaction added" }); }} />}
    </div>
  );
}

function AddInteractionDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ drugAGeneric: "", drugBGeneric: "", severity: "moderate", interactionDescription: "", clinicalEffect: "", managementRecommendation: "" });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.drugAGeneric || !form.drugBGeneric) { toast({ title: "Both drug names required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/interactions", form);
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add Drug Interaction</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Drug A (Generic) *</Label><Input value={form.drugAGeneric} onChange={(e) => setForm({ ...form, drugAGeneric: e.target.value })} /></div>
          <div><Label>Drug B (Generic) *</Label><Input value={form.drugBGeneric} onChange={(e) => setForm({ ...form, drugBGeneric: e.target.value })} /></div>
          <div><Label>Severity</Label>
            <Select value={form.severity} onValueChange={(v) => setForm({ ...form, severity: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="mild">Mild</SelectItem>
                <SelectItem value="moderate">Moderate</SelectItem>
                <SelectItem value="severe">Severe</SelectItem>
                <SelectItem value="contraindicated">Contraindicated</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label>Description</Label><Input value={form.interactionDescription} onChange={(e) => setForm({ ...form, interactionDescription: e.target.value })} /></div>
          <div><Label>Clinical Effect</Label><Input value={form.clinicalEffect} onChange={(e) => setForm({ ...form, clinicalEffect: e.target.value })} /></div>
          <div><Label>Management</Label><Input value={form.managementRecommendation} onChange={(e) => setForm({ ...form, managementRecommendation: e.target.value })} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
