import { useState, useEffect, useCallback, lazy, Suspense } from "react";
import OPDAppointments from "./OPDAppointments";
import OPDVisits from "./OPDVisits";
import OPDDashboard from "./OPDDashboard";

const OPDConsent = lazy(() => import("./OPDConsent"));
const OPDCDSS = lazy(() => import("./OPDCDSS"));
const OPDGrievance = lazy(() => import("./OPDGrievance"));
const OPDProcedures = lazy(() => import("./OPDProcedures"));
const OPDMedicalRecords = lazy(() => import("./OPDMedicalRecords"));
const OPDPrescriptionAI = lazy(() => import("./OPDPrescriptionAI"));

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

type MainTab = "dashboard" | "registration" | "patient-list" | "duplicates" | "appointments" | "visits" | "consent" | "cdss" | "grievance" | "procedures" | "records" | "prescriptions";

interface PatientForm {
  first_name: string; last_name: string; date_of_birth: string; gender: string; phone: string;
  email: string; alternate_phone: string; address_line1: string; address_line2: string;
  city: string; district: string; state: string; pincode: string; blood_group: string;
  aadhaar_number: string; marital_status: string; occupation: string; religion: string;
  nationality: string; emergency_contact: string; emergency_phone: string; emergency_contact_relation: string;
  has_insurance: boolean; policy_number: string; known_allergies: any[]; chronic_conditions: any[];
  preferred_language: string; sms_consent: boolean; whatsapp_consent: boolean; email_consent: boolean;
  registration_source: string;
}

const emptyForm: PatientForm = {
  first_name: "", last_name: "", date_of_birth: "", gender: "", phone: "",
  email: "", alternate_phone: "", address_line1: "", address_line2: "",
  city: "", district: "", state: "Andhra Pradesh", pincode: "", blood_group: "",
  aadhaar_number: "", marital_status: "", occupation: "", religion: "",
  nationality: "Indian", emergency_contact: "", emergency_phone: "", emergency_contact_relation: "",
  has_insurance: false, policy_number: "", known_allergies: [], chronic_conditions: [],
  preferred_language: "en", sms_consent: true, whatsapp_consent: true, email_consent: false,
  registration_source: "walk_in",
};

function completeness(f: PatientForm): number {
  const fields = [
    f.first_name, f.last_name, f.date_of_birth, f.gender, f.phone,
    f.email, f.address_line1, f.city, f.pincode, f.blood_group,
    f.emergency_contact, f.emergency_phone, f.aadhaar_number, f.marital_status, f.occupation
  ];
  const filled = fields.filter(v => v && String(v).trim()).length;
  return Math.round((filled / fields.length) * 100);
}

