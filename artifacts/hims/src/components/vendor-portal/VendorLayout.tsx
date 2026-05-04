import { ReactNode, useState } from "react";
import { useLocation } from "wouter";
import { useVendorAuth } from "@/contexts/VendorAuthContext";
import {
  LayoutDashboard, ClipboardList, Truck, User, LogOut, Menu, X, QrCode, Package,
} from "lucide-react";

const navItems = [
  { path: "/vendor-portal", label: "Dashboard", icon: LayoutDashboard },
  { path: "/vendor-portal/purchase-orders", label: "Purchase Orders", icon: ClipboardList },
  { path: "/vendor-portal/dispatch-notes", label: "Dispatch Notes", icon: Truck },
  { path: "/vendor-portal/profile", label: "Profile", icon: User },
];

export function VendorLayout({ children }: { children: ReactNode }) {
  const { user, logout } = useVendorAuth();
  const [location, setLocation] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleNav = (path: string) => {
    setLocation(path);
    setMobileOpen(false);
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b border-gray-200 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-14">
            <div className="flex items-center gap-3">
              <button
                className="lg:hidden p-1.5 rounded-md hover:bg-gray-100"
                onClick={() => setMobileOpen(!mobileOpen)}
              >
                {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
              </button>
              <div className="flex items-center gap-2">
                <div className="bg-blue-600 rounded-lg p-1.5">
                  <Package className="h-4 w-4 text-white" />
                </div>
                <div>
                  <h1 className="text-sm font-bold text-gray-900">Vendor Portal</h1>
                  <p className="text-[10px] text-gray-500 -mt-0.5">{user?.vendor_name}</p>
                </div>
              </div>
            </div>

            <nav className="hidden lg:flex items-center gap-1">
              {navItems.map((item) => {
                const isActive = location === item.path || (item.path !== "/vendor-portal" && location.startsWith(item.path));
                return (
                  <button
                    key={item.path}
                    onClick={() => handleNav(item.path)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                      isActive ? "bg-blue-50 text-blue-700" : "text-gray-600 hover:bg-gray-100"
                    }`}
                  >
                    <item.icon className="h-3.5 w-3.5" />
                    {item.label}
                  </button>
                );
              })}
            </nav>

            <div className="flex items-center gap-3">
              <span className="text-xs text-gray-600 hidden sm:block">{user?.name}</span>
              <button
                onClick={() => logout()}
                className="flex items-center gap-1 px-2 py-1 text-xs text-gray-500 hover:text-red-600 rounded-md hover:bg-red-50 transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Logout</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {mobileOpen && (
        <div className="lg:hidden bg-white border-b border-gray-200 px-4 py-2">
          {navItems.map((item) => {
            const isActive = location === item.path || (item.path !== "/vendor-portal" && location.startsWith(item.path));
            return (
              <button
                key={item.path}
                onClick={() => handleNav(item.path)}
                className={`w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                  isActive ? "bg-blue-50 text-blue-700" : "text-gray-600 hover:bg-gray-100"
                }`}
              >
                <item.icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </div>
      )}

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">{children}</main>
    </div>
  );
}
