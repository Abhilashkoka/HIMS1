import { useState, useEffect, useCallback } from "react";
import OPDNurseAssessment from "./OPDNurseAssessment";
import OPDConsultation from "./OPDConsultation";
import OPDInvestigations from "./OPDInvestigations";
import OPDPharmacy from "./OPDPharmacy";
import OPDDischarge from "./OPDDischarge";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

type SubTab = "today" | "checkin" | "billing_queue" | "detail";

interface Visit {
  id: number; visit_number: string; patient_id: number; doctor_id: number; appointment_id: number;
  visit_date: string; visit_status: string; billing_status: string; visit_type: string;
  consultation_fees: string; total_billed: string; total_paid: string;
  patient_name: string; patient_uhid: string; patient_phone: string;
  doctor_name: string; appointment_number: string; token_number: number;
  chief_complaint: string; notes: string; billing_items?: any[]; payments?: any[];
  date_of_birth?: string; gender?: string; blood_group?: string; specialization?: string;
}

interface CheckinItem {
  appointment_id: number; appointment_number: string; token_number: number;
  slot_start: string; slot_end: string; appointment_type: string; consultation_fees: string;
  patient_id: number; doctor_id: number; department_id: number;
  patient_name: string; patient_uhid: string; patient_phone: string; doctor_name: string;
}

interface Stats {
  total: string; unpaid: string; paid: string; nurse_assessed: string;
  in_consultation: string; consultation_complete: string; visit_complete: string;
  cancelled: string; total_collected: string;
}

const STATUS_LABELS: Record<string, string> = {
  registered_unpaid: "Awaiting Billing Counter",
  registered_paid: "Paid - Awaiting Nurse",
  nurse_assessed: "Nurse Assessed",
  in_consultation: "With Doctor",
  consultation_complete: "Consultation Done",
  investigations_pending: "Investigations Pending",
  prescription_collected: "Rx Collected",
  visit_complete: "Complete",
  cancelled: "Cancelled",
};

const STATUS_COLORS: Record<string, string> = {
  registered_unpaid: "bg-red-100 text-red-700",
  registered_paid: "bg-blue-100 text-blue-700",
  nurse_assessed: "bg-indigo-100 text-indigo-700",
  in_consultation: "bg-yellow-100 text-yellow-700",
  consultation_complete: "bg-green-100 text-green-700",
  investigations_pending: "bg-orange-100 text-orange-700",
  prescription_collected: "bg-teal-100 text-teal-700",
  visit_complete: "bg-gray-100 text-gray-600",
  cancelled: "bg-red-50 text-red-500",
};

const WORKFLOW_STEPS = [
  { key: "registered_unpaid", label: "Registration", short: "Reg" },
  { key: "registered_paid", label: "Billing Counter", short: "Bill" },
  { key: "nurse_assessed", label: "Nurse Triage", short: "Nurse" },
  { key: "in_consultation", label: "Doctor", short: "Dr" },
  { key: "consultation_complete", label: "Done", short: "Done" },
];

