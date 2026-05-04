import { useState } from "react";
import { useVendorAuth } from "@/contexts/VendorAuthContext";
import { useLocation, useSearch } from "wouter";
import { getSafeVendorRedirectFromSearch } from "@/lib/loginRedirect";
import { Package, Eye, EyeOff, Loader2 } from "lucide-react";

export default function VendorLogin() {
  const { login } = useVendorAuth();
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const redirectAfterLogin = () => {
    const target = getSafeVendorRedirectFromSearch(search);
    if (target) {
      setLocation(target);
      return;
    }
    if (location === "/vendor-portal/login" || location === "/vendor-portal" || location === "") {
      setLocation("/vendor-portal");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    const result = await login(email, password);
    setLoading(false);
    if (result.success) {
      redirectAfterLogin();
    } else {
      setError(result.error || "Login failed");
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-gray-100 px-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          <div className="inline-flex items-center justify-center bg-blue-600 rounded-xl p-3 mb-3">
            <Package className="h-7 w-7 text-white" />
          </div>
          <h1 className="text-xl font-bold text-gray-900">Vendor Portal</h1>
          <p className="text-sm text-gray-500 mt-1">Sign in to manage your orders and deliveries</p>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                placeholder="vendor@company.com"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Password</label>
              <div className="relative">
                <input
                  type={showPw ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  placeholder="Enter your password"
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPw(!showPw)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-blue-600 text-white py-2 rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50 flex items-center justify-center gap-2 transition-colors"
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              {loading ? "Signing in..." : "Sign In"}
            </button>
          </form>

          <div className="mt-4 text-center">
            <button
              onClick={() => setLocation("/vendor-portal/accept-invite")}
              className="text-xs text-blue-600 hover:text-blue-800"
            >
              Have an invite? Set up your account
            </button>
          </div>

          <div className="mt-4 pt-4 border-t">
            <p className="text-[10px] text-gray-400 text-center mb-2">Demo Credentials</p>
            <button
              type="button"
              onClick={() => { setEmail("rajesh@medsupply.in"); setPassword("vendor123"); }}
              className="w-full bg-gray-50 rounded-lg p-2 text-left hover:bg-gray-100 transition-colors"
            >
              <p className="text-xs font-medium text-gray-700">Vendor Admin - MedSupply India</p>
              <p className="text-[10px] text-gray-500">rajesh@medsupply.in / vendor123</p>
            </button>
          </div>
        </div>

        <div className="text-center mt-4">
          <button
            onClick={() => setLocation("/")}
            className="text-[10px] text-blue-600 hover:text-blue-800"
          >
            Staff Login
          </button>
        </div>

        <p className="text-center text-[10px] text-gray-400 mt-2">
          Hospital Information Management System
        </p>
      </div>
    </div>
  );
}
