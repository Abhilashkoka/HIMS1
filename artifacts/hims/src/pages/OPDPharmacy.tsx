import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

interface PrescriptionItem {
  id: number; drug_name: string; dosage: string | null; frequency: string | null;
  duration: string | null; route: string; quantity_prescribed: number;
  quantity_dispensed: number; instructions: string | null;
  status: string; dispensed_at: string | null;
}

interface Props {
  visitId: number;
  visitStatus: string;
  onUpdated: () => void;
}

export default function OPDPharmacy({ visitId, visitStatus, onUpdated }: Props) {
  const [items, setItems] = useState<PrescriptionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [synced, setSynced] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const showMsg = (type: "success" | "error", text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 4000);
  };

  const load = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/prescriptions`, { headers: headers() });
      if (r.ok) {
        const data = await r.json();
        setItems(data);
        if (data.length > 0) setSynced(true);
      }
    } catch {}
  }, [visitId]);

  useEffect(() => { load(); }, [load]);

  const syncFromConsultation = async () => {
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/prescriptions/sync`, {
        method: "POST", headers: headers(),
      });
      if (r.ok) {
        const data = await r.json();
        setItems(data);
        setSynced(true);
        showMsg("success", `Synced ${data.length} prescription item(s) from consultation`);
      } else {
        const d = await r.json();
        showMsg("error", d.error || "Failed to sync");
      }
    } catch { showMsg("error", "Network error"); }
    finally { setLoading(false); }
  };

  const dispenseItem = async (item: PrescriptionItem) => {
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/prescriptions/${item.id}/dispense`, {
        method: "PATCH", headers: headers(),
        body: JSON.stringify({ quantity_dispensed: item.quantity_prescribed }),
      });
      if (r.ok) {
        const data = await r.json();
        showMsg("success", `${item.drug_name} dispensed`);
        load();
        if (data.all_dispensed) onUpdated();
      }
    } catch { showMsg("error", "Network error"); }
  };

  const dispenseAll = async () => {
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/prescriptions/dispense-all`, {
        method: "POST", headers: headers(),
      });
      if (r.ok) {
        const data = await r.json();
        setItems(data);
        showMsg("success", "All prescriptions dispensed");
        onUpdated();
      }
    } catch { showMsg("error", "Network error"); }
    finally { setLoading(false); }
  };

  const pending = items.filter(i => i.status === "pending");
  const dispensed = items.filter(i => i.status === "dispensed");

  return (
    <div className="bg-white border rounded-lg p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h4 className="font-semibold text-gray-900">Pharmacy / Prescriptions</h4>
          <p className="text-xs text-gray-500 mt-0.5">
            {pending.length} pending, {dispensed.length} dispensed
          </p>
        </div>
        <div className="flex gap-2">
          {!synced && (
            <button onClick={syncFromConsultation} disabled={loading}
              className="px-3 py-1.5 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
              Sync from Consultation
            </button>
          )}
          {pending.length > 0 && (
            <button onClick={dispenseAll} disabled={loading}
              className="px-3 py-1.5 bg-green-600 text-white rounded text-sm font-medium hover:bg-green-700 disabled:opacity-50">
              Dispense All
            </button>
          )}
        </div>
      </div>

      {message && (
        <div className={`mb-3 px-3 py-2 rounded text-sm ${
          message.type === "success" ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"
        }`}>{message.text}</div>
      )}

      {items.length === 0 ? (
        <div className="text-center py-6">
          <p className="text-sm text-gray-400 mb-3">No prescription items found</p>
          {!synced && (
            <button onClick={syncFromConsultation} disabled={loading}
              className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
              Sync Prescriptions from Consultation
            </button>
          )}
        </div>
      ) : (
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-3 py-2 text-left text-xs text-gray-500 font-medium">Drug</th>
              <th className="px-3 py-2 text-left text-xs text-gray-500 font-medium">Dosage</th>
              <th className="px-3 py-2 text-left text-xs text-gray-500 font-medium">Frequency</th>
              <th className="px-3 py-2 text-left text-xs text-gray-500 font-medium">Duration</th>
              <th className="px-3 py-2 text-left text-xs text-gray-500 font-medium">Route</th>
              <th className="px-3 py-2 text-center text-xs text-gray-500 font-medium">Qty</th>
              <th className="px-3 py-2 text-center text-xs text-gray-500 font-medium">Status</th>
              <th className="px-3 py-2 text-right text-xs text-gray-500 font-medium">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {items.map(item => (
              <tr key={item.id} className={item.status === "dispensed" ? "bg-green-50/30" : ""}>
                <td className="px-3 py-2 font-medium text-gray-900">{item.drug_name}</td>
                <td className="px-3 py-2 text-gray-600">{item.dosage || "-"}</td>
                <td className="px-3 py-2 text-gray-600">{item.frequency || "-"}</td>
                <td className="px-3 py-2 text-gray-600">{item.duration || "-"}</td>
                <td className="px-3 py-2 text-gray-600 capitalize">{item.route}</td>
                <td className="px-3 py-2 text-center">
                  {item.status === "dispensed"
                    ? <span className="text-green-700">{item.quantity_dispensed}/{item.quantity_prescribed}</span>
                    : <span>{item.quantity_prescribed}</span>
                  }
                </td>
                <td className="px-3 py-2 text-center">
                  <span className={`text-xs px-2 py-0.5 rounded-full ${
                    item.status === "dispensed" ? "bg-green-100 text-green-700" : "bg-yellow-100 text-yellow-700"
                  }`}>
                    {item.status === "dispensed" ? "Dispensed" : "Pending"}
                  </span>
                </td>
                <td className="px-3 py-2 text-right">
                  {item.status === "pending" && (
                    <button onClick={() => dispenseItem(item)}
                      className="px-2 py-1 bg-green-600 text-white rounded text-xs hover:bg-green-700">
                      Dispense
                    </button>
                  )}
                  {item.status === "dispensed" && item.dispensed_at && (
                    <span className="text-xs text-gray-400">{new Date(item.dispensed_at).toLocaleString("en-IN")}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {items.length > 0 && items.some(i => i.instructions) && (
        <div className="mt-3 border-t pt-3">
          <h5 className="text-xs font-medium text-gray-500 mb-2">Instructions</h5>
          {items.filter(i => i.instructions).map(i => (
            <div key={i.id} className="text-xs text-gray-600 mb-1">
              <span className="font-medium">{i.drug_name}:</span> {i.instructions}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
