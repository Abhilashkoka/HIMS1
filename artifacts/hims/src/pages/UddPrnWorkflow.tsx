import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import {
  Syringe, CheckCircle, XCircle, Clock, Package, AlertTriangle
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };

const STATUS_COLORS: Record<string, string> = {
  requested: "bg-yellow-100 text-yellow-700",
  approved: "bg-green-100 text-green-700",
  rejected: "bg-red-100 text-red-700",
  dispensed: "bg-blue-100 text-blue-700",
};

export default function UddPrnWorkflow() {
  const [selectedWard, setSelectedWard] = useState("");
  const [statusFilter, setStatusFilter] = useState("requested");
  const [reviewDialog, setReviewDialog] = useState<any>(null);
  const [reviewForm, setReviewForm] = useState({ status: "approved", notes: "", verifiedByName: "" });
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: wards } = useQuery({ queryKey: ["udd-wards"], queryFn: () => apiFetch("/pharmacy/udd/wards") });
  const { data: requests } = useQuery({
    queryKey: ["udd-prn-requests", selectedWard, statusFilter],
    queryFn: () => apiFetch(`/pharmacy/udd/prn-requests?${selectedWard && selectedWard !== 'all' ? `wardId=${selectedWard}&` : ''}status=${statusFilter}`),
  });

  const reviewMut = useMutation({
    mutationFn: (data: { id: number; status: string; reviewedByName?: string; reviewNotes?: string }) =>
      apiPatch(`/pharmacy/udd/prn-requests/${data.id}/review`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["udd-prn-requests"] }); toast({ title: "PRN request reviewed" }); setReviewDialog(null); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const dispenseMut = useMutation({
    mutationFn: (data: { id: number; dispensedByName?: string }) =>
      apiPatch(`/pharmacy/udd/prn-requests/${data.id}/dispense`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["udd-prn-requests"] }); toast({ title: "PRN medication dispensed" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const statuses = ["requested", "approved", "rejected", "dispensed"];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold flex items-center gap-2">
          <Syringe className="h-5 w-5" /> PRN Workflow
        </h3>
        <div className="flex items-center gap-2">
          <Select value={selectedWard} onValueChange={setSelectedWard}>
            <SelectTrigger className="w-[180px] h-8 text-sm"><SelectValue placeholder="Select ward" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Wards</SelectItem>
              {(wards || []).map((w: any) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex gap-1">
        {statuses.map(s => (
          <button key={s} onClick={() => setStatusFilter(s)}
            className={`px-3 py-1.5 text-xs rounded-md font-medium transition-colors ${statusFilter === s ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'}`}>
            {s.charAt(0).toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left px-3 py-2 font-medium">Patient / Bed</th>
              <th className="text-left px-3 py-2 font-medium">Drug</th>
              <th className="text-left px-3 py-2 font-medium">Dose</th>
              <th className="text-left px-3 py-2 font-medium">Reason</th>
              <th className="text-left px-3 py-2 font-medium">Requested</th>
              <th className="text-center px-3 py-2 font-medium">Status</th>
              <th className="text-left px-3 py-2 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {(requests || []).map((r: any) => (
              <tr key={r.id} className="border-t hover:bg-muted/20">
                <td className="px-3 py-2">
                  <div className="font-medium text-xs">{r.patient_name}</div>
                  <div className="text-[10px] text-muted-foreground">Bed {r.bed_number} | {r.ward_name}</div>
                </td>
                <td className="px-3 py-2">
                  <div className="text-xs font-medium">{r.drug_name}</div>
                  {r.generic_name && <div className="text-[10px] text-muted-foreground">{r.generic_name} {r.strength || ''}</div>}
                </td>
                <td className="px-3 py-2 text-xs">{r.dose}</td>
                <td className="px-3 py-2 text-xs max-w-[200px] truncate" title={r.reason}>{r.reason}</td>
                <td className="px-3 py-2 text-[10px] text-muted-foreground">
                  {r.created_at && new Date(r.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  {r.requested_by_name && <div>by {r.requested_by_name}</div>}
                </td>
                <td className="px-3 py-2 text-center">
                  <span className={`text-[10px] px-2 py-0.5 rounded ${STATUS_COLORS[r.status] || 'bg-muted'}`}>
                    {r.status}
                  </span>
                </td>
                <td className="px-3 py-2">
                  <div className="flex gap-1">
                    {r.status === "requested" && (
                      <>
                        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-green-700"
                          onClick={() => { setReviewDialog(r); setReviewForm({ status: "approved", notes: "", verifiedByName: "" }); }}>
                          <CheckCircle className="h-3.5 w-3.5 mr-1" /> Approve
                        </Button>
                        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-red-700"
                          onClick={() => { setReviewDialog(r); setReviewForm({ status: "rejected", notes: "", verifiedByName: "" }); }}>
                          <XCircle className="h-3.5 w-3.5 mr-1" /> Reject
                        </Button>
                      </>
                    )}
                    {r.status === "approved" && (
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-blue-700"
                        onClick={() => dispenseMut.mutate({ id: r.id })}>
                        <Package className="h-3.5 w-3.5 mr-1" /> Dispense
                      </Button>
                    )}
                    {r.review_notes && (
                      <span className="text-[10px] text-muted-foreground ml-1" title={r.review_notes}>
                        <AlertTriangle className="h-3 w-3 inline" /> {r.review_notes}
                      </span>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {(requests || []).length === 0 && (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">
                No PRN requests found
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {reviewDialog && (
        <Dialog open onOpenChange={() => setReviewDialog(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{reviewForm.status === "approved" ? "Approve" : "Reject"} PRN Request</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div className="bg-muted/50 rounded p-3">
                <div className="font-medium">{reviewDialog.drug_name} {reviewDialog.dose}</div>
                <div className="text-sm text-muted-foreground">Patient: {reviewDialog.patient_name} | Bed {reviewDialog.bed_number}</div>
                <div className="text-sm text-muted-foreground mt-1">Reason: {reviewDialog.reason}</div>
                {reviewDialog.prn_min_interval_minutes && (
                  <div className="text-xs text-amber-600 mt-1 flex items-center gap-1">
                    <Clock className="h-3 w-3" /> Min interval: {reviewDialog.prn_min_interval_minutes} min
                  </div>
                )}
              </div>
              <div className="space-y-1">
                <Label className="text-sm">Review Notes</Label>
                <Textarea placeholder="Notes..." value={reviewForm.notes} onChange={e => setReviewForm(f => ({ ...f, notes: e.target.value }))} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setReviewDialog(null)}>Cancel</Button>
              <Button
                variant={reviewForm.status === "rejected" ? "destructive" : "default"}
                disabled={reviewMut.isPending}
                onClick={() => reviewMut.mutate({
                  id: reviewDialog.id,
                  status: reviewForm.status,
                  reviewedByName: reviewForm.verifiedByName || undefined,
                  reviewNotes: reviewForm.notes || undefined,
                })}>
                {reviewForm.status === "approved" ? "Approve" : "Reject"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
