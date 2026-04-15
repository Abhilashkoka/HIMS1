import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useVendorAuth, vendorAuthHeaders } from "@/contexts/VendorAuthContext";
import { User, Save, Loader2, Mail, Phone, Building, Shield } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

export default function VendorProfile() {
  const { user } = useVendorAuth();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [saved, setSaved] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ["vendor-profile"],
    queryFn: async () => {
      const res = await fetch(`${API}/vendor-portal/profile`, { headers: vendorAuthHeaders() });
      if (!res.ok) throw new Error("Failed to load profile");
      return res.json();
    },
  });

  useEffect(() => {
    if (data?.profile || data) {
      const p = data.profile || data;
      setName(p.name || user?.name || "");
      setEmail(p.email || user?.email || "");
      setPhone(p.phone || "");
    }
  }, [data, user]);

  const updateMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`${API}/vendor-portal/profile`, {
        method: "PUT",
        headers: vendorAuthHeaders(),
        body: JSON.stringify({ name, phone }),
      });
      if (!res.ok) throw new Error("Failed to update profile");
      return res.json();
    },
    onSuccess: () => {
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    },
  });

  const profile = data?.profile || data || {};

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h2 className="text-lg font-bold text-gray-900">Profile</h2>
        <p className="text-sm text-gray-500">View and update your vendor portal account</p>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <div className="flex items-center gap-4 mb-6 pb-6 border-b border-gray-100">
          <div className="bg-blue-100 rounded-full p-4">
            <User className="h-8 w-8 text-blue-600" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-gray-900">{user?.name || name}</h3>
            <p className="text-sm text-gray-500">{user?.vendor_name}</p>
            <div className="flex items-center gap-1 mt-1">
              <Shield className="h-3 w-3 text-gray-400" />
              <span className="text-xs text-gray-500 capitalize">{user?.role || profile.role || "dispatcher"}</span>
            </div>
          </div>
        </div>

        {isLoading ? (
          <div className="text-center py-8 text-gray-500 text-sm">Loading profile...</div>
        ) : (
          <div className="space-y-4">
            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium text-gray-700 mb-1">
                <User className="h-3.5 w-3.5" />
                Full Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium text-gray-700 mb-1">
                <Mail className="h-3.5 w-3.5" />
                Email
              </label>
              <input
                type="email"
                value={email}
                disabled
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg bg-gray-50 text-gray-500"
              />
              <p className="text-[10px] text-gray-400 mt-1">Email cannot be changed</p>
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium text-gray-700 mb-1">
                <Phone className="h-3.5 w-3.5" />
                Phone
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Phone number"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-medium text-gray-700 mb-1">
                <Building className="h-3.5 w-3.5" />
                Vendor Organization
              </label>
              <input
                type="text"
                value={user?.vendor_name || profile.vendor_name || ""}
                disabled
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg bg-gray-50 text-gray-500"
              />
            </div>

            {updateMutation.isError && (
              <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg px-3 py-2">
                {(updateMutation.error as Error).message}
              </div>
            )}

            {saved && (
              <div className="bg-green-50 border border-green-200 text-green-700 text-xs rounded-lg px-3 py-2 flex items-center gap-1.5">
                <Save className="h-3.5 w-3.5" />
                Profile updated successfully
              </div>
            )}

            <div className="flex justify-end pt-2">
              <button
                onClick={() => updateMutation.mutate()}
                disabled={updateMutation.isPending}
                className="flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50 transition-colors"
              >
                {updateMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Saving...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4" />
                    Save Changes
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {(profile.last_login_at || profile.created_at) && (
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <h3 className="text-sm font-semibold text-gray-900 mb-3">Account Info</h3>
          <div className="grid grid-cols-2 gap-4 text-xs">
            {profile.last_login_at && (
              <div>
                <p className="text-gray-500">Last Login</p>
                <p className="font-medium text-gray-900">{new Date(profile.last_login_at).toLocaleString()}</p>
              </div>
            )}
            {profile.created_at && (
              <div>
                <p className="text-gray-500">Account Created</p>
                <p className="font-medium text-gray-900">{new Date(profile.created_at).toLocaleDateString()}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