function WorkflowProgress({ status }: { status: string }) {
  const stepOrder = WORKFLOW_STEPS.map(s => s.key);
  const currentIdx = stepOrder.indexOf(status);
  const effectiveIdx = currentIdx >= 0 ? currentIdx : (
    status === "investigations_pending" || status === "prescription_collected" || status === "visit_complete" ? 4 : -1
  );

  return (
    <div className="flex items-center gap-0.5 w-full">
      {WORKFLOW_STEPS.map((step, idx) => {
        const isCompleted = idx < effectiveIdx;
        const isCurrent = idx === effectiveIdx;
        const isPending = idx > effectiveIdx;
        return (
          <div key={step.key} className="flex items-center flex-1">
            <div className="flex flex-col items-center flex-1">
              <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-semibold ${
                isCompleted ? "bg-green-500 text-white" :
                isCurrent ? (step.key === "registered_unpaid" ? "bg-red-500 text-white ring-2 ring-red-200" : "bg-blue-600 text-white ring-2 ring-blue-200") :
                "bg-gray-200 text-gray-400"
              }`}>
                {isCompleted ? "\u2713" : idx + 1}
              </div>
              <span className={`text-[10px] mt-1 text-center leading-tight ${
                isCurrent ? "font-semibold text-gray-900" : isCompleted ? "text-green-600" : "text-gray-400"
              }`}>{step.short}</span>
            </div>
            {idx < WORKFLOW_STEPS.length - 1 && (
              <div className={`h-0.5 flex-1 min-w-3 mt-[-12px] ${isCompleted ? "bg-green-400" : "bg-gray-200"}`} />
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function OPDVisits() {
  const [subTab, setSubTab] = useState<SubTab>("today");
  const [visits, setVisits] = useState<Visit[]>([]);
  const [billingQueueVisits, setBillingQueueVisits] = useState<Visit[]>([]);
  const [checkinList, setCheckinList] = useState<CheckinItem[]>([]);
  const [selectedVisit, setSelectedVisit] = useState<Visit | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [filterDate, setFilterDate] = useState(new Date().toISOString().slice(0, 10));
  const [filterStatus, setFilterStatus] = useState("");
  const [filterDoctor, setFilterDoctor] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [paymentModal, setPaymentModal] = useState(false);
  const [paymentForm, setPaymentForm] = useState({ mode: "cash", amount: "", reference: "" });
  const [addItemModal, setAddItemModal] = useState(false);
  const [itemForm, setItemForm] = useState({ item_type: "procedure", item_name: "", unit_price: "", quantity: "1" });
  const [checkinNote, setCheckinNote] = useState("");
  const [pendingPaymentVisitId, setPendingPaymentVisitId] = useState<number | null>(null);

  const showMessage = (type: "success" | "error", text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 4000);
  };

  const loadVisits = useCallback(async () => {
    setLoading(true);
    try {
      let url = `${API}/api/opd/visits?date=${filterDate}`;
      if (filterStatus) url += `&visit_status=${filterStatus}`;
      if (filterDoctor) url += `&doctor_id=${filterDoctor}`;
      const r = await fetch(url, { headers: headers() });
      if (r.ok) setVisits(await r.json());
    } catch {} finally { setLoading(false); }
  }, [filterDate, filterStatus, filterDoctor]);

  const loadStats = useCallback(async () => {
    try {
      const r = await fetch(`${API}/api/opd/visits/stats?date=${filterDate}`, { headers: headers() });
      if (r.ok) setStats(await r.json());
    } catch {}
  }, [filterDate]);

  const loadCheckinList = useCallback(async () => {
    try {
      const r = await fetch(`${API}/api/opd/visits/checkin-ready?date=${filterDate}`, { headers: headers() });
      if (r.ok) setCheckinList(await r.json());
    } catch {}
  }, [filterDate]);

  const loadBillingQueue = useCallback(async () => {
    try {
      const r = await fetch(`${API}/api/opd/visits?date=${filterDate}&visit_status=registered_unpaid`, { headers: headers() });
      if (r.ok) setBillingQueueVisits(await r.json());
    } catch {}
  }, [filterDate]);

  const loadVisitDetail = useCallback(async (id: number, openPayment?: boolean) => {
    try {
      const r = await fetch(`${API}/api/opd/visits/${id}`, { headers: headers() });
      if (r.ok) {
        const visit = await r.json();
        setSelectedVisit(visit);
        setSubTab("detail");
        if (openPayment) {
          const due = parseFloat(visit.total_billed || "0") - parseFloat(visit.total_paid || "0");
          setPaymentForm({ mode: "cash", amount: due > 0 ? String(due) : "", reference: "" });
          setPaymentModal(true);
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  useEffect(() => {
    if (subTab === "today") { loadVisits(); loadStats(); }
    if (subTab === "checkin") loadCheckinList();
    if (subTab === "billing_queue") { loadBillingQueue(); loadStats(); }
  }, [subTab, loadVisits, loadStats, loadCheckinList, loadBillingQueue]);

  const handleCheckin = async (item: CheckinItem) => {
    setLoading(true);
    try {
      const r = await fetch(`${API}/api/opd/visits/register`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          appointment_id: item.appointment_id, patient_id: item.patient_id,
          doctor_id: item.doctor_id, department_id: item.department_id,
          chief_complaint: checkinNote, visit_type: item.appointment_type === "follow_up" ? "follow_up" : "new",
        }),
      });
      const data = await r.json();
      if (r.ok) {
        showMessage("success", `Visit registered: ${data.visit_number}. Direct patient to Billing Counter for payment.`);
        setCheckinNote("");
        loadCheckinList();
        loadVisitDetail(data.id);
      } else {
        showMessage("error", data.error || "Registration failed");
      }
    } catch { showMessage("error", "Network error"); }
    finally { setLoading(false); }
  };

  const handlePayment = async () => {
    if (!selectedVisit || !paymentForm.amount) return;
    try {
      const r = await fetch(`${API}/api/opd/visits/${selectedVisit.id}/payments`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          payment_mode: paymentForm.mode,
          amount: parseFloat(paymentForm.amount),
          reference_number: paymentForm.reference || undefined,
        }),
      });
      const data = await r.json();
      if (r.ok) {
        showMessage("success", `Payment of Rs. ${paymentForm.amount} received. Receipt: ${data.payment.receipt_number}. Patient may proceed to Nurse Triage.`);
        setPaymentModal(false);
        setPaymentForm({ mode: "cash", amount: "", reference: "" });
        loadVisitDetail(selectedVisit.id);
        loadStats();
        loadBillingQueue();
      } else {
        showMessage("error", data.error || "Payment failed");
      }
    } catch { showMessage("error", "Network error"); }
  };

  const handleStatusChange = async (status: string) => {
    if (!selectedVisit) return;
    try {
      const r = await fetch(`${API}/api/opd/visits/${selectedVisit.id}/status`, {
        method: "PATCH", headers: headers(),
        body: JSON.stringify({ status }),
      });
      const data = await r.json();
      if (r.ok) {
        showMessage("success", `Status updated to: ${STATUS_LABELS[status] || status}`);
        loadVisitDetail(selectedVisit.id);
        loadStats();
      } else if (r.status === 402) {
        showMessage("error", `Payment required at Billing Counter before proceeding. Balance due: Rs. ${data.balance_due}`);
        setPaymentForm({ ...paymentForm, amount: String(data.balance_due) });
        setPaymentModal(true);
      } else {
        showMessage("error", data.error || "Status update failed");
      }
    } catch { showMessage("error", "Network error"); }
  };

  const handleAddBillingItem = async () => {
    if (!selectedVisit || !itemForm.item_name || !itemForm.unit_price) return;
    try {
      const r = await fetch(`${API}/api/opd/visits/${selectedVisit.id}/billing-items`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          item_type: itemForm.item_type, item_name: itemForm.item_name,
          unit_price: parseFloat(itemForm.unit_price), quantity: parseInt(itemForm.quantity) || 1,
        }),
      });
      if (r.ok) {
        showMessage("success", "Billing item added");
        setAddItemModal(false);
        setItemForm({ item_type: "procedure", item_name: "", unit_price: "", quantity: "1" });
        loadVisitDetail(selectedVisit.id);
      } else {
        const data = await r.json();
        showMessage("error", data.error || "Failed to add item");
      }
    } catch { showMessage("error", "Network error"); }
  };

  const handleRemoveBillingItem = async (itemId: number) => {
    if (!selectedVisit) return;
    try {
      const r = await fetch(`${API}/api/opd/visits/${selectedVisit.id}/billing-items/${itemId}`, {
        method: "DELETE", headers: headers(),
      });
      if (r.ok) {
        showMessage("success", "Item cancelled");
        loadVisitDetail(selectedVisit.id);
      }
    } catch {}
  };

  const getNextActions = (visit: Visit): { label: string; status: string; variant: string; icon: string }[] => {
    const due = parseFloat(visit.total_billed || "0") - parseFloat(visit.total_paid || "0");
    const map: Record<string, { label: string; status: string; variant: string; icon: string }[]> = {
      registered_unpaid: [
        { label: `Collect Payment (Rs. ${due > 0 ? due.toLocaleString("en-IN") : "0"})`, status: "_pay", variant: "bg-green-600 text-white", icon: "Rs." },
      ],
      registered_paid: [{ label: "Send to Nurse Triage", status: "nurse_assessed", variant: "bg-indigo-600 text-white", icon: "\u2192" }],
      nurse_assessed: [{ label: "Enter Doctor Chamber", status: "in_consultation", variant: "bg-yellow-600 text-white", icon: "\u2192" }],
      in_consultation: [{ label: "Complete Consultation", status: "consultation_complete", variant: "bg-green-600 text-white", icon: "\u2713" }],
      consultation_complete: [
        { label: "Pending Investigations", status: "investigations_pending", variant: "bg-orange-500 text-white", icon: "\u2192" },
      ],
      investigations_pending: [],
      prescription_collected: [],
    };
    return map[visit.visit_status] || [];
  };

  const billingQueueCount = stats ? parseInt(stats.unpaid || "0") : 0;

  const subTabs: { id: SubTab; label: string; count?: number }[] = [
    { id: "today", label: "Today's Visits" },
    { id: "billing_queue", label: "Billing Counter Queue", count: billingQueueCount || undefined },
    { id: "checkin", label: "Check-in" },
  ];

  return (
    <div>
      {message && (
        <div className={`mb-4 px-4 py-3 rounded text-sm font-medium ${
          message.type === "success" ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"
        }`}>{message.text}</div>
      )}

      <div className="flex gap-1 mb-6 border-b">
        {subTabs.map(t => (
          <button key={t.id} onClick={() => { setSubTab(t.id); setSelectedVisit(null); }}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-2 ${
              subTab === t.id ? "border-blue-600 text-blue-600" : "border-transparent text-gray-500 hover:text-gray-700"
            }`}>
            {t.label}
            {t.count && t.count > 0 && (
              <span className="bg-red-500 text-white text-xs rounded-full px-1.5 py-0.5 min-w-[20px] text-center">{t.count}</span>
            )}
          </button>
        ))}
        {selectedVisit && (
          <button className="px-4 py-2.5 text-sm font-medium border-b-2 border-blue-600 text-blue-600">
            Visit Detail
          </button>
        )}
      </div>

      {subTab === "today" && !selectedVisit && (
        <div>
          {stats && (
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3 mb-6">
              {[
                { label: "Total Visits", value: stats.total, color: "bg-white" },
                { label: "At Billing Counter", value: stats.unpaid, color: "bg-red-50", highlight: parseInt(stats.unpaid) > 0 },
                { label: "Paid - In Queue", value: stats.paid, color: "bg-blue-50" },
                { label: "With Doctor", value: stats.in_consultation, color: "bg-yellow-50" },
                { label: "Completed", value: stats.visit_complete, color: "bg-green-50" },
              ].map(s => (
                <div key={s.label} className={`${s.color} border rounded-lg p-4 ${s.highlight ? "border-red-300 ring-1 ring-red-100" : ""}`}>
                  <div className="text-2xl font-semibold text-gray-900">{s.value}</div>
                  <div className="text-xs text-gray-500 mt-1">{s.label}</div>
                </div>
              ))}
              <div className="bg-emerald-50 border rounded-lg p-4">
                <div className="text-2xl font-semibold text-emerald-700">
                  Rs. {parseFloat(stats.total_collected).toLocaleString("en-IN")}
                </div>
                <div className="text-xs text-gray-500 mt-1">Total Collected</div>
              </div>
            </div>
          )}

          <div className="bg-white border rounded-lg">
            <div className="p-4 border-b flex flex-wrap gap-3 items-end">
              <div>
                <label className="block text-xs text-gray-500 mb-1">Date</label>
                <input type="date" value={filterDate} onChange={e => setFilterDate(e.target.value)}
                  className="border rounded px-3 py-1.5 text-sm" />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Status</label>
                <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)}
                  className="border rounded px-3 py-1.5 text-sm">
                  <option value="">All</option>
                  {Object.entries(STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <button onClick={() => { loadVisits(); loadStats(); }}
                className="px-4 py-1.5 bg-gray-100 border rounded text-sm hover:bg-gray-200">Refresh</button>
            </div>

            {loading ? (
              <div className="p-8 text-center text-gray-400">Loading...</div>
            ) : visits.length === 0 ? (
              <div className="p-8 text-center text-gray-400">No visits found for this date</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium text-gray-500">Visit #</th>
                      <th className="px-4 py-3 font-medium text-gray-500">Token</th>
                      <th className="px-4 py-3 font-medium text-gray-500">Patient</th>
                      <th className="px-4 py-3 font-medium text-gray-500">Doctor</th>
                      <th className="px-4 py-3 font-medium text-gray-500">Progress</th>
                      <th className="px-4 py-3 font-medium text-gray-500">Payment</th>
                      <th className="px-4 py-3 font-medium text-gray-500">Amount</th>
                      <th className="px-4 py-3 font-medium text-gray-500">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {visits.map(v => {
                      const isUnpaid = v.visit_status === "registered_unpaid";
                      return (
                        <tr key={v.id} className={`hover:bg-gray-50 cursor-pointer ${isUnpaid ? "bg-red-50/40" : ""}`} onClick={() => loadVisitDetail(v.id)}>
                          <td className="px-4 py-3 font-mono text-xs">{v.visit_number}</td>
                          <td className="px-4 py-3">
                            {v.token_number && <span className="bg-gray-100 px-2 py-0.5 rounded text-xs font-medium">#{v.token_number}</span>}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-medium text-gray-900">{v.patient_name}</div>
                            <div className="text-xs text-gray-400">{v.patient_uhid}</div>
                          </td>
                          <td className="px-4 py-3 text-gray-600">{v.doctor_name}</td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[v.visit_status] || "bg-gray-100"}`}>
                              {STATUS_LABELS[v.visit_status] || v.visit_status}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            {isUnpaid ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700">
                                UNPAID
                              </span>
                            ) : (
                              <span className={`text-xs font-medium ${
                                v.billing_status === "paid" ? "text-green-600" : v.billing_status === "partial" ? "text-yellow-600" : "text-red-600"
                              }`}>{v.billing_status?.toUpperCase()}</span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-medium">Rs. {parseFloat(v.total_billed || "0").toLocaleString("en-IN")}</td>
                          <td className="px-4 py-3">
                            {isUnpaid ? (
                              <button className="px-3 py-1 bg-green-600 text-white rounded text-xs font-medium hover:bg-green-700"
                                onClick={e => { e.stopPropagation(); loadVisitDetail(v.id); }}>
                                Collect Payment
                              </button>
                            ) : (
                              <button className="text-blue-600 hover:underline text-xs" onClick={e => { e.stopPropagation(); loadVisitDetail(v.id); }}>
                                View
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === "billing_queue" && !selectedVisit && (
        <div>
          <div className="mb-4 bg-amber-50 border border-amber-200 rounded-lg p-4">
            <div className="flex items-start gap-3">
              <div className="text-amber-600 text-lg font-bold mt-0.5">Rs.</div>
              <div>
                <h4 className="font-semibold text-amber-800">Billing Counter Queue</h4>
                <p className="text-sm text-amber-700 mt-1">
                  These patients have been registered but have NOT paid their consultation fees yet.
                  Payment must be collected at the billing counter before the patient can proceed to the nurse for triage.
                </p>
              </div>
            </div>
          </div>

          {billingQueueVisits.length === 0 ? (
            <div className="bg-white border rounded-lg p-8 text-center text-gray-400">
              No patients awaiting payment. All registered patients have been billed.
            </div>
          ) : (
            <div className="grid gap-3">
              {billingQueueVisits.map(v => {
                const due = parseFloat(v.total_billed || "0") - parseFloat(v.total_paid || "0");
                return (
                  <div key={v.id} className="bg-white border border-red-200 rounded-lg p-4">
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <div className="flex items-center gap-3 mb-2">
                          {v.token_number && (
                            <span className="bg-gray-800 text-white px-2.5 py-0.5 rounded text-sm font-medium">
                              #{v.token_number}
                            </span>
                          )}
                          <span className="font-medium text-gray-900">{v.patient_name}</span>
                          <span className="text-xs text-gray-400 font-mono">{v.patient_uhid}</span>
                          <span className="px-2 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700">
                            PAYMENT PENDING
                          </span>
                        </div>
                        <div className="text-sm text-gray-500 flex flex-wrap gap-4">
                          <span>Dr. {v.doctor_name}</span>
                          <span className="font-mono text-xs">{v.visit_number}</span>
                          <span className="capitalize">{v.visit_type?.replace("_", " ")}</span>
                        </div>
                        {v.chief_complaint && <div className="text-xs text-gray-400 mt-1">Complaint: {v.chief_complaint}</div>}
                      </div>
                      <div className="flex items-center gap-3 ml-4">
                        <div className="text-right">
                          <div className="text-xs text-gray-500">Amount Due</div>
                          <div className="text-lg font-bold text-red-600">Rs. {due.toLocaleString("en-IN")}</div>
                        </div>
                        <button onClick={() => loadVisitDetail(v.id, true)}
                          className="px-5 py-2 bg-green-600 text-white rounded text-sm font-medium hover:bg-green-700 whitespace-nowrap">
                          Collect Payment
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === "checkin" && !selectedVisit && (
        <div>
          <div className="mb-4 bg-blue-50 border border-blue-200 rounded-lg p-4">
            <div className="flex items-start gap-3">
              <div className="text-blue-600 text-lg font-bold mt-0.5">1</div>
              <div>
                <h4 className="font-semibold text-blue-800">Step 1: Check-in</h4>
                <p className="text-sm text-blue-700 mt-1">
                  Check in the patient to create a visit record. After check-in, the patient must go to the
                  Billing Counter to pay the consultation fee before seeing the nurse or doctor.
                </p>
              </div>
            </div>
          </div>

          <div className="mb-4 flex items-center gap-3">
            <label className="text-sm text-gray-500">Date:</label>
            <input type="date" value={filterDate} onChange={e => setFilterDate(e.target.value)}
              className="border rounded px-3 py-1.5 text-sm" />
            <button onClick={loadCheckinList} className="px-4 py-1.5 bg-gray-100 border rounded text-sm hover:bg-gray-200">Refresh</button>
          </div>

          {checkinList.length === 0 ? (
            <div className="bg-white border rounded-lg p-8 text-center text-gray-400">
              No appointments ready for check-in
            </div>
          ) : (
            <div className="grid gap-3">
              {checkinList.map(item => (
                <div key={item.appointment_id} className="bg-white border rounded-lg p-4">
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      <div className="flex items-center gap-3 mb-2">
                        <span className="bg-gray-800 text-white px-2.5 py-0.5 rounded text-sm font-medium">
                          #{item.token_number}
                        </span>
                        <span className="font-medium text-gray-900">{item.patient_name}</span>
                        <span className="text-xs text-gray-400 font-mono">{item.patient_uhid}</span>
                      </div>
                      <div className="text-sm text-gray-500 flex flex-wrap gap-4">
                        <span>Dr. {item.doctor_name}</span>
                        <span>{item.slot_start?.slice(0, 5)} - {item.slot_end?.slice(0, 5)}</span>
                        <span>{item.appointment_number}</span>
                        <span className="capitalize">{item.appointment_type?.replace("_", " ")}</span>
                      </div>
                      {item.patient_phone && <div className="text-xs text-gray-400 mt-1">{item.patient_phone}</div>}
                    </div>
                    <div className="flex items-center gap-3 ml-4">
                      <div className="text-right">
                        <div className="text-xs text-gray-500">Consultation Fee</div>
                        <div className="text-sm font-semibold text-gray-700">Rs. {parseFloat(item.consultation_fees || "0").toLocaleString("en-IN")}</div>
                      </div>
                      <div className="flex flex-col gap-2">
                        <input type="text" placeholder="Chief complaint (optional)"
                          value={checkinNote} onChange={e => setCheckinNote(e.target.value)}
                          className="border rounded px-3 py-1.5 text-sm w-48" />
                        <button onClick={() => handleCheckin(item)} disabled={loading}
                          className="px-4 py-1.5 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap">
                          Check In
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "detail" && selectedVisit && (
        <div>
          <button onClick={() => { setSelectedVisit(null); setSubTab("today"); loadVisits(); loadStats(); }}
            className="mb-4 text-sm text-gray-500 hover:text-gray-700 flex items-center gap-1">
            &larr; Back to Visits
          </button>

          {selectedVisit.visit_status === "registered_unpaid" && (
            <div className="mb-4 bg-red-50 border border-red-200 rounded-lg p-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="font-semibold text-red-800">Payment Required at Billing Counter</h4>
                  <p className="text-sm text-red-700 mt-1">
                    This patient must pay the consultation fee at the billing counter before proceeding to the nurse or doctor.
                  </p>
                </div>
                <button onClick={() => {
                  const due = parseFloat(selectedVisit.total_billed || "0") - parseFloat(selectedVisit.total_paid || "0");
                  setPaymentForm({ mode: "cash", amount: due > 0 ? String(due) : "", reference: "" });
                  setPaymentModal(true);
                }}
                  className="px-5 py-2 bg-green-600 text-white rounded text-sm font-semibold hover:bg-green-700 whitespace-nowrap">
                  Collect Payment Now
                </button>
              </div>
            </div>
          )}

          <div className="mb-4 bg-white border rounded-lg p-4">
            <div className="text-xs text-gray-500 mb-2 font-medium">Patient Journey</div>
            <WorkflowProgress status={selectedVisit.visit_status} />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 space-y-4">
              <div className="bg-white border rounded-lg p-5">
                <div className="flex items-start justify-between mb-4">
                  <div>
                    <h3 className="text-lg font-semibold text-gray-900">{selectedVisit.visit_number}</h3>
                    <div className="text-sm text-gray-500 mt-1">
                      {selectedVisit.appointment_number && `Appointment: ${selectedVisit.appointment_number}`}
                      {selectedVisit.token_number && ` | Token #${selectedVisit.token_number}`}
                    </div>
                  </div>
                  <span className={`px-3 py-1 rounded text-sm font-medium ${STATUS_COLORS[selectedVisit.visit_status] || "bg-gray-100"}`}>
                    {STATUS_LABELS[selectedVisit.visit_status] || selectedVisit.visit_status}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <div className="text-gray-400 text-xs mb-1">Patient</div>
                    <div className="font-medium">{selectedVisit.patient_name}</div>
                    <div className="text-xs text-gray-400">{selectedVisit.patient_uhid}</div>
                    {selectedVisit.gender && <div className="text-xs text-gray-400 capitalize">{selectedVisit.gender} {selectedVisit.blood_group && `| ${selectedVisit.blood_group}`}</div>}
                  </div>
                  <div>
                    <div className="text-gray-400 text-xs mb-1">Doctor</div>
                    <div className="font-medium">Dr. {selectedVisit.doctor_name}</div>
                    {selectedVisit.specialization && <div className="text-xs text-gray-400">{selectedVisit.specialization}</div>}
                  </div>
                  <div>
                    <div className="text-gray-400 text-xs mb-1">Visit Type</div>
                    <div className="capitalize">{selectedVisit.visit_type?.replace("_", " ")}</div>
                  </div>
                  <div>
                    <div className="text-gray-400 text-xs mb-1">Visit Date</div>
                    <div>{new Date(selectedVisit.visit_date).toLocaleDateString("en-IN")}</div>
                  </div>
                </div>

                {selectedVisit.chief_complaint && (
                  <div className="mt-4 pt-4 border-t">
                    <div className="text-gray-400 text-xs mb-1">Chief Complaint</div>
                    <div className="text-sm">{selectedVisit.chief_complaint}</div>
                  </div>
                )}
              </div>

              <div className="bg-white border rounded-lg p-5">
                <div className="flex items-center justify-between mb-4">
                  <h4 className="font-semibold text-gray-900">Billing Items</h4>
                  {!["visit_complete", "cancelled"].includes(selectedVisit.visit_status) && (
                    <button onClick={() => setAddItemModal(true)}
                      className="px-3 py-1 bg-gray-100 border rounded text-xs hover:bg-gray-200">+ Add Item</button>
                  )}
                </div>
                {(!selectedVisit.billing_items || selectedVisit.billing_items.length === 0) ? (
                  <div className="text-sm text-gray-400">No billing items</div>
                ) : (
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-3 py-2 text-left text-xs text-gray-500">Item</th>
                        <th className="px-3 py-2 text-left text-xs text-gray-500">Type</th>
                        <th className="px-3 py-2 text-right text-xs text-gray-500">Qty</th>
                        <th className="px-3 py-2 text-right text-xs text-gray-500">Price</th>
                        <th className="px-3 py-2 text-right text-xs text-gray-500">Net</th>
                        <th className="px-3 py-2 text-right text-xs text-gray-500">Status</th>
                        <th className="px-3 py-2 text-xs text-gray-500"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {selectedVisit.billing_items.map((bi: any) => (
                        <tr key={bi.id}>
                          <td className="px-3 py-2">{bi.item_name}</td>
                          <td className="px-3 py-2 capitalize text-gray-500">{bi.item_type}</td>
                          <td className="px-3 py-2 text-right">{bi.quantity}</td>
                          <td className="px-3 py-2 text-right">Rs. {parseFloat(bi.unit_price).toLocaleString("en-IN")}</td>
                          <td className="px-3 py-2 text-right font-medium">Rs. {parseFloat(bi.net_amount).toLocaleString("en-IN")}</td>
                          <td className="px-3 py-2 text-right">
                            <span className={`text-xs ${bi.status === "cancelled" ? "text-red-500" : "text-gray-500"}`}>
                              {bi.status}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right">
                            {bi.status !== "cancelled" && !["visit_complete", "cancelled"].includes(selectedVisit.visit_status) && (
                              <button onClick={() => handleRemoveBillingItem(bi.id)}
                                className="text-red-500 hover:text-red-700 text-xs">Remove</button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="bg-white border rounded-lg p-5">
                <h4 className="font-semibold text-gray-900 mb-4">Payment History</h4>
                {(!selectedVisit.payments || selectedVisit.payments.length === 0) ? (
                  <div className="text-sm text-gray-400">No payments recorded</div>
                ) : (
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-3 py-2 text-left text-xs text-gray-500">Receipt #</th>
                        <th className="px-3 py-2 text-left text-xs text-gray-500">Mode</th>
                        <th className="px-3 py-2 text-right text-xs text-gray-500">Amount</th>
                        <th className="px-3 py-2 text-left text-xs text-gray-500">Reference</th>
                        <th className="px-3 py-2 text-left text-xs text-gray-500">Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {selectedVisit.payments.map((p: any) => (
                        <tr key={p.id}>
                          <td className="px-3 py-2 font-mono text-xs">{p.receipt_number}</td>
                          <td className="px-3 py-2 capitalize">{p.payment_mode}</td>
                          <td className="px-3 py-2 text-right font-medium">Rs. {parseFloat(p.amount).toLocaleString("en-IN")}</td>
                          <td className="px-3 py-2 text-gray-500">{p.reference_number || "-"}</td>
                          <td className="px-3 py-2 text-gray-500">{new Date(p.payment_date).toLocaleString("en-IN")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {["registered_paid", "nurse_assessed", "in_consultation", "consultation_complete", "visit_complete"].includes(selectedVisit.visit_status) && (
                <OPDNurseAssessment visitId={selectedVisit.id} visitStatus={selectedVisit.visit_status} onAssessmentSaved={() => loadVisitDetail(selectedVisit.id)} />
              )}

              {["nurse_assessed", "in_consultation", "consultation_complete", "visit_complete"].includes(selectedVisit.visit_status) && (
                <OPDConsultation visitId={selectedVisit.id} visitStatus={selectedVisit.visit_status} patientName={selectedVisit.patient_name} onConsultationSaved={() => loadVisitDetail(selectedVisit.id)} />
              )}

              {["consultation_complete", "investigations_pending", "prescription_collected", "visit_complete"].includes(selectedVisit.visit_status) && (
                <OPDInvestigations visitId={selectedVisit.id} visitStatus={selectedVisit.visit_status} onUpdated={() => loadVisitDetail(selectedVisit.id)} />
              )}

              {["consultation_complete", "investigations_pending", "prescription_collected", "visit_complete"].includes(selectedVisit.visit_status) && (
                <OPDPharmacy visitId={selectedVisit.id} visitStatus={selectedVisit.visit_status} onUpdated={() => loadVisitDetail(selectedVisit.id)} />
              )}

              {["consultation_complete", "investigations_pending", "prescription_collected", "visit_complete"].includes(selectedVisit.visit_status) && (
                <OPDDischarge visitId={selectedVisit.id} visitStatus={selectedVisit.visit_status} patientName={selectedVisit.patient_name} onCompleted={() => loadVisitDetail(selectedVisit.id)} />
              )}
            </div>

            <div className="space-y-4">
              <div className="bg-white border rounded-lg p-5">
                <h4 className="font-semibold text-gray-900 mb-3">Billing Summary</h4>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-500">Total Billed</span>
                    <span className="font-medium">Rs. {parseFloat(selectedVisit.total_billed || "0").toLocaleString("en-IN")}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">Total Paid</span>
                    <span className="font-medium text-green-600">Rs. {parseFloat(selectedVisit.total_paid || "0").toLocaleString("en-IN")}</span>
                  </div>
                  <div className="flex justify-between pt-2 border-t">
                    <span className="text-gray-700 font-medium">Balance Due</span>
                    <span className={`font-semibold ${
                      parseFloat(selectedVisit.total_billed || "0") - parseFloat(selectedVisit.total_paid || "0") > 0 ? "text-red-600" : "text-green-600"
                    }`}>
                      Rs. {(parseFloat(selectedVisit.total_billed || "0") - parseFloat(selectedVisit.total_paid || "0")).toLocaleString("en-IN")}
                    </span>
                  </div>
                </div>
                {!["visit_complete", "cancelled"].includes(selectedVisit.visit_status) && (
                  <button onClick={() => {
                    const due = parseFloat(selectedVisit.total_billed || "0") - parseFloat(selectedVisit.total_paid || "0");
                    setPaymentForm({ mode: "cash", amount: due > 0 ? String(due) : "", reference: "" });
                    setPaymentModal(true);
                  }}
                    className="mt-4 w-full px-4 py-2 bg-green-600 text-white rounded text-sm font-medium hover:bg-green-700">
                    Collect Payment
                  </button>
                )}
              </div>

              <div className="bg-white border rounded-lg p-5">
                <h4 className="font-semibold text-gray-900 mb-3">Next Step</h4>
                <div className="space-y-2">
                  {getNextActions(selectedVisit).map(action => (
                    <button key={action.status} onClick={() => {
                      if (action.status === "_pay") {
                        const due = parseFloat(selectedVisit.total_billed || "0") - parseFloat(selectedVisit.total_paid || "0");
                        setPaymentForm({ mode: "cash", amount: due > 0 ? String(due) : "", reference: "" });
                        setPaymentModal(true);
                      } else {
                        handleStatusChange(action.status);
                      }
                    }}
                      className={`w-full px-4 py-2.5 rounded text-sm font-medium ${action.variant} hover:opacity-90 flex items-center justify-center gap-2`}>
                      <span>{action.icon}</span>
                      <span>{action.label}</span>
                    </button>
                  ))}
                  {!["visit_complete", "cancelled"].includes(selectedVisit.visit_status) && (
                    <button onClick={() => handleStatusChange("cancelled")}
                      className="w-full px-4 py-2 border border-red-200 text-red-600 rounded text-sm hover:bg-red-50">
                      Cancel Visit
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {paymentModal && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setPaymentModal(false)}>
          <div className="bg-white rounded-lg p-6 w-full max-w-md shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold mb-1">Billing Counter - Collect Payment</h3>
            <p className="text-sm text-gray-500 mb-4">Payment must be collected before the patient can proceed to the nurse or doctor.</p>
            <div className="space-y-3">
              <div>
                <label className="block text-sm text-gray-600 mb-1">Payment Mode</label>
                <select value={paymentForm.mode} onChange={e => setPaymentForm({ ...paymentForm, mode: e.target.value })}
                  className="w-full border rounded px-3 py-2 text-sm">
                  <option value="cash">Cash</option>
                  <option value="card">Card</option>
                  <option value="upi">UPI</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="insurance">Insurance</option>
                </select>
              </div>
              <div>
                <label className="block text-sm text-gray-600 mb-1">Amount (Rs.)</label>
                <input type="number" value={paymentForm.amount}
                  onChange={e => setPaymentForm({ ...paymentForm, amount: e.target.value })}
                  className="w-full border rounded px-3 py-2 text-sm" placeholder="0.00" />
              </div>
              {paymentForm.mode !== "cash" && (
                <div>
                  <label className="block text-sm text-gray-600 mb-1">Reference Number</label>
                  <input type="text" value={paymentForm.reference}
                    onChange={e => setPaymentForm({ ...paymentForm, reference: e.target.value })}
                    className="w-full border rounded px-3 py-2 text-sm" placeholder="Transaction ID / Ref #" />
                </div>
              )}
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setPaymentModal(false)}
                className="flex-1 px-4 py-2 border rounded text-sm hover:bg-gray-50">Cancel</button>
              <button onClick={handlePayment} disabled={!paymentForm.amount || parseFloat(paymentForm.amount) <= 0}
                className="flex-1 px-4 py-2 bg-green-600 text-white rounded text-sm font-medium hover:bg-green-700 disabled:opacity-50">
                Record Payment
              </button>
            </div>
          </div>
        </div>
      )}

      {addItemModal && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={() => setAddItemModal(false)}>
          <div className="bg-white rounded-lg p-6 w-full max-w-md shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold mb-4">Add Billing Item</h3>
            <div className="space-y-3">
              <div>
                <label className="block text-sm text-gray-600 mb-1">Item Type</label>
                <select value={itemForm.item_type} onChange={e => setItemForm({ ...itemForm, item_type: e.target.value })}
                  className="w-full border rounded px-3 py-2 text-sm">
                  <option value="consultation">Consultation</option>
                  <option value="procedure">Procedure</option>
                  <option value="investigation">Investigation</option>
                  <option value="medicine">Medicine</option>
                  <option value="consumable">Consumable</option>
                </select>
              </div>
              <div>
                <label className="block text-sm text-gray-600 mb-1">Item Name</label>
                <input type="text" value={itemForm.item_name}
                  onChange={e => setItemForm({ ...itemForm, item_name: e.target.value })}
                  className="w-full border rounded px-3 py-2 text-sm" placeholder="e.g. Blood Test CBC" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm text-gray-600 mb-1">Unit Price (Rs.)</label>
                  <input type="number" value={itemForm.unit_price}
                    onChange={e => setItemForm({ ...itemForm, unit_price: e.target.value })}
                    className="w-full border rounded px-3 py-2 text-sm" placeholder="0.00" />
                </div>
                <div>
                  <label className="block text-sm text-gray-600 mb-1">Quantity</label>
                  <input type="number" value={itemForm.quantity}
                    onChange={e => setItemForm({ ...itemForm, quantity: e.target.value })}
                    className="w-full border rounded px-3 py-2 text-sm" min="1" />
                </div>
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setAddItemModal(false)}
                className="flex-1 px-4 py-2 border rounded text-sm hover:bg-gray-50">Cancel</button>
              <button onClick={handleAddBillingItem}
                disabled={!itemForm.item_name || !itemForm.unit_price}
                className="flex-1 px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
                Add Item
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
