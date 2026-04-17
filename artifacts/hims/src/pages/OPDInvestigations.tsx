import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

interface Investigation {
  id: number; test_name: string; test_type: string; urgency: string;
  status: string; result_text: string | null; result_values: any;
  notes: string | null; ordered_at: string; reported_at: string | null;
  payment_status: string; estimated_cost: number;
}

const STATUS_FLOW = ["ordered", "sample_collected", "in_progress", "completed"];
const STATUS_LABELS: Record<string, string> = {
  ordered: "Ordered", sample_collected: "Sample Collected",
  in_progress: "In Progress", completed: "Completed", cancelled: "Cancelled",
};
const STATUS_COLORS: Record<string, string> = {
  ordered: "bg-blue-100 text-blue-700", sample_collected: "bg-yellow-100 text-yellow-700",
  in_progress: "bg-orange-100 text-orange-700", completed: "bg-green-100 text-green-700",
  cancelled: "bg-red-100 text-red-500",
};

interface Props {
  visitId: number;
  visitStatus: string;
  onUpdated: () => void;
}

export default function OPDInvestigations({ visitId, visitStatus, onUpdated }: Props) {
  const [investigations, setInvestigations] = useState<Investigation[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [addMode, setAddMode] = useState(false);
  const [newTests, setNewTests] = useState([{ test_name: "", test_type: "laboratory", urgency: "routine", notes: "", estimated_cost: "" }]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editResult, setEditResult] = useState("");

  const showMsg = (type: "success" | "error", text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 4000);
  };

  const load = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/investigations`, { headers: headers() });
      if (r.ok) setInvestigations(await r.json());
    } catch {}
  }, [visitId]);

  useEffect(() => { load(); }, [load]);

  const handleAddTests = async () => {
    const valid = newTests.filter(t => t.test_name.trim());
    if (!valid.length) return;
    setLoading(true);
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/investigations`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({ tests: valid }),
      });
      if (r.ok) {
        showMsg("success", `${valid.length} investigation(s) ordered. Direct patient to Billing counter for payment.`);
        setAddMode(false);
        setNewTests([{ test_name: "", test_type: "laboratory", urgency: "routine", notes: "", estimated_cost: "" }]);
        load();
        onUpdated();
      } else {
        const d = await r.json();
        showMsg("error", d.error || "Failed to order");
      }
    } catch { showMsg("error", "Network error"); }
    finally { setLoading(false); }
  };

  const advanceStatus = async (inv: Investigation) => {
    const idx = STATUS_FLOW.indexOf(inv.status);
    if (idx < 0 || idx >= STATUS_FLOW.length - 1) return;
    const nextStatus = STATUS_FLOW[idx + 1];
    try {
      const body: any = { status: nextStatus };
      if (nextStatus === "completed" && editingId === inv.id) {
        body.result_text = editResult;
      }
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/investigations/${inv.id}`, {
        method: "PATCH", headers: headers(),
        body: JSON.stringify(body),
      });
      if (r.ok) {
        showMsg("success", `Updated to ${STATUS_LABELS[nextStatus]}`);
        setEditingId(null);
        setEditResult("");
        load();
        onUpdated();
      } else if (r.status === 402) {
        const d = await r.json();
        showMsg("error", d.error || "Payment required. Direct patient to Billing counter.");
      } else {
        const d = await r.json();
        showMsg("error", d.error || "Update failed");
      }
    } catch { showMsg("error", "Network error"); }
  };

  const cancelInv = async (invId: number) => {
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/investigations/${invId}`, {
        method: "PATCH", headers: headers(),
        body: JSON.stringify({ status: "cancelled" }),
      });
      if (r.ok) { showMsg("success", "Investigation cancelled"); load(); onUpdated(); }
    } catch {}
  };

  const saveResult = async (inv: Investigation) => {
    try {
      const r = await authFetch(`${API}/api/opd/visits/${visitId}/investigations/${inv.id}`, {
        method: "PATCH", headers: headers(),
        body: JSON.stringify({ status: "completed", result_text: editResult }),
      });
      if (r.ok) {
        showMsg("success", "Result saved and marked complete");
        setEditingId(null);
        setEditResult("");
        load();
        onUpdated();
      }
    } catch { showMsg("error", "Network error"); }
  };

  const canOrder = ["in_consultation", "consultation_complete", "investigations_pending"].includes(visitStatus);
  const pending = investigations.filter(i => !["completed", "cancelled"].includes(i.status));
  const completed = investigations.filter(i => i.status === "completed");

  return (
    <div className="bg-white border rounded-lg p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h4 className="font-semibold text-gray-900">Investigations</h4>
          <p className="text-xs text-gray-500 mt-0.5">
            {pending.length} pending, {completed.length} completed
          </p>
        </div>
        {canOrder && (
          <button onClick={() => setAddMode(!addMode)}
            className="px-3 py-1.5 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-700">
            {addMode ? "Cancel" : "+ Order Investigation"}
          </button>
        )}
      </div>

      {message && (
        <div className={`mb-3 px-3 py-2 rounded text-sm ${
          message.type === "success" ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"
        }`}>{message.text}</div>
      )}

      {addMode && (
        <div className="mb-4 bg-gray-50 border rounded-lg p-4">
          <h5 className="text-sm font-medium text-gray-700 mb-3">Order New Investigations</h5>
          <div className="grid grid-cols-12 gap-2 mb-2 text-xs text-gray-500 font-medium">
            <div className="col-span-3">Test Name</div>
            <div className="col-span-2">Type</div>
            <div className="col-span-2">Urgency</div>
            <div className="col-span-2">Cost (Rs.)</div>
            <div className="col-span-2">Notes</div>
            <div className="col-span-1"></div>
          </div>
          {newTests.map((t, i) => (
            <div key={i} className="grid grid-cols-12 gap-2 mb-2">
              <input value={t.test_name} onChange={e => {
                const copy = [...newTests]; copy[i].test_name = e.target.value; setNewTests(copy);
              }} placeholder="e.g. CBC, X-Ray Chest"
                className="col-span-3 px-2 py-1.5 border rounded text-sm" />
              <select value={t.test_type} onChange={e => {
                const copy = [...newTests]; copy[i].test_type = e.target.value; setNewTests(copy);
              }} className="col-span-2 px-2 py-1.5 border rounded text-sm">
                <option value="laboratory">Laboratory</option>
                <option value="radiology">Radiology</option>
                <option value="pathology">Pathology</option>
                <option value="cardiology">Cardiology</option>
              </select>
              <select value={t.urgency} onChange={e => {
                const copy = [...newTests]; copy[i].urgency = e.target.value; setNewTests(copy);
              }} className="col-span-2 px-2 py-1.5 border rounded text-sm">
                <option value="routine">Routine</option>
                <option value="urgent">Urgent</option>
                <option value="stat">STAT</option>
              </select>
              <input value={t.estimated_cost} onChange={e => {
                const copy = [...newTests]; copy[i].estimated_cost = e.target.value; setNewTests(copy);
              }} placeholder="0.00" type="number" min="0"
                className="col-span-2 px-2 py-1.5 border rounded text-sm" />
              <input value={t.notes} onChange={e => {
                const copy = [...newTests]; copy[i].notes = e.target.value; setNewTests(copy);
              }} placeholder="Notes" className="col-span-2 px-2 py-1.5 border rounded text-sm" />
              <button onClick={() => setNewTests(newTests.filter((_, j) => j !== i))}
                className="col-span-1 text-red-500 text-sm hover:text-red-700">X</button>
            </div>
          ))}
          <div className="flex gap-2 mt-3">
            <button onClick={() => setNewTests([...newTests, { test_name: "", test_type: "laboratory", urgency: "routine", notes: "", estimated_cost: "" }])}
              className="text-sm text-blue-600 hover:text-blue-700 font-medium">+ Add Row</button>
            <button onClick={handleAddTests} disabled={loading || !newTests.some(t => t.test_name.trim())}
              className="ml-auto px-4 py-1.5 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
              Order {newTests.filter(t => t.test_name.trim()).length} Test(s)
            </button>
          </div>
          <div className="mt-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
            After ordering, direct the patient to the Billing counter for payment before the investigation can proceed.
          </div>
        </div>
      )}

      {investigations.length === 0 ? (
        <div className="text-sm text-gray-400 py-4 text-center">No investigations ordered</div>
      ) : (
        <div className="space-y-2">
          {investigations.map((inv) => {
            const isUnpaid = parseFloat(String(inv.estimated_cost)) > 0 && inv.payment_status !== "paid";
            const canAdvance = !isUnpaid && inv.status !== "completed" && inv.status !== "cancelled";
            return (
              <div key={inv.id} className={`border rounded-lg p-3 ${inv.status === "cancelled" ? "opacity-50" : ""} ${isUnpaid ? "border-amber-300 bg-amber-50/30" : ""}`}>
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm text-gray-900">{inv.test_name}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_COLORS[inv.status] || "bg-gray-100 text-gray-600"}`}>
                      {STATUS_LABELS[inv.status] || inv.status}
                    </span>
                    {inv.urgency === "stat" && <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-medium">STAT</span>}
                    {inv.urgency === "urgent" && <span className="text-xs px-2 py-0.5 rounded-full bg-orange-100 text-orange-700">Urgent</span>}
                    {parseFloat(String(inv.estimated_cost)) > 0 && (
                      <span className={`text-xs px-2 py-0.5 rounded-full ${inv.payment_status === "paid" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                        Rs. {parseFloat(String(inv.estimated_cost)).toLocaleString("en-IN")} - {inv.payment_status === "paid" ? "Paid" : "Unpaid"}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-gray-500 mt-1">
                    {inv.test_type} | Ordered: {new Date(inv.ordered_at).toLocaleString("en-IN")}
                    {inv.reported_at && ` | Reported: ${new Date(inv.reported_at).toLocaleString("en-IN")}`}
                  </div>
                  {inv.notes && <div className="text-xs text-gray-500 mt-1">Notes: {inv.notes}</div>}
                  {isUnpaid && (
                    <div className="mt-2 bg-amber-50 border border-amber-200 rounded px-3 py-2 flex items-center justify-between">
                      <span className="text-xs text-amber-800">Payment required before this investigation can proceed.</span>
                      <a href="/billing" className="text-xs text-blue-600 hover:text-blue-700 font-medium underline ml-2">Go to Billing</a>
                    </div>
                  )}
                  {inv.result_text && (
                    <div className="mt-2 bg-green-50 border border-green-200 rounded p-2 text-sm text-gray-800">
                      <span className="text-xs text-green-700 font-medium">Result: </span>{inv.result_text}
                    </div>
                  )}
                </div>
                <div className="flex gap-1 ml-3">
                  {inv.status === "in_progress" && editingId !== inv.id && inv.payment_status === "paid" && (
                    <button onClick={() => { setEditingId(inv.id); setEditResult(inv.result_text || ""); }}
                      className="px-2 py-1 bg-green-600 text-white rounded text-xs hover:bg-green-700">Enter Result</button>
                  )}
                  {canAdvance && editingId !== inv.id && (
                    <>
                      <button onClick={() => advanceStatus(inv)}
                        className="px-2 py-1 bg-blue-600 text-white rounded text-xs hover:bg-blue-700">
                        {STATUS_LABELS[STATUS_FLOW[STATUS_FLOW.indexOf(inv.status) + 1]] || "Next"}
                      </button>
                      <button onClick={() => cancelInv(inv.id)}
                        className="px-2 py-1 border border-red-200 text-red-600 rounded text-xs hover:bg-red-50">Cancel</button>
                    </>
                  )}
                  {isUnpaid && inv.status !== "cancelled" && editingId !== inv.id && (
                    <button onClick={() => cancelInv(inv.id)}
                      className="px-2 py-1 border border-red-200 text-red-600 rounded text-xs hover:bg-red-50">Cancel</button>
                  )}
                </div>
              </div>
              {editingId === inv.id && (
                <div className="mt-3 border-t pt-3">
                  <textarea value={editResult} onChange={e => setEditResult(e.target.value)}
                    placeholder="Enter investigation result..."
                    className="w-full px-3 py-2 border rounded text-sm" rows={3} />
                  <div className="flex gap-2 mt-2 justify-end">
                    <button onClick={() => { setEditingId(null); setEditResult(""); }}
                      className="px-3 py-1 border rounded text-sm text-gray-700 hover:bg-gray-50">Cancel</button>
                    <button onClick={() => saveResult(inv)}
                      className="px-3 py-1 bg-green-600 text-white rounded text-sm hover:bg-green-700">Save Result & Complete</button>
                  </div>
                </div>
              )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
