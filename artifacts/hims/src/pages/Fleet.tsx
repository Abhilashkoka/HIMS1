import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Truck, Plus, Search, RefreshCw, Users, CheckCircle, XCircle, Clock,
  Phone, MapPin, AlertTriangle, Shield, Activity, Settings2, Save,
  ChevronRight, Siren, Radio, Heart, ClipboardCheck, ArrowRight,
  UserPlus, FileText, Ambulance, Car, Navigation, Eye, Stethoscope,
  Fuel, Wrench, DollarSign, BarChart3, Skull, Bus, Calendar,
} from "lucide-react";
import {
  TransportBookingsTab, MortuaryTransportTab, AdminBookingsTab,
  FuelManagementTab, MaintenanceTab, FleetBillingTab, FleetAnalyticsTab,
} from "./FleetExtended";

const API_BASE = import.meta.env.VITE_API_URL || "/api";

function getToken() {
  return localStorage.getItem("hims_access_token") || "";
}

async function apiFetch(url: string, opts?: RequestInit) {
  const res = await authFetch(`${API_BASE}${url}`, {
    ...opts,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}`, ...(opts?.headers || {}) },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

const VEHICLE_TYPES_MEDICAL = [
  { value: "ALS_ambulance", label: "ALS Ambulance" },
  { value: "BLS_ambulance", label: "BLS Ambulance" },
  { value: "patient_transport_ambulance", label: "Patient Transport" },
  { value: "neonatal_transport", label: "Neonatal Transport" },
  { value: "dead_body_van", label: "Dead Body Van" },
  { value: "bike_ambulance", label: "Bike Ambulance" },
  { value: "mobile_medical_unit", label: "Mobile Medical Unit" },
];
const VEHICLE_TYPES_ADMIN = [
  { value: "executive_car", label: "Executive Car" },
  { value: "staff_bus", label: "Staff Bus" },
  { value: "staff_van", label: "Staff Van" },
  { value: "supply_van", label: "Supply Van" },
  { value: "pharmacy_delivery", label: "Pharmacy Delivery" },
  { value: "maintenance_van", label: "Maintenance Van" },
  { value: "biomedical_waste_vehicle", label: "Biomedical Waste" },
];
const ALL_VEHICLE_TYPES = [...VEHICLE_TYPES_MEDICAL, ...VEHICLE_TYPES_ADMIN];

const STATUS_COLORS: Record<string, string> = {
  available: "bg-green-100 text-green-800",
  dispatched: "bg-red-100 text-red-800",
  on_trip: "bg-blue-100 text-blue-800",
  maintenance: "bg-yellow-100 text-yellow-800",
  grounded: "bg-red-200 text-red-900",
  decommissioned: "bg-gray-200 text-gray-600",
};

const SEVERITY_COLORS: Record<string, string> = {
  P1_critical: "bg-red-600 text-white",
  P2_urgent: "bg-orange-500 text-white",
  P3_non_urgent: "bg-green-600 text-white",
};

const EMERGENCY_TYPES = [
  "cardiac", "trauma", "stroke", "obstetric", "paediatric", "RTA", "burns",
  "poisoning", "respiratory", "drowning", "fall", "seizure", "diabetic",
  "psychiatric", "dead_body_collection", "inter_hospital_transfer",
  "non_emergency_transport", "other",
];

// ==================== FLEET DASHBOARD ====================
function FleetDashboard() {
  const [data, setData] = useState<any>(null);
  const load = useCallback(async () => {
    try { setData(await apiFetch("/fleet/dashboard")); } catch { }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!data) return <p className="text-sm text-gray-500 p-4">Loading dashboard...</p>;

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Fleet Dashboard</h2>
        <Button size="sm" variant="outline" onClick={load}><RefreshCw className="w-3.5 h-3.5 mr-1" />Refresh</Button>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{data.fleet?.total || 0}</p><p className="text-xs text-gray-500 mt-1">Total Vehicles</p></CardContent></Card>
        <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold text-green-600">{data.fleet?.available || 0}</p><p className="text-xs text-gray-500 mt-1">Available</p></CardContent></Card>
        <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold text-red-600">{data.fleet?.dispatched || 0}</p><p className="text-xs text-gray-500 mt-1">Dispatched</p></CardContent></Card>
        <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold text-yellow-600">{data.fleet?.maintenance || 0}</p><p className="text-xs text-gray-500 mt-1">Maintenance</p></CardContent></Card>
        <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold text-red-800">{data.fleet?.grounded || 0}</p><p className="text-xs text-gray-500 mt-1">Grounded</p></CardContent></Card>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{data.drivers?.total || 0}</p><p className="text-xs text-gray-500 mt-1">Total Drivers</p><p className="text-xs text-green-600">{data.drivers?.available || 0} available / {data.drivers?.on_duty || 0} on duty</p></CardContent></Card>
        <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold text-red-600">{data.active_calls || 0}</p><p className="text-xs text-gray-500 mt-1">Active Emergency Calls</p></CardContent></Card>
        <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold text-blue-600">{data.active_transfers || 0}</p><p className="text-xs text-gray-500 mt-1">Active Transfers</p></CardContent></Card>
        <Card><CardContent className="pt-4 text-center"><p className="text-lg font-bold">{data.today_calls?.avg_response ?? "-"} min</p><p className="text-xs text-gray-500 mt-1">Avg Response Today ({data.today_calls?.total || 0} calls)</p></CardContent></Card>
      </div>
    </div>
  );
}

// ==================== VEHICLES TAB ====================
function VehiclesTab() {
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [filter, setFilter] = useState({ fleet_type: "all", status: "all" });
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ fleet_type: "medical", vehicle_type: "ALS_ambulance", fuel_type: "diesel", seating_capacity: 4, registration_number: "", vehicle_name: "" });

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (filter.fleet_type !== "all") params.set("fleet_type", filter.fleet_type);
      if (filter.status !== "all") params.set("status", filter.status);
      const data = await apiFetch(`/fleet/vehicles?${params}`);
      setVehicles(data.vehicles || []);
    } catch { }
  }, [filter]);
  useEffect(() => { load(); }, [load]);

  const createVehicle = async () => {
    if (!form.registration_number || !form.vehicle_name) { alert("Registration number and name are required."); return; }
    try {
      await apiFetch("/fleet/vehicles", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false);
      setForm({ fleet_type: "medical", vehicle_type: "ALS_ambulance", fuel_type: "diesel", seating_capacity: 4, registration_number: "", vehicle_name: "" });
      load();
    } catch (e: any) { alert(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Vehicle Register</h2>
        <div className="flex gap-2">
          <Select value={filter.fleet_type} onValueChange={v => setFilter({ ...filter, fleet_type: v })}>
            <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              <SelectItem value="medical">Medical</SelectItem>
              <SelectItem value="administrative">Administrative</SelectItem>
            </SelectContent>
          </Select>
          <Select value={filter.status} onValueChange={v => setFilter({ ...filter, status: v })}>
            <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="available">Available</SelectItem>
              <SelectItem value="dispatched">Dispatched</SelectItem>
              <SelectItem value="maintenance">Maintenance</SelectItem>
              <SelectItem value="grounded">Grounded</SelectItem>
            </SelectContent>
          </Select>
          <Button onClick={() => setShowForm(!showForm)}><Plus className="w-4 h-4 mr-1" />Add Vehicle</Button>
        </div>
      </div>

      {showForm && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Add New Vehicle</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div><Label className="text-xs">Registration No. *</Label><Input value={form.registration_number} onChange={e => setForm({ ...form, registration_number: e.target.value })} placeholder="AP09AB1234" /></div>
              <div><Label className="text-xs">Vehicle Name *</Label><Input value={form.vehicle_name} onChange={e => setForm({ ...form, vehicle_name: e.target.value })} placeholder="Ambulance Alpha" /></div>
              <div><Label className="text-xs">Fleet Type</Label>
                <Select value={form.fleet_type} onValueChange={v => setForm({ ...form, fleet_type: v, vehicle_type: v === "medical" ? "ALS_ambulance" : "executive_car" })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="medical">Medical</SelectItem><SelectItem value="administrative">Administrative</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Vehicle Type</Label>
                <Select value={form.vehicle_type} onValueChange={v => setForm({ ...form, vehicle_type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{(form.fleet_type === "medical" ? VEHICLE_TYPES_MEDICAL : VEHICLE_TYPES_ADMIN).map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div><Label className="text-xs">Make</Label><Input value={form.make || ""} onChange={e => setForm({ ...form, make: e.target.value })} /></div>
              <div><Label className="text-xs">Model</Label><Input value={form.model || ""} onChange={e => setForm({ ...form, model: e.target.value })} /></div>
              <div><Label className="text-xs">Year</Label><Input type="number" value={form.year || ""} onChange={e => setForm({ ...form, year: parseInt(e.target.value) || null })} /></div>
              <div><Label className="text-xs">Fuel Type</Label>
                <Select value={form.fuel_type} onValueChange={v => setForm({ ...form, fuel_type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="diesel">Diesel</SelectItem><SelectItem value="petrol">Petrol</SelectItem><SelectItem value="CNG">CNG</SelectItem><SelectItem value="electric">Electric</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Seats</Label><Input type="number" value={form.seating_capacity} onChange={e => setForm({ ...form, seating_capacity: parseInt(e.target.value) || 2 })} /></div>
            </div>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2"><Switch checked={form.shared_across_branches || false} onCheckedChange={v => setForm({ ...form, shared_across_branches: v })} /><Label className="text-xs">Shared Across Branches</Label></div>
              {form.fleet_type === "medical" && <div className="flex items-center gap-2"><Switch checked={form.ais125_compliant || false} onCheckedChange={v => setForm({ ...form, ais125_compliant: v })} /><Label className="text-xs">AIS-125 Compliant</Label></div>}
            </div>
            <div className="flex gap-2"><Button onClick={createVehicle}><Save className="w-4 h-4 mr-1" />Save Vehicle</Button><Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button></div>
          </CardContent>
        </Card>
      )}

      <Card><CardContent className="p-0">
        <table className="w-full text-xs">
          <thead><tr className="border-b bg-gray-50">
            <th className="p-2 text-left">Vehicle #</th><th className="p-2 text-left">Name</th><th className="p-2 text-left">Reg No.</th><th className="p-2 text-left">Type</th><th className="p-2 text-left">Fleet</th><th className="p-2 text-left">Status</th><th className="p-2 text-left">Driver</th><th className="p-2 text-left">Shared</th>
          </tr></thead>
          <tbody>
            {vehicles.map(v => (
              <tr key={v.id} className="border-b hover:bg-gray-50">
                <td className="p-2 font-mono">{v.vehicle_number}</td>
                <td className="p-2 font-medium">{v.vehicle_name}</td>
                <td className="p-2">{v.registration_number}</td>
                <td className="p-2"><Badge variant="outline" className="text-xs">{ALL_VEHICLE_TYPES.find(t => t.value === v.vehicle_type)?.label || v.vehicle_type}</Badge></td>
                <td className="p-2">{v.fleet_type === "medical" ? <Badge className="bg-red-50 text-red-700 text-xs">Medical</Badge> : <Badge className="bg-blue-50 text-blue-700 text-xs">Admin</Badge>}</td>
                <td className="p-2"><Badge className={`text-xs ${STATUS_COLORS[v.status] || ""}`}>{v.status}</Badge></td>
                <td className="p-2">{v.driver_first_name ? `${v.driver_first_name} ${v.driver_last_name}` : "-"}</td>
                <td className="p-2">{v.shared_across_branches ? <Badge className="bg-purple-100 text-purple-800 text-xs">Shared</Badge> : "-"}</td>
              </tr>
            ))}
            {vehicles.length === 0 && <tr><td colSpan={8} className="p-4 text-center text-gray-500">No vehicles found.</td></tr>}
          </tbody>
        </table>
      </CardContent></Card>
    </div>
  );
}

// ==================== DRIVERS TAB ====================
function DriversTab() {
  const [drivers, setDrivers] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ first_name: "", last_name: "", phone: "", license_number: "", license_type: "HMV", license_valid_upto: "" });

  const load = useCallback(async () => {
    try { const data = await apiFetch("/fleet/drivers"); setDrivers(data.drivers || []); } catch { }
  }, []);
  useEffect(() => { load(); }, [load]);

  const createDriver = async () => {
    if (!form.first_name || !form.last_name || !form.phone || !form.license_number || !form.license_valid_upto) { alert("All required fields must be filled."); return; }
    try {
      await apiFetch("/fleet/drivers", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false);
      setForm({ first_name: "", last_name: "", phone: "", license_number: "", license_type: "HMV", license_valid_upto: "" });
      load();
    } catch (e: any) { alert(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Driver Register</h2>
        <Button onClick={() => setShowForm(!showForm)}><UserPlus className="w-4 h-4 mr-1" />Add Driver</Button>
      </div>
      {showForm && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Add New Driver</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div><Label className="text-xs">First Name *</Label><Input value={form.first_name} onChange={e => setForm({ ...form, first_name: e.target.value })} /></div>
              <div><Label className="text-xs">Last Name *</Label><Input value={form.last_name} onChange={e => setForm({ ...form, last_name: e.target.value })} /></div>
              <div><Label className="text-xs">Phone *</Label><Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></div>
              <div><Label className="text-xs">Blood Group</Label><Input value={form.blood_group || ""} onChange={e => setForm({ ...form, blood_group: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div><Label className="text-xs">License Number *</Label><Input value={form.license_number} onChange={e => setForm({ ...form, license_number: e.target.value })} /></div>
              <div><Label className="text-xs">License Type</Label>
                <Select value={form.license_type} onValueChange={v => setForm({ ...form, license_type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="LMV">LMV</SelectItem><SelectItem value="HMV">HMV</SelectItem><SelectItem value="HPMV">HPMV</SelectItem><SelectItem value="LMV_transport">LMV Transport</SelectItem><SelectItem value="HMV_transport">HMV Transport</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">License Valid Upto *</Label><Input type="date" value={form.license_valid_upto} onChange={e => setForm({ ...form, license_valid_upto: e.target.value })} /></div>
              <div><Label className="text-xs">Medical Fitness Valid</Label><Input type="date" value={form.medical_fitness_valid_upto || ""} onChange={e => setForm({ ...form, medical_fitness_valid_upto: e.target.value })} /></div>
            </div>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2"><Switch checked={form.emt_certified || false} onCheckedChange={v => setForm({ ...form, emt_certified: v })} /><Label className="text-xs">EMT Certified</Label></div>
              <div className="flex items-center gap-2"><Switch checked={form.emergency_driving_trained || false} onCheckedChange={v => setForm({ ...form, emergency_driving_trained: v })} /><Label className="text-xs">Emergency Driving Trained</Label></div>
              <div className="flex items-center gap-2"><Switch checked={form.can_cross_branch || false} onCheckedChange={v => setForm({ ...form, can_cross_branch: v })} /><Label className="text-xs">Can Cross-Branch</Label></div>
            </div>
            <div className="flex gap-2"><Button onClick={createDriver}><Save className="w-4 h-4 mr-1" />Save Driver</Button><Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button></div>
          </CardContent>
        </Card>
      )}
      <Card><CardContent className="p-0">
        <table className="w-full text-xs">
          <thead><tr className="border-b bg-gray-50">
            <th className="p-2 text-left">Driver #</th><th className="p-2 text-left">Name</th><th className="p-2 text-left">Phone</th><th className="p-2 text-left">License</th><th className="p-2 text-left">Type</th><th className="p-2 text-left">Valid Upto</th><th className="p-2 text-left">Status</th><th className="p-2 text-left">EMT</th>
          </tr></thead>
          <tbody>
            {drivers.map(d => {
              const licExpired = d.license_valid_upto && new Date(d.license_valid_upto) < new Date();
              return (
                <tr key={d.id} className="border-b hover:bg-gray-50">
                  <td className="p-2 font-mono">{d.driver_number}</td>
                  <td className="p-2 font-medium">{d.first_name} {d.last_name}</td>
                  <td className="p-2">{d.phone}</td>
                  <td className="p-2 font-mono">{d.license_number}</td>
                  <td className="p-2">{d.license_type}</td>
                  <td className="p-2"><span className={licExpired ? "text-red-600 font-bold" : ""}>{d.license_valid_upto?.split("T")[0]}</span></td>
                  <td className="p-2"><Badge className={`text-xs ${STATUS_COLORS[d.status] || "bg-gray-100"}`}>{d.status}</Badge></td>
                  <td className="p-2">{d.emt_certified ? <CheckCircle className="w-3.5 h-3.5 text-green-600" /> : <XCircle className="w-3.5 h-3.5 text-gray-300" />}</td>
                </tr>
              );
            })}
            {drivers.length === 0 && <tr><td colSpan={8} className="p-4 text-center text-gray-500">No drivers found.</td></tr>}
          </tbody>
        </table>
      </CardContent></Card>
    </div>
  );
}

// ==================== CREW TAB ====================
function CrewTab() {
  const [crew, setCrew] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ first_name: "", last_name: "", crew_type: "paramedic", phone: "" });

  const load = useCallback(async () => {
    try { const data = await apiFetch("/fleet/crew"); setCrew(data.crew || []); } catch { }
  }, []);
  useEffect(() => { load(); }, [load]);

  const createCrew = async () => {
    if (!form.first_name || !form.last_name) { alert("Name is required."); return; }
    try {
      await apiFetch("/fleet/crew", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false);
      setForm({ first_name: "", last_name: "", crew_type: "paramedic", phone: "" });
      load();
    } catch (e: any) { alert(e.message); }
  };

  const CREW_TYPES = ["paramedic", "EMT", "nurse", "doctor", "attendant", "neonatal_nurse", "driver_cum_emt"];

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Crew Members</h2>
        <Button onClick={() => setShowForm(!showForm)}><UserPlus className="w-4 h-4 mr-1" />Add Crew</Button>
      </div>
      {showForm && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Add Crew Member</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div><Label className="text-xs">First Name *</Label><Input value={form.first_name} onChange={e => setForm({ ...form, first_name: e.target.value })} /></div>
              <div><Label className="text-xs">Last Name *</Label><Input value={form.last_name} onChange={e => setForm({ ...form, last_name: e.target.value })} /></div>
              <div><Label className="text-xs">Phone</Label><Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></div>
              <div><Label className="text-xs">Crew Type</Label>
                <Select value={form.crew_type} onValueChange={v => setForm({ ...form, crew_type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{CREW_TYPES.map(t => <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              <div><Label className="text-xs">Qualification</Label><Input value={form.qualification || ""} onChange={e => setForm({ ...form, qualification: e.target.value })} /></div>
              <div><Label className="text-xs">EMT Level</Label>
                <Select value={form.emt_level || "none_sel"} onValueChange={v => setForm({ ...form, emt_level: v === "none_sel" ? null : v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="none_sel">None</SelectItem><SelectItem value="basic">Basic</SelectItem><SelectItem value="intermediate">Intermediate</SelectItem><SelectItem value="advanced">Advanced</SelectItem><SelectItem value="paramedic">Paramedic</SelectItem></SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2 pt-5"><Switch checked={form.can_cross_branch || false} onCheckedChange={v => setForm({ ...form, can_cross_branch: v })} /><Label className="text-xs">Can Cross-Branch</Label></div>
            </div>
            <div className="flex gap-2"><Button onClick={createCrew}><Save className="w-4 h-4 mr-1" />Save</Button><Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button></div>
          </CardContent>
        </Card>
      )}
      <Card><CardContent className="p-0">
        <table className="w-full text-xs">
          <thead><tr className="border-b bg-gray-50"><th className="p-2 text-left">Name</th><th className="p-2 text-left">Type</th><th className="p-2 text-left">Phone</th><th className="p-2 text-left">Qualification</th><th className="p-2 text-left">EMT Level</th><th className="p-2 text-left">Status</th></tr></thead>
          <tbody>
            {crew.map(c => (
              <tr key={c.id} className="border-b"><td className="p-2 font-medium">{c.first_name} {c.last_name}</td><td className="p-2"><Badge variant="outline" className="text-xs">{c.crew_type}</Badge></td><td className="p-2">{c.phone || "-"}</td><td className="p-2">{c.qualification || "-"}</td><td className="p-2">{c.emt_level || "-"}</td><td className="p-2"><Badge className={`text-xs ${STATUS_COLORS[c.status] || "bg-gray-100"}`}>{c.status}</Badge></td></tr>
            ))}
            {crew.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-gray-500">No crew members found.</td></tr>}
          </tbody>
        </table>
      </CardContent></Card>
    </div>
  );
}

// ==================== EMERGENCY DISPATCH (STAGE 2) ====================
function EmergencyDispatch() {
  const [activeCalls, setActiveCalls] = useState<any[]>([]);
  const [kpis, setKpis] = useState<any>(null);
  const [showNewCall, setShowNewCall] = useState(false);
  const [selectedCall, setSelectedCall] = useState<any>(null);
  const [availableVehicles, setAvailableVehicles] = useState<any[]>([]);
  const [availableDrivers, setAvailableDrivers] = useState<any[]>([]);
  const [callForm, setCallForm] = useState<any>({
    caller_name: "", caller_phone: "", call_source: "inbound_phone",
    patient_name: "", patient_age: "", patient_gender: "none_sel",
    pickup_address: "", pickup_city: "", emergency_type: "other",
    emergency_description: "", patient_condition: "unknown",
    breathing: "unknown", bleeding: "none", severity: "none_sel",
    destination_hospital_name: "",
  });

  const loadActive = useCallback(async () => {
    try {
      const [calls, kpiData] = await Promise.all([apiFetch("/fleet/emergency-calls/active"), apiFetch("/fleet/dispatch/kpis")]);
      setActiveCalls(calls.calls || []);
      setKpis(kpiData);
    } catch { }
  }, []);

  useEffect(() => { loadActive(); const iv = setInterval(loadActive, 15000); return () => clearInterval(iv); }, [loadActive]);

  const loadAvailable = async () => {
    try {
      const [v, d] = await Promise.all([apiFetch("/fleet/dispatch/available-vehicles"), apiFetch("/fleet/drivers?status=available")]);
      setAvailableVehicles(v.vehicles || []);
      setAvailableDrivers(d.drivers || []);
    } catch { }
  };

  const createCall = async () => {
    if (!callForm.pickup_address) { alert("Pickup address is required."); return; }
    try {
      const data = await apiFetch("/fleet/emergency-calls", { method: "POST", body: JSON.stringify({ ...callForm, patient_age: callForm.patient_age ? parseInt(callForm.patient_age) : null, patient_gender: callForm.patient_gender === "none_sel" ? null : callForm.patient_gender, severity: callForm.severity === "none_sel" ? undefined : callForm.severity }) });
      setShowNewCall(false);
      setCallForm({ caller_name: "", caller_phone: "", call_source: "inbound_phone", patient_name: "", patient_age: "", patient_gender: "none_sel", pickup_address: "", pickup_city: "", emergency_type: "other", emergency_description: "", patient_condition: "unknown", breathing: "unknown", bleeding: "none", severity: "none_sel", destination_hospital_name: "" });
      loadActive();
      setSelectedCall(data);
      loadAvailable();
    } catch (e: any) { alert(e.message); }
  };

  const dispatch = async (callId: number, vehicleId: number, driverId: number) => {
    try {
      const result = await apiFetch(`/fleet/emergency-calls/${callId}/dispatch`, { method: "POST", body: JSON.stringify({ vehicle_id: vehicleId, driver_id: driverId }) });
      alert(`Dispatched. Response time: ${result.dispatch_delay_mins} mins. Target ${result.dispatch_target_met ? "MET" : "BREACHED (>" + result.target_mins + " mins)"}`);
      loadActive();
      setSelectedCall(null);
    } catch (e: any) { alert(e.message); }
  };

  const updateStatus = async (callId: number, newStatus: string) => {
    try {
      await apiFetch(`/fleet/emergency-calls/${callId}/status`, { method: "PUT", body: JSON.stringify({ status: newStatus }) });
      loadActive();
    } catch (e: any) { alert(e.message); }
  };

  const viewCallDetail = async (callId: number) => {
    try {
      const data = await apiFetch(`/fleet/emergency-calls/${callId}`);
      setSelectedCall(data);
      loadAvailable();
    } catch (e: any) { alert(e.message); }
  };

  const statusFlow = ["call_received", "triaged", "dispatched", "en_route_scene", "arrived_scene", "patient_loaded", "en_route_hospital", "arrived_hospital", "completed"];

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold flex items-center gap-2"><Siren className="w-5 h-5 text-red-600" />Emergency Dispatch Console</h2>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={loadActive}><RefreshCw className="w-3.5 h-3.5 mr-1" />Refresh</Button>
          <Button className="bg-red-600 hover:bg-red-700 text-white" onClick={() => { setShowNewCall(true); setSelectedCall(null); }}><Phone className="w-4 h-4 mr-1" />New Emergency Call</Button>
        </div>
      </div>

      {kpis && (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
          <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-red-600">{kpis.calls?.active || 0}</p><p className="text-xs text-gray-500">Active Calls</p></CardContent></Card>
          <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold">{kpis.calls?.total_calls || 0}</p><p className="text-xs text-gray-500">Today Total</p></CardContent></Card>
          <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold">{kpis.calls?.avg_dispatch_mins ?? "-"} min</p><p className="text-xs text-gray-500">Avg Response</p></CardContent></Card>
          <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-red-600">{kpis.calls?.breaches || 0}</p><p className="text-xs text-gray-500">Breaches</p></CardContent></Card>
          <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-green-600">{kpis.fleet?.available || 0}</p><p className="text-xs text-gray-500">Vehicles Ready</p></CardContent></Card>
          <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-green-600">{kpis.drivers?.available || 0}</p><p className="text-xs text-gray-500">Drivers Ready</p></CardContent></Card>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* LEFT: Active Calls List */}
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-gray-600">Active Calls</h3>
          {activeCalls.length === 0 && <p className="text-xs text-gray-500 p-4">No active calls.</p>}
          {activeCalls.map(c => (
            <Card key={c.id} className={`cursor-pointer border-l-4 ${c.severity === "P1_critical" ? "border-l-red-600" : c.severity === "P2_urgent" ? "border-l-orange-500" : "border-l-green-500"} ${selectedCall?.id === c.id ? "ring-2 ring-blue-400" : ""}`} onClick={() => viewCallDetail(c.id)}>
              <CardContent className="pt-3 pb-2">
                <div className="flex justify-between items-start">
                  <div>
                    <p className="text-xs font-mono text-gray-500">{c.call_number}</p>
                    <p className="text-sm font-medium">{c.patient_name || "Unknown Patient"}</p>
                    <p className="text-xs text-gray-500"><MapPin className="w-3 h-3 inline mr-1" />{c.pickup_address?.substring(0, 40)}</p>
                  </div>
                  <div className="text-right">
                    <Badge className={`text-xs ${SEVERITY_COLORS[c.severity] || ""}`}>{c.severity?.replace("_", " ")}</Badge>
                    <p className="text-xs mt-1"><Badge variant="outline" className="text-xs">{c.status?.replace(/_/g, " ")}</Badge></p>
                  </div>
                </div>
                <div className="flex justify-between items-center mt-2">
                  <span className="text-xs text-gray-500">{c.emergency_type?.replace(/_/g, " ")}</span>
                  {c.registration_number && <span className="text-xs font-mono">{c.registration_number}</span>}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* CENTER: Call Detail or New Call Form */}
        <div className="lg:col-span-2 space-y-4">
          {showNewCall && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Phone className="w-4 h-4 text-red-600" />New Emergency Call</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  <div><Label className="text-xs">Caller Name</Label><Input value={callForm.caller_name} onChange={e => setCallForm({ ...callForm, caller_name: e.target.value })} /></div>
                  <div><Label className="text-xs">Caller Phone</Label><Input value={callForm.caller_phone} onChange={e => setCallForm({ ...callForm, caller_phone: e.target.value })} /></div>
                  <div><Label className="text-xs">Call Source</Label>
                    <Select value={callForm.call_source} onValueChange={v => setCallForm({ ...callForm, call_source: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="inbound_phone">Inbound Phone</SelectItem><SelectItem value="walk_in">Walk-in</SelectItem><SelectItem value="108_referral">108 Referral</SelectItem><SelectItem value="hospital_request">Hospital Request</SelectItem><SelectItem value="whatsapp">WhatsApp</SelectItem></SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  <div><Label className="text-xs">Patient Name</Label><Input value={callForm.patient_name} onChange={e => setCallForm({ ...callForm, patient_name: e.target.value })} /></div>
                  <div><Label className="text-xs">Age</Label><Input type="number" value={callForm.patient_age} onChange={e => setCallForm({ ...callForm, patient_age: e.target.value })} /></div>
                  <div><Label className="text-xs">Gender</Label>
                    <Select value={callForm.patient_gender} onValueChange={v => setCallForm({ ...callForm, patient_gender: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="none_sel">Unknown</SelectItem><SelectItem value="male">Male</SelectItem><SelectItem value="female">Female</SelectItem></SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div><Label className="text-xs">Pickup Address *</Label><Textarea value={callForm.pickup_address} onChange={e => setCallForm({ ...callForm, pickup_address: e.target.value })} rows={2} /></div>
                  <div><Label className="text-xs">Pickup City</Label><Input value={callForm.pickup_city} onChange={e => setCallForm({ ...callForm, pickup_city: e.target.value })} /></div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div><Label className="text-xs">Emergency Type</Label>
                    <Select value={callForm.emergency_type} onValueChange={v => setCallForm({ ...callForm, emergency_type: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{EMERGENCY_TYPES.map(t => <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div><Label className="text-xs">Condition</Label>
                    <Select value={callForm.patient_condition} onValueChange={v => setCallForm({ ...callForm, patient_condition: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="conscious">Conscious</SelectItem><SelectItem value="unconscious">Unconscious</SelectItem><SelectItem value="semi_conscious">Semi-conscious</SelectItem><SelectItem value="unknown">Unknown</SelectItem></SelectContent>
                    </Select>
                  </div>
                  <div><Label className="text-xs">Breathing</Label>
                    <Select value={callForm.breathing} onValueChange={v => setCallForm({ ...callForm, breathing: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="yes">Yes</SelectItem><SelectItem value="no">No</SelectItem><SelectItem value="laboured">Laboured</SelectItem><SelectItem value="unknown">Unknown</SelectItem></SelectContent>
                    </Select>
                  </div>
                  <div><Label className="text-xs">Bleeding</Label>
                    <Select value={callForm.bleeding} onValueChange={v => setCallForm({ ...callForm, bleeding: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="none">None</SelectItem><SelectItem value="minor">Minor</SelectItem><SelectItem value="major">Major</SelectItem><SelectItem value="unknown">Unknown</SelectItem></SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div><Label className="text-xs">Severity (auto-suggested if blank)</Label>
                    <Select value={callForm.severity} onValueChange={v => setCallForm({ ...callForm, severity: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="none_sel">Auto-detect</SelectItem><SelectItem value="P1_critical">P1 - Critical</SelectItem><SelectItem value="P2_urgent">P2 - Urgent</SelectItem><SelectItem value="P3_non_urgent">P3 - Non-Urgent</SelectItem></SelectContent>
                    </Select>
                  </div>
                  <div><Label className="text-xs">Destination Hospital</Label><Input value={callForm.destination_hospital_name} onChange={e => setCallForm({ ...callForm, destination_hospital_name: e.target.value })} /></div>
                </div>
                <div><Label className="text-xs">Emergency Description</Label><Textarea value={callForm.emergency_description} onChange={e => setCallForm({ ...callForm, emergency_description: e.target.value })} rows={2} /></div>
                <div className="flex gap-2">
                  <Button className="bg-red-600 hover:bg-red-700 text-white" onClick={createCall}><Siren className="w-4 h-4 mr-1" />Log Emergency Call</Button>
                  <Button variant="outline" onClick={() => setShowNewCall(false)}>Cancel</Button>
                </div>
              </CardContent>
            </Card>
          )}

          {selectedCall && !showNewCall && (
            <div className="space-y-4">
              <Card>
                <CardHeader className="pb-2">
                  <div className="flex justify-between items-center">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <Badge className={`${SEVERITY_COLORS[selectedCall.severity] || ""}`}>{selectedCall.severity?.replace("_", " ")}</Badge>
                      {selectedCall.call_number}
                    </CardTitle>
                    <Badge variant="outline">{selectedCall.status?.replace(/_/g, " ")}</Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                    <div><span className="text-gray-500">Patient</span><p className="font-medium">{selectedCall.patient_name || "Unknown"}</p></div>
                    <div><span className="text-gray-500">Age/Gender</span><p>{selectedCall.patient_age ?? "-"} / {selectedCall.patient_gender ?? "-"}</p></div>
                    <div><span className="text-gray-500">Emergency</span><p className="font-medium">{selectedCall.emergency_type?.replace(/_/g, " ")}</p></div>
                    <div><span className="text-gray-500">Condition</span><p>{selectedCall.patient_condition} / Breathing: {selectedCall.breathing}</p></div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div><span className="text-gray-500">Pickup</span><p>{selectedCall.pickup_address}</p></div>
                    <div><span className="text-gray-500">Destination</span><p>{selectedCall.destination_hospital_name || selectedCall.destination_address || "-"}</p></div>
                  </div>
                  {selectedCall.dispatch_delay_mins != null && (
                    <div className="flex gap-4 text-xs">
                      <span>Response: <strong>{selectedCall.dispatch_delay_mins} min</strong></span>
                      <span>{selectedCall.dispatch_target_met ? <Badge className="bg-green-100 text-green-800 text-xs">Target Met</Badge> : <Badge className="bg-red-100 text-red-800 text-xs">Target Breached</Badge>}</span>
                    </div>
                  )}

                  {/* Status progression buttons */}
                  {selectedCall.status !== "completed" && selectedCall.status !== "cancelled" && (
                    <div className="flex flex-wrap gap-2 pt-2 border-t">
                      {statusFlow.map((s, i) => {
                        const currentIdx = statusFlow.indexOf(selectedCall.status);
                        const isNext = i === currentIdx + 1;
                        if (!isNext) return null;
                        return <Button key={s} size="sm" className="bg-blue-600 hover:bg-blue-700 text-white" onClick={() => updateStatus(selectedCall.id, s)}><ArrowRight className="w-3.5 h-3.5 mr-1" />{s.replace(/_/g, " ").toUpperCase()}</Button>;
                      })}
                      <Button size="sm" variant="outline" className="text-red-600" onClick={() => updateStatus(selectedCall.id, "cancelled")}>Cancel Call</Button>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Dispatch panel -- only if not yet dispatched */}
              {(selectedCall.status === "call_received" || selectedCall.status === "triaged") && (
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm">Dispatch Ambulance</CardTitle></CardHeader>
                  <CardContent className="space-y-3">
                    <h4 className="text-xs font-semibold text-gray-600">Available Medical Vehicles</h4>
                    {availableVehicles.length === 0 && <p className="text-xs text-gray-500">No medical vehicles available.</p>}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {availableVehicles.map(v => (
                        <div key={v.id} className="border rounded p-2 flex justify-between items-center">
                          <div>
                            <p className="text-xs font-medium">{v.vehicle_name} <Badge variant="outline" className="text-xs ml-1">{ALL_VEHICLE_TYPES.find(t => t.value === v.vehicle_type)?.label}</Badge></p>
                            <p className="text-xs text-gray-500">{v.registration_number} {v.shared_across_branches && <Badge className="bg-purple-100 text-purple-800 text-xs ml-1">Shared</Badge>}</p>
                          </div>
                          <Select onValueChange={driverId => dispatch(selectedCall.id, v.id, parseInt(driverId))}>
                            <SelectTrigger className="w-40"><SelectValue placeholder="Select driver" /></SelectTrigger>
                            <SelectContent>{availableDrivers.map(d => <SelectItem key={d.id} value={String(d.id)}>{d.first_name} {d.last_name}</SelectItem>)}</SelectContent>
                          </Select>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* Timeline */}
              {selectedCall.timeline?.length > 0 && (
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm">Call Timeline</CardTitle></CardHeader>
                  <CardContent>
                    <div className="space-y-2">
                      {selectedCall.timeline.map((t: any, i: number) => (
                        <div key={i} className="flex gap-3 items-start text-xs">
                          <div className="w-2 h-2 rounded-full bg-blue-500 mt-1.5 flex-shrink-0" />
                          <div>
                            <p className="font-medium">{t.status?.replace(/_/g, " ")}</p>
                            <p className="text-gray-500">{new Date(t.status_time).toLocaleString()} {t.notes && `- ${t.notes}`}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* Pre-hospital vitals */}
              {selectedCall.vitals?.length > 0 && (
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm">Pre-Hospital Vitals</CardTitle></CardHeader>
                  <CardContent className="p-0">
                    <table className="w-full text-xs">
                      <thead><tr className="border-b bg-gray-50"><th className="p-2">#</th><th className="p-2">BP</th><th className="p-2">Pulse</th><th className="p-2">SpO2</th><th className="p-2">RR</th><th className="p-2">GCS</th><th className="p-2">Temp</th><th className="p-2">Time</th></tr></thead>
                      <tbody>
                        {selectedCall.vitals.map((v: any) => (
                          <tr key={v.id} className="border-b">
                            <td className="p-2">{v.sequence_number}</td>
                            <td className="p-2">{v.bp_systolic}/{v.bp_diastolic}</td>
                            <td className="p-2">{v.pulse_rate} {v.pulse_rhythm}</td>
                            <td className="p-2 font-medium">{v.spo2}%</td>
                            <td className="p-2">{v.respiratory_rate}</td>
                            <td className="p-2">{v.gcs_total} (E{v.gcs_eye}V{v.gcs_verbal}M{v.gcs_motor})</td>
                            <td className="p-2">{v.temperature}</td>
                            <td className="p-2">{new Date(v.recorded_at).toLocaleTimeString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </CardContent>
                </Card>
              )}
            </div>
          )}

          {!selectedCall && !showNewCall && (
            <div className="flex items-center justify-center h-64 text-gray-400">
              <div className="text-center">
                <Radio className="w-12 h-12 mx-auto mb-2" />
                <p>Select an active call or create a new emergency call</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ==================== TRANSFERS (STAGE 3) ====================
function TransfersTab() {
  const [transfers, setTransfers] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [selectedTransfer, setSelectedTransfer] = useState<any>(null);
  const [form, setForm] = useState<any>({
    transfer_direction: "outgoing", patient_name: "", patient_age: "", patient_gender: "none_sel",
    referring_hospital_name: "", referring_doctor_name: "", referring_doctor_phone: "",
    receiving_hospital_name: "", receiving_hospital_address: "", receiving_doctor_name: "", receiving_doctor_phone: "",
    diagnosis: "", clinical_summary: "", reason_for_transfer: "", current_condition: "stable",
    ventilator_dependent: false, iv_lines: false, blood_required: false,
    crew_requirement: "driver_plus_attendant",
  });

  const load = useCallback(async () => {
    try { const data = await apiFetch("/fleet/transfers"); setTransfers(data.transfers || []); } catch { }
  }, []);
  useEffect(() => { load(); }, [load]);

  const createTransfer = async () => {
    if (!form.patient_name || !form.receiving_hospital_name) { alert("Patient name and receiving hospital are required."); return; }
    try {
      const data = await apiFetch("/fleet/transfers", { method: "POST", body: JSON.stringify({ ...form, patient_age: form.patient_age ? parseInt(form.patient_age) : null, patient_gender: form.patient_gender === "none_sel" ? null : form.patient_gender }) });
      setShowForm(false);
      setSelectedTransfer(data);
      load();
    } catch (e: any) { alert(e.message); }
  };

  const viewTransfer = async (id: number) => {
    try { setSelectedTransfer(await apiFetch(`/fleet/transfers/${id}`)); } catch (e: any) { alert(e.message); }
  };

  const updateChecklistItem = async (itemId: number, status: string) => {
    try {
      await apiFetch(`/fleet/transfer-checklist/${itemId}`, { method: "PUT", body: JSON.stringify({ status }) });
      if (selectedTransfer) viewTransfer(selectedTransfer.id);
    } catch (e: any) { alert(e.message); }
  };

  const updateTransferStatus = async (id: number, status: string) => {
    try {
      await apiFetch(`/fleet/transfers/${id}/status`, { method: "PUT", body: JSON.stringify({ status }) });
      viewTransfer(id);
      load();
    } catch (e: any) { alert(e.message); }
  };

  const TRANSFER_STATUSES: Record<string, string> = {
    requested: "bg-blue-100 text-blue-800", checklist_pending: "bg-yellow-100 text-yellow-800",
    crew_assigned: "bg-purple-100 text-purple-800", departed: "bg-orange-100 text-orange-800",
    in_transit: "bg-red-100 text-red-800", arrived: "bg-green-100 text-green-800",
    completed: "bg-green-200 text-green-900", cancelled: "bg-gray-200 text-gray-600",
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Inter-Hospital Transfers</h2>
        <Button onClick={() => { setShowForm(!showForm); setSelectedTransfer(null); }}><Plus className="w-4 h-4 mr-1" />New Transfer</Button>
      </div>

      {showForm && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">New Transfer Request</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div><Label className="text-xs">Direction</Label>
                <Select value={form.transfer_direction} onValueChange={v => setForm({ ...form, transfer_direction: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="outgoing">Outgoing</SelectItem><SelectItem value="incoming">Incoming</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Patient Name *</Label><Input value={form.patient_name} onChange={e => setForm({ ...form, patient_name: e.target.value })} /></div>
              <div><Label className="text-xs">Age</Label><Input type="number" value={form.patient_age} onChange={e => setForm({ ...form, patient_age: e.target.value })} /></div>
              <div><Label className="text-xs">Gender</Label>
                <Select value={form.patient_gender} onValueChange={v => setForm({ ...form, patient_gender: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="none_sel">Select</SelectItem><SelectItem value="male">Male</SelectItem><SelectItem value="female">Female</SelectItem></SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div><Label className="text-xs">Referring Hospital</Label><Input value={form.referring_hospital_name} onChange={e => setForm({ ...form, referring_hospital_name: e.target.value })} /></div>
              <div><Label className="text-xs">Referring Doctor</Label><Input value={form.referring_doctor_name} onChange={e => setForm({ ...form, referring_doctor_name: e.target.value })} /></div>
              <div><Label className="text-xs">Referring Doctor Phone</Label><Input value={form.referring_doctor_phone} onChange={e => setForm({ ...form, referring_doctor_phone: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div><Label className="text-xs">Receiving Hospital *</Label><Input value={form.receiving_hospital_name} onChange={e => setForm({ ...form, receiving_hospital_name: e.target.value })} /></div>
              <div><Label className="text-xs">Receiving Doctor</Label><Input value={form.receiving_doctor_name} onChange={e => setForm({ ...form, receiving_doctor_name: e.target.value })} /></div>
              <div><Label className="text-xs">Receiving Doctor Phone</Label><Input value={form.receiving_doctor_phone} onChange={e => setForm({ ...form, receiving_doctor_phone: e.target.value })} /></div>
            </div>
            <div><Label className="text-xs">Receiving Hospital Address</Label><Textarea value={form.receiving_hospital_address} onChange={e => setForm({ ...form, receiving_hospital_address: e.target.value })} rows={2} /></div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div><Label className="text-xs">Diagnosis</Label><Input value={form.diagnosis} onChange={e => setForm({ ...form, diagnosis: e.target.value })} /></div>
              <div><Label className="text-xs">Reason for Transfer</Label><Input value={form.reason_for_transfer} onChange={e => setForm({ ...form, reason_for_transfer: e.target.value })} /></div>
            </div>
            <div><Label className="text-xs">Clinical Summary</Label><Textarea value={form.clinical_summary} onChange={e => setForm({ ...form, clinical_summary: e.target.value })} rows={2} /></div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div><Label className="text-xs">Patient Condition</Label>
                <Select value={form.current_condition} onValueChange={v => setForm({ ...form, current_condition: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="stable">Stable</SelectItem><SelectItem value="guarded">Guarded</SelectItem><SelectItem value="critical">Critical</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Crew Requirement</Label>
                <Select value={form.crew_requirement} onValueChange={v => setForm({ ...form, crew_requirement: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="driver_only">Driver Only</SelectItem>
                    <SelectItem value="driver_plus_attendant">Driver + Attendant</SelectItem>
                    <SelectItem value="driver_plus_nurse">Driver + Nurse</SelectItem>
                    <SelectItem value="driver_plus_doctor">Driver + Doctor</SelectItem>
                    <SelectItem value="driver_plus_paramedic">Driver + Paramedic</SelectItem>
                    <SelectItem value="neonatal_team">Neonatal Team</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2 pt-5"><Switch checked={form.ventilator_dependent} onCheckedChange={v => setForm({ ...form, ventilator_dependent: v })} /><Label className="text-xs">Ventilator</Label></div>
              <div className="flex items-center gap-2 pt-5"><Switch checked={form.blood_required} onCheckedChange={v => setForm({ ...form, blood_required: v })} /><Label className="text-xs">Blood Required</Label></div>
            </div>
            <div className="flex gap-2"><Button onClick={createTransfer}><Save className="w-4 h-4 mr-1" />Create Transfer</Button><Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button></div>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Transfer list */}
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-gray-600">Recent Transfers</h3>
          {transfers.map(t => (
            <Card key={t.id} className={`cursor-pointer ${selectedTransfer?.id === t.id ? "ring-2 ring-blue-400" : ""}`} onClick={() => viewTransfer(t.id)}>
              <CardContent className="pt-3 pb-2">
                <div className="flex justify-between items-start">
                  <div>
                    <p className="text-xs font-mono text-gray-500">{t.transfer_number}</p>
                    <p className="text-sm font-medium">{t.patient_name}</p>
                    <p className="text-xs text-gray-500">{t.receiving_hospital_name}</p>
                  </div>
                  <Badge className={`text-xs ${TRANSFER_STATUSES[t.status] || ""}`}>{t.status?.replace(/_/g, " ")}</Badge>
                </div>
              </CardContent>
            </Card>
          ))}
          {transfers.length === 0 && <p className="text-xs text-gray-500 p-4">No transfers found.</p>}
        </div>

        {/* Transfer detail + checklist */}
        <div className="lg:col-span-2 space-y-4">
          {selectedTransfer && (
            <>
              <Card>
                <CardHeader className="pb-2">
                  <div className="flex justify-between items-center">
                    <CardTitle className="text-sm">{selectedTransfer.transfer_number} - {selectedTransfer.patient_name}</CardTitle>
                    <Badge className={`text-xs ${TRANSFER_STATUSES[selectedTransfer.status] || ""}`}>{selectedTransfer.status?.replace(/_/g, " ")}</Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div><span className="text-gray-500">Direction</span><p className="font-medium">{selectedTransfer.transfer_direction}</p></div>
                    <div><span className="text-gray-500">Condition</span><p className="font-medium">{selectedTransfer.current_condition}</p></div>
                    <div><span className="text-gray-500">Diagnosis</span><p>{selectedTransfer.diagnosis || "-"}</p></div>
                    <div><span className="text-gray-500">Crew Required</span><p>{selectedTransfer.crew_requirement?.replace(/_/g, " ")}</p></div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-2 bg-gray-50 rounded"><span className="text-gray-500">From</span><p className="font-medium">{selectedTransfer.referring_hospital_name || "This Hospital"}</p><p>{selectedTransfer.referring_doctor_name}</p></div>
                    <div className="p-2 bg-gray-50 rounded"><span className="text-gray-500">To</span><p className="font-medium">{selectedTransfer.receiving_hospital_name}</p><p>{selectedTransfer.receiving_doctor_name}</p></div>
                  </div>
                  {selectedTransfer.vehicle_reg && <p>Vehicle: <strong>{selectedTransfer.vehicle_reg}</strong> ({selectedTransfer.vehicle_name}) - Driver: {selectedTransfer.driver_first_name} {selectedTransfer.driver_last_name}</p>}

                  {/* Status buttons */}
                  {selectedTransfer.status !== "completed" && selectedTransfer.status !== "cancelled" && (
                    <div className="flex flex-wrap gap-2 pt-2 border-t">
                      {selectedTransfer.status === "requested" && <Button size="sm" variant="outline" onClick={() => updateTransferStatus(selectedTransfer.id, "checklist_pending")}>Start Checklist</Button>}
                      {(selectedTransfer.status === "checklist_pending" || selectedTransfer.status === "crew_assigned") && selectedTransfer.transfer_checklist_completed && (
                        <Button size="sm" className="bg-green-600 hover:bg-green-700 text-white" onClick={() => updateTransferStatus(selectedTransfer.id, "departed")}><ArrowRight className="w-3.5 h-3.5 mr-1" />Authorize Departure</Button>
                      )}
                      {selectedTransfer.status === "departed" && <Button size="sm" onClick={() => updateTransferStatus(selectedTransfer.id, "in_transit")}>Mark In Transit</Button>}
                      {selectedTransfer.status === "in_transit" && <Button size="sm" onClick={() => updateTransferStatus(selectedTransfer.id, "arrived")}>Mark Arrived</Button>}
                      {selectedTransfer.status === "arrived" && <Button size="sm" className="bg-green-600 text-white" onClick={() => updateTransferStatus(selectedTransfer.id, "completed")}>Complete Transfer</Button>}
                      <Button size="sm" variant="outline" className="text-red-600" onClick={() => updateTransferStatus(selectedTransfer.id, "cancelled")}>Cancel</Button>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Transfer Checklist */}
              {selectedTransfer.checklist?.length > 0 && (
                <Card>
                  <CardHeader className="pb-2">
                    <div className="flex justify-between items-center">
                      <CardTitle className="text-sm flex items-center gap-2"><ClipboardCheck className="w-4 h-4" />Transfer Checklist</CardTitle>
                      {selectedTransfer.transfer_checklist_completed ? (
                        <Badge className="bg-green-100 text-green-800">All Mandatory Complete</Badge>
                      ) : (
                        <Badge className="bg-yellow-100 text-yellow-800">
                          {selectedTransfer.checklist.filter((c: any) => c.status === "done").length} / {selectedTransfer.checklist.length} done
                        </Badge>
                      )}
                    </div>
                  </CardHeader>
                  <CardContent>
                    {["documentation", "clinical", "equipment", "medications"].map(category => {
                      const items = selectedTransfer.checklist.filter((c: any) => c.item_category === category);
                      if (items.length === 0) return null;
                      return (
                        <div key={category} className="mb-4">
                          <h4 className="text-xs font-semibold text-gray-600 uppercase mb-2">{category}</h4>
                          <div className="space-y-1">
                            {items.map((item: any) => (
                              <div key={item.id} className="flex items-center justify-between p-2 border rounded text-xs">
                                <div className="flex items-center gap-2">
                                  {item.status === "done" ? <CheckCircle className="w-4 h-4 text-green-600" /> : item.status === "not_applicable" ? <XCircle className="w-4 h-4 text-gray-400" /> : <div className="w-4 h-4 rounded border-2 border-gray-300" />}
                                  <span className={item.status === "done" ? "line-through text-gray-400" : ""}>{item.item_name}</span>
                                  {item.is_mandatory && <Badge variant="outline" className="text-xs text-red-600 border-red-200">Required</Badge>}
                                </div>
                                {item.status === "pending" && (
                                  <div className="flex gap-1">
                                    <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => updateChecklistItem(item.id, "done")}>Done</Button>
                                    {!item.is_mandatory && <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => updateChecklistItem(item.id, "not_applicable")}>N/A</Button>}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </CardContent>
                </Card>
              )}
            </>
          )}

          {!selectedTransfer && !showForm && (
            <div className="flex items-center justify-center h-64 text-gray-400">
              <div className="text-center">
                <Navigation className="w-12 h-12 mx-auto mb-2" />
                <p>Select a transfer or create a new one</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ==================== FLEET CONFIG TAB ====================
function FleetConfigTab() {
  const [config, setConfig] = useState<any>(null);
  const [form, setForm] = useState<any>({});

  const load = useCallback(async () => {
    try {
      const data = await apiFetch("/fleet/config");
      if (data) { setConfig(data); setForm(data); }
      else { setForm({ emergency_dispatch_target_mins: 3, gps_offline_alert_mins: 10, fuel_low_threshold_percent: 25, maintenance_due_km_alert: 500, maintenance_due_days_alert: 30, inter_branch_sharing_enabled: false, admin_booking_requires_approval: true, staff_transport_enabled: false, driver_app_gps_interval_seconds: 30 }); }
    } catch { }
  }, []);
  useEffect(() => { load(); }, [load]);

  const saveConfig = async () => {
    try { await apiFetch("/fleet/config", { method: "POST", body: JSON.stringify(form) }); alert("Config saved."); load(); } catch (e: any) { alert(e.message); }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Fleet Configuration</h2>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Emergency Dispatch Settings</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div><Label className="text-xs">Dispatch Target (mins)</Label><Input type="number" value={form.emergency_dispatch_target_mins ?? 3} onChange={e => setForm({ ...form, emergency_dispatch_target_mins: parseInt(e.target.value) || 3 })} /></div>
            <div><Label className="text-xs">GPS Offline Alert (mins)</Label><Input type="number" value={form.gps_offline_alert_mins ?? 10} onChange={e => setForm({ ...form, gps_offline_alert_mins: parseInt(e.target.value) || 10 })} /></div>
            <div><Label className="text-xs">Fuel Low Threshold (%)</Label><Input type="number" value={form.fuel_low_threshold_percent ?? 25} onChange={e => setForm({ ...form, fuel_low_threshold_percent: parseInt(e.target.value) || 25 })} /></div>
            <div><Label className="text-xs">GPS Interval (sec)</Label><Input type="number" value={form.driver_app_gps_interval_seconds ?? 30} onChange={e => setForm({ ...form, driver_app_gps_interval_seconds: parseInt(e.target.value) || 30 })} /></div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            <div><Label className="text-xs">Maintenance Due KM Alert</Label><Input type="number" value={form.maintenance_due_km_alert ?? 500} onChange={e => setForm({ ...form, maintenance_due_km_alert: parseInt(e.target.value) || 500 })} /></div>
            <div><Label className="text-xs">Maintenance Due Days Alert</Label><Input type="number" value={form.maintenance_due_days_alert ?? 30} onChange={e => setForm({ ...form, maintenance_due_days_alert: parseInt(e.target.value) || 30 })} /></div>
            <div><Label className="text-xs">Control Room Phone</Label><Input value={form.control_room_phone || ""} onChange={e => setForm({ ...form, control_room_phone: e.target.value })} /></div>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Multi-Branch & Admin Settings</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-6">
            <div className="flex items-center gap-2"><Switch checked={form.inter_branch_sharing_enabled || false} onCheckedChange={v => setForm({ ...form, inter_branch_sharing_enabled: v })} /><Label className="text-xs">Inter-Branch Sharing</Label></div>
            <div className="flex items-center gap-2"><Switch checked={form.admin_booking_requires_approval || false} onCheckedChange={v => setForm({ ...form, admin_booking_requires_approval: v })} /><Label className="text-xs">Admin Booking Requires Approval</Label></div>
            <div className="flex items-center gap-2"><Switch checked={form.staff_transport_enabled || false} onCheckedChange={v => setForm({ ...form, staff_transport_enabled: v })} /><Label className="text-xs">Staff Transport Enabled</Label></div>
          </div>
        </CardContent>
      </Card>
      <Button onClick={saveConfig}><Save className="w-4 h-4 mr-1" />Save Configuration</Button>
    </div>
  );
}

// ==================== MAIN FLEET PAGE ====================
export default function Fleet() {
  const [activeTab, setActiveTab] = useState("dashboard");

  return (
    <div className="p-4 max-w-[1400px] mx-auto">
      <div className="flex items-center gap-3 mb-4">
        <Truck className="w-6 h-6" />
        <div>
          <h1 className="text-xl font-bold">Fleet & Ambulance Management</h1>
          <p className="text-xs text-gray-500">Medical fleet, emergency dispatch, transfers, and administrative vehicles</p>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="flex-wrap h-auto gap-1">
          <TabsTrigger value="dashboard" className="text-xs"><Activity className="w-3.5 h-3.5 mr-1" />Dashboard</TabsTrigger>
          <TabsTrigger value="vehicles" className="text-xs"><Truck className="w-3.5 h-3.5 mr-1" />Vehicles</TabsTrigger>
          <TabsTrigger value="drivers" className="text-xs"><Users className="w-3.5 h-3.5 mr-1" />Drivers</TabsTrigger>
          <TabsTrigger value="crew" className="text-xs"><Stethoscope className="w-3.5 h-3.5 mr-1" />Crew</TabsTrigger>
          <TabsTrigger value="dispatch" className="text-xs"><Siren className="w-3.5 h-3.5 mr-1" />Emergency</TabsTrigger>
          <TabsTrigger value="transfers" className="text-xs"><Navigation className="w-3.5 h-3.5 mr-1" />Transfers</TabsTrigger>
          <TabsTrigger value="transport" className="text-xs"><Calendar className="w-3.5 h-3.5 mr-1" />Transport</TabsTrigger>
          <TabsTrigger value="mortuary" className="text-xs"><Skull className="w-3.5 h-3.5 mr-1" />Mortuary</TabsTrigger>
          <TabsTrigger value="admin" className="text-xs"><Bus className="w-3.5 h-3.5 mr-1" />Admin Fleet</TabsTrigger>
          <TabsTrigger value="fuel" className="text-xs"><Fuel className="w-3.5 h-3.5 mr-1" />Fuel</TabsTrigger>
          <TabsTrigger value="maintenance" className="text-xs"><Wrench className="w-3.5 h-3.5 mr-1" />Maintenance</TabsTrigger>
          <TabsTrigger value="billing" className="text-xs"><DollarSign className="w-3.5 h-3.5 mr-1" />Billing</TabsTrigger>
          <TabsTrigger value="analytics" className="text-xs"><BarChart3 className="w-3.5 h-3.5 mr-1" />Analytics</TabsTrigger>
          <TabsTrigger value="config" className="text-xs"><Settings2 className="w-3.5 h-3.5 mr-1" />Config</TabsTrigger>
        </TabsList>

        <TabsContent value="dashboard"><FleetDashboard /></TabsContent>
        <TabsContent value="vehicles"><VehiclesTab /></TabsContent>
        <TabsContent value="drivers"><DriversTab /></TabsContent>
        <TabsContent value="crew"><CrewTab /></TabsContent>
        <TabsContent value="dispatch"><EmergencyDispatch /></TabsContent>
        <TabsContent value="transfers"><TransfersTab /></TabsContent>
        <TabsContent value="transport"><TransportBookingsTab /></TabsContent>
        <TabsContent value="mortuary"><MortuaryTransportTab /></TabsContent>
        <TabsContent value="admin"><AdminBookingsTab /></TabsContent>
        <TabsContent value="fuel"><FuelManagementTab /></TabsContent>
        <TabsContent value="maintenance"><MaintenanceTab /></TabsContent>
        <TabsContent value="billing"><FleetBillingTab /></TabsContent>
        <TabsContent value="analytics"><FleetAnalyticsTab /></TabsContent>
        <TabsContent value="config"><FleetConfigTab /></TabsContent>
      </Tabs>
    </div>
  );
}
