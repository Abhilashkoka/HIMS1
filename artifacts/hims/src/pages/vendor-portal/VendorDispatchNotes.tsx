import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { vendorAuthHeaders } from "@/contexts/VendorAuthContext";
import {
  Truck, Plus, Search, X, Loader2, ChevronDown, ChevronUp, Upload,
  FileText, CheckCircle, Clock, Package,
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-700",
  submitted: "bg-blue-100 text-blue-700",
  in_transit: "bg-amber-100 text-amber-700",
  delivered: "bg-green-100 text-green-700",
  cancelled: "bg-red-100 text-red-700",
};

interface DispatchForm {
  purchase_order_id: string;
  qr_batch_ids: string;
  dispatch_date: string;
  vehicle_number: string;
  driver_name: string;
  estimated_arrival: string;
  invoice_number: string;
  invoice_date: string;
  invoice_amount: string;
  e_waybill_number: string;
  notes: string;
}

const INITIAL_FORM: DispatchForm = {
  purchase_order_id: "",
  qr_batch_ids: "",
  dispatch_date: new Date().toISOString().split("T")[0],
  vehicle_number: "",
  driver_name: "",
  estimated_arrival: "",
  invoice_number: "",
  invoice_date: "",
  invoice_amount: "",
  e_waybill_number: "",
  notes: "",
};

