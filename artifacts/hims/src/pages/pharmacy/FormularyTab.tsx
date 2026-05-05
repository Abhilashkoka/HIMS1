import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { Search, ToggleLeft, ToggleRight } from "lucide-react";
import { apiFetch, apiPut } from "./_shared";
export default function FormularyTab() {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "in" | "out">("all");
  const qc = useQueryClient();
  const { toast } = useToast();

  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (filter === "in") params.set("formularyOnly", "true");

  const { data: drugs } = useQuery({
    queryKey: ["pharm-formulary", search, filter],
    queryFn: () => apiFetch(`/pharmacy/drugs?${params.toString()}`),
  });

  const filtered = filter === "out" ? drugs?.filter((d: any) => !d.is_formulary) : drugs;

  const toggleFormulary = async (drug: any) => {
    try {
      await apiPut(`/pharmacy/drugs/${drug.id}/formulary`, { isFormulary: !drug.is_formulary });
      qc.invalidateQueries({ queryKey: ["pharm-formulary"] });
      qc.invalidateQueries({ queryKey: ["pharm-stats"] });
      toast({ title: `${drug.brand_name} ${!drug.is_formulary ? "added to" : "removed from"} formulary` });
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search drugs..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <div className="flex gap-1 bg-muted/50 rounded-lg p-1">
          {[{ id: "all" as const, label: "All" }, { id: "in" as const, label: "In Formulary" }, { id: "out" as const, label: "Non-Formulary" }].map((f) => (
            <button key={f.id} onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${filter === f.id ? "bg-background shadow-sm" : "text-muted-foreground"}`}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-3 font-medium">Drug</th>
              <th className="text-left p-3 font-medium">Generic</th>
              <th className="text-left p-3 font-medium">Category</th>
              <th className="text-left p-3 font-medium">Schedule</th>
              <th className="text-left p-3 font-medium">Notes</th>
              <th className="text-center p-3 font-medium">Status</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {filtered?.map((d: any) => (
              <tr key={d.id} className="border-t hover:bg-muted/30">
                <td className="p-3 font-medium">{d.brand_name}</td>
                <td className="p-3 text-muted-foreground">{d.generic_name}</td>
                <td className="p-3 text-muted-foreground">{d.category_name || "-"}</td>
                <td className="p-3"><span className="text-xs px-2 py-0.5 rounded bg-gray-100">{d.schedule_type}</span></td>
                <td className="p-3 text-xs text-muted-foreground max-w-[200px] truncate">{d.formulary_notes || "-"}</td>
                <td className="p-3 text-center">
                  {d.is_formulary
                    ? <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded">In Formulary</span>
                    : <span className="text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded">Non-Formulary</span>}
                </td>
                <td className="p-3">
                  <Button variant="ghost" size="sm" onClick={() => toggleFormulary(d)}>
                    {d.is_formulary ? <ToggleRight className="h-4 w-4 text-green-600" /> : <ToggleLeft className="h-4 w-4 text-gray-400" />}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
