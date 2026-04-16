import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { rbacFetch } from "./rbac-api";
import { Plus, Pencil, Trash2 } from "lucide-react";

interface Role {
  id: number; roleKey: string; roleName: string; description: string | null;
  color: string; parentRoleId: number | null; isSystemRole: boolean; isActive: boolean;
}

export default function RbacRoles() {
  const { toast } = useToast();
  const [roles, setRoles] = useState<Role[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Role | null>(null);
  const [form, setForm] = useState({ roleKey: "", roleName: "", description: "", color: "#6B7280", parentRoleId: "" });

  const load = async () => {
    setLoading(true);
    try {
      const r = await rbacFetch<{ roles: Role[] }>("/admin/rbac/roles");
      setRoles(r.roles);
    } catch (e: any) { toast({ title: "Failed to load roles", description: e.message, variant: "destructive" }); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const openNew = () => {
    setEditing(null);
    setForm({ roleKey: "", roleName: "", description: "", color: "#6B7280", parentRoleId: "" });
    setOpen(true);
  };
  const openEdit = (r: Role) => {
    setEditing(r);
    setForm({ roleKey: r.roleKey, roleName: r.roleName, description: r.description || "", color: r.color, parentRoleId: r.parentRoleId ? String(r.parentRoleId) : "" });
    setOpen(true);
  };

  const save = async () => {
    try {
      const payload = {
        roleKey: form.roleKey, roleName: form.roleName, description: form.description,
        color: form.color, parentRoleId: form.parentRoleId ? Number(form.parentRoleId) : null,
      };
      if (editing) {
        await rbacFetch(`/admin/rbac/roles/${editing.id}`, { method: "PUT", body: JSON.stringify(payload) });
        toast({ title: "Role updated" });
      } else {
        await rbacFetch("/admin/rbac/roles", { method: "POST", body: JSON.stringify(payload) });
        toast({ title: "Role created" });
      }
      setOpen(false); load();
    } catch (e: any) { toast({ title: "Save failed", description: e.message, variant: "destructive" }); }
  };

  const del = async (r: Role) => {
    if (!confirm(`Delete role "${r.roleName}"?`)) return;
    try {
      await rbacFetch(`/admin/rbac/roles/${r.id}`, { method: "DELETE" });
      toast({ title: "Role deleted" }); load();
    } catch (e: any) { toast({ title: "Delete failed", description: e.message, variant: "destructive" }); }
  };

  return (
    <div className="container mx-auto p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">RBAC — Role Manager</h1>
          <p className="text-sm text-muted-foreground">Create and manage roles</p>
        </div>
        <Button onClick={openNew} data-testid="button-new-role"><Plus className="h-4 w-4 mr-2" />New Role</Button>
      </div>

      <Card>
        <CardHeader><CardTitle>Roles ({roles.length})</CardTitle></CardHeader>
        <CardContent>
          {loading ? <div>Loading...</div> : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Color</TableHead>
                  <TableHead>Key</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Parent</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {roles.map(r => (
                  <TableRow key={r.id} data-testid={`row-role-${r.roleKey}`}>
                    <TableCell><div className="w-6 h-6 rounded" style={{ background: r.color }} /></TableCell>
                    <TableCell className="font-mono text-xs">{r.roleKey}</TableCell>
                    <TableCell className="font-medium">{r.roleName}</TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-xs truncate">{r.description}</TableCell>
                    <TableCell>{r.parentRoleId ? roles.find(x => x.id === r.parentRoleId)?.roleName || "—" : "—"}</TableCell>
                    <TableCell>{r.isSystemRole ? <Badge variant="secondary">System</Badge> : <Badge>Custom</Badge>}</TableCell>
                    <TableCell>{r.isActive ? <Badge className="bg-green-600">Active</Badge> : <Badge variant="destructive">Inactive</Badge>}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" onClick={() => openEdit(r)} disabled={r.isSystemRole} data-testid={`button-edit-${r.roleKey}`}><Pencil className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="sm" onClick={() => del(r)} disabled={r.isSystemRole} data-testid={`button-delete-${r.roleKey}`}><Trash2 className="h-4 w-4" /></Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? "Edit Role" : "New Role"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Role Key</Label>
              <Input value={form.roleKey} onChange={e => setForm({ ...form, roleKey: e.target.value })} disabled={!!editing} placeholder="e.g. clinic_supervisor" data-testid="input-role-key" />
            </div>
            <div>
              <Label>Role Name</Label>
              <Input value={form.roleName} onChange={e => setForm({ ...form, roleName: e.target.value })} placeholder="e.g. Clinic Supervisor" data-testid="input-role-name" />
            </div>
            <div>
              <Label>Description</Label>
              <Textarea value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} rows={2} />
            </div>
            <div className="flex items-center gap-3">
              <div>
                <Label>Color</Label>
                <Input type="color" value={form.color} onChange={e => setForm({ ...form, color: e.target.value })} className="w-16 h-10 p-1" />
              </div>
              <div className="flex-1">
                <Label>Parent Role (inherit permissions)</Label>
                <Select value={form.parentRoleId || "__none__"} onValueChange={v => setForm({ ...form, parentRoleId: v === "__none__" ? "" : v })}>
                  <SelectTrigger><SelectValue placeholder="None" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">None</SelectItem>
                    {roles.filter(r => !editing || r.id !== editing.id).map(r => (
                      <SelectItem key={r.id} value={String(r.id)}>{r.roleName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={save} data-testid="button-save-role">Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
