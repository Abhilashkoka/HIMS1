import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback, useRef } from "react";
import PatientRegistrationForm from "../components/PatientRegistrationForm";
import { useBranch } from "@/contexts/BranchContext";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

async function refreshToken(): Promise<boolean> {
  const rt = localStorage.getItem("hims_refresh_token");
  if (!rt) return false;
  try {
    const res = await authFetch(`${API}/api/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: rt }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    localStorage.setItem("hims_access_token", data.accessToken);
    if (data.refreshToken) localStorage.setItem("hims_refresh_token", data.refreshToken);
    return true;
  } catch {
    return false;
  }
}

type SubTab = "today" | "book" | "schedules" | "leaves";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const STATUS_COLORS: Record<string, string> = {
  booked: "bg-blue-100 text-blue-800",
  confirmed: "bg-indigo-100 text-indigo-800",
  checked_in: "bg-yellow-100 text-yellow-800",
  in_progress: "bg-purple-100 text-purple-800",
  completed: "bg-green-100 text-green-800",
  cancelled: "bg-red-100 text-red-800",
  no_show: "bg-gray-100 text-gray-800",
  rescheduled: "bg-orange-100 text-orange-800",
};

function formatTime(t: string): string {
  if (!t) return "";
  const parts = t.split(":");
  const h = parseInt(parts[0]);
  const m = parts[1];
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${h12}:${m} ${ampm}`;
}

// --- Booked-patient hint cache (sessionStorage) ----------------------------
// Persist the per-(branch, doctor, date) set of patient IDs that were just
// booked so that a page refresh still shows the disabled "Appointment Already
// Booked" state without a network round-trip. Stale entries (older than today)
// are pruned on read so the cache effectively clears at end of day.
const BOOKED_HINT_KEY = "hims_opd_booked_hint_v1";

function todayLocalISO(): string {
  // Use the local date (not UTC) so end-of-day pruning aligns with the
  // receptionist's wall clock instead of shifting around UTC midnight.
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function bookedScopeKey(branchId: number | null | undefined, doctorId: string | number | null | undefined, date: string | null | undefined): string | null {
  if (!doctorId || !date) return null;
  return `${branchId ?? "none"}|${doctorId}|${date}`;
}

function readBookedHintStore(): Record<string, number[]> {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return {};
    const raw = window.sessionStorage.getItem(BOOKED_HINT_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const today = todayLocalISO();
    let mutated = false;
    const out: Record<string, number[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      // scope key shape: `${branch}|${doctor}|${date}` — drop entries from
      // any past date so the cache self-clears at end of day.
      const parts = k.split("|");
      const date = parts[2];
      if (!date || date < today) { mutated = true; continue; }
      if (Array.isArray(v)) out[k] = v.filter((n) => typeof n === "number");
    }
    if (mutated) {
      try { window.sessionStorage.setItem(BOOKED_HINT_KEY, JSON.stringify(out)); } catch {}
    }
    return out;
  } catch {
    return {};
  }
}

function loadBookedHint(scopeKey: string | null): Set<number> {
  if (!scopeKey) return new Set();
  const store = readBookedHintStore();
  return new Set(store[scopeKey] ?? []);
}

function saveBookedHint(scopeKey: string | null, patientId: number): void {
  if (!scopeKey) return;
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return;
    const store = readBookedHintStore();
    const arr = store[scopeKey] ?? [];
    if (!arr.includes(patientId)) arr.push(patientId);
    store[scopeKey] = arr;
    window.sessionStorage.setItem(BOOKED_HINT_KEY, JSON.stringify(store));
  } catch {}
}

function calcAge(dob: string): string {
  if (!dob) return "";
  const d = new Date(dob);
  const now = new Date();
  const y = now.getFullYear() - d.getFullYear() - (now < new Date(now.getFullYear(), d.getMonth(), d.getDate()) ? 1 : 0);
  return `${y}Y`;
}

export default function OPDAppointments() {
  const { selectedBranchId } = useBranch();
  const [subTab, setSubTab] = useState<SubTab>("today");
  const [stats, setStats] = useState<any>(null);
  const [appointments, setAppointments] = useState<any[]>([]);
  const [doctors, setDoctors] = useState<any[]>([]);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [leaves, setLeaves] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [filterDoctor, setFilterDoctor] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [filterDate, setFilterDate] = useState(new Date().toISOString().split("T")[0]);

  const [bookStep, setBookStep] = useState<"dept" | "doctor" | "slot" | "patient" | "confirm">("dept");
  const [bookData, setBookData] = useState<any>({ department_id: "", doctor_id: "", date: new Date().toISOString().split("T")[0], slot: null, patient: null, appointment_type: "new", priority: "normal", notes: "", referral_partner: null });
  const [availableSlots, setAvailableSlots] = useState<any>(null);
  const [patientSearch, setPatientSearch] = useState("");
  const [patientResults, setPatientResults] = useState<any[]>([]);
  const [referralSearch, setReferralSearch] = useState("");
  const [referralResults, setReferralResults] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [scheduleForm, setScheduleForm] = useState<any>(null);
  const [leaveForm, setLeaveForm] = useState<any>(null);
  const [actionMsg, setActionMsg] = useState("");
  const [rescheduleAppt, setRescheduleAppt] = useState<any>(null);
  const [rescheduleData, setRescheduleData] = useState<any>({ date: "", slot_start: "", slot_end: "" });
  const [bookedPatientIds, setBookedPatientIds] = useState<Set<number>>(() =>
    loadBookedHint(bookedScopeKey(
      selectedBranchId ?? null,
      // initial bookData.doctor_id is "" until a doctor is chosen, so this
      // start value is typically empty; the effect below repopulates it as
      // soon as the form scope is known (or on a refresh that restores it).
      "",
      new Date().toISOString().split("T")[0],
    ))
  );
  const [justBooked, setJustBooked] = useState(false);
  const bookInFlightRef = useRef(false);

  const branchQS = selectedBranchId ? `&branch_id=${selectedBranchId}` : "";

  const loadStats = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/appointments/stats?date=${filterDate}${branchQS}`);
      if (r.ok) setStats(await r.json());
    } catch {}
  }, [filterDate, branchQS]);

  const loadAppointments = useCallback(async () => {
    try {
      setLoading(true);
      let url = `${API}/api/opd/appointments?date=${filterDate}${branchQS}`;
      if (filterDoctor) url += `&doctor_id=${filterDoctor}`;
      if (filterStatus) url += `&status=${filterStatus}`;
      const r = await authFetch(url);
      if (r.ok) setAppointments(await r.json());
    } catch {} finally { setLoading(false); }
  }, [filterDate, filterDoctor, filterStatus, branchQS]);

  const loadDoctors = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/doctors/list`);
      if (r.ok) {
        const data = await r.json();
        setDoctors(data);
      } else {
        console.error("loadDoctors failed:", r.status, await r.text().catch(() => ""));
      }
    } catch (e) {
      console.error("loadDoctors error:", e);
    }
  }, []);

  const loadSchedules = useCallback(async () => {
    try {
      let url = `${API}/api/opd/doctors/schedules`;
      if (filterDoctor) url += `?doctor_id=${filterDoctor}`;
      const r = await authFetch(url);
      if (r.ok) setSchedules(await r.json());
    } catch {}
  }, [filterDoctor]);

  const loadLeaves = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/doctors/leaves?from_date=${new Date().toISOString().split("T")[0]}`);
      if (r.ok) setLeaves(await r.json());
    } catch {}
  }, []);

  const loadDepartments = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/departments`, { headers: headers() });
      if (r.ok) setDepartments(await r.json());
    } catch {}
  }, []);

  useEffect(() => { loadDoctors(); loadDepartments(); }, [loadDoctors, loadDepartments]);

  // Keep the booked-patient hint in sync with the current booking scope
  // (branch + doctor + date). On a fresh page load this rehydrates the
  // disabled "Appointment Already Booked" state without any network call.
  useEffect(() => {
    const key = bookedScopeKey(selectedBranchId ?? null, bookData.doctor_id, bookData.date);
    setBookedPatientIds(loadBookedHint(key));
  }, [selectedBranchId, bookData.doctor_id, bookData.date]);

  useEffect(() => {
    if (subTab === "today") { loadStats(); loadAppointments(); }
    if (subTab === "schedules") loadSchedules();
    if (subTab === "leaves") loadLeaves();
  }, [subTab, loadStats, loadAppointments, loadSchedules, loadLeaves]);

  const updateAppointmentStatus = async (id: number, status: string, cancel_reason?: string) => {
    try {
      const body: any = { status };
      if (cancel_reason) body.cancel_reason = cancel_reason;
      const r = await authFetch(`${API}/api/opd/appointments/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      if (r.ok) { setActionMsg(`Status updated to ${status}`); loadAppointments(); loadStats(); setTimeout(() => setActionMsg(""), 3000); }
      else { const d = await r.json(); setActionMsg(d.error || "Update failed"); }
    } catch { setActionMsg("Network error"); }
  };

  const loadAvailability = async (doctorId: string, date: string) => {
    try {
      const r = await authFetch(`${API}/api/opd/doctors/${doctorId}/availability?date=${date}`);
      if (r.ok) setAvailableSlots(await r.json());
    } catch {}
  };

  const searchPatients = async (q: string) => {
    if (!q || q.length < 2) { setPatientResults([]); return; }
    try {
      const r = await authFetch(`${API}/api/opd/patients/search?q=${encodeURIComponent(q)}`);
      if (r.ok) setPatientResults(await r.json());
    } catch {}
  };

  const searchReferralPartners = async (q: string) => {
    if (!q || q.length < 2) { setReferralResults([]); return; }
    try {
      const r = await authFetch(`${API}/api/referral/partners/search?q=${encodeURIComponent(q)}`);
      if (r.ok) setReferralResults(await r.json());
    } catch {}
  };

  const bookAppointment = async (overrideType?: string) => {
    // Guard against double-booking the same patient in this session — the
    // "Confirm Appointment" button is also disabled in this state, but we
    // defend against programmatic callers too.
    const patientId = bookData.patient?.id;
    if (patientId && bookedPatientIds.has(patientId) && !overrideType) {
      setActionMsg("Appointment already booked for this patient");
      setTimeout(() => setActionMsg(""), 4000);
      return;
    }
    // In-flight guard: prevents same-tick double-submits before React
    // re-renders the `loading` state on the button. Allow recursive
    // review-retry calls (overrideType set) to pass through.
    if (bookInFlightRef.current && !overrideType) return;
    if (!overrideType) bookInFlightRef.current = true;
    try {
      setLoading(true);
      const effectiveType = overrideType || bookData.appointment_type;
      const body = {
        patient_id: bookData.patient.id,
        doctor_id: parseInt(bookData.doctor_id),
        department_id: bookData.department_id ? parseInt(bookData.department_id) : null,
        branch_id: selectedBranchId ?? undefined,
        appointment_date: bookData.date,
        slot_start: bookData.slot.slot_start,
        slot_end: bookData.slot.slot_end,
        appointment_type: effectiveType,
        booking_source: "walk_in",
        priority: bookData.priority,
        notes: bookData.notes,
        consultation_fees: bookData.slot.consultation_fees || 0,
        referral_partner_id: bookData.referral_partner?.id || null,
      };
      const r = await authFetch(`${API}/api/opd/appointments/book`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json();
      if (r.ok) {
        const label = effectiveType === "review" ? "Review appointment" : "Appointment";
        setActionMsg(`${label} booked: ${d.appointment_number} | Token #${d.token_number}`);
        if (effectiveType === "review" && overrideType) {
          // Reflect the auto-classification in the form so the confirm
          // panel and the "Appointment Booked" state are consistent.
          setBookData((bd: any) => ({ ...bd, appointment_type: "review" }));
        }
        setBookedPatientIds(prev => {
          const next = new Set(prev);
          next.add(patientId);
          return next;
        });
        // Persist scoped to (branch, doctor, date) so a refresh keeps the
        // disabled "Appointment Already Booked" state without a server call.
        saveBookedHint(
          bookedScopeKey(selectedBranchId ?? null, bookData.doctor_id, bookData.date),
          patientId,
        );
        setJustBooked(true);
        loadAppointments(); loadStats();
        setTimeout(() => setActionMsg(""), 5000);
      } else if (r.status === 409 && d.existing?.id) {
        // Backend rejected because the patient already has an active
        // appointment with this doctor today. Classify what to do next
        // based on whether the patient has actually visited yet.
        try {
          const er = await authFetch(`${API}/api/opd/appointments/${d.existing.id}`);
          if (er.ok) {
            const existing = await er.json();
            const visited = ["in_progress", "completed"].includes(existing.status);
            if (visited) {
              // Patient already saw the doctor → this is a Review, not a
              // new appointment. Retry the booking with type=review (the
              // backend allows a second same-day booking once the first
              // is completed; for in_progress we surface a clear message
              // since the backend still blocks it).
              if (existing.status === "completed") {
                // Bounded retry: only retry once. If we are already
                // attempting a review (overrideType set) and still hit
                // 409 + completed, surface an error instead of recursing.
                if (overrideType === "review") {
                  setActionMsg("Could not book review — please refresh and try again.");
                } else {
                  setActionMsg("Patient already visited today — booking as a Review");
                  await bookAppointment("review");
                }
                return;
              }
              setActionMsg(`Patient is currently with the doctor (${existing.appointment_number}). Mark that visit complete before booking a Review.`);
            } else {
              // Patient has not visited yet → this should be a Reschedule
              // of the existing appointment, not a brand-new booking.
              setRescheduleAppt({
                ...existing,
                patient_first_name: bookData.patient?.first_name,
                patient_last_name: bookData.patient?.last_name,
              });
              setRescheduleData({ date: bookData.date, slot_start: bookData.slot.slot_start, slot_end: bookData.slot.slot_end });
              setActionMsg(`Existing appointment ${existing.appointment_number} found — opening reschedule`);
            }
          } else {
            setActionMsg(d.error || "Patient already has an appointment with this doctor today");
          }
        } catch {
          setActionMsg(d.error || "Patient already has an appointment with this doctor today");
        }
      } else {
        setActionMsg(d.error || "Booking failed");
      }
    } catch { setActionMsg("Network error"); } finally { setLoading(false); if (!overrideType) bookInFlightRef.current = false; }
  };

  const resetBookingForm = () => {
    setBookStep("dept");
    setBookData({ department_id: "", doctor_id: "", date: new Date().toISOString().split("T")[0], slot: null, patient: null, appointment_type: "new", priority: "normal", notes: "", referral_partner: null });
    setReferralSearch(""); setReferralResults([]);
    setAvailableSlots(null);
    setJustBooked(false);
  };

  const saveSchedule = async () => {
    if (!scheduleForm) return;
    try {
      const r = await authFetch(`${API}/api/opd/doctors/schedules`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...scheduleForm, branch_id: selectedBranchId ?? undefined }) });
      if (r.ok) { setScheduleForm(null); loadSchedules(); setActionMsg("Schedule saved"); setTimeout(() => setActionMsg(""), 3000); }
      else { const d = await r.json(); setActionMsg(d.error || "Save failed"); }
    } catch { setActionMsg("Network error"); }
  };

  const deleteSchedule = async (id: number) => {
    try {
      const r = await authFetch(`${API}/api/opd/doctors/schedules/${id}`, { method: "DELETE" });
      if (r.ok) { loadSchedules(); setActionMsg("Schedule deactivated"); setTimeout(() => setActionMsg(""), 3000); }
    } catch {}
  };

  const saveLeave = async () => {
    if (!leaveForm) return;
    try {
      const r = await authFetch(`${API}/api/opd/doctors/leaves`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...leaveForm, branch_id: selectedBranchId ?? undefined }) });
      if (r.ok) { setLeaveForm(null); loadLeaves(); setActionMsg("Leave recorded"); setTimeout(() => setActionMsg(""), 3000); }
      else { const d = await r.json(); setActionMsg(d.error || "Save failed"); }
    } catch { setActionMsg("Network error"); }
  };

  const cancelLeave = async (id: number) => {
    try {
      const r = await authFetch(`${API}/api/opd/doctors/leaves/${id}`, { method: "DELETE" });
      if (r.ok) { loadLeaves(); setActionMsg("Leave cancelled"); setTimeout(() => setActionMsg(""), 3000); }
    } catch {}
  };

  const handleReschedule = async () => {
    if (!rescheduleAppt || !rescheduleData.date || !rescheduleData.slot_start) return;
    try {
      const r = await authFetch(`${API}/api/opd/appointments/${rescheduleAppt.id}/reschedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointment_date: rescheduleData.date, slot_start: rescheduleData.slot_start, slot_end: rescheduleData.slot_end || rescheduleData.slot_start, branch_id: selectedBranchId ?? undefined })
      });
      if (r.ok) {
        const d = await r.json();
        setActionMsg(`Rescheduled: ${d.appointment_number}`);
        setRescheduleAppt(null);
        loadAppointments(); loadStats();
        setTimeout(() => setActionMsg(""), 4000);
      } else { const d = await r.json(); setActionMsg(d.error || "Reschedule failed"); }
    } catch { setActionMsg("Network error"); }
  };

  return (
    <div className="space-y-4">
      {actionMsg && (
        <div className={`px-4 py-3 rounded-lg text-sm font-medium ${actionMsg.includes("failed") || actionMsg.includes("error") || actionMsg.includes("Cannot") ? "bg-red-50 text-red-800 border border-red-200" : "bg-green-50 text-green-800 border border-green-200"}`}>
          {actionMsg}
        </div>
      )}

      {stats && subTab === "today" && (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3">
          {[
            { label: "Total", val: stats.total, color: "bg-slate-50 text-slate-700" },
            { label: "Booked", val: stats.booked, color: "bg-blue-50 text-blue-700" },
            { label: "Confirmed", val: stats.confirmed, color: "bg-indigo-50 text-indigo-700" },
            { label: "Checked In", val: stats.checked_in, color: "bg-yellow-50 text-yellow-700" },
            { label: "In Progress", val: stats.in_progress, color: "bg-purple-50 text-purple-700" },
            { label: "Completed", val: stats.completed, color: "bg-green-50 text-green-700" },
            { label: "Cancelled", val: stats.cancelled, color: "bg-red-50 text-red-700" },
            { label: "No Show", val: stats.no_show, color: "bg-gray-50 text-gray-700" },
          ].map(s => (
            <div key={s.label} className={`${s.color} rounded-lg px-3 py-2 text-center`}>
              <div className="text-lg font-bold">{s.val}</div>
              <div className="text-xs">{s.label}</div>
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-1 border-b border-gray-200">
        {(["today", "book", "schedules", "leaves"] as SubTab[]).map(t => (
          <button key={t} onClick={() => setSubTab(t)}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${subTab === t ? "border-blue-600 text-blue-600" : "border-transparent text-gray-500 hover:text-gray-700"}`}>
            {t === "today" ? "Today's Appointments" : t === "book" ? "Book Appointment" : t === "schedules" ? "Doctor Schedules" : "Leaves / Blocks"}
          </button>
        ))}
      </div>

      {subTab === "today" && <TodayAppointments
        appointments={appointments} doctors={doctors} loading={loading}
        filterDate={filterDate} filterDoctor={filterDoctor} filterStatus={filterStatus}
        setFilterDate={(d: string) => { setFilterDate(d); }} setFilterDoctor={setFilterDoctor} setFilterStatus={setFilterStatus}
        onStatusChange={updateAppointmentStatus}
        onReschedule={(apt: any) => { setRescheduleAppt(apt); setRescheduleData({ date: "", slot_start: "", slot_end: "" }); }}
      />}

      {subTab === "book" && <BookAppointment
        step={bookStep} setStep={setBookStep}
        data={bookData} setData={setBookData}
        departments={departments} doctors={doctors}
        slots={availableSlots} loadSlots={loadAvailability}
        patientSearch={patientSearch} setPatientSearch={setPatientSearch}
        patientResults={patientResults} setPatientResults={setPatientResults} searchPatients={searchPatients}
        onBook={() => bookAppointment()} loading={loading}
        referralSearch={referralSearch} setReferralSearch={setReferralSearch}
        referralResults={referralResults} setReferralResults={setReferralResults}
        searchReferralPartners={searchReferralPartners}
        bookedPatientIds={bookedPatientIds}
        justBooked={justBooked}
        clearJustBooked={() => setJustBooked(false)}
        onResetBookingForm={resetBookingForm}
        onGoToToday={() => setSubTab("today")}
      />}

      {subTab === "schedules" && <DoctorSchedules
        schedules={schedules} doctors={doctors}
        filterDoctor={filterDoctor} setFilterDoctor={setFilterDoctor}
        scheduleForm={scheduleForm} setScheduleForm={setScheduleForm}
        onSave={saveSchedule} onDelete={deleteSchedule}
        departments={departments}
      />}

      {subTab === "leaves" && <LeavesBlocks
        leaves={leaves} doctors={doctors}
        leaveForm={leaveForm} setLeaveForm={setLeaveForm}
        onSave={saveLeave} onCancel={cancelLeave}
      />}

      {rescheduleAppt && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 w-full max-w-md shadow-xl">
            <h3 className="text-lg font-semibold mb-4">Reschedule Appointment</h3>
            <p className="text-sm text-gray-600 mb-4">
              {rescheduleAppt.appointment_number} - {rescheduleAppt.patient_first_name} {rescheduleAppt.patient_last_name}
            </p>
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">New Date</label>
                <input type="date" value={rescheduleData.date} onChange={e => setRescheduleData({ ...rescheduleData, date: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" min={new Date().toISOString().split("T")[0]} />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Slot Start Time</label>
                <input type="time" value={rescheduleData.slot_start} onChange={e => setRescheduleData({ ...rescheduleData, slot_start: e.target.value + ":00", slot_end: "" })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Slot End Time</label>
                <input type="time" value={rescheduleData.slot_end?.replace(":00", "") || ""} onChange={e => setRescheduleData({ ...rescheduleData, slot_end: e.target.value + ":00" })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setRescheduleAppt(null)} className="flex-1 px-4 py-2 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50">Cancel</button>
              <button onClick={handleReschedule} disabled={!rescheduleData.date || !rescheduleData.slot_start}
                className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 disabled:opacity-50">Reschedule</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TodayAppointments({ appointments, doctors, loading, filterDate, filterDoctor, filterStatus,
  setFilterDate, setFilterDoctor, setFilterStatus, onStatusChange, onReschedule }: any) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3 items-end">
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Date</label>
          <input type="date" value={filterDate} onChange={e => setFilterDate(e.target.value)}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm" />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Doctor</label>
          <select value={filterDoctor} onChange={e => setFilterDoctor(e.target.value)}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white min-w-[180px]">
            <option value="">All Doctors</option>
            {doctors.map((d: any) => <option key={d.id} value={d.id}>{d.first_name} {d.last_name}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Status</label>
          <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white min-w-[140px]">
            <option value="">All Status</option>
            {["booked","confirmed","checked_in","in_progress","completed","cancelled","no_show"].map(s =>
              <option key={s} value={s}>{s.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}</option>
            )}
          </select>
        </div>
      </div>

      {loading ? (
        <div className="text-center py-12 text-gray-400">Loading appointments...</div>
      ) : appointments.length === 0 ? (
        <div className="text-center py-12 text-gray-400">No appointments found for this date</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50">
              <tr>
                {["Token", "Time", "Apt #", "Patient", "UHID", "Age/Gender", "Doctor", "Type", "Status", "Actions"].map(h =>
                  <th key={h} className="px-3 py-2.5 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">{h}</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {appointments.map((a: any) => (
                <tr key={a.id} className="hover:bg-gray-50">
                  <td className="px-3 py-2.5">
                    <span className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-blue-100 text-blue-700 font-bold text-sm">{a.token_number}</span>
                  </td>
                  <td className="px-3 py-2.5 text-gray-700 whitespace-nowrap">{formatTime(a.slot_start)}</td>
                  <td className="px-3 py-2.5 text-gray-500 text-xs font-mono">{a.appointment_number}</td>
                  <td className="px-3 py-2.5 font-medium text-gray-900">{a.patient_first_name} {a.patient_last_name}</td>
                  <td className="px-3 py-2.5 text-gray-500 text-xs font-mono">{a.uhid}</td>
                  <td className="px-3 py-2.5 text-gray-600">
                    {calcAge(a.patient_dob)} / {a.patient_gender === "M" ? "Male" : a.patient_gender === "F" ? "Female" : "Other"}
                  </td>
                  <td className="px-3 py-2.5 text-gray-700">{a.doctor_first_name} {a.doctor_last_name}</td>
                  <td className="px-3 py-2.5">
                    <span className="text-xs px-2 py-0.5 rounded bg-gray-100">{a.appointment_type?.replace(/_/g, " ")}</span>
                    {a.referral_partner_name && (
                      <div className="text-xs text-green-700 mt-0.5">Ref: {a.referral_partner_name}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={`text-xs px-2 py-0.5 rounded font-medium ${STATUS_COLORS[a.status] || "bg-gray-100"}`}>
                      {a.status?.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex gap-1">
                      {(a.status === "booked" || a.status === "confirmed") && (
                        <button onClick={() => onStatusChange(a.id, "checked_in")}
                          className="px-2 py-1 text-xs bg-yellow-100 text-yellow-800 rounded hover:bg-yellow-200">Check In</button>
                      )}
                      {a.status === "checked_in" && (
                        <button onClick={() => onStatusChange(a.id, "in_progress")}
                          className="px-2 py-1 text-xs bg-purple-100 text-purple-800 rounded hover:bg-purple-200">Start</button>
                      )}
                      {a.status === "in_progress" && (
                        <button onClick={() => onStatusChange(a.id, "completed")}
                          className="px-2 py-1 text-xs bg-green-100 text-green-800 rounded hover:bg-green-200">Complete</button>
                      )}
                      {!["completed", "cancelled", "no_show", "rescheduled"].includes(a.status) && (
                        <>
                          <button onClick={() => onReschedule(a)}
                            className="px-2 py-1 text-xs bg-orange-100 text-orange-800 rounded hover:bg-orange-200">Reschedule</button>
                          <button onClick={() => { const reason = prompt("Cancel reason:"); if (reason !== null) onStatusChange(a.id, "cancelled", reason); }}
                            className="px-2 py-1 text-xs bg-red-100 text-red-800 rounded hover:bg-red-200">Cancel</button>
                        </>
                      )}
                      {(a.status === "booked" || a.status === "confirmed") && (
                        <button onClick={() => onStatusChange(a.id, "no_show")}
                          className="px-2 py-1 text-xs bg-gray-100 text-gray-700 rounded hover:bg-gray-200">No Show</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function BookAppointment({ step, setStep, data, setData, departments, doctors, slots, loadSlots,
  patientSearch, setPatientSearch, patientResults, setPatientResults, searchPatients, onBook, loading,
  referralSearch, setReferralSearch, referralResults, setReferralResults, searchReferralPartners,
  bookedPatientIds, justBooked, clearJustBooked, onResetBookingForm, onGoToToday }: any) {
  const [showInlineRegistration, setShowInlineRegistration] = useState(false);
  const [showAddReferrer, setShowAddReferrer] = useState(false);
  const [newReferrer, setNewReferrer] = useState({ doctor_name: "", phone: "", city: "", specialisation: "", registration_number: "", is_rmp: false });
  const [addingReferrer, setAddingReferrer] = useState(false);
  const [referrerError, setReferrerError] = useState("");

  const quickAddReferrer = async () => {
    if (!newReferrer.doctor_name.trim() || !newReferrer.phone.trim()) {
      setReferrerError("Doctor name and phone are required");
      return;
    }
    try {
      setAddingReferrer(true);
      setReferrerError("");
      const r = await authFetch(`${API}/api/referral/partners/quick-add`, {
        method: "POST",
        body: JSON.stringify(newReferrer),
      });
      const d = await r.json();
      if (r.ok) {
        setData({ ...data, referral_partner: d, appointment_type: "referral" });
        setShowAddReferrer(false);
        setNewReferrer({ doctor_name: "", phone: "", city: "", specialisation: "", registration_number: "", is_rmp: false });
        setReferralSearch("");
        setReferralResults([]);
      } else if (r.status === 409 && d.existing) {
        setData({ ...data, referral_partner: d.existing, appointment_type: "referral" });
        setShowAddReferrer(false);
        setNewReferrer({ doctor_name: "", phone: "", city: "", specialisation: "", registration_number: "", is_rmp: false });
        setReferralSearch("");
        setReferralResults([]);
      } else {
        setReferrerError(d.error || "Failed to add referrer");
      }
    } catch { setReferrerError("Network error"); } finally { setAddingReferrer(false); }
  };

  const filteredDoctors = data.department_id
    ? doctors.filter((d: any) => String(d.department_id) === String(data.department_id))
    : doctors;

  useEffect(() => {
    if (step === "slot" && data.doctor_id && data.date && !slots) {
      loadSlots(data.doctor_id, data.date);
    }
  }, [step, data.doctor_id, data.date]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 mb-4">
        {["dept", "doctor", "slot", "patient", "confirm"].map((s, i) => (
          <div key={s} className="flex items-center gap-2">
            <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold
              ${step === s ? "bg-blue-600 text-white" : i < ["dept","doctor","slot","patient","confirm"].indexOf(step) ? "bg-green-500 text-white" : "bg-gray-200 text-gray-500"}`}>
              {i + 1}
            </div>
            <span className={`text-xs ${step === s ? "text-blue-600 font-medium" : "text-gray-400"}`}>
              {s === "dept" ? "Department" : s === "doctor" ? "Doctor" : s === "slot" ? "Date & Slot" : s === "patient" ? "Patient" : "Confirm"}
            </span>
            {i < 4 && <div className="w-8 h-px bg-gray-300" />}
          </div>
        ))}
      </div>

      {step === "dept" && (
        <div className="space-y-3">
          <h3 className="font-semibold text-gray-800">Select Department (optional)</h3>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
            <button onClick={() => { setData({ ...data, department_id: "" }); setStep("doctor"); }}
              className="p-4 border-2 border-dashed border-blue-300 rounded-xl text-sm text-blue-600 hover:border-blue-500 hover:bg-blue-50 transition-colors font-medium">
              All Departments
              <div className="text-xs text-blue-400 mt-1">{doctors.length} doctor{doctors.length !== 1 ? "s" : ""} available</div>
            </button>
            {departments.map((d: any) => {
              const deptDoctorCount = doctors.filter((doc: any) => String(doc.department_id) === String(d.id)).length;
              return (
                <button key={d.id} onClick={() => { setData({ ...data, department_id: d.id }); setStep("doctor"); }}
                  className={`p-4 border rounded-xl text-sm text-left transition-colors font-medium ${deptDoctorCount > 0 ? "border-gray-200 text-gray-800 hover:border-blue-400 hover:bg-blue-50" : "border-gray-100 text-gray-400 hover:border-gray-300"}`}>
                  {d.name}
                  <div className={`text-xs mt-1 ${deptDoctorCount > 0 ? "text-green-600" : "text-gray-300"}`}>
                    {deptDoctorCount > 0 ? `${deptDoctorCount} doctor${deptDoctorCount !== 1 ? "s" : ""}` : "No doctors"}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {step === "doctor" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-gray-800">Select Doctor</h3>
            <button onClick={() => setStep("dept")} className="text-sm text-blue-600 hover:underline">Back</button>
          </div>
          {filteredDoctors.length === 0 ? (
            <div className="text-center py-8">
              <div className="text-gray-400 mb-3">No doctors available in this department</div>
              {data.department_id && doctors.length > 0 && (
                <button onClick={() => setData({ ...data, department_id: "" })}
                  className="text-sm text-blue-600 hover:underline">View all {doctors.length} available doctors</button>
              )}
              {doctors.length === 0 && (
                <div className="text-xs text-gray-300 mt-2">No doctors are currently registered in the system</div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredDoctors.map((d: any) => (
                <button key={d.id} onClick={() => { setData({ ...data, doctor_id: d.id }); setStep("slot"); }}
                  className="p-4 border border-gray-200 rounded-xl text-left hover:border-blue-400 hover:bg-blue-50 transition-colors">
                  <div className="font-medium text-gray-900">{d.first_name} {d.last_name}</div>
                  <div className="text-xs text-gray-500 mt-1">{d.specialization || "General"}</div>
                  <div className="text-xs text-gray-400 mt-0.5">{d.department_name || ""}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {step === "slot" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-gray-800">Select Date & Time Slot</h3>
            <button onClick={() => setStep("doctor")} className="text-sm text-blue-600 hover:underline">Back</button>
          </div>
          <div className="flex gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Appointment Date</label>
              <input type="date" value={data.date} min={new Date().toISOString().split("T")[0]}
                onChange={e => { setData({ ...data, date: e.target.value, slot: null }); loadSlots(data.doctor_id, e.target.value); }}
                className="px-3 py-2 border border-gray-300 rounded-lg text-sm" />
            </div>
            <button onClick={() => loadSlots(data.doctor_id, data.date)}
              className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700">
              Check Availability
            </button>
          </div>

          {slots && (
            <div className="space-y-3">
              {slots.message && !slots.slots?.length ? (
                <div className="text-center py-8 text-gray-400">{slots.message}</div>
              ) : (
                <>
                  <div className="text-sm text-gray-600">
                    {slots.doctor_name} -- {slots.available_slots} of {slots.total_slots} slots available
                  </div>
                  <div className="grid grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
                    {slots.slots?.map((s: any, i: number) => (
                      <button key={i} disabled={!s.available}
                        onClick={() => { setData({ ...data, slot: s }); setStep("patient"); }}
                        className={`px-2 py-2 rounded-lg text-xs font-medium transition-colors
                          ${data.slot?.slot_start === s.slot_start ? "bg-blue-600 text-white ring-2 ring-blue-300" :
                            s.available ? "bg-green-50 text-green-700 border border-green-200 hover:bg-green-100" :
                            s.blocked ? "bg-red-50 text-red-400 border border-red-100 cursor-not-allowed" :
                            "bg-gray-100 text-gray-400 cursor-not-allowed"}`}>
                        {formatTime(s.slot_start)}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {step === "patient" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-gray-800">Select Patient</h3>
            <button onClick={() => setStep("slot")} className="text-sm text-blue-600 hover:underline">Back</button>
          </div>

          {data.patient ? (
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
              <div className="flex justify-between items-start">
                <div>
                  <div className="font-medium text-blue-900">{data.patient.first_name} {data.patient.last_name}</div>
                  <div className="text-xs text-blue-700 mt-1">UHID: {data.patient.uhid} | Phone: {data.patient.phone}</div>
                </div>
                <button onClick={() => { clearJustBooked?.(); setData({ ...data, patient: null }); }} className="text-xs text-blue-600 hover:underline">Change</button>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Appointment Type</label>
                  <select value={data.appointment_type} onChange={e => setData({ ...data, appointment_type: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white">
                    <option value="new">New Consultation</option>
                    <option value="follow_up">Follow Up</option>
                    <option value="review">Review</option>
                    <option value="referral">Referral</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Priority</label>
                  <select value={data.priority} onChange={e => setData({ ...data, priority: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white">
                    <option value="normal">Normal</option>
                    <option value="urgent">Urgent</option>
                    <option value="vip">VIP</option>
                  </select>
                </div>
              </div>
              <div className="mt-3">
                <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
                <textarea value={data.notes} onChange={e => setData({ ...data, notes: e.target.value })} rows={2}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" placeholder="Optional notes..." />
              </div>
              <div className="mt-3">
                <label className="block text-xs font-medium text-gray-700 mb-1">Referral Source</label>
                {data.referral_partner ? (
                  <div className="flex items-center gap-2 bg-green-50 border border-green-200 rounded-lg px-3 py-2">
                    <div className="flex-1">
                      <span className="text-sm font-medium text-green-900">{data.referral_partner.partner_name}</span>
                      <span className="ml-2 text-xs text-green-700">{data.referral_partner.partner_type?.replace(/_/g, " ")}</span>
                      {data.referral_partner.city && <span className="ml-1 text-xs text-green-600">| {data.referral_partner.city}</span>}
                    </div>
                    <button onClick={() => { setData({ ...data, referral_partner: null }); setReferralSearch(""); setReferralResults([]); }}
                      className="text-xs text-green-600 hover:underline">Clear</button>
                  </div>
                ) : showAddReferrer ? (
                  <div className="border border-blue-200 bg-blue-50/30 rounded-lg p-3 space-y-2">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-sm font-medium text-gray-700">Add New Referring Doctor</span>
                      <button onClick={() => { setShowAddReferrer(false); setReferrerError(""); }} className="text-xs text-blue-600 hover:underline">Back to Search</button>
                    </div>
                    {referrerError && <div className="text-xs text-red-600 bg-red-50 px-2 py-1 rounded">{referrerError}</div>}
                    <div className="grid grid-cols-2 gap-2">
                      <input type="text" placeholder="Doctor Name *" value={newReferrer.doctor_name}
                        onChange={e => setNewReferrer({ ...newReferrer, doctor_name: e.target.value })}
                        className="col-span-2 px-2 py-1.5 border border-gray-300 rounded text-sm" />
                      <input type="text" placeholder="Phone *" value={newReferrer.phone}
                        onChange={e => setNewReferrer({ ...newReferrer, phone: e.target.value })}
                        className="px-2 py-1.5 border border-gray-300 rounded text-sm" />
                      <input type="text" placeholder="City" value={newReferrer.city}
                        onChange={e => setNewReferrer({ ...newReferrer, city: e.target.value })}
                        className="px-2 py-1.5 border border-gray-300 rounded text-sm" />
                      <input type="text" placeholder="Specialisation" value={newReferrer.specialisation}
                        onChange={e => setNewReferrer({ ...newReferrer, specialisation: e.target.value })}
                        className="px-2 py-1.5 border border-gray-300 rounded text-sm" />
                      <input type="text" placeholder="Registration No." value={newReferrer.registration_number}
                        onChange={e => setNewReferrer({ ...newReferrer, registration_number: e.target.value })}
                        className="px-2 py-1.5 border border-gray-300 rounded text-sm" />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-gray-600">
                      <input type="checkbox" checked={newReferrer.is_rmp}
                        onChange={e => setNewReferrer({ ...newReferrer, is_rmp: e.target.checked })} />
                      Registered Medical Practitioner (RMP)
                    </label>
                    {newReferrer.is_rmp && (
                      <div className="text-xs text-amber-700 bg-amber-50 px-2 py-1 rounded">
                        Per NMC regulations, incentive payments to RMPs are permanently blocked.
                      </div>
                    )}
                    <button onClick={quickAddReferrer} disabled={addingReferrer}
                      className="w-full px-3 py-1.5 bg-blue-600 text-white rounded text-sm hover:bg-blue-700 disabled:opacity-50">
                      {addingReferrer ? "Adding..." : "Add & Select Doctor"}
                    </button>
                  </div>
                ) : (
                  <div className="relative">
                    <input type="text" value={referralSearch}
                      onChange={e => { setReferralSearch(e.target.value); searchReferralPartners(e.target.value); }}
                      placeholder="Search referral partner..."
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500" />
                    {referralSearch.length >= 2 && referralResults.length > 0 && (
                      <div className="absolute z-30 top-full left-0 right-0 bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto mt-1">
                        {referralResults.map((p: any) => (
                          <button key={p.id}
                            onClick={() => { setData({ ...data, referral_partner: p, appointment_type: "referral" }); setReferralSearch(""); setReferralResults([]); }}
                            className="w-full text-left px-3 py-2 hover:bg-blue-50 transition-colors border-b border-gray-100 last:border-b-0">
                            <div className="font-medium text-sm text-gray-900">{p.partner_name}</div>
                            <div className="text-xs text-gray-500">{p.partner_code} | {p.partner_type?.replace(/_/g, " ")}{p.city ? ` | ${p.city}` : ""}</div>
                          </button>
                        ))}
                      </div>
                    )}
                    <button onClick={() => setShowAddReferrer(true)}
                      className="mt-1.5 text-xs text-blue-600 hover:underline">
                      + Add New Referring Doctor
                    </button>
                  </div>
                )}
              </div>
              <button onClick={() => setStep("confirm")} className="mt-3 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700">
                Review & Confirm
              </button>
            </div>
          ) : showInlineRegistration ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-sm font-medium text-gray-700">Register New Patient</h4>
                <button onClick={() => setShowInlineRegistration(false)} className="text-sm text-blue-600 hover:underline">Back to Search</button>
              </div>
              <PatientRegistrationForm
                onComplete={() => setShowInlineRegistration(false)}
                onRegistered={(patient: any) => {
                  setData({ ...data, patient });
                  setShowInlineRegistration(false);
                  setPatientSearch("");
                  setPatientResults([]);
                }}
                showSearchMode={false}
                hideSuccessScreen={true}
                compact={true}
              />
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex gap-2">
                <input type="text" value={patientSearch} onChange={e => { setPatientSearch(e.target.value); searchPatients(e.target.value); }}
                  placeholder="Search by name, UHID, phone..."
                  className="flex-1 px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500" />
                <button onClick={() => setShowInlineRegistration(true)}
                  className="px-4 py-2.5 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 whitespace-nowrap">
                  + Register New Patient
                </button>
              </div>
              {patientResults.length > 0 && (
                <div className="border border-gray-200 rounded-lg divide-y max-h-64 overflow-y-auto">
                  {patientResults.map((p: any) => (
                    <button key={p.id} onClick={() => { setData({ ...data, patient: p }); setPatientSearch(""); setPatientResults([]); }}
                      className="w-full text-left px-4 py-3 hover:bg-blue-50 transition-colors">
                      <div className="font-medium text-gray-900">{p.first_name} {p.last_name}</div>
                      <div className="text-xs text-gray-500">{p.uhid} | {p.phone} | {p.gender === "M" ? "Male" : p.gender === "F" ? "Female" : "Other"} | {calcAge(p.date_of_birth)}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {step === "confirm" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-gray-800">Confirm Appointment</h3>
            <button onClick={() => { clearJustBooked?.(); setStep("patient"); }} className="text-sm text-blue-600 hover:underline">Back</button>
          </div>
          <div className="bg-gray-50 rounded-xl p-6 space-y-4">
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div><span className="text-gray-500">Patient:</span> <span className="font-medium">{data.patient?.first_name} {data.patient?.last_name}</span></div>
              <div><span className="text-gray-500">UHID:</span> <span className="font-mono text-xs">{data.patient?.uhid}</span></div>
              <div><span className="text-gray-500">Doctor:</span> <span className="font-medium">{doctors.find((d: any) => String(d.id) === String(data.doctor_id))?.first_name} {doctors.find((d: any) => String(d.id) === String(data.doctor_id))?.last_name}</span></div>
              <div><span className="text-gray-500">Date:</span> <span className="font-medium">{data.date}</span></div>
              <div><span className="text-gray-500">Time:</span> <span className="font-medium">{formatTime(data.slot?.slot_start)} - {formatTime(data.slot?.slot_end)}</span></div>
              <div><span className="text-gray-500">Type:</span> <span className="font-medium">{data.appointment_type?.replace(/_/g, " ")}</span></div>
              <div><span className="text-gray-500">Priority:</span> <span className="font-medium capitalize">{data.priority}</span></div>
              <div><span className="text-gray-500">Fees:</span> <span className="font-medium">Rs. {data.slot?.consultation_fees || 0}</span></div>
              {data.slot?.consultation_room && <div><span className="text-gray-500">Room:</span> <span className="font-medium">{data.slot.consultation_room}</span></div>}
              {data.referral_partner && <div><span className="text-gray-500">Referral Source:</span> <span className="font-medium">{data.referral_partner.partner_name}</span> <span className="text-xs text-gray-400">({data.referral_partner.partner_type?.replace(/_/g, " ")})</span></div>}
            </div>
            {data.notes && <div className="text-sm"><span className="text-gray-500">Notes:</span> {data.notes}</div>}
            <div className="flex gap-3 pt-2">
              <button onClick={() => { clearJustBooked?.(); setStep("patient"); }} className="px-4 py-2 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50">Go Back</button>
              {(() => {
                const alreadyBooked = data.patient?.id != null && bookedPatientIds?.has(data.patient.id);
                if (justBooked) {
                  return (
                    <>
                      <button disabled
                        className="px-6 py-2 bg-green-600 text-white rounded-lg text-sm font-medium opacity-90 cursor-default flex items-center gap-2"
                        aria-label="Appointment booked">
                        <span aria-hidden>✓</span> Appointment Booked
                      </button>
                      <button onClick={onResetBookingForm}
                        className="px-4 py-2 border border-blue-300 rounded-lg text-sm text-blue-700 hover:bg-blue-50">
                        Book Another
                      </button>
                      <button onClick={onGoToToday}
                        className="px-4 py-2 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50">
                        View Today's Appointments
                      </button>
                    </>
                  );
                }
                if (alreadyBooked) {
                  return (
                    <button disabled
                      className="px-6 py-2 bg-gray-300 text-gray-600 rounded-lg text-sm font-medium cursor-not-allowed"
                      aria-label="Appointment already booked">
                      Appointment Already Booked
                    </button>
                  );
                }
                return (
                  <button onClick={onBook} disabled={loading}
                    className="px-6 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
                    {loading ? "Booking..." : "Confirm Appointment"}
                  </button>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function DoctorSchedules({ schedules, doctors, filterDoctor, setFilterDoctor, scheduleForm, setScheduleForm, onSave, onDelete, departments }: any) {
  const grouped = schedules.reduce((acc: any, s: any) => {
    const key = `${s.doctor_first_name} ${s.doctor_last_name}`;
    if (!acc[key]) acc[key] = [];
    acc[key].push(s);
    return acc;
  }, {} as Record<string, any[]>);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-3 items-end">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Filter Doctor</label>
            <select value={filterDoctor} onChange={e => setFilterDoctor(e.target.value)}
              className="px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white min-w-[180px]">
              <option value="">All Doctors</option>
              {doctors.map((d: any) => <option key={d.id} value={d.id}>{d.first_name} {d.last_name}</option>)}
            </select>
          </div>
        </div>
        <button onClick={() => setScheduleForm({ doctor_id: "", department_id: "", day_of_week: 1, slot_start: "09:00", slot_end: "13:00", slot_duration_min: 15, max_patients_per_slot: 1, consultation_room: "", consultation_fees: 500 })}
          className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700">
          Add Schedule
        </button>
      </div>

      {scheduleForm && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-3">
          <h4 className="font-semibold text-sm text-blue-900">
            {scheduleForm.id ? "Edit Schedule" : "New Schedule"}
          </h4>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Doctor</label>
              <select value={scheduleForm.doctor_id} onChange={e => setScheduleForm({ ...scheduleForm, doctor_id: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg text-sm bg-white">
                <option value="">Select Doctor</option>
                {doctors.map((d: any) => <option key={d.id} value={d.id}>{d.first_name} {d.last_name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Department</label>
              <select value={scheduleForm.department_id} onChange={e => setScheduleForm({ ...scheduleForm, department_id: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg text-sm bg-white">
                <option value="">Select</option>
                {departments.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Day</label>
              <select value={scheduleForm.day_of_week} onChange={e => setScheduleForm({ ...scheduleForm, day_of_week: parseInt(e.target.value) })}
                className="w-full px-3 py-2 border rounded-lg text-sm bg-white">
                {DAYS.map((d, i) => <option key={i} value={i}>{d}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Room</label>
              <input type="text" value={scheduleForm.consultation_room} onChange={e => setScheduleForm({ ...scheduleForm, consultation_room: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg text-sm" placeholder="e.g. Room 101" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Start Time</label>
              <input type="time" value={scheduleForm.slot_start} onChange={e => setScheduleForm({ ...scheduleForm, slot_start: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">End Time</label>
              <input type="time" value={scheduleForm.slot_end} onChange={e => setScheduleForm({ ...scheduleForm, slot_end: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Slot Duration (min)</label>
              <input type="number" value={scheduleForm.slot_duration_min} onChange={e => setScheduleForm({ ...scheduleForm, slot_duration_min: parseInt(e.target.value) })}
                className="w-full px-3 py-2 border rounded-lg text-sm" min={5} max={60} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Fees (Rs.)</label>
              <input type="number" value={scheduleForm.consultation_fees} onChange={e => setScheduleForm({ ...scheduleForm, consultation_fees: parseInt(e.target.value) })}
                className="w-full px-3 py-2 border rounded-lg text-sm" min={0} />
            </div>
          </div>
          <div className="flex gap-2">
            <button onClick={onSave} disabled={!scheduleForm.doctor_id}
              className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 disabled:opacity-50">Save</button>
            <button onClick={() => setScheduleForm(null)}
              className="px-4 py-2 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50">Cancel</button>
          </div>
        </div>
      )}

      {Object.keys(grouped).length === 0 ? (
        <div className="text-center py-12 text-gray-400">No schedules configured</div>
      ) : (
        Object.entries(grouped).map(([doctor, items]: [string, any]) => (
          <div key={doctor} className="border border-gray-200 rounded-xl overflow-hidden">
            <div className="bg-gray-50 px-4 py-3 border-b">
              <div className="font-medium text-gray-900">{doctor}</div>
              <div className="text-xs text-gray-500">{items[0]?.specialization} | {items[0]?.department_name}</div>
            </div>
            <table className="w-full text-sm">
              <thead className="bg-gray-50/50">
                <tr>
                  {["Day", "Time", "Duration", "Max/Slot", "Room", "Fees", ""].map(h =>
                    <th key={h} className="px-4 py-2 text-left text-xs font-medium text-gray-500">{h}</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {items.map((s: any) => (
                  <tr key={s.id} className="hover:bg-gray-50">
                    <td className="px-4 py-2 font-medium">{DAYS[s.day_of_week]}</td>
                    <td className="px-4 py-2">{formatTime(s.slot_start)} - {formatTime(s.slot_end)}</td>
                    <td className="px-4 py-2">{s.slot_duration_min} min</td>
                    <td className="px-4 py-2">{s.max_patients_per_slot}</td>
                    <td className="px-4 py-2">{s.consultation_room || "-"}</td>
                    <td className="px-4 py-2">Rs. {s.consultation_fees}</td>
                    <td className="px-4 py-2">
                      <button onClick={() => onDelete(s.id)} className="text-xs text-red-600 hover:underline">Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))
      )}
    </div>
  );
}

function LeavesBlocks({ leaves, doctors, leaveForm, setLeaveForm, onSave, onCancel }: any) {
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold text-gray-800">Upcoming Leaves & Blocks</h3>
        <button onClick={() => setLeaveForm({ doctor_id: "", block_date: "", block_type: "leave", reason: "", is_full_day: true, block_start: "", block_end: "" })}
          className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700">
          Add Leave / Block
        </button>
      </div>

      {leaveForm && (
        <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-4 space-y-3">
          <h4 className="font-semibold text-sm text-yellow-900">New Leave / Block</h4>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Doctor</label>
              <select value={leaveForm.doctor_id} onChange={e => setLeaveForm({ ...leaveForm, doctor_id: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg text-sm bg-white">
                <option value="">Select Doctor</option>
                {doctors.map((d: any) => <option key={d.id} value={d.id}>{d.first_name} {d.last_name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Date</label>
              <input type="date" value={leaveForm.block_date} onChange={e => setLeaveForm({ ...leaveForm, block_date: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg text-sm" min={new Date().toISOString().split("T")[0]} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Type</label>
              <select value={leaveForm.block_type} onChange={e => setLeaveForm({ ...leaveForm, block_type: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg text-sm bg-white">
                {["leave", "conference", "surgery", "personal", "emergency", "training"].map(t =>
                  <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>
                )}
              </select>
            </div>
            <div className="col-span-2">
              <label className="block text-xs font-medium text-gray-700 mb-1">Reason</label>
              <input type="text" value={leaveForm.reason} onChange={e => setLeaveForm({ ...leaveForm, reason: e.target.value })}
                className="w-full px-3 py-2 border rounded-lg text-sm" placeholder="Optional reason" />
            </div>
            <div className="flex items-center gap-2">
              <input type="checkbox" checked={leaveForm.is_full_day} onChange={e => setLeaveForm({ ...leaveForm, is_full_day: e.target.checked })}
                className="rounded" id="fullday" />
              <label htmlFor="fullday" className="text-sm text-gray-700">Full Day</label>
            </div>
            {!leaveForm.is_full_day && (
              <>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">From Time</label>
                  <input type="time" value={leaveForm.block_start} onChange={e => setLeaveForm({ ...leaveForm, block_start: e.target.value })}
                    className="w-full px-3 py-2 border rounded-lg text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">To Time</label>
                  <input type="time" value={leaveForm.block_end} onChange={e => setLeaveForm({ ...leaveForm, block_end: e.target.value })}
                    className="w-full px-3 py-2 border rounded-lg text-sm" />
                </div>
              </>
            )}
          </div>
          <div className="flex gap-2">
            <button onClick={onSave} disabled={!leaveForm.doctor_id || !leaveForm.block_date}
              className="px-4 py-2 bg-yellow-600 text-white rounded-lg text-sm hover:bg-yellow-700 disabled:opacity-50">Save</button>
            <button onClick={() => setLeaveForm(null)}
              className="px-4 py-2 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50">Cancel</button>
          </div>
        </div>
      )}

      {leaves.length === 0 ? (
        <div className="text-center py-12 text-gray-400">No upcoming leaves or blocks</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50">
              <tr>
                {["Doctor", "Date", "Type", "Time", "Reason", "Status", "Actions"].map(h =>
                  <th key={h} className="px-4 py-2.5 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">{h}</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {leaves.map((l: any) => (
                <tr key={l.id} className="hover:bg-gray-50">
                  <td className="px-4 py-2.5 font-medium">{l.doctor_first_name} {l.doctor_last_name}</td>
                  <td className="px-4 py-2.5">{l.block_date?.split("T")[0]}</td>
                  <td className="px-4 py-2.5">
                    <span className="text-xs px-2 py-0.5 rounded bg-yellow-100 text-yellow-800 capitalize">{l.block_type}</span>
                  </td>
                  <td className="px-4 py-2.5">{l.is_full_day ? "Full Day" : `${formatTime(l.block_start)} - ${formatTime(l.block_end)}`}</td>
                  <td className="px-4 py-2.5 text-gray-600">{l.reason || "-"}</td>
                  <td className="px-4 py-2.5">
                    <span className={`text-xs px-2 py-0.5 rounded capitalize ${l.status === "approved" ? "bg-green-100 text-green-800" : l.status === "cancelled" ? "bg-red-100 text-red-800" : "bg-gray-100"}`}>
                      {l.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    {l.status === "approved" && (
                      <button onClick={() => onCancel(l.id)} className="text-xs text-red-600 hover:underline">Cancel</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
