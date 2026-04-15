import { useState, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useLocation, useParams } from "wouter";
import { vendorAuthHeaders } from "@/contexts/VendorAuthContext";
import { QRCodeSVG } from "qrcode.react";
import {
  ArrowLeft, ArrowRight, QrCode, Download, Printer, CheckCircle, Loader2,
  Package, ClipboardList,
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

interface DispatchForm {
  batch_number: string;
  lot_number: string;
  manufactured_date: string;
  expiry_date: string;
  dispatch_qty: string;
  carton_count: string;
  carton_qty: string;
  invoice_number: string;
  invoice_date: string;
  serial_numbers: string;
  notes: string;
}

const INITIAL_FORM: DispatchForm = {
  batch_number: "",
  lot_number: "",
  manufactured_date: "",
  expiry_date: "",
  dispatch_qty: "",
  carton_count: "",
  carton_qty: "",
  invoice_number: "",
  invoice_date: "",
  serial_numbers: "",
  notes: "",
};

export default function VendorQRGenerator() {
  const { poId, lineItemId } = useParams<{ poId: string; lineItemId: string }>();
  const [, setLocation] = useLocation();
  const [step, setStep] = useState(1);
  const [form, setForm] = useState<DispatchForm>(INITIAL_FORM);
  const [generatedBatch, setGeneratedBatch] = useState<any>(null);

  const { data: templateData, isLoading: templateLoading } = useQuery({
    queryKey: ["vendor-qr-template", poId],
    queryFn: async () => {
      const res = await fetch(`${API}/vendor-portal/purchase-orders/${poId}/qr-template`, { headers: vendorAuthHeaders() });
      if (!res.ok) throw new Error("Failed to load template");
      return res.json();
    },
  });

  const template = templateData?.template;
  const po = templateData?.po;
  const lineItem = po?.lineItems?.find((li: any) => String(li.id) === lineItemId) || po?.line_items?.find((li: any) => String(li.id) === lineItemId);

  const vendorFields = useMemo(() => {
    if (!template?.qr_data_fields) return [];
    return template.qr_data_fields.filter((f: any) => f.source === "vendor_input");
  }, [template]);

  const generateMutation = useMutation({
    mutationFn: async () => {
      const body = {
        purchaseOrderId: parseInt(poId),
        poLineItemId: parseInt(lineItemId),
        qrTemplateId: template.id,
        dispatchQty: parseFloat(form.dispatch_qty) || 0,
        batchNumber: form.batch_number,
        lotNumber: form.lot_number,
        manufacturedDate: form.manufactured_date || null,
        expiryDate: form.expiry_date || null,
        serialNumbers: form.serial_numbers ? form.serial_numbers.split(",").map((s: string) => s.trim()) : [],
        cartonCount: parseInt(form.carton_count) || null,
        cartonQty: parseFloat(form.carton_qty) || null,
        invoiceNumber: form.invoice_number,
        invoiceDate: form.invoice_date || null,
      };
      const res = await fetch(`${API}/vendor-portal/qr-batches`, {
        method: "POST",
        headers: vendorAuthHeaders(),
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Failed to generate QR batch");
      }
      return res.json();
    },
    onSuccess: (data) => {
      const batch = data.batch || data;
      setGeneratedBatch({
        batch_id: batch.id,
        batch_uid: batch.batchUid,
        qr_count: (batch.qrCodes || []).length,
        qr_codes: batch.qrCodes || [],
      });
      setStep(4);
    },
  });

  const updateForm = (key: keyof DispatchForm, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const qrPreviewData = useMemo(() => {
    return JSON.stringify({
      po_number: po?.po_number || "PO-XXXX",
      item_name: lineItem?.item_name || lineItem?.item?.item_name || "Item",
      batch_number: form.batch_number || "N/A",
      expiry_date: form.expiry_date || "N/A",
      dispatch_qty: form.dispatch_qty || "0",
      invoice_number: form.invoice_number || "N/A",
    });
  }, [po, lineItem, form]);

  const handleDownloadPdf = async () => {
    if (!generatedBatch?.batch_id) return;
    try {
      const res = await fetch(`${API}/vendor-portal/qr-batches/${generatedBatch.batch_id}/pdf`, {
        headers: vendorAuthHeaders(),
      });
      if (!res.ok) throw new Error("PDF download failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `labels-${generatedBatch.batch_uid}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      alert("Failed to download PDF. The server may not support PDF generation yet.");
    }
  };

  const handleMarkPrinted = async () => {
    if (!generatedBatch?.batch_id) return;
    try {
      await fetch(`${API}/vendor-portal/qr-batches/${generatedBatch.batch_id}/mark-printed`, {
        method: "PUT",
        headers: vendorAuthHeaders(),
      });
      alert("Batch marked as printed.");
    } catch {
      alert("Failed to mark as printed.");
    }
  };

  if (templateLoading) {
    return <div className="text-center py-12 text-gray-500 text-sm">Loading template...</div>;
  }

  return (
    <div className="space-y-5">
      <button
        onClick={() => setLocation(`/vendor-portal/purchase-orders/${poId}`)}
        className="flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-900"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to PO Detail
      </button>

      <div className="bg-white rounded-xl border border-gray-200 p-5">
        <div className="flex items-center gap-2 mb-4">
          <QrCode className="h-5 w-5 text-blue-600" />
          <h2 className="text-lg font-bold text-gray-900">QR Label Generator</h2>
        </div>

        <div className="flex items-center gap-2 mb-6">
          {[1, 2, 3, 4].map((s) => (
            <div key={s} className="flex items-center gap-2 flex-1">
              <div
                className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold ${
                  step >= s ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-400"
                }`}
              >
                {step > s ? <CheckCircle className="h-4 w-4" /> : s}
              </div>
              <span className={`text-xs hidden sm:block ${step >= s ? "text-blue-700 font-medium" : "text-gray-400"}`}>
                {s === 1 ? "Line Item" : s === 2 ? "Dispatch Details" : s === 3 ? "Preview" : "Download"}
              </span>
              {s < 4 && <div className={`flex-1 h-0.5 ${step > s ? "bg-blue-600" : "bg-gray-200"}`} />}
            </div>
          ))}
        </div>

        {step === 1 && (
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-gray-900">Select Line Item</h3>
            <div className="bg-blue-50 rounded-lg p-4">
              <div className="flex items-start gap-3">
                <Package className="h-5 w-5 text-blue-600 mt-0.5" />
                <div>
                  <p className="text-sm font-medium text-gray-900">
                    {lineItem?.item_name || lineItem?.item?.item_name || "Item"}
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5 font-mono">
                    {lineItem?.item_code || lineItem?.item?.item_code || ""}
                  </p>
                  <div className="flex items-center gap-4 mt-2 text-xs text-gray-600">
                    <span>Ordered: <strong>{lineItem?.quantity || lineItem?.ordered_qty || 0}</strong></span>
                    <span>Received: <strong>{lineItem?.received_qty || 0}</strong></span>
                    <span>UOM: {lineItem?.uom || lineItem?.unit || "-"}</span>
                  </div>
                </div>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => setStep(2)}
                className="flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors"
              >
                Next: Dispatch Details
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-gray-900">Fill Dispatch Details</h3>
            {template && (
              <p className="text-xs text-gray-500">
                Template: <strong>{template.template_name}</strong> | Category: {template.product_category?.replace(/_/g, " ")}
              </p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Batch Number <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={form.batch_number}
                  onChange={(e) => updateForm("batch_number", e.target.value)}
                  placeholder="e.g. BATCH-2026-001"
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Lot Number</label>
                <input
                  type="text"
                  value={form.lot_number}
                  onChange={(e) => updateForm("lot_number", e.target.value)}
                  placeholder="Lot number"
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Manufactured Date</label>
                <input
                  type="date"
                  value={form.manufactured_date}
                  onChange={(e) => updateForm("manufactured_date", e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Expiry Date <span className="text-red-500">*</span>
                </label>
                <input
                  type="date"
                  value={form.expiry_date}
                  onChange={(e) => updateForm("expiry_date", e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Dispatch Quantity <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  value={form.dispatch_qty}
                  onChange={(e) => updateForm("dispatch_qty", e.target.value)}
                  placeholder="Quantity to dispatch"
                  min="1"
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
                <label className="block text-xs font-medium text-gray-700 mb-1">Carton Count</label>
                <input
                  type="number"
                  value={form.carton_count}
                  onChange={(e) => updateForm("carton_count", e.target.value)}
                  placeholder="Number of cartons"
                  min="0"
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Units per Carton</label>
                <input
                  type="number"
                  value={form.carton_qty}
                  onChange={(e) => updateForm("carton_qty", e.target.value)}
                  placeholder="Qty per carton"
                  min="0"
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Serial Numbers (comma-separated)</label>
                <input
                  type="text"
                  value={form.serial_numbers}
                  onChange={(e) => updateForm("serial_numbers", e.target.value)}
                  placeholder="SN001, SN002, ..."
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
              <textarea
                value={form.notes}
                onChange={(e) => updateForm("notes", e.target.value)}
                rows={2}
                placeholder="Any additional notes..."
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex justify-between">
              <button
                onClick={() => setStep(1)}
                className="px-4 py-2 text-sm text-gray-600 hover:text-gray-900"
              >
                Back
              </button>
              <button
                onClick={() => setStep(3)}
                disabled={!form.batch_number || !form.dispatch_qty}
                className="flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50 transition-colors"
              >
                Next: Preview
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-gray-900">QR Preview</h3>
            <p className="text-xs text-gray-500">Preview how the QR label will look. The QR code updates in real-time as you modify details.</p>

            <div className="flex flex-col lg:flex-row gap-6">
              <div className="flex-1">
                <div className="bg-white border-2 border-dashed border-gray-300 rounded-xl p-6 flex flex-col items-center">
                  <QRCodeSVG value={qrPreviewData} size={180} level="M" />
                  <p className="text-[10px] text-gray-400 mt-3 font-mono break-all max-w-[250px] text-center">
                    {qrPreviewData.length > 100 ? qrPreviewData.slice(0, 100) + "..." : qrPreviewData}
                  </p>
                </div>
              </div>

              <div className="flex-1 bg-gray-50 rounded-xl p-4">
                <h4 className="text-xs font-semibold text-gray-700 mb-3 uppercase tracking-wide">Label Data Summary</h4>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between py-1 border-b border-gray-200">
                    <span className="text-gray-500">PO Number</span>
                    <span className="font-medium text-gray-900 font-mono">{po?.po_number || "-"}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-gray-200">
                    <span className="text-gray-500">Item</span>
                    <span className="font-medium text-gray-900">{lineItem?.item_name || lineItem?.item?.item_name || "-"}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-gray-200">
                    <span className="text-gray-500">Batch Number</span>
                    <span className="font-medium text-gray-900 font-mono">{form.batch_number || "-"}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-gray-200">
                    <span className="text-gray-500">Expiry Date</span>
                    <span className="font-medium text-gray-900">{form.expiry_date || "-"}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-gray-200">
                    <span className="text-gray-500">Dispatch Qty</span>
                    <span className="font-medium text-gray-900">{form.dispatch_qty || "-"}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-gray-200">
                    <span className="text-gray-500">Invoice</span>
                    <span className="font-medium text-gray-900 font-mono">{form.invoice_number || "-"}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-gray-200">
                    <span className="text-gray-500">Cartons</span>
                    <span className="font-medium text-gray-900">{form.carton_count || "-"}</span>
                  </div>
                  {form.lot_number && (
                    <div className="flex justify-between py-1 border-b border-gray-200">
                      <span className="text-gray-500">Lot Number</span>
                      <span className="font-medium text-gray-900">{form.lot_number}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-between">
              <button
                onClick={() => setStep(2)}
                className="px-4 py-2 text-sm text-gray-600 hover:text-gray-900"
              >
                Back
              </button>
              <button
                onClick={() => generateMutation.mutate()}
                disabled={generateMutation.isPending}
                className="flex items-center gap-1.5 px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 disabled:opacity-50 transition-colors"
              >
                {generateMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Generating...
                  </>
                ) : (
                  <>
                    <QrCode className="h-4 w-4" />
                    Generate QR Batch
                  </>
                )}
              </button>
            </div>

            {generateMutation.isError && (
              <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg px-3 py-2">
                {(generateMutation.error as Error).message}
              </div>
            )}
          </div>
        )}

        {step === 4 && generatedBatch && (
          <div className="space-y-4">
            <div className="text-center py-4">
              <CheckCircle className="h-12 w-12 text-green-500 mx-auto mb-3" />
              <h3 className="text-lg font-bold text-gray-900">QR Batch Generated!</h3>
              <p className="text-sm text-gray-500 mt-1">
                {generatedBatch.qr_count} QR code{generatedBatch.qr_count !== 1 ? "s" : ""} generated successfully
              </p>
              <p className="text-xs text-gray-400 font-mono mt-1">
                Batch: {generatedBatch.batch_uid}
              </p>
            </div>

            {generatedBatch.qr_codes && generatedBatch.qr_codes.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 max-h-96 overflow-y-auto p-2">
                {generatedBatch.qr_codes.map((qr: any) => {
                  const dataStr = qr.qr_data_string || qr.qrDataString || JSON.stringify(qr.qr_data || qr.qrData || {});
                  const uid = qr.qr_uid || qr.qrUid || "";
                  return (
                    <div key={uid} className="bg-white border border-gray-200 rounded-lg p-3 text-center">
                      <QRCodeSVG value={dataStr} size={100} level="M" />
                      <p className="text-[9px] text-gray-500 font-mono mt-2 truncate">{uid}</p>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <button
                onClick={handleDownloadPdf}
                className="flex items-center justify-center gap-1.5 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors"
              >
                <Download className="h-4 w-4" />
                Download Label PDF
              </button>
              <button
                onClick={handleMarkPrinted}
                className="flex items-center justify-center gap-1.5 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-200 transition-colors"
              >
                <Printer className="h-4 w-4" />
                Mark as Printed
              </button>
              <button
                onClick={() => setLocation("/vendor-portal/dispatch-notes")}
                className="flex items-center justify-center gap-1.5 px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 transition-colors"
              >
                Create Dispatch Note
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
