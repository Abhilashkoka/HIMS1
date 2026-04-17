import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  Package, ChevronLeft, CheckCircle, Printer, ShieldCheck, Truck, Search, Plus, XCircle, Tag
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); };

const STATUS_COLORS: Record<string, string> = {
  pending: "bg-blue-100 text-blue-700",
  first_verified: "bg-amber-100 text-amber-700",
  verified: "bg-green-100 text-green-700",
  dispatched: "bg-emerald-100 text-emerald-800",
  packed: "bg-green-100 text-green-700",
};

export default function UddCartFill() {
  const [selectedCart, setSelectedCart] = useState<number | null>(null);
  const [selectedWard, setSelectedWard] = useState("");
  const [fillDate, setFillDate] = useState(new Date().toISOString().split("T")[0]);
  const [showGenerate, setShowGenerate] = useState(false);
  const [showLabel, setShowLabel] = useState<any>(null);
  const [verifyName, setVerifyName] = useState("");
  const [showVerify, setShowVerify] = useState<{ cartId: number; isSecond: boolean } | null>(null);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: wards } = useQuery({ queryKey: ["udd-wards"], queryFn: () => apiFetch("/pharmacy/udd/wards") });
  const { data: cartFills } = useQuery({
    queryKey: ["udd-cart-fills", selectedWard, fillDate],
    queryFn: () => apiFetch(`/pharmacy/udd/cart-fills?${selectedWard && selectedWard !== 'all' ? `wardId=${selectedWard}&` : ''}fillDate=${fillDate}`),
  });
  const { data: cartDetail } = useQuery({
    queryKey: ["udd-cart-detail", selectedCart],
    queryFn: () => apiFetch(`/pharmacy/udd/cart-fills/${selectedCart}`),
    enabled: !!selectedCart,
  });

  const generateMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/udd/cart-fills/generate", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["udd-cart-fills"] }); toast({ title: "Cart fill generated" }); setShowGenerate(false); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const updateItemMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/udd/cart-fill-items/${id}`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["udd-cart-detail"] }); },
  });

  const verifyMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/udd/cart-fills/${id}/verify`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["udd-cart-fills"] }); qc.invalidateQueries({ queryKey: ["udd-cart-detail"] }); toast({ title: "Verification recorded" }); setShowVerify(null); setVerifyName(""); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const dispatchMut = useMutation({
    mutationFn: (id: number) => apiPatch(`/pharmacy/udd/cart-fills/${id}/dispatch`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["udd-cart-fills"] }); qc.invalidateQueries({ queryKey: ["udd-cart-detail"] }); toast({ title: "Cart dispatched" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  if (selectedCart && cartDetail) {
    return <CartFillWorkstation cart={cartDetail} onBack={() => setSelectedCart(null)} updateItemMut={updateItemMut}
      onVerify={(isSecond: boolean) => setShowVerify({ cartId: selectedCart, isSecond })}
      onDispatch={() => dispatchMut.mutate(selectedCart)}
      showLabel={showLabel} setShowLabel={setShowLabel} toast={toast}
      showVerify={showVerify} setShowVerify={setShowVerify}
      verifyName={verifyName} setVerifyName={setVerifyName} verifyMut={verifyMut}
    />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold flex items-center gap-2"><Package className="h-5 w-5" /> Cart Fill Workstation</h3>
        <div className="flex gap-2">
          <Select value={selectedWard} onValueChange={setSelectedWard}>
            <SelectTrigger className="w-[180px] h-8 text-sm"><SelectValue placeholder="All wards" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Wards</SelectItem>
              {(wards || []).map((w: any) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input type="date" className="w-[160px] h-8 text-sm" value={fillDate} onChange={e => setFillDate(e.target.value)} />
          <Button size="sm" onClick={() => setShowGenerate(true)}><Plus className="h-4 w-4 mr-1" />Generate Cart Fill</Button>
        </div>
      </div>

      <div className="grid gap-3">
        {(!cartFills || cartFills.length === 0) ? (
          <div className="text-center py-16 text-muted-foreground border rounded-lg bg-muted/20">
            <Package className="h-10 w-10 mx-auto mb-3 opacity-40" />
            <p className="font-medium">No cart fills found</p>
            <p className="text-sm">Generate a cart fill for a ward and date to get started.</p>
          </div>
        ) : (
          cartFills.map((cf: any) => (
            <div key={cf.id} className="border rounded-lg p-4 hover:shadow-md transition-shadow cursor-pointer bg-background"
              onClick={() => setSelectedCart(cf.id)}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Package className="h-5 w-5 text-primary" />
                  <div>
                    <p className="font-semibold text-sm">{cf.ward_name}</p>
                    <p className="text-xs text-muted-foreground">Fill Date: {cf.fill_date} | {cf.shift_period}</p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right text-xs">
                    <div className="font-medium">{cf.packed_items}/{cf.total_items} packed</div>
                    {cf.verified_by_name && <div className="text-green-600">1st: {cf.verified_by_name}</div>}
                    {cf.second_verified_by_name && <div className="text-green-600">2nd: {cf.second_verified_by_name}</div>}
                  </div>
                  <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${STATUS_COLORS[cf.status] || 'bg-muted'}`}>
                    {cf.status.replace(/_/g, " ")}
                  </span>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {showGenerate && (
        <GenerateDialog wards={wards || []} fillDate={fillDate} generateMut={generateMut} onClose={() => setShowGenerate(false)} />
      )}
    </div>
  );
}

