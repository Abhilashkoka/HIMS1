import { authFetch } from "@/lib/authFetch";
import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { Plus, Pencil, Monitor } from "lucide-react";

const API = "/api";
function getToken() { return localStorage.getItem("hims_access_token") || ""; }
function authHeaders() { return { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" }; }
async function apiFetch(path: string, opts?: RequestInit) {
  const res = await authFetch(`${API}${path}`, { ...opts, headers: { ...authHeaders(), ...opts?.headers } });
  if (!res.ok) { const err = await res.json().catch(() => ({ error: res.statusText })); throw new Error(err.error || res.statusText); }
  return res.json();
}

const COUNTER_TYPES = [
  { value: "OPD", label: "OPD" },
  { value: "IPD", label: "IPD" },
  { value: "discharge", label: "Discharge" },
  { value: "insurance", label: "Insurance" },
  { value: "general", label: "General" },
  { value: "pharmacy_OPD", label: "Pharmacy OPD" },
];

export function CounterManagement() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showDialog, setShowDialog] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState({ counterName: "", counterType: "general", location: "" });

  const { data: counters = [] } = useQuery({
    queryKey: ["billing-counters"],
    queryFn: () => apiFetch("/billing/engine/counters"),
  });

  const saveMutation = useMutation({
    mutationFn: (data: any) => {
      if (editItem) {
        return apiFetch(`/billing/engine/counters/${editItem.id}`, { method: "PUT", body: JSON.stringify(data) });
      }
      return apiFetch("/billing/engine/counters", { method: "POST", body: JSON.stringify(data) });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["billing-counters"] });
      toast({ title: editItem ? "Counter updated" : "Counter created" });
      setShowDialog(false);
      setEditItem(null);
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const toggleMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/billing/engine/counters/${id}/toggle`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["billing-counters"] });
      toast({ title: "Counter status toggled" });
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const openCreate = () => {
    setEditItem(null);
    setForm({ counterName: "", counterType: "general", location: "" });
    setShowDialog(true);
  };

  const openEdit = (counter: any) => {
    setEditItem(counter);
    setForm({ counterName: counter.counter_name, counterType: counter.counter_type, location: counter.location || "" });
    setShowDialog(true);
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="flex items-center gap-2"><Monitor className="h-5 w-5" /> Billing Counters</CardTitle>
        <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Counter</Button>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Counter Name</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Active Shifts</TableHead>
              <TableHead className="w-[120px]">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {counters.map((c: any) => (
              <TableRow key={c.id}>
                <TableCell className="font-medium">{c.counter_name}</TableCell>
                <TableCell><Badge variant="outline">{c.counter_type}</Badge></TableCell>
                <TableCell>{c.location || "--"}</TableCell>
                <TableCell>
                  <Switch checked={c.is_active} onCheckedChange={() => toggleMutation.mutate(c.id)} />
                </TableCell>
                <TableCell>
                  {Number(c.active_shifts) > 0 ? (
                    <Badge className="bg-green-100 text-green-800">{c.active_shifts} active</Badge>
                  ) : (
                    <span className="text-muted-foreground text-sm">None</span>
                  )}
                </TableCell>
                <TableCell>
                  <Button variant="ghost" size="sm" onClick={() => openEdit(c)}><Pencil className="h-4 w-4" /></Button>
                </TableCell>
              </TableRow>
            ))}
            {counters.length === 0 && (
              <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-8">No counters configured. Click "Add Counter" to create one.</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>

      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editItem ? "Edit Counter" : "Add Counter"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Counter Name</Label>
              <Input value={form.counterName} onChange={e => setForm({ ...form, counterName: e.target.value })} placeholder="e.g. OPD Counter 1" />
            </div>
            <div>
              <Label>Counter Type</Label>
              <Select value={form.counterType} onValueChange={v => setForm({ ...form, counterType: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {COUNTER_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Location</Label>
              <Input value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} placeholder="e.g. Ground Floor, Wing A" />
            </div>
            <Button onClick={() => saveMutation.mutate(form)} disabled={!form.counterName || saveMutation.isPending} className="w-full">
              {saveMutation.isPending ? "Saving..." : editItem ? "Update Counter" : "Create Counter"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
