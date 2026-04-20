import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useParams } from "wouter";
import { vendorAuthHeaders } from "@/contexts/VendorAuthContext";
import {
  ArrowLeft, QrCode, Package, ClipboardList, CheckCircle, Clock,
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

const STATUS_COLORS: Record<string, string> = {
  approved: "bg-green-100 text-green-700",
  partial_received: "bg-amber-100 text-amber-700",
  complete: "bg-emerald-100 text-emerald-700",
  cancelled: "bg-gray-200 text-gray-600",
  draft: "bg-gray-100 text-gray-700",
};

export default function VendorPODetail() {
  const { poId } = useParams<{ poId: string }>();
  const [, setLocation] = useLocation();

  const { data, isLoading } = useQuery({
    queryKey: ["vendor-po-detail", poId],
    queryFn: async () => {
      const res = await fetch(`${API}/vendor-portal/purchase-orders/${poId}`, { headers: vendorAuthHeaders() });
      if (!res.ok) throw new Error("Failed to load");
      return res.json();
    },
  });

  const po = data?.purchase_order || data || {};
  const lineItems = po.lineItems || po.line_items || [];

  if (isLoading) {
    return <div className="text-center py-12 text-gray-500 text-sm">Loading PO details...</div>;
  }

  return (
    <div className="space-y-5">
      <button
        onClick={() => setLocation("/vendor-portal/purchase-orders")}
        className="flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-900"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Purchase Orders
      </button>

      <div className="bg-white rounded-xl border border-gray-200 p-5">
        <div className="flex items-start justify-between mb-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-gray-900 font-mono">{po.po_number}</h2>
              <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[po.status] || "bg-gray-100 text-gray-700"}`}>
                {po.status?.replace(/_/g, " ")}
              </span>
            </div>
            <p className="text-sm text-gray-500 mt-0.5">{po.hospital_name || "Hospital"}</p>
          </div>
          {(po.grand_total || po.total_amount) && (
            <div className="text-right">
              <p className="text-xs text-gray-500">Grand Total {po.gst_amount ? "(incl. GST)" : ""}</p>
              <p className="text-lg font-bold text-gray-900">
                Rs {parseFloat(po.grand_total ?? po.total_amount).toLocaleString()}
              </p>
              {po.gst_amount && parseFloat(po.gst_amount) > 0 && (
                <p className="text-[10px] text-gray-400 mt-0.5">
                  Subtotal Rs {parseFloat(po.total_amount).toLocaleString()} + GST Rs {parseFloat(po.gst_amount).toLocaleString()}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <p className="text-gray-500">PO Date</p>
            <p className="font-medium text-gray-900">{po.po_date || "-"}</p>
          </div>
          <div>
            <p className="text-gray-500">Expected Delivery</p>
            <p className="font-medium text-gray-900">{po.expected_delivery_date || "-"}</p>
          </div>
          <div>
            <p className="text-gray-500">Payment Terms</p>
            <p className="font-medium text-gray-900">{po.payment_terms || "-"}</p>
          </div>
          <div>
            <p className="text-gray-500">Delivery Location</p>
            <p className="font-medium text-gray-900">{po.delivery_location || po.branch_name || "-"}</p>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="px-5 py-3 border-b border-gray-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-900">Line Items</h3>
          <span className="text-xs text-gray-500">{lineItems.length} items</span>
        </div>

        {lineItems.length === 0 ? (
          <div className="p-8 text-center">
            <Package className="h-8 w-8 text-gray-300 mx-auto mb-2" />
            <p className="text-sm text-gray-500">No line items found</p>
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {lineItems.map((item: any, idx: number) => (
              <div key={item.id || idx} className="px-5 py-3 hover:bg-gray-50">
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium text-gray-900">{item.item_name || item.item?.item_name || "Item"}</p>
                      {item.item_code && (
                        <span className="text-[10px] font-mono text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded">{item.item_code || item.item?.item_code}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-4 mt-1 text-xs text-gray-500">
                      <span>Ordered: <strong className="text-gray-700">{item.quantity || item.ordered_qty}</strong></span>
                      <span>Received: <strong className="text-gray-700">{item.received_qty || 0}</strong></span>
                      <span>Unit: {item.uom || item.unit || "-"}</span>
                      {item.unit_price && <span>Price: Rs {parseFloat(item.unit_price).toLocaleString()}</span>}
                    </div>
                  </div>
                  <button
                    onClick={() => setLocation(`/vendor-portal/qr-generator/${poId}/${item.id}`)}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 text-blue-700 rounded-lg text-xs font-medium hover:bg-blue-100 transition-colors flex-shrink-0"
                  >
                    <QrCode className="h-3.5 w-3.5" />
                    Generate QR
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {po.notes && (
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <h3 className="text-sm font-semibold text-gray-900 mb-2">Notes</h3>
          <p className="text-sm text-gray-600">{po.notes}</p>
        </div>
      )}
    </div>
  );
}