export default function VendorDispatchNotes() {
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState<DispatchForm>(INITIAL_FORM);
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["vendor-dispatch-notes"],
    queryFn: async () => {
      const res = await fetch(`${API}/vendor-portal/dispatch-notes`, { headers: vendorAuthHeaders() });
      if (!res.ok) throw new Error("Failed to load");
      return res.json();
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const body = {
        purchase_order_id: parseInt(form.purchase_order_id) || null,
        qr_batch_ids: form.qr_batch_ids ? form.qr_batch_ids.split(",").map((s) => parseInt(s.trim())).filter(Boolean) : [],
        dispatch_date: form.dispatch_date,
        vehicle_number: form.vehicle_number,
        driver_name: form.driver_name,
        estimated_arrival: form.estimated_arrival || null,
        invoice_number: form.invoice_number,
        invoice_date: form.invoice_date || null,
        invoice_amount: parseFloat(form.invoice_amount) || null,
        e_waybill_number: form.e_waybill_number,
        notes: form.notes,
      };
      const res = await fetch(`${API}/vendor-portal/dispatch-notes`, {
        method: "POST",
        headers: vendorAuthHeaders(),
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Failed to create dispatch note");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["vendor-dispatch-notes"] });
      setShowCreate(false);
      setForm(INITIAL_FORM);
    },
  });

  const handleInvoiceUpload = async (dnId: number, file: File) => {
    const formData = new FormData();
    formData.append("invoice", file);
    try {
      const token = localStorage.getItem("vendor_portal_token") || "";
      await fetch(`${API}/vendor-portal/dispatch-notes/${dnId}/upload-invoice`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      queryClient.invalidateQueries({ queryKey: ["vendor-dispatch-notes"] });
    } catch {
      alert("Failed to upload invoice");
    }
  };

  const notes = (data?.dispatch_notes || data || []) as any[];
  const filtered = notes.filter((dn: any) => {
    if (!search) return true;
    const s = search.toLowerCase();
    return (
      dn.dispatch_uid?.toLowerCase().includes(s) ||
      dn.invoice_number?.toLowerCase().includes(s) ||
      dn.vehicle_number?.toLowerCase().includes(s)
    );
  });

  const updateForm = (key: keyof DispatchForm, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-gray-900">Dispatch Notes</h2>
          <p className="text-sm text-gray-500">Manage dispatches and track delivery status</p>
        </div>
        <button
          onClick={() => setShowCreate(!showCreate)}
          className="flex items-center gap-1.5 px-3 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors"
        >
          {showCreate ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
          {showCreate ? "Cancel" : "Create Dispatch Note"}
        </button>
      </div>

      {showCreate && (
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <h3 className="text-sm font-semibold text-gray-900 mb-4">New Dispatch Note</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Purchase Order ID</label>
              <input
                type="number"
                value={form.purchase_order_id}
                onChange={(e) => updateForm("purchase_order_id", e.target.value)}
                placeholder="PO ID"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">QR Batch IDs (comma-separated)</label>
              <input
                type="text"
                value={form.qr_batch_ids}
                onChange={(e) => updateForm("qr_batch_ids", e.target.value)}
                placeholder="1, 2, 3"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Dispatch Date <span className="text-red-500">*</span>
              </label>
              <input
                type="date"
                value={form.dispatch_date}
                onChange={(e) => updateForm("dispatch_date", e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Vehicle Number</label>
              <input
                type="text"
                value={form.vehicle_number}
                onChange={(e) => updateForm("vehicle_number", e.target.value)}
                placeholder="e.g. MH12AB1234"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Driver Name</label>
              <input
                type="text"
                value={form.driver_name}
                onChange={(e) => updateForm("driver_name", e.target.value)}
                placeholder="Driver full name"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Estimated Arrival</label>
              <input
                type="date"
                value={form.estimated_arrival}
                onChange={(e) => updateForm("estimated_arrival", e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Invoice Number</label>
              <input
                type="text"
                value={form.invoice_number}
                onChange={(e) => updateForm("invoice_number", e.target.value)}
                placeholder="INV-XXXX"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Invoice Date</label>
              <input
                type="date"
                value={form.invoice_date}
                onChange={(e) => updateForm("invoice_date", e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Invoice Amount</label>
              <input
                type="number"
                value={form.invoice_amount}
                onChange={(e) => updateForm("invoice_amount", e.target.value)}
                placeholder="Total amount"
                min="0"
                step="0.01"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">E-Waybill Number</label>
              <input
                type="text"
                value={form.e_waybill_number}
                onChange={(e) => updateForm("e_waybill_number", e.target.value)}
                placeholder="e-Waybill number"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="mt-4">
            <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
            <textarea
              value={form.notes}
              onChange={(e) => updateForm("notes", e.target.value)}
              rows={2}
              placeholder="Additional notes..."
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {createMutation.isError && (
            <div className="mt-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg px-3 py-2">
              {(createMutation.error as Error).message}
            </div>
          )}

          <div className="flex justify-end mt-4">
            <button
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending || !form.dispatch_date}
              className="flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              {createMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Creating...
                </>
              ) : (
                <>
                  <Truck className="h-4 w-4" />
                  Create Dispatch Note
                </>
              )}
            </button>
          </div>
        </div>
      )}

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
        <input
          type="text"
          placeholder="Search dispatch notes..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full pl-9 pr-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>

      {isLoading ? (
        <div className="text-center py-12 text-gray-500 text-sm">Loading dispatch notes...</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12">
          <Truck className="h-10 w-10 text-gray-300 mx-auto mb-3" />
          <p className="text-sm text-gray-500">No dispatch notes found</p>
          <p className="text-xs text-gray-400 mt-1">Create a dispatch note to track your deliveries</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((dn: any) => (
            <div key={dn.id} className="bg-white rounded-xl border border-gray-200 overflow-hidden">
              <div
                className="p-4 cursor-pointer hover:bg-gray-50 transition-colors"
                onClick={() => setExpandedId(expandedId === dn.id ? null : dn.id)}
              >
                <div className="flex items-start justify-between">
                  <div className="flex items-start gap-3">
                    <div className="bg-green-50 rounded-lg p-2 mt-0.5">
                      <Truck className="h-4 w-4 text-green-600" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold text-gray-900 font-mono">{dn.dispatch_uid || `DN-${dn.id}`}</p>
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium ${STATUS_COLORS[dn.status] || "bg-gray-100 text-gray-700"}`}>
                          {dn.status?.replace(/_/g, " ")}
                        </span>
                      </div>
                      <div className="flex items-center gap-4 mt-1 text-xs text-gray-500">
                        <span>Date: {dn.dispatch_date || "-"}</span>
                        {dn.vehicle_number && <span>Vehicle: {dn.vehicle_number}</span>}
                        {dn.invoice_number && <span>Invoice: {dn.invoice_number}</span>}
                        {dn.invoice_amount && <span>Amount: Rs {parseFloat(dn.invoice_amount).toLocaleString()}</span>}
                      </div>
                    </div>
                  </div>
                  {expandedId === dn.id ? (
                    <ChevronUp className="h-5 w-5 text-gray-300" />
                  ) : (
                    <ChevronDown className="h-5 w-5 text-gray-300" />
                  )}
                </div>
              </div>

              {expandedId === dn.id && (
                <div className="border-t border-gray-100 px-4 py-3 bg-gray-50">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <p className="text-gray-500">Driver</p>
                      <p className="font-medium text-gray-900">{dn.driver_name || "-"}</p>
                    </div>
                    <div>
                      <p className="text-gray-500">Est. Arrival</p>
                      <p className="font-medium text-gray-900">{dn.estimated_arrival || "-"}</p>
                    </div>
                    <div>
                      <p className="text-gray-500">E-Waybill</p>
                      <p className="font-medium text-gray-900">{dn.e_waybill_number || "-"}</p>
                    </div>
                    <div>
                      <p className="text-gray-500">QR Batches</p>
                      <p className="font-medium text-gray-900">{(dn.qr_batch_ids || []).length || 0} linked</p>
                    </div>
                  </div>
                  {dn.notes && (
                    <div className="mt-2 text-xs text-gray-600 bg-white rounded-lg p-2 border border-gray-200">
                      {dn.notes}
                    </div>
                  )}
                  <div className="mt-3 flex gap-2">
                    <label className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-xs text-gray-700 hover:bg-gray-50 cursor-pointer transition-colors">
                      <Upload className="h-3.5 w-3.5" />
                      Upload Invoice
                      <input
                        type="file"
                        className="hidden"
                        accept=".pdf,.jpg,.jpeg,.png"
                        onChange={(e) => {
                          if (e.target.files?.[0]) handleInvoiceUpload(dn.id, e.target.files[0]);
                        }}
                      />
                    </label>
                    {dn.invoice_file_url && (
                      <a
                        href={dn.invoice_file_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-xs text-blue-600 hover:bg-blue-50 transition-colors"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        View Invoice
                      </a>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
