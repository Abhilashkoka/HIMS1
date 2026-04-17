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
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { Clock, Play, Square, Eye, CheckCircle, AlertTriangle } from "lucide-react";

const API = "/api";
function getToken() { return localStorage.getItem("hims_access_token") || ""; }
function authHeaders() { return { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" }; }
async function apiFetch(path: string, opts?: RequestInit) {
  const res = await authFetch(`${API}${path}`, { ...opts, headers: { ...authHeaders(), ...opts?.headers } });
  if (!res.ok) { const err = await res.json().catch(() => ({ error: res.statusText })); throw new Error(err.error || res.statusText); }
  return res.json();
}

function formatCurrency(n: number | string) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(n || 0));
}

const DENOMINATIONS = [2000, 500, 200, 100, 50, 20, 10, 5, 2, 1];

function DenominationGrid({ denominations, onChange }: { denominations: Array<{ denomination: number; count: number; amount: number }>; onChange: (d: Array<{ denomination: number; count: number; amount: number }>) => void }) {
  const total = denominations.reduce((s, d) => s + d.amount, 0);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-4 gap-2 text-xs font-medium text-muted-foreground">
        <span>Denomination</span><span>Count</span><span>Amount</span><span></span>
      </div>
      {denominations.map((d, i) => (
        <div key={d.denomination} className="grid grid-cols-4 gap-2 items-center">
          <span className="text-sm font-medium">{formatCurrency(d.denomination)}</span>
          <Input
            type="number" min={0} value={d.count || ""}
            onChange={e => {
              const count = Math.max(0, parseInt(e.target.value) || 0);
              const updated = [...denominations];
              updated[i] = { ...d, count, amount: d.denomination * count };
              onChange(updated);
            }}
            className="h-8"
          />
          <span className="text-sm">{formatCurrency(d.amount)}</span>
          <span></span>
        </div>
      ))}
      <div className="flex justify-between pt-2 border-t font-semibold">
        <span>Total</span>
        <span>{formatCurrency(total)}</span>
      </div>
    </div>
  );
}

function initDenominations(): Array<{ denomination: number; count: number; amount: number }> {
  return DENOMINATIONS.map(d => ({ denomination: d, count: 0, amount: 0 }));
}

