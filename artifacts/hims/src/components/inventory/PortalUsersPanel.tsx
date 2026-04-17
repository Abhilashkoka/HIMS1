import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  Plus, UserPlus, Mail, Shield, Eye, UserX, Check, Clock, XCircle,
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

function authHeaders(json = false): Record<string, string> {
  const token = localStorage.getItem("hims_access_token") || "";
  const h: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (json) h["Content-Type"] = "application/json";
  return h;
}

interface PortalUser {
  id: number;
  vendorId: number;
  name: string;
  email: string;
  phone?: string;
  role: "admin" | "dispatcher" | "viewer";
  isActive: boolean;
  lastLoginAt?: string;
  createdAt: string;
  inviteToken?: string;
  inviteExpiresAt?: string;
}

const ROLES = [
  { value: "admin", label: "Admin", desc: "Full access to vendor portal" },
  { value: "dispatcher", label: "Dispatcher", desc: "Can create QR codes & dispatch" },
  { value: "viewer", label: "Viewer", desc: "Read-only access" },
];

const roleColors: Record<string, string> = {
  admin: "bg-purple-100 text-purple-700",
  dispatcher: "bg-blue-100 text-blue-700",
  viewer: "bg-gray-100 text-gray-700",
};

export default function PortalUsersPanel({ vendorId }: { vendorId: number }) {
  const [showInvite, setShowInvite] = useState(false);
  const [inviteForm, setInviteForm] = useState({ name: "", email: "", phone: "", role: "dispatcher" });
  const qc = useQueryClient();

  const { data: users = [], isLoading } = useQuery<PortalUser[]>({
    queryKey: ["vendor-portal-users", vendorId],
    queryFn: () => authFetch(`${API}/inventory/vendors/${vendorId}/portal-users`, { headers: authHeaders() }).then((r) => {
      if (!r.ok) return [];
      return r.json();
    }).then((d) => Array.isArray(d) ? d : []),
  });

  const inviteMutation = useMutation({
    mutationFn: (data: typeof inviteForm) =>
      authFetch(`${API}/inventory/vendors/${vendorId}/portal-users`, {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify(data),
      }).then((r) => {
        if (!r.ok) throw new Error("Failed to send invite");
        return r.json();
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["vendor-portal-users", vendorId] });
      setShowInvite(false);
      setInviteForm({ name: "", email: "", phone: "", role: "dispatcher" });
    },
  });

  const deactivateMutation = useMutation({
    mutationFn: (userId: number) =>
      authFetch(`${API}/inventory/vendors/${vendorId}/portal-users/${userId}/deactivate`, {
        method: "PATCH", headers: authHeaders(),
      }).then((r) => {
        if (!r.ok) throw new Error("Failed");
        return r.json();
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["vendor-portal-users", vendorId] });
    },
  });

  const reactivateMutation = useMutation({
    mutationFn: (userId: number) =>
      authFetch(`${API}/inventory/vendors/${vendorId}/portal-users/${userId}/reactivate`, {
        method: "PATCH", headers: authHeaders(),
      }).then((r) => {
        if (!r.ok) throw new Error("Failed");
        return r.json();
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["vendor-portal-users", vendorId] });
    },
  });

  const activeUsers = users.filter((u) => u.isActive);
  const inactiveUsers = users.filter((u) => !u.isActive);

  const getStatusBadge = (user: PortalUser) => {
    if (!user.isActive) {
      return <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-red-100 text-red-700"><XCircle size={10} />Deactivated</span>;
    }
    if (user.lastLoginAt) {
      return <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-green-100 text-green-700"><Check size={10} />Active</span>;
    }
    return <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-700"><Clock size={10} />Invited</span>;
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-sm font-semibold">Portal Users</h4>
          <p className="text-xs text-muted-foreground">{activeUsers.length} active, {inactiveUsers.length} deactivated</p>
        </div>
        <Dialog open={showInvite} onOpenChange={setShowInvite}>
          <DialogTrigger asChild>
            <Button size="sm"><UserPlus className="h-3.5 w-3.5 mr-1" />Invite User</Button>
          </DialogTrigger>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>Invite Portal User</DialogTitle></DialogHeader>
            <div className="space-y-4 mt-2">
              <div>
                <Label className="text-xs">Full Name *</Label>
                <Input value={inviteForm.name} onChange={(e) => setInviteForm({ ...inviteForm, name: e.target.value })} placeholder="Contact person name" className="mt-1" />
              </div>
              <div>
                <Label className="text-xs">Email Address *</Label>
                <Input type="email" value={inviteForm.email} onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })} placeholder="vendor@company.com" className="mt-1" />
              </div>
              <div>
                <Label className="text-xs">Phone</Label>
                <Input value={inviteForm.phone} onChange={(e) => setInviteForm({ ...inviteForm, phone: e.target.value })} placeholder="+91 9876543210" className="mt-1" />
              </div>
              <div>
                <Label className="text-xs">Portal Role *</Label>
                <Select value={inviteForm.role} onValueChange={(v) => setInviteForm({ ...inviteForm, role: v })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ROLES.map((r) => (
                      <SelectItem key={r.value} value={r.value}>
                        <div><span className="font-medium">{r.label}</span><span className="text-muted-foreground ml-1">— {r.desc}</span></div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="bg-blue-50 rounded-lg p-3 text-xs text-blue-800">
                <Mail className="h-3.5 w-3.5 inline mr-1" />
                An invite email will be sent with a link to set up their portal account. The invite expires in 7 days.
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setShowInvite(false)}>Cancel</Button>
                <Button onClick={() => inviteMutation.mutate(inviteForm)} disabled={!inviteForm.name || !inviteForm.email || inviteMutation.isPending}>
                  {inviteMutation.isPending ? "Sending..." : "Send Invite"}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? (
        <div className="text-center py-8 text-muted-foreground text-sm">Loading portal users...</div>
      ) : users.length === 0 ? (
        <div className="text-center py-8 border rounded-lg bg-muted/10">
          <Shield className="h-10 w-10 mx-auto text-muted-foreground/30 mb-2" />
          <p className="text-sm text-muted-foreground">No portal users yet</p>
          <p className="text-xs text-muted-foreground mt-1">Invite vendor contacts to access the Vendor Portal</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-3">User</th>
                <th className="p-3">Role</th>
                <th className="p-3">Status</th>
                <th className="p-3">Last Login</th>
                <th className="p-3">Invited</th>
                <th className="p-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className={`border-b last:border-0 hover:bg-muted/20 ${!u.isActive ? "opacity-60" : ""}`}>
                  <td className="p-3">
                    <div className="font-medium text-sm">{u.name}</div>
                    <div className="text-xs text-muted-foreground">{u.email}</div>
                    {u.phone && <div className="text-xs text-muted-foreground">{u.phone}</div>}
                  </td>
                  <td className="p-3">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium capitalize ${roleColors[u.role] || "bg-gray-100 text-gray-700"}`}>{u.role}</span>
                  </td>
                  <td className="p-3">{getStatusBadge(u)}</td>
                  <td className="p-3 text-xs text-muted-foreground">
                    {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit" }) : "Never"}
                  </td>
                  <td className="p-3 text-xs text-muted-foreground">
                    {new Date(u.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit" })}
                  </td>
                  <td className="p-3">
                    {u.isActive ? (
                      <Button variant="ghost" size="sm" className="h-7 text-xs text-red-600 hover:text-red-700 hover:bg-red-50" onClick={() => { if (confirm(`Deactivate ${u.name}'s portal access?`)) deactivateMutation.mutate(u.id); }}>
                        <UserX className="h-3 w-3 mr-1" />Deactivate
                      </Button>
                    ) : (
                      <Button variant="ghost" size="sm" className="h-7 text-xs text-green-600 hover:text-green-700 hover:bg-green-50" onClick={() => reactivateMutation.mutate(u.id)}>
                        <Check className="h-3 w-3 mr-1" />Reactivate
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