function GenerateDialog({ wards, fillDate, generateMut, onClose }: any) {
  const [wardId, setWardId] = useState("");
  const [date, setDate] = useState(fillDate);
  const [shift, setShift] = useState("24h");

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Generate Cart Fill</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label className="text-sm">Ward *</Label>
            <Select value={wardId} onValueChange={setWardId}>
              <SelectTrigger><SelectValue placeholder="Select ward" /></SelectTrigger>
              <SelectContent>{wards.map((w: any) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-sm">Fill Date *</Label>
            <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label className="text-sm">Shift Period</Label>
            <Select value={shift} onValueChange={setShift}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="24h">24 Hours</SelectItem>
                <SelectItem value="day">Day Shift (6 AM - 6 PM)</SelectItem>
                <SelectItem value="night">Night Shift (6 PM - 6 AM)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!wardId || generateMut.isPending} onClick={() => generateMut.mutate({ wardId: parseInt(wardId), fillDate: date, shiftPeriod: shift })}>
            Generate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CartFillWorkstation({ cart, onBack, updateItemMut, onVerify, onDispatch, showLabel, setShowLabel, toast,
  showVerify, setShowVerify, verifyName, setVerifyName, verifyMut }: any) {
  const items = cart.items || [];

  const patientGroups: Record<string, any[]> = {};
  for (const item of items) {
    const key = `${item.patient_id}`;
    if (!patientGroups[key]) patientGroups[key] = [];
    patientGroups[key].push(item);
  }

  const allPacked = items.length > 0 && items.every((i: any) => i.status === "packed");

  const handlePackItem = (item: any) => {
    updateItemMut.mutate({ id: item.id, data: { status: "packed", packedByName: "Pharmacist" } }, {
      onSuccess: () => toast({ title: `Packed: ${item.drug_name} for ${item.patient_name}` }),
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}><ChevronLeft className="h-4 w-4 mr-1" />Back</Button>
          <h3 className="text-lg font-semibold">{cart.ward_name} - {cart.fill_date}</h3>
          <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${STATUS_COLORS[cart.status] || 'bg-muted'}`}>
            {cart.status.replace(/_/g, " ")}
          </span>
        </div>
        <div className="flex gap-2">
          {cart.status === "pending" && allPacked && (
            <Button size="sm" variant="outline" onClick={() => onVerify(false)}>
              <ShieldCheck className="h-4 w-4 mr-1" /> First Verification
            </Button>
          )}
          {cart.status === "first_verified" && (
            <Button size="sm" variant="outline" onClick={() => onVerify(true)}>
              <ShieldCheck className="h-4 w-4 mr-1" /> Second Verification
            </Button>
          )}
          {cart.status === "verified" && (
            <Button size="sm" onClick={onDispatch}>
              <Truck className="h-4 w-4 mr-1" /> Dispatch Cart
            </Button>
          )}
        </div>
      </div>

      {cart.verified_by_name && (
        <div className="flex gap-3 text-xs">
          <span className="bg-green-50 border border-green-200 rounded px-2 py-1">1st Verified: {cart.verified_by_name}</span>
          {cart.second_verified_by_name && <span className="bg-green-50 border border-green-200 rounded px-2 py-1">2nd Verified: {cart.second_verified_by_name}</span>}
        </div>
      )}

      {Object.entries(patientGroups).map(([patientId, patientItems]) => {
        const first = patientItems[0];
        return (
          <div key={patientId} className="border rounded-lg overflow-hidden">
            <div className="bg-muted/50 px-4 py-2 flex items-center justify-between">
              <div>
                <span className="font-medium text-sm">{first.patient_name}</span>
                <span className="text-xs text-muted-foreground ml-2">MRN: {first.mrn} | Bed: {first.bed_number}</span>
              </div>
              <span className="text-xs text-muted-foreground">{patientItems.length} dose(s)</span>
            </div>
            <table className="w-full text-sm">
              <thead className="bg-muted/30">
                <tr>
                  <th className="text-left px-3 py-1.5 font-medium text-xs">Drug</th>
                  <th className="text-left px-3 py-1.5 font-medium text-xs">Dose</th>
                  <th className="text-left px-3 py-1.5 font-medium text-xs">Time</th>
                  <th className="text-left px-3 py-1.5 font-medium text-xs">Route</th>
                  <th className="text-center px-3 py-1.5 font-medium text-xs">Batch</th>
                  <th className="text-center px-3 py-1.5 font-medium text-xs">Label</th>
                  <th className="text-center px-3 py-1.5 font-medium text-xs">Status</th>
                </tr>
              </thead>
              <tbody>
                {patientItems.map((item: any) => (
                  <tr key={item.id} className="border-t hover:bg-muted/10">
                    <td className="px-3 py-2 font-medium text-xs">{item.drug_name}</td>
                    <td className="px-3 py-2 text-xs">{item.dose}</td>
                    <td className="px-3 py-2 text-xs font-mono">{item.scheduled_time?.slice(0, 5)}</td>
                    <td className="px-3 py-2 text-xs">{item.route || '-'}</td>
                    <td className="px-3 py-2 text-center">
                      <Input className="w-20 h-6 text-[11px] text-center mx-auto" placeholder="Batch"
                        value={item.batch_number || ''}
                        onChange={e => updateItemMut.mutate({ id: item.id, data: { batchNumber: e.target.value } })} />
                    </td>
                    <td className="px-3 py-2 text-center">
                      {item.label_printed ? (
                        <span className="text-[10px] text-green-600 flex items-center justify-center gap-0.5"><Printer className="h-3 w-3" />Done</span>
                      ) : (
                        <Button variant="ghost" size="sm" className="h-5 px-1.5 text-[10px]"
                          onClick={() => {
                            updateItemMut.mutate({ id: item.id, data: { labelPrinted: true } });
                            setShowLabel(item);
                          }}>
                          <Tag className="h-3 w-3 mr-0.5" />Label
                        </Button>
                      )}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {item.status === "packed" ? (
                        <CheckCircle className="h-4 w-4 text-green-600 mx-auto" />
                      ) : (
                        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => handlePackItem(item)}>
                          Pack
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}

      {items.length === 0 && (
        <div className="text-center py-12 text-muted-foreground border rounded-lg">
          <Package className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No items in this cart fill</p>
        </div>
      )}

      {showLabel && (
        <Dialog open onOpenChange={() => setShowLabel(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Dose Label Preview</DialogTitle></DialogHeader>
            <div className="border-2 border-dashed rounded-lg p-4 space-y-2 font-mono text-sm">
              <div className="text-center font-bold text-base border-b pb-2">UNIT DOSE LABEL</div>
              <div><strong>Patient:</strong> {showLabel.patient_name} ({showLabel.mrn})</div>
              <div><strong>Bed:</strong> {showLabel.bed_number}</div>
              <div><strong>Drug:</strong> {showLabel.drug_name}</div>
              <div><strong>Dose:</strong> {showLabel.dose}</div>
              <div><strong>Time:</strong> {showLabel.scheduled_time?.slice(0, 5)}</div>
              <div><strong>Date:</strong> {cart.fill_date}</div>
              {showLabel.batch_number && <div><strong>Batch:</strong> {showLabel.batch_number}</div>}
              <div className="border-t pt-2 text-center text-xs text-muted-foreground">
                Packed by: {showLabel.packed_by_name || 'Pharmacist'} | {new Date().toLocaleString()}
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowLabel(null)}>Close</Button>
              <Button onClick={() => { window.print(); }}>
                <Printer className="h-4 w-4 mr-1" />Print
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {showVerify && (
        <Dialog open onOpenChange={() => { setShowVerify(null); setVerifyName(""); }}>
          <DialogContent>
            <DialogHeader><DialogTitle>{showVerify.isSecond ? "Second" : "First"} Pharmacist Verification</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                {showVerify.isSecond
                  ? "A second pharmacist must verify all items in the cart before dispatch."
                  : "Verify that all items are correctly packed and labeled."}
              </p>
              <div className="space-y-1">
                <Label className="text-sm">Pharmacist Name *</Label>
                <Input placeholder="Enter pharmacist name" value={verifyName} onChange={e => setVerifyName(e.target.value)} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setShowVerify(null); setVerifyName(""); }}>Cancel</Button>
              <Button disabled={!verifyName.trim() || verifyMut.isPending}
                onClick={() => verifyMut.mutate({
                  id: showVerify.cartId,
                  data: { verifiedByName: verifyName, isSecondVerification: showVerify.isSecond }
                })}>
                <ShieldCheck className="h-4 w-4 mr-1" /> Confirm Verification
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
