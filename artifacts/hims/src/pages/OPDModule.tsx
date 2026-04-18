import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback, lazy, Suspense } from "react";
import OPDVisits from "./OPDVisits";
import OPDDashboard from "./OPDDashboard";
import OpdQueue from "./OpdQueue";
import PatientRegistrationForm from "../components/PatientRegistrationForm";

const OPDConsent = lazy(() => import("./OPDConsent"));
const OPDCDSS = lazy(() => import("./OPDCDSS"));
const OPDGrievance = lazy(() => import("./OPDGrievance"));
const OPDProcedures = lazy(() => import("./OPDProcedures"));
const OPDMedicalRecords = lazy(() => import("./OPDMedicalRecords"));
const OPDPrescriptionAI = lazy(() => import("./OPDPrescriptionAI"));
const DashboardTemplates = lazy(() => import("./opd/DashboardTemplates"));

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

type MainTab = "dashboard" | "queue" | "registration" | "patient-list" | "duplicates" | "visits" | "consent" | "cdss" | "grievance" | "procedures" | "records" | "prescriptions";
type DashboardSubTab = "view" | "templates";

export default function OPDModule() {
  const [mainTab, setMainTab] = useState<MainTab>("dashboard");
  const [dashboardSubTab, setDashboardSubTab] = useState<DashboardSubTab>("view");
  const [patients, setPatients] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [duplicates, setDuplicates] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const loadPatients = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/patients/search?q=${encodeURIComponent(searchQuery)}`, { headers: headers() });
      if (r.ok) setPatients(await r.json());
    } catch {}
  }, [searchQuery]);

  const loadDuplicates = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/opd/patients/duplicates/pending`, { headers: headers() });
      if (r.ok) setDuplicates(await r.json());
    } catch {}
  }, []);

  useEffect(() => {
    if (mainTab === "patient-list") loadPatients();
    if (mainTab === "duplicates") loadDuplicates();
  }, [mainTab, loadPatients, loadDuplicates]);

  const tabs: { id: MainTab; label: string; group?: string }[] = [
    { id: "dashboard", label: "Dashboard Management" },
    { id: "queue", label: "Queue" },
    { id: "registration", label: "Registration" },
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
        <p className="text-sm text-gray-500 mt-1">Patient Master, Registration & Visits</p>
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
          <div>
            <div className="flex items-center gap-1 mb-4 border-b">
              <button
                onClick={() => setDashboardSubTab("view")}
                className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                  dashboardSubTab === "view"
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                Live View
              </button>
              <button
                onClick={() => setDashboardSubTab("templates")}
                className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                  dashboardSubTab === "templates"
                    ? "border-blue-600 text-blue-600"
                    : "border-transparent text-gray-500 hover:text-gray-700"
                }`}
              >
                Templates
              </button>
            </div>
            {dashboardSubTab === "view" && <OPDDashboard />}
            {dashboardSubTab === "templates" && (
              <Suspense fallback={<div className="text-sm text-gray-500 py-8 text-center">Loading templates...</div>}>
                <DashboardTemplates />
              </Suspense>
            )}
          </div>
        )}
        {mainTab === "queue" && (
          <OpdQueue />
        )}
        {mainTab === "registration" && (
          <PatientRegistrationForm onComplete={() => { setMainTab("patient-list"); loadPatients(); }} />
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
      await authFetch(`${API}/api/opd/patients/duplicates/${id}/resolve`, {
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

