import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { vendorAuthHeaders } from "@/contexts/VendorAuthContext";
import {
  Search, Filter, Eye, QrCode, ChevronRight, ClipboardList, Package,
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

const STATUS_COLORS: Record<string, string> = {
  approved: "bg-green-100 text-green-700",
  partial_received: "bg-amber-100 text-amber-700",
  complete: "bg-emerald-100 text-emerald-700",
  cancelled: "bg-gray-200 text-gray-600",
  draft: "bg-gray-100 text-gray-700",
  submitted: "bg-blue-100 text-blue-700",
};

export default function VendorPurchaseOrders() {
  const [, setLocation] = useLocation();
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");

  const { data, isLoading } = useQuery({
    queryKey: ["vendor-pos", statusFilter],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      const res = await fetch(`${API}/vendor-portal/purchase-orders?${params}`, { headers: vendorAuthHeaders() });
      if (!res.ok) throw new Error("Failed to load");
      return res.json();
    },
  });

  const orders = (data?.purchase_orders || data || []) as any[];
  const filtered = orders.filter((po: any) => {
    if (!search) return true;
    const s = search.toLowerCase();
    return (
      po.po_number?.toLowerCase().includes(s) ||
      po.hospital_name?.toLowerCase().includes(s)
    );
  });

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-gray-900">Purchase Orders</h2>
          <p className="text-sm text-gray-500">View and manage assigned purchase orders</p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input
            type="text"
            placeholder="Search by PO number..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 text-gray-400" />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="text-sm border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="all">All Statuses</option>
            <option value="approved">Approved</option>
            <option value="partial_received">Partially Received</option>
            <option value="complete">Complete</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>
      </div>

      {isLoading ? (
        <div className="text-center py-12 text-gray-500 text-sm">Loading purchase orders...</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12">
          <ClipboardList className="h-10 w-10 text-gray-300 mx-auto mb-3" />
          <p className="text-sm text-gray-500">No purchase orders found</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((po: any) => (
            <div
              key={po.id}
              className="bg-white rounded-xl border border-gray-200 p-4 hover:shadow-sm transition-shadow cursor-pointer"
              onClick={() => setLocation(`/vendor-portal/purchase-orders/${po.id}`)}
            >
              <div className="flex items-start justify-between">
                <div className="flex items-start gap-3">
                  <div className="bg-blue-50 rounded-lg p-2 mt-0.5">
                    <ClipboardList className="h-4 w-4 text-blue-600" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-gray-900 font-mono">{po.po_number}</p>
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium ${STATUS_COLORS[po.status] || "bg-gray-100 text-gray-700"}`}>
                        {po.status?.replace(/_/g, " ")}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">{po.hospital_name || "Hospital"}</p>
                    <div className="flex items-center gap-4 mt-2 text-xs text-gray-500">
                      <span>Date: {po.po_date || po.created_at?.split("T")[0] || "-"}</span>
                      <span>Items: {po.line_items_count || po.lineItems?.length || "-"}</span>
                      {(po.grand_total || po.total_amount) && (
                        <span>Value: Rs {parseFloat(po.grand_total ?? po.total_amount).toLocaleString()}</span>
                      )}
                    </div>
                  </div>
                </div>
                <ChevronRight className="h-5 w-5 text-gray-300 flex-shrink-0" />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
