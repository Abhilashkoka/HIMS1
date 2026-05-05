import { authFetch } from "@/lib/authFetch";
import { CheckCircle, XCircle } from "lucide-react";
export const API = import.meta.env.VITE_API_URL || "/api";
export const token = () => localStorage.getItem("hims_access_token") || "";
export const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });

export async function apiFetch(url: string) {
  const res = await authFetch(`${API}${url}`, { headers: headers() });
  if (!res.ok) throw new Error("Failed to fetch");
  return res.json();
}

export async function apiPost(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

export async function apiPatch(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

export async function apiPut(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "PUT", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

export async function apiDelete(url: string) {
  const res = await authFetch(`${API}${url}`, { method: "DELETE", headers: headers() });
  if (!res.ok) throw new Error("Failed");
  return res.json();
}

export const DOSAGE_FORMS = ["tablet", "capsule", "syrup", "injection", "cream", "drops", "inhaler", "patch", "powder", "solution"];
export const SCHEDULE_TYPES = ["OTC", "G", "H", "H1", "X", "narcotic", "psychotropic"];
export const ROUTES = ["oral", "IV", "IM", "SC", "topical", "inhalation", "sublingual", "rectal", "other"];
export const FREQUENCIES = ["OD", "BD", "TDS", "QDS", "SOS", "HS", "STAT", "Q4H", "Q6H", "Q8H", "Q12H", "weekly"];

export const SEVERITY_COLORS: Record<string, string> = {
  mild: "bg-blue-100 text-blue-700",
  moderate: "bg-amber-100 text-amber-700",
  severe: "bg-red-100 text-red-700",
  contraindicated: "bg-red-200 text-red-900",
};

export const ZONE_COLORS: Record<string, string> = {
  ambient: "bg-green-100 text-green-700",
  refrigerated: "bg-blue-100 text-blue-700",
  frozen: "bg-indigo-100 text-indigo-700",
  narcotic_safe: "bg-red-100 text-red-700",
};

export const STATUS_COLORS: Record<string, string> = {
  received: "bg-blue-100 text-blue-700",
  under_verification: "bg-amber-100 text-amber-700",
  verified: "bg-green-100 text-green-700",
  partially_dispensed: "bg-orange-100 text-orange-700",
  fully_dispensed: "bg-emerald-100 text-emerald-800",
  on_hold: "bg-yellow-100 text-yellow-700",
  cancelled: "bg-gray-100 text-gray-600",
};

export function StatCard({ label, value, accent }: { label: string; value: number | string; accent?: string }) {
  return (
    <div className="bg-background border rounded-lg px-4 py-2 text-center min-w-[90px]">
      <div className={`text-lg font-bold ${accent || ""}`}>{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  );
}

export function InfoField({ label, value }: { label: string; value: any }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value || "-"}</div>
    </div>
  );
}

export function FlagBadge({ label, active }: { label: string; active: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded ${active ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>
      {active ? <CheckCircle className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}{label}
    </span>
  );
}
