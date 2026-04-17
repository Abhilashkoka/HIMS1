import { authFetch } from "@/lib/authFetch";
import { useState, useRef, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { TallManText } from "@/components/TallManText";
import {
  ShoppingCart, Search, Trash2, Plus, Minus, CreditCard,
  Banknote, Smartphone, Receipt, X, ScanBarcode, DollarSign,
  Clock, Package, AlertTriangle, CheckCircle, XCircle, Eye
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error(await r.text()); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };

type CartItem = {
  drug_id?: number;
  brand_name: string;
  generic_name: string;
  strength: string;
  batch_no: string;
  qty: number;
  mrp: number;
  discount: number;
  gst_rate: number;
  hsn_code: string;
  schedule_type: string;
  line_total: number;
};

export default function OtcSales() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: activeSession, isLoading: loadingSession } = useQuery({
    queryKey: ["pos-active-session"],
    queryFn: () => apiFetch("/pharmacy/pos/sessions/active"),
  });

  if (loadingSession) {
    return <div className="flex items-center justify-center h-64"><div className="animate-pulse text-muted-foreground">Loading POS...</div></div>;
  }

  if (!activeSession) {
    return <SessionStart />;
  }

  return <POSTerminal session={activeSession} />;
}

function SessionStart() {
  const [cashierName, setCashierName] = useState("");
  const [openingCash, setOpeningCash] = useState("0");
  const [counterId, setCounterId] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: counters } = useQuery({ queryKey: ["pos-counters"], queryFn: () => apiFetch("/pharmacy/counters") });
  const otcCounters = counters?.filter((c: any) => c.counter_type === 'OTC' && c.is_active) || [];

  const startSession = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/pos/sessions", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pos-active-session"] }); toast({ title: "POS session started" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="flex items-center justify-center min-h-[500px]">
      <div className="border rounded-xl p-8 bg-background shadow-lg max-w-md w-full space-y-6">
        <div className="text-center">
          <ShoppingCart className="h-12 w-12 mx-auto mb-3 text-primary" />
          <h2 className="text-xl font-bold">Open POS Session</h2>
          <p className="text-sm text-muted-foreground mt-1">Start a new sales session to begin billing</p>
        </div>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Cashier Name</Label>
            <Input data-testid="input-cashier-name" value={cashierName} onChange={e => setCashierName(e.target.value)} placeholder="Enter your name" />
          </div>
          <div className="space-y-2">
            <Label>Counter</Label>
            <select data-testid="select-pos-counter" className="w-full border rounded-md px-3 py-2 text-sm bg-background" value={counterId} onChange={e => setCounterId(e.target.value)}>
              <option value="">Select counter (optional)</option>
              {otcCounters.map((c: any) => <option key={c.id} value={c.id}>{c.counter_name}</option>)}
            </select>
          </div>
          <div className="space-y-2">
            <Label>Opening Cash Balance</Label>
            <Input data-testid="input-opening-cash" type="number" value={openingCash} onChange={e => setOpeningCash(e.target.value)} />
          </div>
          <Button className="w-full" size="lg" disabled={!cashierName || startSession.isPending} data-testid="btn-start-session"
            onClick={() => startSession.mutate({ cashier_name: cashierName, opening_cash: parseFloat(openingCash) || 0, counter_id: counterId ? parseInt(counterId) : undefined })}>
            {startSession.isPending ? "Starting..." : "Start Session"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function POSTerminal({ session }: { session: any }) {
  const [cart, setCart] = useState<CartItem[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [billDiscount, setBillDiscount] = useState(0);
  const [paymentMode, setPaymentMode] = useState<string>("cash");
  const [paymentRef, setPaymentRef] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [showReceipt, setShowReceipt] = useState<any>(null);
  const [showCloseSession, setShowCloseSession] = useState(false);
  const [closingCash, setClosingCash] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [showVoid, setShowVoid] = useState<any>(null);
  const [voidReason, setVoidReason] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: searchResults } = useQuery({
    queryKey: ["pos-drug-search", searchQuery],
    queryFn: () => apiFetch(`/pharmacy/pos/drug-search?q=${encodeURIComponent(searchQuery)}`),
    enabled: searchQuery.length >= 2,
  });

  const { data: transactions } = useQuery({
    queryKey: ["pos-transactions", session.id],
    queryFn: () => apiFetch(`/pharmacy/pos/transactions?session_id=${session.id}`),
    enabled: showHistory,
  });

  const { data: sessionSummary } = useQuery({
    queryKey: ["pos-session-summary", session.id],
    queryFn: () => apiFetch(`/pharmacy/pos/sessions/${session.id}/summary`),
    enabled: showCloseSession,
  });

  const createTransaction = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/pos/transactions", data),
    onSuccess: (data) => {
      setShowReceipt(data);
      setCart([]);
      setBillDiscount(0);
      setCustomerName("");
      setCustomerPhone("");
      setPaymentRef("");
      toast({ title: `Sale completed: ${data.transaction_number}` });
    },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const closeSession = useMutation({
    mutationFn: (data: any) => apiPatch(`/pharmacy/pos/sessions/${session.id}/close`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pos-active-session"] }); toast({ title: "Session closed" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const voidTransaction = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/pos/transactions/${id}/void`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pos-transactions"] }); setShowVoid(null); toast({ title: "Transaction voided" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const addToCart = (drug: any) => {
    const existing = cart.findIndex(c => c.drug_id === drug.id);
    if (existing >= 0) {
      const updated = [...cart];
      updated[existing].qty += 1;
      updated[existing].line_total = updated[existing].qty * updated[existing].mrp - updated[existing].discount;
      setCart(updated);
    } else {
      const item: CartItem = {
        drug_id: drug.id,
        brand_name: drug.brand_name,
        generic_name: drug.generic_name || '',
        strength: drug.strength || '',
        batch_no: '',
        qty: 1,
        mrp: parseFloat(drug.mrp) || 0,
        discount: 0,
        gst_rate: parseFloat(drug.gst_rate) || 0,
        hsn_code: drug.hsn_code || '',
        schedule_type: drug.schedule_type || 'OTC',
        line_total: parseFloat(drug.mrp) || 0,
      };
      setCart([...cart, item]);
    }
    setSearchQuery("");
    searchRef.current?.focus();
  };

  const updateCartItem = (index: number, field: string, value: any) => {
    const updated = [...cart];
    (updated[index] as any)[field] = value;
    updated[index].line_total = updated[index].qty * updated[index].mrp - updated[index].discount;
    setCart(updated);
  };

  const removeFromCart = (index: number) => {
    setCart(cart.filter((_, i) => i !== index));
  };

  const subtotal = cart.reduce((s, it) => s + it.qty * it.mrp, 0);
  const itemDiscounts = cart.reduce((s, it) => s + it.discount, 0);
  const gstTotal = cart.reduce((s, it) => {
    const taxable = it.qty * it.mrp - it.discount;
    return s + taxable * (it.gst_rate / 100);
  }, 0);
  const netAmount = subtotal - itemDiscounts - billDiscount + gstTotal;

  const handleCheckout = () => {
    if (cart.length === 0) return;
    createTransaction.mutate({
      session_id: session.id,
      customer_name: customerName || undefined,
      customer_phone: customerPhone || undefined,
      items: cart,
      discount_amount: billDiscount,
      discount_type: billDiscount > 0 ? "bill" : undefined,
      payment_mode: paymentMode,
      payment_reference: paymentRef || undefined,
      cashier_name: session.cashier_name,
    });
  };

  const hasScheduleDrugs = cart.some(it => ['H','H1','X','narcotic','psychotropic'].includes(it.schedule_type));

  useEffect(() => { searchRef.current?.focus(); }, []);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="bg-green-100 text-green-700 px-3 py-1 rounded-full text-xs font-medium flex items-center gap-1.5">
            <div className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
            Session Active
          </div>
          <span className="text-sm text-muted-foreground">Cashier: {session.cashier_name}</span>
          {session.counter_name && <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded">{session.counter_name}</span>}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowHistory(true)} data-testid="btn-sales-history">
            <Clock className="h-4 w-4 mr-1" />Sales History
          </Button>
          <Button variant="outline" size="sm" className="text-red-600" onClick={() => setShowCloseSession(true)} data-testid="btn-close-session">
            <XCircle className="h-4 w-4 mr-1" />Close Session
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-5 gap-4" style={{ minHeight: '500px' }}>
        <div className="col-span-3 space-y-3">
          <div className="relative">
            <ScanBarcode className="absolute left-3 top-2.5 h-5 w-5 text-muted-foreground" />
            <Input
              ref={searchRef}
              data-testid="pos-search-input"
              placeholder="Scan barcode or search drug by name / generic / code..."
              className="pl-11 h-10 text-sm"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </div>

          {searchQuery.length >= 2 && searchResults && searchResults.length > 0 && (
            <div className="border rounded-lg bg-background shadow-lg max-h-48 overflow-y-auto absolute z-50" style={{ width: 'calc(60% - 2rem)' }}>
              {searchResults.map((drug: any) => (
                <button
                  key={drug.id}
                  data-testid={`pos-drug-result-${drug.id}`}
                  className="w-full text-left px-3 py-2 hover:bg-muted/50 border-b last:border-0 flex items-center justify-between"
                  onClick={() => addToCart(drug)}
                >
                  <div>
                    {drug.lasa_info && drug.lasa_info.length > 0 ? (
                      <div className="text-sm font-medium">
                        <TallManText text={drug.lasa_info[0].tallman} className="inline" />
                        <span className="ml-1 text-[10px] bg-amber-100 text-amber-800 px-1 rounded font-medium">LASA</span>
                      </div>
                    ) : (
                      <p className="text-sm font-medium">{drug.brand_name}</p>
                    )}
                    <p className="text-xs text-muted-foreground">{drug.generic_name} {drug.strength && `| ${drug.strength}`}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-semibold">Rs. {parseFloat(drug.mrp || 0).toFixed(2)}</p>
                    {drug.schedule_type && drug.schedule_type !== 'OTC' && (
                      <span className="text-[10px] bg-red-100 text-red-700 px-1.5 rounded">Sch. {drug.schedule_type}</span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="border rounded-lg bg-background">
            <div className="p-3 border-b bg-muted/30 flex items-center justify-between">
              <span className="font-semibold text-sm flex items-center gap-2"><ShoppingCart className="h-4 w-4" />Cart ({cart.length} items)</span>
              {cart.length > 0 && (
                <Button variant="ghost" size="sm" className="text-red-500 h-7 text-xs" onClick={() => setCart([])}>Clear All</Button>
              )}
            </div>

            {cart.length === 0 ? (
              <div className="p-8 text-center text-muted-foreground">
                <Package className="h-8 w-8 mx-auto mb-2 opacity-30" />
                <p className="text-sm">Scan or search to add items</p>
              </div>
            ) : (
              <div className="divide-y max-h-[340px] overflow-y-auto">
                {cart.map((item, idx) => (
                  <div key={idx} className="p-2.5 flex items-center gap-3" data-testid={`cart-item-${idx}`}>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{item.brand_name}</p>
                      <p className="text-[11px] text-muted-foreground">{item.generic_name} {item.strength && `| ${item.strength}`}</p>
                      {['H','H1','X','narcotic','psychotropic'].includes(item.schedule_type) && (
                        <span className="text-[10px] bg-red-100 text-red-700 px-1.5 rounded">Rx Required (Sch. {item.schedule_type})</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button className="h-6 w-6 rounded border flex items-center justify-center hover:bg-muted" onClick={() => updateCartItem(idx, 'qty', Math.max(1, item.qty - 1))}><Minus className="h-3 w-3" /></button>
                      <Input className="w-12 h-6 text-center text-xs p-0" type="number" min={1} value={item.qty}
                        onChange={e => updateCartItem(idx, 'qty', Math.max(1, parseInt(e.target.value) || 1))} />
                      <button className="h-6 w-6 rounded border flex items-center justify-center hover:bg-muted" onClick={() => updateCartItem(idx, 'qty', item.qty + 1)}><Plus className="h-3 w-3" /></button>
                    </div>
                    <div className="w-20 text-right">
                      <p className="text-sm font-semibold">Rs. {(item.qty * item.mrp).toFixed(2)}</p>
                      <p className="text-[10px] text-muted-foreground">@ {item.mrp.toFixed(2)}</p>
                    </div>
                    <Input className="w-16 h-6 text-xs text-center" placeholder="Disc" type="number" min={0} value={item.discount || ''}
                      onChange={e => updateCartItem(idx, 'discount', parseFloat(e.target.value) || 0)} />
                    <button className="text-red-400 hover:text-red-600" onClick={() => removeFromCart(idx)}><Trash2 className="h-4 w-4" /></button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="col-span-2 space-y-3">
          <div className="border rounded-lg p-4 bg-background space-y-3">
            <h3 className="font-semibold text-sm">Customer (Optional)</h3>
            <div className="grid grid-cols-2 gap-2">
              <Input placeholder="Name" value={customerName} onChange={e => setCustomerName(e.target.value)} className="h-8 text-xs" />
              <Input placeholder="Phone" value={customerPhone} onChange={e => setCustomerPhone(e.target.value)} className="h-8 text-xs" />
            </div>
          </div>

          <div className="border rounded-lg p-4 bg-background space-y-3">
            <h3 className="font-semibold text-sm">Bill Summary</h3>
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span>Rs. {subtotal.toFixed(2)}</span></div>
              {itemDiscounts > 0 && <div className="flex justify-between text-green-600"><span>Item Discounts</span><span>-Rs. {itemDiscounts.toFixed(2)}</span></div>}
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Bill Discount</span>
                <Input className="w-20 h-6 text-xs text-right" type="number" min={0} value={billDiscount || ''} placeholder="0"
                  onChange={e => setBillDiscount(parseFloat(e.target.value) || 0)} />
              </div>
              <div className="flex justify-between"><span className="text-muted-foreground">GST</span><span>Rs. {gstTotal.toFixed(2)}</span></div>
              <div className="flex justify-between text-lg font-bold border-t pt-2">
                <span>Total</span><span>Rs. {netAmount.toFixed(2)}</span>
              </div>
            </div>
          </div>

          {hasScheduleDrugs && (
            <div className="border border-red-300 bg-red-50 rounded-lg p-3 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-red-600 mt-0.5 flex-shrink-0" />
              <div className="text-xs text-red-700">
                <p className="font-medium">Prescription Required</p>
                <p>Cart contains Schedule H/H1/X drugs. A valid prescription must be linked before checkout.</p>
              </div>
            </div>
          )}

          <div className="border rounded-lg p-4 bg-background space-y-3">
            <h3 className="font-semibold text-sm">Payment</h3>
            <div className="grid grid-cols-3 gap-2">
              {[
                { mode: 'cash', label: 'Cash', icon: Banknote },
                { mode: 'upi', label: 'UPI', icon: Smartphone },
                { mode: 'card', label: 'Card', icon: CreditCard },
              ].map(pm => (
                <button key={pm.mode} data-testid={`pay-${pm.mode}`}
                  className={`border rounded-lg p-2.5 flex flex-col items-center gap-1 text-xs font-medium transition-all ${paymentMode === pm.mode ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-muted'}`}
                  onClick={() => setPaymentMode(pm.mode)}>
                  <pm.icon className="h-5 w-5" />{pm.label}
                </button>
              ))}
            </div>
            {paymentMode !== 'cash' && (
              <Input placeholder={paymentMode === 'upi' ? 'UPI Reference' : 'Transaction Reference'} value={paymentRef} onChange={e => setPaymentRef(e.target.value)} className="h-8 text-xs" />
            )}
          </div>

          <Button className="w-full h-12 text-base font-semibold" disabled={cart.length === 0 || createTransaction.isPending || (hasScheduleDrugs)} data-testid="btn-checkout"
            onClick={handleCheckout}>
            <DollarSign className="h-5 w-5 mr-2" />
            {createTransaction.isPending ? "Processing..." : `Checkout - Rs. ${netAmount.toFixed(2)}`}
          </Button>
        </div>
      </div>

      <Dialog open={!!showReceipt} onOpenChange={() => setShowReceipt(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Receipt</DialogTitle></DialogHeader>
          {showReceipt && <ReceiptPreview txn={showReceipt} />}
        </DialogContent>
      </Dialog>

      <Dialog open={showCloseSession} onOpenChange={setShowCloseSession}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Close POS Session</DialogTitle></DialogHeader>
          {sessionSummary && (
            <div className="space-y-4 pt-2">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <SummaryRow label="Total Sales" value={`Rs. ${parseFloat(sessionSummary.total_sales || 0).toFixed(2)}`} />
                <SummaryRow label="Total Returns" value={`Rs. ${parseFloat(sessionSummary.total_returns || 0).toFixed(2)}`} />
                <SummaryRow label="Transactions" value={sessionSummary.sale_count} />
                <SummaryRow label="Voided" value={sessionSummary.void_count} />
                <SummaryRow label="Cash Sales" value={`Rs. ${parseFloat(sessionSummary.cash_sales || 0).toFixed(2)}`} />
                <SummaryRow label="UPI Sales" value={`Rs. ${parseFloat(sessionSummary.upi_sales || 0).toFixed(2)}`} />
                <SummaryRow label="Card Sales" value={`Rs. ${parseFloat(sessionSummary.card_sales || 0).toFixed(2)}`} />
                <SummaryRow label="Opening Cash" value={`Rs. ${parseFloat(sessionSummary.opening_cash || 0).toFixed(2)}`} />
              </div>
              <div className="space-y-2">
                <Label>Closing Cash Balance</Label>
                <Input data-testid="input-closing-cash" type="number" value={closingCash} onChange={e => setClosingCash(e.target.value)} placeholder="Enter closing cash count" />
                {closingCash && sessionSummary && (
                  <p className={`text-xs ${Math.abs(parseFloat(closingCash) - (parseFloat(sessionSummary.opening_cash) + parseFloat(sessionSummary.cash_sales) - parseFloat(sessionSummary.total_returns))) < 1 ? 'text-green-600' : 'text-red-600'}`}>
                    Expected: Rs. {(parseFloat(sessionSummary.opening_cash) + parseFloat(sessionSummary.cash_sales) - parseFloat(sessionSummary.total_returns)).toFixed(2)}
                    {' | '}Difference: Rs. {(parseFloat(closingCash) - (parseFloat(sessionSummary.opening_cash) + parseFloat(sessionSummary.cash_sales) - parseFloat(sessionSummary.total_returns))).toFixed(2)}
                  </p>
                )}
              </div>
              <Button className="w-full" variant="destructive" disabled={!closingCash || closeSession.isPending} data-testid="btn-confirm-close"
                onClick={() => closeSession.mutate({ closing_cash: parseFloat(closingCash) || 0 })}>
                {closeSession.isPending ? "Closing..." : "Close Session"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={showHistory} onOpenChange={setShowHistory}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Sales History - This Session</DialogTitle></DialogHeader>
          <div className="space-y-2 pt-2">
            {!transactions || transactions.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">No transactions yet</p>
            ) : (
              transactions.map((txn: any) => (
                <div key={txn.id} className="border rounded-lg p-3 flex items-center justify-between">
                  <div>
                    <p className="font-medium text-sm">{txn.transaction_number}</p>
                    <p className="text-xs text-muted-foreground">
                      {txn.customer_name || 'Walk-in'} | {txn.payment_mode} | {new Date(txn.created_at).toLocaleTimeString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-semibold">Rs. {parseFloat(txn.net_amount).toFixed(2)}</span>
                    <span className={`text-xs px-2 py-0.5 rounded ${txn.status === 'completed' ? 'bg-green-100 text-green-700' : txn.status === 'voided' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>
                      {txn.status}
                    </span>
                    {txn.status === 'completed' && (
                      <div className="flex gap-1">
                        <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setShowReceipt(txn)}><Eye className="h-3 w-3" /></Button>
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-red-500" onClick={() => { setShowVoid(txn); setShowHistory(false); }}><X className="h-3 w-3" /></Button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!showVoid} onOpenChange={() => setShowVoid(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Void Transaction</DialogTitle></DialogHeader>
          {showVoid && (
            <div className="space-y-4 pt-2">
              <p className="text-sm">Void transaction <span className="font-bold">{showVoid.transaction_number}</span> for Rs. {parseFloat(showVoid.net_amount).toFixed(2)}?</p>
              <div className="space-y-2">
                <Label>Reason (required)</Label>
                <Input data-testid="input-void-reason" value={voidReason} onChange={e => setVoidReason(e.target.value)} placeholder="Enter reason for voiding" />
              </div>
              <Button variant="destructive" className="w-full" disabled={!voidReason || voidTransaction.isPending} data-testid="btn-confirm-void"
                onClick={() => voidTransaction.mutate({ id: showVoid.id, data: { voided_by: session.cashier_name, void_reason: voidReason } })}>
                Void Transaction
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReceiptPreview({ txn }: { txn: any }) {
  const items = typeof txn.items === 'string' ? JSON.parse(txn.items) : txn.items || [];
  return (
    <div className="font-mono text-xs space-y-2 bg-white p-4 border-2 border-dashed rounded-lg">
      <div className="text-center border-b pb-2">
        <p className="font-bold text-sm">MedCore Pharmacy</p>
        <p className="text-[10px] text-muted-foreground">GST Invoice</p>
      </div>
      <div className="flex justify-between">
        <span>Invoice: {txn.transaction_number}</span>
        <span>{new Date(txn.created_at).toLocaleDateString()}</span>
      </div>
      {(txn.customer_name || txn.customer_phone) && (
        <div className="text-[10px]">
          {txn.customer_name && <span>Customer: {txn.customer_name}</span>}
          {txn.customer_phone && <span className="ml-2">Ph: {txn.customer_phone}</span>}
        </div>
      )}
      <div className="border-t border-b py-1.5 space-y-1">
        {items.map((it: any, i: number) => (
          <div key={i} className="flex justify-between">
            <span className="truncate flex-1">{it.brand_name} {it.strength && `(${it.strength})`}</span>
            <span className="ml-2 whitespace-nowrap">{it.qty} x {parseFloat(it.mrp).toFixed(2)} = {(it.line_total || it.qty * it.mrp).toFixed(2)}</span>
          </div>
        ))}
      </div>
      <div className="space-y-0.5">
        <div className="flex justify-between"><span>Subtotal:</span><span>Rs. {parseFloat(txn.subtotal).toFixed(2)}</span></div>
        {parseFloat(txn.discount_amount) > 0 && <div className="flex justify-between text-green-700"><span>Discount:</span><span>-Rs. {parseFloat(txn.discount_amount).toFixed(2)}</span></div>}
        <div className="flex justify-between"><span>GST:</span><span>Rs. {parseFloat(txn.gst_total).toFixed(2)}</span></div>
        <div className="flex justify-between font-bold border-t pt-1"><span>Total:</span><span>Rs. {parseFloat(txn.net_amount).toFixed(2)}</span></div>
      </div>
      <div className="text-center text-[10px] text-muted-foreground border-t pt-2">
        <p>Payment: {txn.payment_mode?.toUpperCase()}{txn.payment_reference ? ` | Ref: ${txn.payment_reference}` : ''}</p>
        <p>Cashier: {txn.cashier_name}</p>
        <p className="mt-1">Thank you for your purchase!</p>
      </div>
    </div>
  );
}

function SummaryRow({ label, value }: { label: string; value: any }) {
  return (
    <div className="bg-muted/30 rounded p-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="font-semibold">{value}</p>
    </div>
  );
}