export default function OPDModule() {
  const [mainTab, setMainTab] = useState<MainTab>("dashboard");
  const [patients, setPatients] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [duplicates, setDuplicates] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const loadPatients = useCallback(async () => {
    try {
      const r = await fetch(`${API}/api/opd/patients/search?q=${encodeURIComponent(searchQuery)}`, { headers: headers() });
      if (r.ok) setPatients(await r.json());
    } catch {}
  }, [searchQuery]);

  const loadDuplicates = useCallback(async () => {
    try {
      const r = await fetch(`${API}/api/opd/patients/duplicates/pending`, { headers: headers() });
      if (r.ok) setDuplicates(await r.json());
    } catch {}
  }, []);

  useEffect(() => {
    if (mainTab === "patient-list") loadPatients();
    if (mainTab === "duplicates") loadDuplicates();
  }, [mainTab, loadPatients, loadDuplicates]);

  const tabs: { id: MainTab; label: string; group?: string }[] = [
    { id: "dashboard", label: "Dashboard" },
    { id: "registration", label: "Registration" },
    { id: "appointments", label: "Appointments" },
    { id: "visits", label: "Visits" },
    { id: "patient-list", label: "Directory" },
    { id: "duplicates", label: "Duplicates" },
    { id: "consent", label: "Consent", group: "ai" },
    { id: "cdss", label: "CDSS", group: "ai" },
    { id: "grievance", label: "Grievance", group: "ai" },
    { id: "procedures", label: "Procedures", group: "ai" },
    { id: "records", label: "Records", group: "ai" },
    { id: "prescriptions", label: "Rx Intelligence", group: "ai" },
  ];

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="border-b bg-white px-6 py-4">
        <h1 className="text-xl font-semibold text-gray-900 tracking-tight">OPD Module</h1>
        <p className="text-sm text-gray-500 mt-1">Patient Master, Registration, Appointments & Visits</p>
      </div>

      <div className="border-b bg-white px-6 overflow-x-auto">
        <div className="flex gap-0.5 min-w-max">
          {tabs.map((t, i) => (
            <span key={t.id} className="flex items-center">
              {i > 0 && tabs[i - 1].group !== t.group && t.group === "ai" && (
                <span className="mx-1 text-gray-300">|</span>
              )}
              <button
                onClick={() => setMainTab(t.id)}
                className={`px-3 py-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                  mainTab === t.id
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                {t.label}
              </button>
            </span>
          ))}
        </div>
      </div>

      <div className="p-6">
        {mainTab === "dashboard" && (
          <OPDDashboard />
        )}
        {mainTab === "registration" && (
          <RegistrationForm onComplete={() => { setMainTab("patient-list"); loadPatients(); }} />
        )}
        {mainTab === "patient-list" && (
          <PatientDirectory
            patients={patients}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onSearch={loadPatients}
            loading={loading}
          />
        )}
        {mainTab === "appointments" && (
          <OPDAppointments />
        )}
        {mainTab === "visits" && (
          <OPDVisits />
        )}
        {mainTab === "duplicates" && (
          <DuplicateReview duplicates={duplicates} onResolve={loadDuplicates} />
        )}
        <Suspense fallback={<div className="text-sm text-gray-500 py-8 text-center">Loading module...</div>}>
          {mainTab === "consent" && <OPDConsent />}
          {mainTab === "cdss" && <OPDCDSS />}
          {mainTab === "grievance" && <OPDGrievance />}
          {mainTab === "procedures" && <OPDProcedures />}
          {mainTab === "records" && <OPDMedicalRecords />}
          {mainTab === "prescriptions" && <OPDPrescriptionAI />}
        </Suspense>
      </div>
    </div>
  );
}

function RegistrationForm({ onComplete }: { onComplete: () => void }) {
  const [form, setForm] = useState<PatientForm>({ ...emptyForm });
  const [formTab, setFormTab] = useState<"demographics" | "contact" | "medical" | "insurance">("demographics");
  const [dupWarning, setDupWarning] = useState<any>(null);
  const [dupMatches, setDupMatches] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState<any>(null);
  const [allergyForm, setAllergyForm] = useState({ allergen: "", reaction_type: "", severity: "mild" });
  const [showAllergyAdd, setShowAllergyAdd] = useState(false);
  const [searchMode, setSearchMode] = useState(true);
  const [searchPhone, setSearchPhone] = useState("");
  const [searchResult, setSearchResult] = useState<any>(null);
  const [returnPatient, setReturnPatient] = useState<any>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, boolean>>({});

  const set = (k: keyof PatientForm, v: any) => {
    setForm(prev => ({ ...prev, [k]: v }));
    if (fieldErrors[k]) setFieldErrors(prev => ({ ...prev, [k]: false }));
    if (formError) setFormError(null);
  };
  const pct = completeness(form);

  async function searchReturning() {
    if (!searchPhone.trim()) return;
    try {
      const r = await fetch(`${API}/api/opd/patients/search?phone=${encodeURIComponent(searchPhone)}`, { headers: headers() });
      if (r.ok) {
        const data = await r.json();
        if (data.length > 0) {
          setSearchResult(data[0]);
        } else {
          setSearchResult(null);
          setSearchMode(false);
        }
      }
    } catch {}
  }

  function proceedAsReturning() {
    setReturnPatient(searchResult);
    setSearchMode(false);
  }

  function proceedAsNew() {
    if (searchPhone) set("phone", searchPhone);
    setSearchMode(false);
    setSearchResult(null);
  }

  async function checkDuplicates() {
    if (!form.phone) return;
    try {
      const r = await fetch(`${API}/api/opd/patients/check-duplicate`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          phone: form.phone,
          first_name: form.first_name,
          last_name: form.last_name,
          date_of_birth: form.date_of_birth,
          aadhaar_number: form.aadhaar_number || undefined
        })
      });
      if (r.ok) {
        const data = await r.json();
        setDupMatches(data.duplicates);
        setDupWarning(data.has_blocking ? "blocking" : data.duplicates.length > 0 ? "warning" : null);
      }
    } catch {}
  }

  async function handleSubmit() {
    const required: { key: keyof PatientForm; label: string }[] = [
      { key: "first_name", label: "First Name" },
      { key: "last_name", label: "Last Name" },
      { key: "date_of_birth", label: "Date of Birth" },
      { key: "gender", label: "Gender" },
      { key: "phone", label: "Phone" },
    ];
    const missing = required.filter(f => !form[f.key] || !String(form[f.key]).trim());
    if (missing.length > 0) {
      const errs: Record<string, boolean> = {};
      missing.forEach(f => { errs[f.key] = true; });
      setFieldErrors(errs);
      setFormError(`Please fill mandatory fields: ${missing.map(f => f.label).join(", ")}`);
      const firstMissingTab = missing[0].key;
      if (["first_name", "last_name", "date_of_birth", "gender", "phone"].includes(firstMissingTab)) {
        setFormTab("demographics");
      }
      return;
    }
    setFormError(null);
    setFieldErrors({});
    setSaving(true);
    try {
      const r = await fetch(`${API}/api/opd/patients/register`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ ...form, force_register: true })
      });
      const data = await r.json();
      if (r.ok) {
        setSuccess(data);
        setDupWarning(null);
        setDupMatches([]);
      } else {
        setFormError(data.error || "Registration failed. Please check your inputs and try again.");
      }
    } catch (err: any) { setFormError(err.message || "Network error. Please try again."); }
    finally { setSaving(false); }
  }

  if (success) {
    return (
      <div className="max-w-2xl mx-auto">
        <div className="bg-white rounded-lg border p-8 text-center">
          <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
            <svg className="w-8 h-8 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
          </div>
          <h2 className="text-xl font-semibold text-gray-900 mb-2">Registration Complete</h2>
          <div className="bg-gray-50 rounded-lg p-4 mt-4 text-left space-y-2">
            <div className="flex justify-between"><span className="text-gray-500">UHID</span><span className="font-mono font-semibold text-blue-700 text-lg">{success.uhid}</span></div>
            <div className="flex justify-between"><span className="text-gray-500">Name</span><span className="font-medium">{success.first_name} {success.last_name}</span></div>
            <div className="flex justify-between"><span className="text-gray-500">Phone</span><span>{success.phone}</span></div>
            <div className="flex justify-between"><span className="text-gray-500">Gender</span><span>{success.gender}</span></div>
          </div>
          <div className="flex gap-3 mt-6 justify-center">
            <button onClick={() => { setForm({ ...emptyForm }); setSuccess(null); setSearchMode(true); setSearchPhone(""); }} className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700">Register Another</button>
            <button onClick={onComplete} className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50">Go to Patient List</button>
          </div>
        </div>
      </div>
    );
  }

  if (returnPatient) {
    return (
      <div className="max-w-3xl mx-auto">
        <div className="bg-white rounded-lg border p-6">
          <h2 className="text-lg font-semibold mb-4">Returning Patient</h2>
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-4">
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div><span className="text-gray-500">UHID:</span> <span className="font-mono font-semibold">{returnPatient.uhid || returnPatient.mrn}</span></div>
              <div><span className="text-gray-500">Name:</span> <span className="font-medium">{returnPatient.first_name} {returnPatient.last_name}</span></div>
              <div><span className="text-gray-500">Phone:</span> {returnPatient.phone}</div>
              <div><span className="text-gray-500">Gender:</span> {returnPatient.gender}</div>
              {returnPatient.last_visit_date && <div><span className="text-gray-500">Last Visit:</span> {new Date(returnPatient.last_visit_date).toLocaleDateString("en-IN")}</div>}
              <div><span className="text-gray-500">Total Visits:</span> {returnPatient.total_visits || 0}</div>
            </div>
          </div>
          <h3 className="font-medium text-sm text-gray-700 mb-3">Quick Update Check</h3>
          <div className="space-y-2 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" className="rounded" /> Phone number is still {returnPatient.phone}</label>
            <label className="flex items-center gap-2"><input type="checkbox" className="rounded" /> No change in address</label>
            <label className="flex items-center gap-2"><input type="checkbox" className="rounded" /> No new allergies</label>
            <label className="flex items-center gap-2"><input type="checkbox" className="rounded" /> No changes to insurance</label>
          </div>
          <div className="flex gap-3 mt-6">
            <button onClick={onComplete} className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700">Proceed to Appointment</button>
            <button onClick={() => { setReturnPatient(null); setSearchMode(true); }} className="px-4 py-2 border rounded-lg text-sm text-gray-700 hover:bg-gray-50">Back</button>
          </div>
        </div>
      </div>
    );
  }

  if (searchMode) {
    return (
      <div className="max-w-lg mx-auto">
        <div className="bg-white rounded-lg border p-6">
          <h2 className="text-lg font-semibold mb-1">Patient Lookup</h2>
          <p className="text-sm text-gray-500 mb-4">Search by phone number, UHID, or Aadhaar before registering a new patient.</p>
          <div className="space-y-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Phone Number</label>
              <input
                value={searchPhone}
                onChange={e => setSearchPhone(e.target.value)}
                placeholder="Enter 10-digit phone number"
                className="w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                onKeyDown={e => e.key === "Enter" && searchReturning()}
              />
            </div>
            {searchResult && (
              <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
                <p className="text-sm font-medium text-yellow-800 mb-2">Existing patient found with this phone</p>
                <div className="text-sm text-gray-700">
                  <p><strong>{searchResult.first_name} {searchResult.last_name}</strong> ({searchResult.gender})</p>
                  <p className="text-gray-500">UHID: {searchResult.uhid || searchResult.mrn}</p>
                </div>
                <div className="flex gap-2 mt-3">
                  <button onClick={proceedAsReturning} className="px-3 py-1.5 bg-blue-600 text-white rounded text-sm hover:bg-blue-700">This is the patient</button>
                  <button onClick={() => setSearchResult(null)} className="px-3 py-1.5 border rounded text-sm text-gray-700 hover:bg-gray-50">Different person</button>
                </div>
              </div>
            )}
            {searchResult === null && searchPhone.length >= 10 && (
              <p className="text-sm text-green-600">No existing patient found. You can register as new.</p>
            )}
            <div className="flex gap-3 pt-2">
              <button onClick={searchReturning} className="px-4 py-2 bg-gray-800 text-white rounded-lg text-sm font-medium hover:bg-gray-900">Search</button>
              <button onClick={proceedAsNew} className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50">New Registration</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const formTabs: { id: typeof formTab; label: string }[] = [
    { id: "demographics", label: "Demographics" },
    { id: "contact", label: "Contact & Address" },
    { id: "medical", label: "Medical Alerts" },
    { id: "insurance", label: "Insurance" },
  ];

  return (
    <div className="max-w-4xl mx-auto">
      {dupWarning && (
        <div className={`mb-4 p-4 rounded-lg border ${dupWarning === "blocking" ? "bg-red-50 border-red-300" : "bg-yellow-50 border-yellow-300"}`}>
          <p className={`text-sm font-medium ${dupWarning === "blocking" ? "text-red-800" : "text-yellow-800"}`}>
            {dupWarning === "blocking"
              ? "Existing patient found with same phone. Please verify before creating new record."
              : "Patient with similar details exists. Please confirm this is a different person."}
          </p>
          {dupMatches.map((m: any, i: number) => (
            <div key={i} className="mt-2 text-sm text-gray-700">
              {m.first_name} {m.last_name} | UHID: {m.uhid || "N/A"} | Phone: {m.phone} | Match: {m.match_type}
            </div>
          ))}
        </div>
      )}

      <div className="bg-white rounded-lg border">
        <div className="px-6 py-4 border-b flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">New Patient Registration</h2>
            <p className="text-xs text-gray-500 mt-0.5">Fields marked with * are mandatory</p>
          </div>
          <div className="flex items-center gap-3">
            <div className="text-right">
              <div className="text-xs text-gray-500">Profile Completeness</div>
              <div className="text-sm font-semibold">{pct}%</div>
            </div>
            <div className="w-20 h-2 bg-gray-200 rounded-full overflow-hidden">
              <div className={`h-full rounded-full transition-all ${pct >= 80 ? "bg-green-500" : pct >= 50 ? "bg-yellow-500" : "bg-red-400"}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
        </div>

        <div className="border-b px-6">
          <div className="flex gap-1">
            {formTabs.map(t => (
              <button
                key={t.id}
                onClick={() => setFormTab(t.id)}
                className={`px-3 py-2.5 text-sm font-medium border-b-2 transition-colors ${
                  formTab === t.id ? "border-blue-600 text-blue-600" : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-6">
          {formTab === "demographics" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field label="First Name *" value={form.first_name} onChange={v => set("first_name", v)} error={fieldErrors.first_name} />
              <Field label="Last Name *" value={form.last_name} onChange={v => set("last_name", v)} error={fieldErrors.last_name} />
              <Field label="Date of Birth *" type="date" value={form.date_of_birth} onChange={v => set("date_of_birth", v)} error={fieldErrors.date_of_birth} />
              <SelectField label="Gender *" value={form.gender} onChange={v => set("gender", v)} error={fieldErrors.gender} options={[
                { value: "", label: "Select" }, { value: "M", label: "Male" }, { value: "F", label: "Female" }, { value: "O", label: "Other" }
              ]} />
              <Field label="Phone *" value={form.phone} onChange={v => set("phone", v)} onBlur={checkDuplicates} error={fieldErrors.phone} />
              <Field label="Alternate Phone" value={form.alternate_phone} onChange={v => set("alternate_phone", v)} />
              <SelectField label="Blood Group" value={form.blood_group} onChange={v => set("blood_group", v)} options={[
                { value: "", label: "Select" }, { value: "A+", label: "A+" }, { value: "A-", label: "A-" },
                { value: "B+", label: "B+" }, { value: "B-", label: "B-" }, { value: "AB+", label: "AB+" },
                { value: "AB-", label: "AB-" }, { value: "O+", label: "O+" }, { value: "O-", label: "O-" }
              ]} />
              <SelectField label="Marital Status" value={form.marital_status} onChange={v => set("marital_status", v)} options={[
                { value: "", label: "Select" }, { value: "single", label: "Single" }, { value: "married", label: "Married" },
                { value: "divorced", label: "Divorced" }, { value: "widowed", label: "Widowed" }
              ]} />
              <Field label="Occupation" value={form.occupation} onChange={v => set("occupation", v)} />
              <Field label="Religion" value={form.religion} onChange={v => set("religion", v)} />
              <Field label="Aadhaar Number" value={form.aadhaar_number} onChange={v => set("aadhaar_number", v)} placeholder="12-digit Aadhaar" />
              <SelectField label="Registration Source" value={form.registration_source} onChange={v => set("registration_source", v)} options={[
                { value: "walk_in", label: "Walk-in" }, { value: "online", label: "Online" },
                { value: "phone", label: "Phone" }, { value: "referral", label: "Referral" }, { value: "emergency", label: "Emergency" }
              ]} />
            </div>
          )}

          {formTab === "contact" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field label="Email" type="email" value={form.email} onChange={v => set("email", v)} />
              <Field label="Address Line 1" value={form.address_line1} onChange={v => set("address_line1", v)} />
              <Field label="Address Line 2" value={form.address_line2} onChange={v => set("address_line2", v)} />
              <Field label="City" value={form.city} onChange={v => set("city", v)} />
              <Field label="District" value={form.district} onChange={v => set("district", v)} />
              <SelectField label="State" value={form.state} onChange={v => set("state", v)} options={[
                { value: "Andhra Pradesh", label: "Andhra Pradesh" }, { value: "Telangana", label: "Telangana" },
                { value: "Karnataka", label: "Karnataka" }, { value: "Tamil Nadu", label: "Tamil Nadu" },
                { value: "Maharashtra", label: "Maharashtra" }, { value: "Kerala", label: "Kerala" },
                { value: "Delhi", label: "Delhi" }, { value: "Other", label: "Other" }
              ]} />
              <Field label="Pincode" value={form.pincode} onChange={v => set("pincode", v)} />
              <div className="col-span-2 border-t pt-4 mt-2">
                <h3 className="font-medium text-sm text-gray-700 mb-3">Emergency Contact</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <Field label="Contact Name" value={form.emergency_contact} onChange={v => set("emergency_contact", v)} />
                  <Field label="Contact Phone" value={form.emergency_phone} onChange={v => set("emergency_phone", v)} />
                  <SelectField label="Relation" value={form.emergency_contact_relation} onChange={v => set("emergency_contact_relation", v)} options={[
                    { value: "", label: "Select" }, { value: "spouse", label: "Spouse" }, { value: "parent", label: "Parent" },
                    { value: "child", label: "Child" }, { value: "sibling", label: "Sibling" }, { value: "friend", label: "Friend" }, { value: "other", label: "Other" }
                  ]} />
                </div>
              </div>
              <div className="col-span-2 border-t pt-4 mt-2">
                <h3 className="font-medium text-sm text-gray-700 mb-3">Communication Preferences</h3>
                <div className="flex gap-6">
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.sms_consent} onChange={e => set("sms_consent", e.target.checked)} className="rounded" /> SMS</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.whatsapp_consent} onChange={e => set("whatsapp_consent", e.target.checked)} className="rounded" /> WhatsApp</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.email_consent} onChange={e => set("email_consent", e.target.checked)} className="rounded" /> Email</label>
                </div>
              </div>
            </div>
          )}

          {formTab === "medical" && (
            <div className="space-y-6">
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="font-medium text-sm text-gray-700">Known Allergies</h3>
                  <button onClick={() => setShowAllergyAdd(!showAllergyAdd)} className="text-sm text-blue-600 hover:text-blue-700 font-medium">
                    {showAllergyAdd ? "Cancel" : "+ Add Allergy"}
                  </button>
                </div>
                {showAllergyAdd && (
                  <div className="grid grid-cols-3 gap-3 mb-3">
                    <Field label="Allergen" value={allergyForm.allergen} onChange={v => setAllergyForm(p => ({ ...p, allergen: v }))} />
                    <Field label="Reaction Type" value={allergyForm.reaction_type} onChange={v => setAllergyForm(p => ({ ...p, reaction_type: v }))} />
                    <div className="flex items-end gap-2">
                      <SelectField label="Severity" value={allergyForm.severity} onChange={v => setAllergyForm(p => ({ ...p, severity: v }))} options={[
                        { value: "mild", label: "Mild" }, { value: "moderate", label: "Moderate" }, { value: "severe", label: "Severe" }
                      ]} />
                      <button
                        onClick={() => {
                          if (allergyForm.allergen) {
                            set("known_allergies", [...form.known_allergies, { ...allergyForm }]);
                            setAllergyForm({ allergen: "", reaction_type: "", severity: "mild" });
                            setShowAllergyAdd(false);
                          }
                        }}
                        className="px-3 py-2 bg-blue-600 text-white rounded text-sm mb-0.5"
                      >Add</button>
                    </div>
                  </div>
                )}
                {form.known_allergies.length > 0 ? (
                  <div className="space-y-2">
                    {form.known_allergies.map((a: any, i: number) => (
                      <div key={i} className="flex items-center justify-between bg-red-50 border border-red-200 rounded px-3 py-2 text-sm">
                        <span><strong>{a.allergen}</strong> - {a.reaction_type} ({a.severity})</span>
                        <button onClick={() => set("known_allergies", form.known_allergies.filter((_: any, j: number) => j !== i))} className="text-red-500 hover:text-red-700 text-xs">Remove</button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-gray-400 italic">No known allergies recorded</p>
                )}
              </div>
              <div>
                <h3 className="font-medium text-sm text-gray-700 mb-3">Chronic Conditions</h3>
                {form.chronic_conditions.length > 0 ? (
                  <div className="space-y-2">
                    {form.chronic_conditions.map((c: any, i: number) => (
                      <div key={i} className="bg-amber-50 border border-amber-200 rounded px-3 py-2 text-sm">{c.condition}</div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-gray-400 italic">No chronic conditions recorded</p>
                )}
              </div>
              <div>
                <SelectField label="Preferred Language" value={form.preferred_language} onChange={v => set("preferred_language", v)} options={[
                  { value: "en", label: "English" }, { value: "te", label: "Telugu" }, { value: "hi", label: "Hindi" }
                ]} />
              </div>
            </div>
          )}

          {formTab === "insurance" && (
            <div className="space-y-4">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={form.has_insurance} onChange={e => set("has_insurance", e.target.checked)} className="rounded" />
                Patient has active insurance
              </label>
              {form.has_insurance && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pl-6 border-l-2 border-blue-200">
                  <Field label="Policy Number" value={form.policy_number} onChange={v => set("policy_number", v)} />
                </div>
              )}
            </div>
          )}
        </div>

        {formError && (
          <div className="mx-6 mb-0 mt-2 p-3 bg-red-50 border border-red-200 rounded-lg">
            <p className="text-sm text-red-700 font-medium">{formError}</p>
          </div>
        )}

        <div className="px-6 py-4 border-t bg-gray-50 rounded-b-lg flex items-center justify-between">
          <button onClick={() => { setForm({ ...emptyForm }); setSearchMode(true); setSearchPhone(""); setFormError(null); setFieldErrors({}); }} className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800">Cancel</button>
          <div className="flex gap-3">
            {formTab !== "demographics" && (
              <button onClick={() => {
                const order: typeof formTab[] = ["demographics", "contact", "medical", "insurance"];
                const idx = order.indexOf(formTab);
                if (idx > 0) setFormTab(order[idx - 1]);
              }} className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50">Previous</button>
            )}
            {formTab !== "insurance" && (
              <button onClick={() => {
                const order: typeof formTab[] = ["demographics", "contact", "medical", "insurance"];
                const idx = order.indexOf(formTab);
                if (idx < order.length - 1) setFormTab(order[idx + 1]);
              }} className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700">Next</button>
            )}
            <button onClick={handleSubmit} disabled={saving} className="px-6 py-2 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 disabled:opacity-50">
              {saving ? "Registering..." : "Register Patient"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function PatientDirectory({ patients, searchQuery, onSearchChange, onSearch, loading }: {
  patients: any[]; searchQuery: string; onSearchChange: (v: string) => void; onSearch: () => void; loading: boolean;
}) {
  return (
    <div>
      <div className="flex items-center gap-3 mb-4">
        <input
          value={searchQuery}
          onChange={e => onSearchChange(e.target.value)}
          onKeyDown={e => e.key === "Enter" && onSearch()}
          placeholder="Search by name, UHID, phone, MRN..."
          className="flex-1 px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
        />
        <button onClick={onSearch} className="px-4 py-2 bg-gray-800 text-white rounded-lg text-sm font-medium hover:bg-gray-900">Search</button>
      </div>

      <div className="bg-white rounded-lg border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b">
            <tr>
              <th className="px-4 py-3 text-left font-medium text-gray-500">UHID</th>
              <th className="px-4 py-3 text-left font-medium text-gray-500">Name</th>
              <th className="px-4 py-3 text-left font-medium text-gray-500">Age/Gender</th>
              <th className="px-4 py-3 text-left font-medium text-gray-500">Phone</th>
              <th className="px-4 py-3 text-left font-medium text-gray-500">Source</th>
              <th className="px-4 py-3 text-left font-medium text-gray-500">Registered</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {patients.length === 0 ? (
              <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-400">No patients found. Use Search or register a new patient.</td></tr>
            ) : patients.map(p => {
              const age = p.date_of_birth ? Math.floor((Date.now() - new Date(p.date_of_birth).getTime()) / (365.25 * 24 * 60 * 60 * 1000)) : "?";
              return (
                <tr key={p.id} className="hover:bg-gray-50 cursor-pointer">
                  <td className="px-4 py-3 font-mono text-xs text-blue-600">{p.uhid || p.mrn}</td>
                  <td className="px-4 py-3 font-medium">{p.first_name} {p.last_name}</td>
                  <td className="px-4 py-3 text-gray-600">{age}Y / {p.gender}</td>
                  <td className="px-4 py-3 text-gray-600">{p.phone}</td>
                  <td className="px-4 py-3"><span className="text-xs bg-gray-100 px-2 py-0.5 rounded">{p.registration_source || "walk_in"}</span></td>
                  <td className="px-4 py-3 text-gray-500 text-xs">{p.created_at ? new Date(p.created_at).toLocaleDateString("en-IN") : "-"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DuplicateReview({ duplicates, onResolve }: { duplicates: any[]; onResolve: () => void }) {
  async function resolve(id: number, status: string) {
    try {
      await fetch(`${API}/api/opd/patients/duplicates/${id}/resolve`, {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify({ status })
      });
      onResolve();
    } catch {}
  }

  return (
    <div>
      <h2 className="text-lg font-semibold mb-4">Duplicate Patient Flags</h2>
      {duplicates.length === 0 ? (
        <div className="bg-white rounded-lg border p-8 text-center text-gray-400">No pending duplicate flags</div>
      ) : (
        <div className="space-y-3">
          {duplicates.map(d => (
            <div key={d.id} className="bg-white rounded-lg border p-4">
              <div className="flex items-center justify-between">
                <div className="flex gap-8 text-sm">
                  <div>
                    <span className="text-gray-500">Patient 1:</span> {d.p1_first_name} {d.p1_last_name} ({d.p1_uhid}) - {d.p1_phone}
                  </div>
                  <div>
                    <span className="text-gray-500">Patient 2:</span> {d.p2_first_name} {d.p2_last_name} ({d.p2_uhid}) - {d.p2_phone}
                  </div>
                  <div>
                    <span className="text-gray-500">Score:</span> <span className="font-semibold">{d.match_score}%</span>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => resolve(d.id, "merged")} className="px-3 py-1.5 bg-blue-600 text-white rounded text-xs hover:bg-blue-700">Merge</button>
                  <button onClick={() => resolve(d.id, "dismissed")} className="px-3 py-1.5 border rounded text-xs text-gray-600 hover:bg-gray-50">Dismiss</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Field({ label, value, onChange, type = "text", placeholder, onBlur, error }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; onBlur?: () => void; error?: boolean;
}) {
  return (
    <div>
      <label className={`block text-sm font-medium mb-1 ${error ? "text-red-600" : "text-gray-700"}`}>{label}</label>
      <input
        type={type}
        value={value}
        onChange={e => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
        className={`w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 ${error ? "border-red-400 bg-red-50" : "border-gray-300"}`}
      />
    </div>
  );
}

function SelectField({ label, value, onChange, options, error }: {
  label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; error?: boolean;
}) {
  return (
    <div>
      <label className={`block text-sm font-medium mb-1 ${error ? "text-red-600" : "text-gray-700"}`}>{label}</label>
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        className={`w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white ${error ? "border-red-400 bg-red-50" : "border-gray-300"}`}
      >
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}
