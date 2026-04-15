import { useVendorAuth, vendorAuthHeaders } from "@/contexts/VendorAuthContext";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import {
  ClipboardList, QrCode, Truck, TrendingUp, ArrowRight, Package, Clock, CheckCircle,
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

export default function VendorDashboard() {
  const { user } = useVendorAuth();
  const [, setLocation] = useLocation();

  const { data, isLoading } = useQuery({
    queryKey: ["vendor-dashboard"],
    queryFn: async () => {
      const res = await fetch(`${API}/vendor-portal/dashboard`, { headers: vendorAuthHeaders() });
      if (!res.ok) throw new Error("Failed to load dashboard");
      return res.json();
    },
  });

  const stats = data?.stats || {};

  const cards = [
    {
      label: "Open Purchase Orders",
      value: stats.open_purchase_orders ?? 0,
      icon: ClipboardList,
      color: "blue",
      action: () => setLocation("/vendor-portal/purchase-orders"),
    },
    {
      label: "Pending QR Batches",
      value: stats.pending_qr_batches ?? 0,
      icon: QrCode,
      color: "amber",
      action: () => setLocation("/vendor-portal/purchase-orders"),
    },
    {
      label: "Dispatched Today",
      value: stats.dispatched_today ?? 0,
      icon: Truck,
      color: "green",
      action: () => setLocation("/vendor-portal/dispatch-notes"),
    },
  ];

  const colorMap: Record<string, { bg: string; text: string; iconBg: string }> = {
    blue: { bg: "bg-blue-50", text: "text-blue-700", iconBg: "bg-blue-100" },
    amber: { bg: "bg-amber-50", text: "text-amber-700", iconBg: "bg-amber-100" },
    green: { bg: "bg-green-50", text: "text-green-700", iconBg: "bg-green-100" },
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-gray-900">Welcome back, {user?.name}</h2>
        <p className="text-sm text-gray-500 mt-0.5">
          {new Date().toLocaleDateString("en-IN", {
            weekday: "long", year: "numeric", month: "long", day: "numeric",
          })}
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {cards.map((card) => {
          const colors = colorMap[card.color];
          return (
            <button
              key={card.label}
              onClick={card.action}
              className={`${colors.bg} rounded-xl p-5 text-left transition-all hover:shadow-md group`}
            >
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{card.label}</p>
                  <p className={`text-3xl font-bold mt-2 ${colors.text}`}>
                    {isLoading ? "..." : card.value}
                  </p>
                </div>
                <div className={`${colors.iconBg} rounded-lg p-2`}>
                  <card.icon className={`h-5 w-5 ${colors.text}`} />
                </div>
              </div>
              <div className="flex items-center gap-1 mt-3 text-xs text-gray-500 group-hover:text-gray-700">
                <span>View details</span>
                <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-1" />
              </div>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <h3 className="text-sm font-semibold text-gray-900 mb-4">Quick Actions</h3>
          <div className="space-y-2">
            <button
              onClick={() => setLocation("/vendor-portal/purchase-orders")}
              className="w-full flex items-center gap-3 px-4 py-3 rounded-lg border border-gray-200 hover:bg-gray-50 transition-colors text-left"
            >
              <div className="bg-blue-100 rounded-lg p-2">
                <ClipboardList className="h-4 w-4 text-blue-600" />
              </div>
              <div>
                <p className="text-sm font-medium text-gray-900">View Purchase Orders</p>
                <p className="text-xs text-gray-500">See all assigned POs and generate QR labels</p>
              </div>
              <ArrowRight className="h-4 w-4 text-gray-400 ml-auto" />
            </button>

            <button
              onClick={() => setLocation("/vendor-portal/dispatch-notes")}
              className="w-full flex items-center gap-3 px-4 py-3 rounded-lg border border-gray-200 hover:bg-gray-50 transition-colors text-left"
            >
              <div className="bg-green-100 rounded-lg p-2">
                <Truck className="h-4 w-4 text-green-600" />
              </div>
              <div>
                <p className="text-sm font-medium text-gray-900">Create Dispatch Note</p>
                <p className="text-xs text-gray-500">Link QR batches, add vehicle info, upload invoice</p>
              </div>
              <ArrowRight className="h-4 w-4 text-gray-400 ml-auto" />
            </button>

            <button
              onClick={() => setLocation("/vendor-portal/profile")}
              className="w-full flex items-center gap-3 px-4 py-3 rounded-lg border border-gray-200 hover:bg-gray-50 transition-colors text-left"
            >
              <div className="bg-purple-100 rounded-lg p-2">
                <Package className="h-4 w-4 text-purple-600" />
              </div>
              <div>
                <p className="text-sm font-medium text-gray-900">Manage Profile</p>
                <p className="text-xs text-gray-500">Update your contact details and preferences</p>
              </div>
              <ArrowRight className="h-4 w-4 text-gray-400 ml-auto" />
            </button>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <h3 className="text-sm font-semibold text-gray-900 mb-4">Workflow Guide</h3>
          <div className="space-y-3">
            {[
              { step: 1, label: "Receive Purchase Order", desc: "Hospital sends you a PO with item details", icon: ClipboardList, color: "blue" },
              { step: 2, label: "Generate QR Labels", desc: "Fill dispatch details and generate QR-coded labels", icon: QrCode, color: "purple" },
              { step: 3, label: "Print & Apply Labels", desc: "Download PDF labels and apply to packages", icon: Package, color: "amber" },
              { step: 4, label: "Create Dispatch Note", desc: "Link QR batches, add vehicle details, dispatch", icon: Truck, color: "green" },
            ].map((item) => (
              <div key={item.step} className="flex items-start gap-3">
                <div className={`flex-shrink-0 w-7 h-7 rounded-full bg-${item.color}-100 flex items-center justify-center`}>
                  <span className={`text-xs font-bold text-${item.color}-700`}>{item.step}</span>
                </div>
                <div>
                  <p className="text-sm font-medium text-gray-900">{item.label}</p>
                  <p className="text-xs text-gray-500">{item.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
