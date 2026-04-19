import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { rbacFetch } from "./rbac-api";
import { Plus, X } from "lucide-react";

interface User { id: number; username: string; fullName: string; email: string | null; role: string; isActive: boolean; }
interface Role { id: number; roleKey: string; roleName: string; color: string; }
interface Branch { id: number; name: string; }
interface Assignment { id: number; roleId: number; roleKey: string; roleName: string; color: string; isPrimary: boolean; branchId: number | null; branchIds: number[] | null; validUntil: string | null; isActive: boolean; }

export default function RbacUsers() {
  const { toast } = useToast();
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [filter, setFilter] = useState("");
  const [selUser, setSelUser] = useState<User | null>(null);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<{ roleId: string; validUntil: string; isPrimary: boolean; branchIds: number[]; allBranches: boolean }>({
    roleId: "", validUntil: "", isPrimary: false, branchIds: [], allBranches: true,
  });

  useEffect(() => { (async () => {
    try {
      const [u, r, b] = await Promise.all([
        rbacFetch<{ users: User[] }>("/admin/rbac/users"),
        rbacFetch<{ roles: Role[] }>("/admin/rbac/roles"),
        rbacFetch<{ branches: Branch[] }>("/admin/rbac/branches").catch(() => ({ branches: [] as Branch[] })),
      ]);
      setUsers(u.users); setRoles(r.roles); setBranches(b.branches);
    } catch (e: any) { toast({ title: "Load failed", description: e.message, variant: "destructive" }); }
  })(); }, []);

  const loadAssignments = async (u: User) => {
    setSelUser(u);
    try {
      const r = await rbacFetch<{ assignments: Assignment[] }>(`/admin/rbac/users/${u.id}/roles`);
      setAssignments(r.assignments);
    } catch (e: any) { toast({ title: "Load failed", description: e.message, variant: "destructive" }); }
  };

  const assign = async () => {
    if (!selUser || !form.roleId) return;
    try {
      await rbacFetch(`/admin/rbac/users/${selUser.id}/roles`, {
        method: "POST", body: JSON.stringify({
          roleId: Number(form.roleId),
          validUntil: form.validUntil || null,
          isPrimary: form.isPrimary,
          branchIds: form.allBranches ? null : form.branchIds,
        }),
      });
      toast({ title: "Role assigned" }); setOpen(false);
      setForm({ roleId: "", validUntil: "", isPrimary: false, branchIds: [], allBranches: true });
      loadAssignments(selUser);
    } catch (e: any) { toast({ title: "Assign failed", description: e.message, variant: "destructive" }); }
  };

  const revoke = async (a: Assignment) => {
    if (!selUser) return;
    if (!confirm(`Revoke role "${a.roleName}" from ${selUser.username}?`)) return;
    try {
      await rbacFetch(`/admin/rbac/users/${selUser.id}/roles/${a.roleId}`, { method: "DELETE" });
      toast({ title: "Role revoked" }); loadAssignments(selUser);
    } catch (e: any) { toast({ title: "Revoke failed", description: e.message, variant: "destructive" }); }
  };

  const filtered = users.filter(u =>
    !filter || u.username.toLowerCase().includes(filter.toLowerCase()) ||
    u.fullName?.toLowerCase().includes(filter.toLowerCase()) ||
    u.email?.toLowerCase().includes(filter.toLowerCase())
  );

  return (
    <div className="container mx-auto p-6 space-y-4">
      <div>
        <h1 className="text-2xl font-bold">RBAC — User Role Assignment</h1>
        <p className="text-sm text-muted-foreground">Assign and revoke roles per user</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Users</CardTitle>
            <Input placeholder="Search users..." value={filter} onChange={e => setFilter(e.target.value)} data-testid="input-user-filter" />
          </CardHeader>
          <CardContent className="max-h-[600px] overflow-y-auto">
            <Table>
              <TableHeader><TableRow><TableHead>Username</TableHead><TableHead>Name</TableHead><TableHead>Base Role</TableHead></TableRow></TableHeader>
              <TableBody>
                {filtered.map(u => (
                  <TableRow key={u.id} className={`cursor-pointer ${selUser?.id === u.id ? "bg-muted" : ""}`} onClick={() => loadAssignments(u)} data-testid={`row-user-${u.username}`}>
                    <TableCell className="font-mono text-xs">{u.username}</TableCell>
                    <TableCell>{u.fullName}</TableCell>
                    <TableCell><Badge variant="secondary">{u.role}</Badge></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>{selUser ? `Roles — ${selUser.username}` : "Select a user"}</CardTitle>
            {selUser && <Button size="sm" onClick={() => setOpen(true)} data-testid="button-assign-role"><Plus className="h-4 w-4 mr-1" />Assign Role</Button>}
          </CardHeader>
          <CardContent>
            {!selUser ? (
              <div className="text-center text-muted-foreground py-8">Select a user from the left</div>
            ) : assignments.length === 0 ? (
              <div className="text-center text-muted-foreground py-8">No additional RBAC roles assigned</div>
            ) : (
              <Table>
                <TableHeader><TableRow><TableHead>Role</TableHead><TableHead>Branches</TableHead><TableHead>Primary</TableHead><TableHead>Valid Until</TableHead><TableHead></TableHead></TableRow></TableHeader>
                <TableBody>
                  {assignments.map(a => {
                    const scope = a.branchIds && a.branchIds.length > 0 ? a.branchIds : (a.branchId ? [a.branchId] : null);
                    const branchLabel = scope === null
                      ? "All branches"
                      : scope.map(id => branches.find(b => b.id === id)?.name || `#${id}`).join(", ");
                    return (
                      <TableRow key={a.id}>
                        <TableCell><span className="inline-block w-3 h-3 rounded mr-2" style={{ background: a.color }} />{a.roleName}</TableCell>
                        <TableCell className="text-xs">{branchLabel}</TableCell>
                        <TableCell>{a.isPrimary ? <Badge>Primary</Badge> : "—"}</TableCell>
                        <TableCell className="text-xs">{a.validUntil ? new Date(a.validUntil).toLocaleDateString() : "Never"}</TableCell>
                        <TableCell><Button variant="ghost" size="sm" onClick={() => revoke(a)} data-testid={`button-revoke-${a.roleKey}`}><X className="h-4 w-4" /></Button></TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Assign Role to {selUser?.username}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Role</Label>
              <Select value={form.roleId} onValueChange={v => setForm({ ...form, roleId: v })}>
                <SelectTrigger data-testid="select-assign-role"><SelectValue placeholder="Choose role" /></SelectTrigger>
                <SelectContent>
                  {roles.map(r => (
                    <SelectItem key={r.id} value={String(r.id)}>
                      <span className="inline-block w-3 h-3 rounded mr-2 align-middle" style={{ background: r.color }} />{r.roleName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Branch Scope</Label>
              <div className="flex items-center gap-2 mb-2">
                <input id="all-branches" type="checkbox" checked={form.allBranches}
                  onChange={e => setForm({ ...form, allBranches: e.target.checked, branchIds: e.target.checked ? [] : form.branchIds })} />
                <Label htmlFor="all-branches" className="text-sm">All branches (organization-wide)</Label>
              </div>
              {!form.allBranches && (
                <div className="border rounded p-2 max-h-40 overflow-y-auto space-y-1">
                  {branches.length === 0 && <div className="text-xs text-muted-foreground">No branches available</div>}
                  {branches.map(b => (
                    <label key={b.id} className="flex items-center gap-2 text-sm cursor-pointer">
                      <input type="checkbox" checked={form.branchIds.includes(b.id)}
                        onChange={e => {
                          const next = e.target.checked
                            ? [...form.branchIds, b.id]
                            : form.branchIds.filter(id => id !== b.id);
                          setForm({ ...form, branchIds: next });
                        }}
                        data-testid={`checkbox-branch-${b.id}`} />
                      {b.name}
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div>
              <Label>Valid Until (optional)</Label>
              <Input type="date" value={form.validUntil} onChange={e => setForm({ ...form, validUntil: e.target.value })} />
            </div>
            <div className="flex items-center gap-2">
              <input id="primary" type="checkbox" checked={form.isPrimary} onChange={e => setForm({ ...form, isPrimary: e.target.checked })} />
              <Label htmlFor="primary">Primary role</Label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={assign} data-testid="button-confirm-assign">Assign</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
