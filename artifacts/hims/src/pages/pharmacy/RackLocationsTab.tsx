import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Plus, Grid3X3 } from "lucide-react";
import { apiFetch, apiPost, ZONE_COLORS } from "./_shared";
export default function RackLocationsTab() {
  const [showAdd, setShowAdd] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: racks } = useQuery({ queryKey: ["pharm-racks"], queryFn: () => apiFetch("/pharmacy/racks") });

  const grouped: Record<string, any[]> = {};
  racks?.forEach((r: any) => {
    const key = r.rack_code;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(r);
  });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-lg font-semibold">Rack Location Map</h3>
          <p className="text-sm text-muted-foreground">Visual grid of storage locations with occupancy</p>
        </div>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Location</Button>
      </div>

      <div className="grid grid-cols-3 gap-4">
        {Object.entries(grouped).map(([rackCode, locations]) => (
          <div key={rackCode} className="border rounded-lg overflow-hidden">
            <div className="bg-muted/50 px-4 py-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Grid3X3 className="h-4 w-4" />
                <span className="font-semibold">{rackCode}</span>
              </div>
              <span className={`text-xs px-2 py-0.5 rounded ${ZONE_COLORS[locations[0]?.zone_type] || "bg-gray-100"}`}>
                {locations[0]?.zone_type}
              </span>
            </div>
            <div className="p-3 space-y-2">
              {locations.map((loc: any) => {
                const occupancyPct = loc.capacity > 0 ? (loc.current_occupancy / loc.capacity) * 100 : 0;
                return (
                  <div key={loc.id} className="flex items-center justify-between text-sm border rounded p-2">
                    <div>
                      <span className="font-medium">{loc.shelf}/{loc.bin}</span>
                      <div className="text-xs text-muted-foreground">{loc.assigned_drugs} drugs assigned</div>
                    </div>
                    <div className="text-right">
                      <div className="text-xs text-muted-foreground">{loc.current_occupancy}/{loc.capacity}</div>
                      <div className="w-16 h-1.5 bg-gray-200 rounded-full mt-1">
                        <div className={`h-full rounded-full ${occupancyPct > 80 ? "bg-red-500" : occupancyPct > 50 ? "bg-amber-500" : "bg-green-500"}`}
                          style={{ width: `${Math.min(occupancyPct, 100)}%` }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {showAdd && <AddRackDialog onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-racks"] }); toast({ title: "Rack location added" }); }} />}
    </div>
  );
}

function AddRackDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ branchId: 1, rackCode: "", shelf: "", bin: "", zoneType: "ambient", capacity: 100 });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.rackCode) { toast({ title: "Rack code required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/racks", form);
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add Rack Location</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Rack Code *</Label><Input value={form.rackCode} onChange={(e) => setForm({ ...form, rackCode: e.target.value })} placeholder="e.g. R-A3" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Shelf</Label><Input value={form.shelf} onChange={(e) => setForm({ ...form, shelf: e.target.value })} placeholder="e.g. S1" /></div>
            <div><Label>Bin</Label><Input value={form.bin} onChange={(e) => setForm({ ...form, bin: e.target.value })} placeholder="e.g. B1" /></div>
          </div>
          <div><Label>Zone Type</Label>
            <Select value={form.zoneType} onValueChange={(v) => setForm({ ...form, zoneType: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ambient">Ambient</SelectItem>
                <SelectItem value="refrigerated">Refrigerated</SelectItem>
                <SelectItem value="frozen">Frozen</SelectItem>
                <SelectItem value="narcotic_safe">Narcotic Safe</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label>Capacity</Label><Input type="number" value={form.capacity} onChange={(e) => setForm({ ...form, capacity: parseInt(e.target.value) || 0 })} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