export function ShiftManagement() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showOpenDialog, setShowOpenDialog] = useState(false);
  const [showCloseDialog, setShowCloseDialog] = useState(false);
  const [showDetailDialog, setShowDetailDialog] = useState<any>(null);
  const [selectedCounterId, setSelectedCounterId] = useState("");
  const [openingDenominations, setOpeningDenominations] = useState(initDenominations());
  const [closingDenominations, setClosingDenominations] = useState(initDenominations());
  const [closingNotes, setClosingNotes] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const { data: counters = [] } = useQuery({
    queryKey: ["billing-counters"],
    queryFn: () => apiFetch("/billing/engine/counters"),
  });

  const { data: currentShift } = useQuery({
    queryKey: ["current-shift"],
    queryFn: () => apiFetch("/billing/engine/shifts/current"),
    refetchInterval: 15000,
  });

  const { data: shifts = [] } = useQuery({
    queryKey: ["billing-shifts", statusFilter],
    queryFn: () => apiFetch(`/billing/engine/shifts?status=${statusFilter}`),
  });

  const openShiftMutation = useMutation({
    mutationFn: (data: any) => apiFetch("/billing/engine/shifts/open", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["current-shift"] });
      qc.invalidateQueries({ queryKey: ["billing-shifts"] });
      qc.invalidateQueries({ queryKey: ["billing-counters"] });
      toast({ title: "Shift opened successfully" });
      setShowOpenDialog(false);
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const closeShiftMutation = useMutation({
    mutationFn: (data: any) => apiFetch(`/billing/engine/shifts/${currentShift?.id}/close`, { method: "POST", body: JSON.stringify(data) }),
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: ["current-shift"] });
      qc.invalidateQueries({ queryKey: ["billing-shifts"] });
      qc.invalidateQueries({ queryKey: ["billing-counters"] });
      if (data.requires_supervisor_approval) {
        toast({ title: "Shift pending supervisor approval", description: `Variance of ${formatCurrency(Math.abs(Number(data.variance)))} exceeds threshold.` });
      } else {
        toast({ title: "Shift closed successfully" });
      }
      setShowCloseDialog(false);
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const reconcileMutation = useMutation({
    mutationFn: ({ id, notes }: { id: number; notes: string }) =>
      apiFetch(`/billing/engine/shifts/${id}/reconcile`, { method: "POST", body: JSON.stringify({ supervisorNotes: notes }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["billing-shifts"] });
      toast({ title: "Shift reconciled" });
      setShowDetailDialog(null);
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const activeCounters = counters.filter((c: any) => c.is_active && Number(c.active_shifts) === 0);

  const statusBadge = (status: string) => {
    const map: Record<string, string> = {
      open: "bg-green-100 text-green-800",
      closed: "bg-blue-100 text-blue-800",
      pending_approval: "bg-yellow-100 text-yellow-800",
      reconciled: "bg-gray-100 text-gray-800",
    };
    return <Badge className={map[status] || ""}>{status.replace("_", " ")}</Badge>;
  };

  return (
    <div className="space-y-4">
      {currentShift && (
        <Card className="border-green-200 bg-green-50/50">
          <CardContent className="p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-3 w-3 rounded-full bg-green-500 animate-pulse" />
                <div>
                  <p className="font-medium">Active Shift at {currentShift.counter_name}</p>
                  <p className="text-sm text-muted-foreground">
                    Opened: {new Date(currentShift.opened_at).toLocaleTimeString("en-IN")}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-4 text-sm">
                <div><span className="text-muted-foreground">Cash:</span> <span className="font-semibold">{formatCurrency(currentShift.total_cash)}</span></div>
                <div><span className="text-muted-foreground">UPI:</span> <span className="font-semibold">{formatCurrency(currentShift.total_upi)}</span></div>
                <div><span className="text-muted-foreground">Card:</span> <span className="font-semibold">{formatCurrency(currentShift.total_card)}</span></div>
                <div className="font-bold">{formatCurrency(currentShift.total_collection)} Total</div>
                <div className="text-muted-foreground">{currentShift.receipt_count} receipts</div>
                <Button variant="destructive" size="sm" onClick={() => { setClosingDenominations(initDenominations()); setClosingNotes(""); setShowCloseDialog(true); }}>
                  <Square className="h-4 w-4 mr-1" /> Close Shift
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[180px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Shifts</SelectItem>
              <SelectItem value="open">Open</SelectItem>
              <SelectItem value="closed">Closed</SelectItem>
              <SelectItem value="pending_approval">Pending Approval</SelectItem>
              <SelectItem value="reconciled">Reconciled</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {!currentShift && (
          <Button onClick={() => { setSelectedCounterId(""); setOpeningDenominations(initDenominations()); setShowOpenDialog(true); }}>
            <Play className="h-4 w-4 mr-1" /> Open Shift
          </Button>
        )}
      </div>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Clock className="h-5 w-5" /> Shift History</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>ID</TableHead>
                <TableHead>Counter</TableHead>
                <TableHead>Cashier</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Cash</TableHead>
                <TableHead className="text-right">UPI</TableHead>
                <TableHead className="text-right">Card</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead className="text-right">Receipts</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shifts.map((s: any) => (
                <TableRow key={s.id}>
                  <TableCell className="font-mono text-xs">#{s.id}</TableCell>
                  <TableCell>{s.counter_name}</TableCell>
                  <TableCell>{s.cashier_name}</TableCell>
                  <TableCell>{s.shift_date}</TableCell>
                  <TableCell>{statusBadge(s.status)}</TableCell>
                  <TableCell className="text-right">{formatCurrency(s.total_cash)}</TableCell>
                  <TableCell className="text-right">{formatCurrency(s.total_upi)}</TableCell>
                  <TableCell className="text-right">{formatCurrency(s.total_card)}</TableCell>
                  <TableCell className="text-right font-semibold">{formatCurrency(s.total_collection)}</TableCell>
                  <TableCell className="text-right">{s.receipt_count}</TableCell>
                  <TableCell>
                    <Button variant="ghost" size="sm" onClick={() => setShowDetailDialog(s)}>
                      <Eye className="h-4 w-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {shifts.length === 0 && (
                <TableRow><TableCell colSpan={11} className="text-center text-muted-foreground py-8">No shifts found.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={showOpenDialog} onOpenChange={setShowOpenDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Open New Shift</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Select Counter</Label>
              <Select value={selectedCounterId} onValueChange={setSelectedCounterId}>
                <SelectTrigger><SelectValue placeholder="Select a counter" /></SelectTrigger>
                <SelectContent>
                  {activeCounters.map((c: any) => (
                    <SelectItem key={c.id} value={String(c.id)}>{c.counter_name} ({c.counter_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {activeCounters.length === 0 && <p className="text-xs text-muted-foreground mt-1">No available counters. All counters have active shifts or are inactive.</p>}
            </div>
            <div>
              <Label>Opening Cash (Denomination-wise)</Label>
              <DenominationGrid denominations={openingDenominations} onChange={setOpeningDenominations} />
            </div>
            <Button
              className="w-full"
              disabled={!selectedCounterId || openShiftMutation.isPending}
              onClick={() => {
                const openingCash = openingDenominations.reduce((s, d) => s + d.amount, 0);
                const nonZero = openingDenominations.filter(d => d.count > 0);
                openShiftMutation.mutate({
                  counterId: parseInt(selectedCounterId),
                  openingCash,
                  openingDenominations: nonZero.length > 0 ? nonZero : undefined,
                });
              }}
            >
              {openShiftMutation.isPending ? "Opening..." : "Open Shift"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showCloseDialog} onOpenChange={setShowCloseDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Close Shift</DialogTitle></DialogHeader>
          {currentShift && (
            <div className="space-y-4">
              <div className="bg-muted/50 p-3 rounded-md text-sm space-y-1">
                <div className="flex justify-between"><span className="text-muted-foreground">Counter</span><span className="font-medium">{currentShift.counter_name}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Opening Cash</span><span>{formatCurrency(currentShift.opening_cash)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Cash Collected</span><span>{formatCurrency(currentShift.total_cash)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Refunds</span><span>{formatCurrency(currentShift.total_refunds)}</span></div>
                <div className="flex justify-between font-semibold border-t pt-1">
                  <span>Expected Cash</span>
                  <span>{formatCurrency(Number(currentShift.opening_cash) + Number(currentShift.total_cash) - Number(currentShift.total_refunds))}</span>
                </div>
              </div>
              <div>
                <Label>Physical Cash Count (Denomination-wise)</Label>
                <DenominationGrid denominations={closingDenominations} onChange={setClosingDenominations} />
              </div>
              <div>
                <Label>Notes</Label>
                <Textarea value={closingNotes} onChange={e => setClosingNotes(e.target.value)} placeholder="Any closing notes..." rows={2} />
              </div>
              <Button
                className="w-full"
                disabled={closeShiftMutation.isPending}
                onClick={() => {
                  const nonZero = closingDenominations.filter(d => d.count > 0);
                  closeShiftMutation.mutate({
                    closingDenominations: nonZero,
                    closingNotes: closingNotes || undefined,
                  });
                }}
              >
                {closeShiftMutation.isPending ? "Closing..." : "Close Shift"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {showDetailDialog && (
        <ShiftDetailDialog
          shift={showDetailDialog}
          onClose={() => setShowDetailDialog(null)}
          onReconcile={(id, notes) => reconcileMutation.mutate({ id, notes })}
          isReconciling={reconcileMutation.isPending}
        />
      )}
    </div>
  );
}

function ShiftDetailDialog({ shift, onClose, onReconcile, isReconciling }: {
  shift: any;
  onClose: () => void;
  onReconcile: (id: number, notes: string) => void;
  isReconciling: boolean;
}) {
  const [notes, setNotes] = useState("");

  const { data: shiftDetail } = useQuery({
    queryKey: ["shift-detail", shift.id],
    queryFn: () => apiFetch(`/billing/engine/shifts/${shift.id}`),
  });

  const detail = shiftDetail || shift;

  return (
    <Dialog open={true} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Shift #{detail.id} - {detail.counter_name}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div><span className="text-muted-foreground">Cashier:</span> <span className="font-medium">{detail.cashier_name}</span></div>
            <div><span className="text-muted-foreground">Date:</span> <span>{detail.shift_date}</span></div>
            <div><span className="text-muted-foreground">Opened:</span> <span>{new Date(detail.opened_at).toLocaleTimeString("en-IN")}</span></div>
            <div><span className="text-muted-foreground">Status:</span> <Badge className={detail.status === "pending_approval" ? "bg-yellow-100 text-yellow-800" : ""}>{detail.status}</Badge></div>
            {detail.closed_at && (
              <div><span className="text-muted-foreground">Closed:</span> <span>{new Date(detail.closed_at).toLocaleTimeString("en-IN")}</span></div>
            )}
            {detail.supervisor_name && (
              <div><span className="text-muted-foreground">Supervisor:</span> <span>{detail.supervisor_name}</span></div>
            )}
          </div>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Collections Summary</CardTitle></CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                <div className="bg-green-50 p-3 rounded-md"><p className="text-xs text-muted-foreground">Cash</p><p className="text-lg font-semibold">{formatCurrency(detail.total_cash)}</p></div>
                <div className="bg-blue-50 p-3 rounded-md"><p className="text-xs text-muted-foreground">UPI</p><p className="text-lg font-semibold">{formatCurrency(detail.total_upi)}</p></div>
                <div className="bg-purple-50 p-3 rounded-md"><p className="text-xs text-muted-foreground">Card</p><p className="text-lg font-semibold">{formatCurrency(detail.total_card)}</p></div>
                <div className="bg-gray-50 p-3 rounded-md"><p className="text-xs text-muted-foreground">Other</p><p className="text-lg font-semibold">{formatCurrency(detail.total_other)}</p></div>
                <div className="bg-red-50 p-3 rounded-md"><p className="text-xs text-muted-foreground">Refunds</p><p className="text-lg font-semibold">{formatCurrency(detail.total_refunds)}</p></div>
                <div className="bg-indigo-50 p-3 rounded-md"><p className="text-xs text-muted-foreground">Total</p><p className="text-lg font-bold">{formatCurrency(detail.total_collection)}</p></div>
              </div>
              <p className="text-sm text-muted-foreground mt-2">{detail.receipt_count} receipts processed</p>
            </CardContent>
          </Card>

          {(detail.status === "closed" || detail.status === "pending_approval" || detail.status === "reconciled") && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Cash Reconciliation</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                <div className="grid grid-cols-3 gap-3 text-sm">
                  <div><span className="text-muted-foreground">Expected Cash</span><p className="font-semibold">{formatCurrency(detail.expected_cash)}</p></div>
                  <div><span className="text-muted-foreground">Actual Cash</span><p className="font-semibold">{formatCurrency(detail.actual_cash)}</p></div>
                  <div>
                    <span className="text-muted-foreground">Variance</span>
                    <p className={`font-semibold ${Number(detail.variance) < 0 ? "text-red-600" : Number(detail.variance) > 0 ? "text-green-600" : ""}`}>
                      {Number(detail.variance) > 0 ? "+" : ""}{formatCurrency(detail.variance)}
                    </p>
                  </div>
                </div>
                {detail.requires_supervisor_approval && detail.status === "pending_approval" && (
                  <div className="flex items-center gap-2 bg-yellow-50 p-2 rounded-md">
                    <AlertTriangle className="h-4 w-4 text-yellow-600" />
                    <span className="text-sm text-yellow-800">Variance exceeds threshold ({formatCurrency(detail.variance_threshold)}). Supervisor approval required.</span>
                  </div>
                )}
                {detail.closing_denominations && Array.isArray(detail.closing_denominations) && detail.closing_denominations.length > 0 && (
                  <div className="mt-2">
                    <p className="text-xs font-medium text-muted-foreground mb-1">Closing Denomination Breakdown</p>
                    <div className="grid grid-cols-5 gap-1 text-xs">
                      {detail.closing_denominations.map((d: any) => (
                        <div key={d.denomination} className="bg-muted/50 p-1 rounded text-center">
                          <span className="text-muted-foreground">{formatCurrency(d.denomination)}</span>
                          <br />
                          <span className="font-medium">x{d.count}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {detail.closing_notes && <p className="text-sm"><span className="text-muted-foreground">Notes:</span> {detail.closing_notes}</p>}
              </CardContent>
            </Card>
          )}

          {shiftDetail?.receipts && shiftDetail.receipts.length > 0 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Receipts ({shiftDetail.receipts.length})</CardTitle></CardHeader>
              <CardContent>
                <div className="max-h-48 overflow-y-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Receipt #</TableHead>
                        <TableHead>Patient</TableHead>
                        <TableHead>Mode</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {shiftDetail.receipts.map((r: any) => (
                        <TableRow key={r.id}>
                          <TableCell className="font-mono text-xs">{r.receipt_number}</TableCell>
                          <TableCell>{r.patient_name}</TableCell>
                          <TableCell><Badge variant="outline">{r.payment_mode}</Badge></TableCell>
                          <TableCell className="text-right">{formatCurrency(r.amount)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          )}

          {(detail.status === "closed" || detail.status === "pending_approval") && (
            <div className="space-y-2 border-t pt-3">
              <Label>Supervisor Notes</Label>
              <Textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Enter reconciliation notes..." rows={2} />
              <Button
                className="w-full"
                disabled={isReconciling}
                onClick={() => onReconcile(detail.id, notes)}
              >
                <CheckCircle className="h-4 w-4 mr-1" />
                {isReconciling ? "Processing..." : "Acknowledge Handover & Reconcile"}
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
