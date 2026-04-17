import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ Authorization: `Bearer ${token()}`, "Content-Type": "application/json" });

type Level = "continents" | "countries" | "states" | "cities" | "branches";

interface Continent { id: number; name: string; code: string; isActive: boolean; }
interface Country { id: number; continentId: number; name: string; code: string; dialCode?: string; currency?: string; currencySymbol?: string; timezone?: string; isActive: boolean; continentName?: string; }
interface GeoState { id: number; countryId: number; name: string; code?: string; isActive: boolean; countryName?: string; }
interface City { id: number; stateId: number; name: string; pincode?: string; isActive: boolean; stateName?: string; }
interface Branch { id: number; code: string; name: string; branchType: string; isCentralWarehouse: boolean; address?: string; cityId?: number; city?: string; state?: string; phone?: string; email?: string; isActive: boolean; }

export default function SettingsOrganization() {
  const [level, setLevel] = useState<Level>("continents");
  const [continents, setContinents] = useState<Continent[]>([]);
  const [countries, setCountries] = useState<Country[]>([]);
  const [states, setStates] = useState<GeoState[]>([]);
  const [cities, setCities] = useState<City[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);

  const [selContinent, setSelContinent] = useState<number | null>(null);
  const [selCountry, setSelCountry] = useState<number | null>(null);
  const [selState, setSelState] = useState<number | null>(null);
  const [selCity, setSelCity] = useState<number | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState<Record<string, any>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadContinents = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/admin/geo/continents`, { headers: headers() });
      if (r.ok) setContinents(await r.json());
    } catch {}
  }, []);

  const loadCountries = useCallback(async (continentId?: number) => {
    try {
      const q = continentId ? `?continentId=${continentId}` : "";
      const r = await authFetch(`${API}/api/admin/geo/countries${q}`, { headers: headers() });
      if (r.ok) setCountries(await r.json());
    } catch {}
  }, []);

  const loadStates = useCallback(async (countryId?: number) => {
    try {
      const q = countryId ? `?countryId=${countryId}` : "";
      const r = await authFetch(`${API}/api/admin/geo/states${q}`, { headers: headers() });
      if (r.ok) setStates(await r.json());
    } catch {}
  }, []);

  const loadCities = useCallback(async (stateId?: number) => {
    try {
      const q = stateId ? `?stateId=${stateId}` : "";
      const r = await authFetch(`${API}/api/admin/geo/cities${q}`, { headers: headers() });
      if (r.ok) setCities(await r.json());
    } catch {}
  }, []);

  const loadBranches = useCallback(async () => {
    try {
      const r = await authFetch(`${API}/api/admin/branches`, { headers: headers() });
      if (r.ok) setBranches(await r.json());
    } catch {}
  }, []);

  useEffect(() => { loadContinents(); }, [loadContinents]);

  useEffect(() => {
    if (level === "countries") loadCountries(selContinent || undefined);
    if (level === "states") loadStates(selCountry || undefined);
    if (level === "cities") loadCities(selState || undefined);
    if (level === "branches") loadBranches();
  }, [level, selContinent, selCountry, selState, loadCountries, loadStates, loadCities, loadBranches]);

  function drillDown(nextLevel: Level, id: number) {
    if (nextLevel === "countries") { setSelContinent(id); setLevel("countries"); }
    else if (nextLevel === "states") { setSelCountry(id); setLevel("states"); }
    else if (nextLevel === "cities") { setSelState(id); setLevel("cities"); }
    else if (nextLevel === "branches") { setSelCity(id); setLevel("branches"); }
    setShowForm(false);
    setEditId(null);
  }

  function goBack() {
    if (level === "branches") { setLevel("cities"); setSelCity(null); }
    else if (level === "cities") { setLevel("states"); setSelState(null); }
    else if (level === "states") { setLevel("countries"); setSelCountry(null); }
    else if (level === "countries") { setLevel("continents"); setSelContinent(null); }
    setShowForm(false);
    setEditId(null);
  }

  function openAdd() {
    setEditId(null);
    setForm(getDefaultForm());
    setShowForm(true);
    setError(null);
  }

  function openEdit(item: any) {
    setEditId(item.id);
    setForm({ ...item });
    setShowForm(true);
    setError(null);
  }

  function getDefaultForm(): Record<string, any> {
    switch (level) {
      case "continents": return { name: "", code: "" };
      case "countries": return { continentId: selContinent, name: "", code: "", dialCode: "", currency: "", currencySymbol: "", timezone: "" };
      case "states": return { countryId: selCountry, name: "", code: "" };
      case "cities": return { stateId: selState, name: "", pincode: "" };
      case "branches": return { cityId: selCity, code: "", name: "", branchType: "branch", isCentralWarehouse: false, address: "", phone: "", email: "" };
      default: return {};
    }
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      let url = `${API}/api/admin/geo/${level}`;
      if (level === "branches") url = `${API}/api/admin/branches`;

      const payload = { ...form };
      if (level === "branches" && selCity && !editId) {
        const c = cities.find(c => c.id === selCity);
        if (c) {
          payload.cityId = selCity;
          payload.city = c.name;
          payload.state = c.stateName || "";
        }
      }

      if (editId) {
        const r = await authFetch(`${url}/${editId}`, { method: "PATCH", headers: headers(), body: JSON.stringify(payload) });
        if (!r.ok) { const d = await r.json().catch(() => ({})); setError(d.error || "Update failed"); return; }
      } else {
        const r = await authFetch(url, { method: "POST", headers: headers(), body: JSON.stringify(payload) });
        if (!r.ok) { const d = await r.json().catch(() => ({})); setError(d.error || "Create failed"); return; }
      }
      setShowForm(false);
      setEditId(null);
      if (level === "continents") loadContinents();
      else if (level === "countries") loadCountries(selContinent || undefined);
      else if (level === "states") loadStates(selCountry || undefined);
      else if (level === "cities") loadCities(selState || undefined);
      else if (level === "branches") loadBranches();
    } catch { setError("Network error"); }
    finally { setSaving(false); }
  }

  const breadcrumb = buildBreadcrumb();

  function buildBreadcrumb(): { label: string; onClick?: () => void }[] {
    const crumbs: { label: string; onClick?: () => void }[] = [
      { label: "Continents", onClick: level !== "continents" ? () => { setLevel("continents"); setSelContinent(null); setSelCountry(null); setSelState(null); setSelCity(null); setShowForm(false); } : undefined },
    ];
    if (level === "countries" || level === "states" || level === "cities" || level === "branches") {
      const c = continents.find(c => c.id === selContinent);
      crumbs.push({ label: c?.name || "Countries", onClick: level !== "countries" ? () => { setLevel("countries"); setSelCountry(null); setSelState(null); setSelCity(null); setShowForm(false); } : undefined });
    }
    if (level === "states" || level === "cities" || level === "branches") {
      const c = countries.find(c => c.id === selCountry);
      crumbs.push({ label: c?.name || "States", onClick: level !== "states" ? () => { setLevel("states"); setSelState(null); setSelCity(null); setShowForm(false); } : undefined });
    }
    if (level === "cities" || level === "branches") {
      const s = states.find(s => s.id === selState);
      crumbs.push({ label: s?.name || "Cities", onClick: level !== "cities" ? () => { setLevel("cities"); setSelCity(null); setShowForm(false); } : undefined });
    }
    if (level === "branches") {
      const c = cities.find(c => c.id === selCity);
      crumbs.push({ label: c?.name || "Branches" });
    }
    return crumbs;
  }

  const levelLabel: Record<Level, string> = { continents: "Continent", countries: "Country", states: "State", cities: "City", branches: "Branch" };
  const nextLevel: Record<string, Level> = { continents: "countries", countries: "states", states: "cities", cities: "branches" };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Organization Geography</h2>
          <p className="text-sm text-gray-500">Manage the multi-branch hierarchy: Continents, Countries, States, Cities, and Branches</p>
        </div>
      </div>

      <div className="flex items-center gap-1 text-sm">
        {breadcrumb.map((b, i) => (
          <span key={i} className="flex items-center">
            {i > 0 && <span className="mx-1 text-gray-400">/</span>}
            {b.onClick ? (
              <button onClick={b.onClick} className="text-blue-600 hover:text-blue-800 font-medium">{b.label}</button>
            ) : (
              <span className="text-gray-700 font-semibold">{b.label}</span>
            )}
          </span>
        ))}
      </div>

      <div className="flex items-center gap-3">
        {level !== "continents" && (
          <button onClick={goBack} className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-700">Back</button>
        )}
        <button onClick={openAdd} className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium">
          + Add {levelLabel[level]}
        </button>
        <div className="flex-1" />
        <span className="text-xs text-gray-400">
          {level === "continents" && `${continents.length} continents`}
          {level === "countries" && `${countries.length} countries`}
          {level === "states" && `${states.length} states`}
          {level === "cities" && `${cities.length} cities`}
          {level === "branches" && `${branches.filter(b => selCity ? b.cityId === selCity : true).length} branches`}
        </span>
      </div>

      {showForm && (
        <div className="bg-white border rounded-lg p-4 space-y-3">
          <h3 className="font-medium text-sm text-gray-800">{editId ? "Edit" : "Add"} {levelLabel[level]}</h3>
          {error && <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{error}</div>}

          {level === "continents" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Name *</label>
                <input value={form.name || ""} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Code *</label>
                <input value={form.code || ""} onChange={e => setForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} className="w-full px-3 py-2 border rounded-lg text-sm" maxLength={10} placeholder="e.g. AS, EU" />
              </div>
            </div>
          )}

          {level === "countries" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Name *</label>
                <input value={form.name || ""} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Code *</label>
                <input value={form.code || ""} onChange={e => setForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} className="w-full px-3 py-2 border rounded-lg text-sm" maxLength={10} placeholder="e.g. IN, US" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Dial Code</label>
                <input value={form.dialCode || ""} onChange={e => setForm(f => ({ ...f, dialCode: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" placeholder="+91" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Currency</label>
                <input value={form.currency || ""} onChange={e => setForm(f => ({ ...f, currency: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" placeholder="INR" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Currency Symbol</label>
                <input value={form.currencySymbol || ""} onChange={e => setForm(f => ({ ...f, currencySymbol: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" placeholder="₹" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Timezone</label>
                <input value={form.timezone || ""} onChange={e => setForm(f => ({ ...f, timezone: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" placeholder="Asia/Kolkata" />
              </div>
            </div>
          )}

          {level === "states" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Name *</label>
                <input value={form.name || ""} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">State Code</label>
                <input value={form.code || ""} onChange={e => setForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} className="w-full px-3 py-2 border rounded-lg text-sm" maxLength={10} placeholder="e.g. TG, MH" />
              </div>
            </div>
          )}

          {level === "cities" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Name *</label>
                <input value={form.name || ""} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Pincode</label>
                <input value={form.pincode || ""} onChange={e => setForm(f => ({ ...f, pincode: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" placeholder="500001" />
              </div>
            </div>
          )}

          {level === "branches" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Branch Code *</label>
                <input value={form.code || ""} onChange={e => setForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} className="w-full px-3 py-2 border rounded-lg text-sm" placeholder="HYD-01" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Branch Name *</label>
                <input value={form.name || ""} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Type</label>
                <select value={form.branchType || "branch"} onChange={e => setForm(f => ({ ...f, branchType: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm bg-white">
                  <option value="headquarters">Headquarters</option>
                  <option value="branch">Branch</option>
                  <option value="clinic">Clinic</option>
                  <option value="health_center">Health Center</option>
                  <option value="diagnostic_center">Diagnostic Center</option>
                  <option value="warehouse">Warehouse</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Phone</label>
                <input value={form.phone || ""} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Email</label>
                <input value={form.email || ""} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Address</label>
                <input value={form.address || ""} onChange={e => setForm(f => ({ ...f, address: e.target.value }))} className="w-full px-3 py-2 border rounded-lg text-sm" />
              </div>
              <div className="col-span-2">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={form.isCentralWarehouse || false} onChange={e => setForm(f => ({ ...f, isCentralWarehouse: e.target.checked }))} className="rounded" />
                  Central Warehouse
                </label>
              </div>
            </div>
          )}

          <div className="flex gap-2 pt-2">
            <button onClick={handleSave} disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
              {saving ? "Saving..." : editId ? "Update" : "Create"}
            </button>
            <button onClick={() => { setShowForm(false); setError(null); }} className="px-4 py-2 border rounded-lg text-sm text-gray-700 hover:bg-gray-50">Cancel</button>
          </div>
        </div>
      )}

      <div className="bg-white border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b">
            <tr>
              {level === "continents" && <><th className="text-left px-4 py-2.5 font-medium text-gray-600">Name</th><th className="text-left px-4 py-2.5 font-medium text-gray-600">Code</th><th className="text-center px-4 py-2.5 font-medium text-gray-600">Countries</th><th className="text-center px-4 py-2.5 font-medium text-gray-600">Status</th><th className="text-right px-4 py-2.5 font-medium text-gray-600">Actions</th></>}
              {level === "countries" && <><th className="text-left px-4 py-2.5 font-medium text-gray-600">Name</th><th className="text-left px-4 py-2.5 font-medium text-gray-600">Code</th><th className="text-left px-4 py-2.5 font-medium text-gray-600">Dial</th><th className="text-left px-4 py-2.5 font-medium text-gray-600">Currency</th><th className="text-left px-4 py-2.5 font-medium text-gray-600">Timezone</th><th className="text-center px-4 py-2.5 font-medium text-gray-600">States</th><th className="text-right px-4 py-2.5 font-medium text-gray-600">Actions</th></>}
              {level === "states" && <><th className="text-left px-4 py-2.5 font-medium text-gray-600">Name</th><th className="text-left px-4 py-2.5 font-medium text-gray-600">Code</th><th className="text-center px-4 py-2.5 font-medium text-gray-600">Cities</th><th className="text-center px-4 py-2.5 font-medium text-gray-600">Status</th><th className="text-right px-4 py-2.5 font-medium text-gray-600">Actions</th></>}
              {level === "cities" && <><th className="text-left px-4 py-2.5 font-medium text-gray-600">Name</th><th className="text-left px-4 py-2.5 font-medium text-gray-600">Pincode</th><th className="text-center px-4 py-2.5 font-medium text-gray-600">Branches</th><th className="text-center px-4 py-2.5 font-medium text-gray-600">Status</th><th className="text-right px-4 py-2.5 font-medium text-gray-600">Actions</th></>}
              {level === "branches" && <><th className="text-left px-4 py-2.5 font-medium text-gray-600">Code</th><th className="text-left px-4 py-2.5 font-medium text-gray-600">Name</th><th className="text-left px-4 py-2.5 font-medium text-gray-600">Type</th><th className="text-left px-4 py-2.5 font-medium text-gray-600">City</th><th className="text-center px-4 py-2.5 font-medium text-gray-600">Status</th><th className="text-right px-4 py-2.5 font-medium text-gray-600">Actions</th></>}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {level === "continents" && continents.map(c => {
              const countryCount = countries.length > 0 ? countries.filter(co => co.continentId === c.id).length : 0;
              return (
                <tr key={c.id} className="hover:bg-gray-50">
                  <td className="px-4 py-2.5">
                    <button onClick={() => drillDown("countries", c.id)} className="text-blue-600 hover:text-blue-800 font-medium">{c.name}</button>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-gray-500">{c.code}</td>
                  <td className="px-4 py-2.5 text-center text-gray-500">
                    <button onClick={() => drillDown("countries", c.id)} className="text-blue-600 hover:underline">{countryCount > 0 ? countryCount : "View"}</button>
                  </td>
                  <td className="px-4 py-2.5 text-center">
                    <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${c.isActive ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>{c.isActive ? "Active" : "Inactive"}</span>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button onClick={() => openEdit(c)} className="text-xs text-gray-500 hover:text-gray-800">Edit</button>
                  </td>
                </tr>
              );
            })}

            {level === "countries" && countries.map(c => {
              const stateCount = states.filter(s => s.countryId === c.id).length;
              return (
                <tr key={c.id} className="hover:bg-gray-50">
                  <td className="px-4 py-2.5">
                    <button onClick={() => drillDown("states", c.id)} className="text-blue-600 hover:text-blue-800 font-medium">{c.name}</button>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-gray-500">{c.code}</td>
                  <td className="px-4 py-2.5 text-gray-500">{c.dialCode || "-"}</td>
                  <td className="px-4 py-2.5 text-gray-500">{c.currencySymbol || ""} {c.currency || "-"}</td>
                  <td className="px-4 py-2.5 text-gray-500 text-xs">{c.timezone || "-"}</td>
                  <td className="px-4 py-2.5 text-center">
                    <button onClick={() => drillDown("states", c.id)} className="text-blue-600 hover:underline text-xs">{stateCount > 0 ? stateCount : "View"}</button>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button onClick={() => openEdit(c)} className="text-xs text-gray-500 hover:text-gray-800">Edit</button>
                  </td>
                </tr>
              );
            })}

            {level === "states" && states.map(s => {
              const cityCount = cities.filter(c => c.stateId === s.id).length;
              return (
                <tr key={s.id} className="hover:bg-gray-50">
                  <td className="px-4 py-2.5">
                    <button onClick={() => drillDown("cities", s.id)} className="text-blue-600 hover:text-blue-800 font-medium">{s.name}</button>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-gray-500">{s.code || "-"}</td>
                  <td className="px-4 py-2.5 text-center">
                    <button onClick={() => drillDown("cities", s.id)} className="text-blue-600 hover:underline text-xs">{cityCount > 0 ? cityCount : "View"}</button>
                  </td>
                  <td className="px-4 py-2.5 text-center">
                    <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${s.isActive ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>{s.isActive ? "Active" : "Inactive"}</span>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button onClick={() => openEdit(s)} className="text-xs text-gray-500 hover:text-gray-800">Edit</button>
                  </td>
                </tr>
              );
            })}

            {level === "cities" && cities.map(c => {
              const branchCount = branches.filter(b => b.cityId === c.id).length;
              return (
                <tr key={c.id} className="hover:bg-gray-50">
                  <td className="px-4 py-2.5">
                    <button onClick={() => drillDown("branches", c.id)} className="text-blue-600 hover:text-blue-800 font-medium">{c.name}</button>
                  </td>
                  <td className="px-4 py-2.5 text-gray-500">{c.pincode || "-"}</td>
                  <td className="px-4 py-2.5 text-center">
                    <button onClick={() => drillDown("branches", c.id)} className="text-blue-600 hover:underline text-xs">{branchCount > 0 ? branchCount : "View"}</button>
                  </td>
                  <td className="px-4 py-2.5 text-center">
                    <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${c.isActive ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>{c.isActive ? "Active" : "Inactive"}</span>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button onClick={() => openEdit(c)} className="text-xs text-gray-500 hover:text-gray-800">Edit</button>
                  </td>
                </tr>
              );
            })}

            {level === "branches" && branches.filter(b => selCity ? b.cityId === selCity : true).map(b => (
              <tr key={b.id} className="hover:bg-gray-50">
                <td className="px-4 py-2.5 font-mono text-gray-700">{b.code}</td>
                <td className="px-4 py-2.5 font-medium">{b.name}</td>
                <td className="px-4 py-2.5 text-gray-500 text-xs capitalize">{(b.branchType || "branch").replace(/_/g, " ")}</td>
                <td className="px-4 py-2.5 text-gray-500">{b.city || "-"}</td>
                <td className="px-4 py-2.5 text-center">
                  <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${b.isActive ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>{b.isActive ? "Active" : "Inactive"}</span>
                </td>
                <td className="px-4 py-2.5 text-right">
                  <button onClick={() => openEdit(b)} className="text-xs text-gray-500 hover:text-gray-800">Edit</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {((level === "continents" && continents.length === 0) ||
          (level === "countries" && countries.length === 0) ||
          (level === "states" && states.length === 0) ||
          (level === "cities" && cities.length === 0) ||
          (level === "branches" && branches.filter(b => selCity ? b.cityId === selCity : true).length === 0)) && (
          <div className="py-8 text-center text-sm text-gray-400">No {level} found. Click "+ Add" to create one.</div>
        )}
      </div>
    </div>
  );
}
