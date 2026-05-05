import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Plus } from "lucide-react";
import { apiFetch, apiPost } from "./_shared";
export default function CategoriesTab() {
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState("none");
  const [desc, setDesc] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: categories, isLoading } = useQuery({ queryKey: ["pharm-categories"], queryFn: () => apiFetch("/pharmacy/categories") });

  const topLevel = categories?.filter((c: any) => !c.parent_category_id) || [];
  const getChildren = (parentId: number) => categories?.filter((c: any) => c.parent_category_id === parentId) || [];

  const handleAdd = async () => {
    if (!name.trim()) return;
    try {
      await apiPost("/pharmacy/categories", { name, parentCategoryId: parentId !== "none" ? parseInt(parentId) : null, description: desc || undefined });
      qc.invalidateQueries({ queryKey: ["pharm-categories"] });
      qc.invalidateQueries({ queryKey: ["pharm-stats"] });
      toast({ title: "Category added" });
      setShowAdd(false); setName(""); setParentId("none"); setDesc("");
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="text-lg font-semibold">Drug Categories</h3>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Category</Button>
      </div>

      {isLoading ? <p className="text-muted-foreground text-sm">Loading...</p> : (
        <div className="grid grid-cols-2 gap-4">
          {topLevel.map((cat: any) => (
            <div key={cat.id} className="border rounded-lg p-4">
              <div className="flex items-center justify-between mb-2">
                <h4 className="font-semibold">{cat.name}</h4>
                <span className="text-xs text-muted-foreground">{cat.drug_count} drugs</span>
              </div>
              {cat.description && <p className="text-xs text-muted-foreground mb-2">{cat.description}</p>}
              {getChildren(cat.id).length > 0 && (
                <div className="ml-4 space-y-1 border-l pl-3">
                  {getChildren(cat.id).map((child: any) => (
                    <div key={child.id} className="flex items-center justify-between text-sm">
                      <span>{child.name}</span>
                      <span className="text-xs text-muted-foreground">{child.drug_count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Category</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Name *</Label><Input value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div><Label>Parent Category</Label>
              <Select value={parentId} onValueChange={setParentId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None (Top Level)</SelectItem>
                  {topLevel.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label>Description</Label><Input value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button onClick={handleAdd}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
