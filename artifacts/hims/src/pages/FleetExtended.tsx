import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Plus, Search, RefreshCw, CheckCircle, XCircle, Clock, Save,
  AlertTriangle, Eye, FileText, Fuel, Wrench, DollarSign,
  BarChart3, MapPin, Calendar, ArrowRight, Skull, Bus,
  ClipboardCheck, TrendingUp, TrendingDown, Package,
} from "lucide-react";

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

const STATUS_COLORS: Record<string, string> = {
  booked: "bg-blue-100 text-blue-800",
  confirmed: "bg-blue-200 text-blue-900",
  driver_assigned: "bg-indigo-100 text-indigo-800",
  en_route_pickup: "bg-yellow-100 text-yellow-800",
  arrived_pickup: "bg-yellow-200 text-yellow-900",
  patient_boarded: "bg-orange-100 text-orange-800",
  en_route_destination: "bg-purple-100 text-purple-800",
  arrived_destination: "bg-green-100 text-green-800",
  completed: "bg-green-200 text-green-900",
  cancelled: "bg-red-100 text-red-800",
  no_show: "bg-gray-200 text-gray-700",
  requested: "bg-blue-100 text-blue-800",
  documentation_pending: "bg-yellow-100 text-yellow-800",
  clearance_approved: "bg-green-100 text-green-800",
  dispatched: "bg-red-100 text-red-800",
  in_transit: "bg-purple-100 text-purple-800",
  delivered: "bg-green-200 text-green-900",
  pending_approval: "bg-yellow-100 text-yellow-800",
  approved: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
  in_trip: "bg-purple-100 text-purple-800",
  scheduled: "bg-blue-100 text-blue-800",
  in_progress: "bg-yellow-100 text-yellow-800",
  reported: "bg-red-100 text-red-800",
  resolved: "bg-green-100 text-green-800",
  pending: "bg-yellow-100 text-yellow-800",
  paid: "bg-green-100 text-green-800",
  posted: "bg-blue-100 text-blue-800",
  waived: "bg-gray-100 text-gray-600",
  active: "bg-green-100 text-green-800",
  paused: "bg-yellow-100 text-yellow-800",
};

function StatusBadge({ status }: { status: string }) {
  return <Badge className={`text-[10px] ${STATUS_COLORS[status] || "bg-gray-100 text-gray-700"}`}>{status?.replace(/_/g, " ")}</Badge>;
}

// ==================== STAGE 4: TRANSPORT BOOKINGS ====================
export function TransportBookingsTab() {
  const [bookings, setBookings] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [filter, setFilter] = useState("");
  const [form, setForm] = useState<any>({
    pickup_address: "", destination_address: "", trip_date: "", pickup_time: "",
    patient_condition: "ambulatory", trip_type: "one_way", billing_type: "walkin",
    oxygen_required: false, attendant_required: false, is_recurring: false,
    recurrence_pattern: "", recurrence_days: [], recurrence_end_date: "", notes: "",
    estimated_distance_km: "", booking_type: "single",
  });
  const [rateCalc, setRateCalc] = useState<any>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiFetch(`/fleet/transport-bookings${filter ? `?status=${filter}` : ""}`);
      setBookings(data.bookings || []);
    } catch {}
  }, [filter]);
  useEffect(() => { load(); }, [load]);

  const submit = async () => {
    try {
      await apiFetch("/fleet/transport-bookings", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false);
      setForm({ pickup_address: "", destination_address: "", trip_date: "", pickup_time: "",
        patient_condition: "ambulatory", trip_type: "one_way", billing_type: "walkin",
        oxygen_required: false, attendant_required: false, is_recurring: false,
        recurrence_pattern: "", recurrence_days: [], recurrence_end_date: "", notes: "",
        estimated_distance_km: "", booking_type: "single" });
      load();
    } catch (e: any) { alert(e.message); }
  };

  const calcRate = async () => {
    try {
      const data = await apiFetch("/fleet/transport/calculate-rate", {
        method: "POST",
        body: JSON.stringify({
          service_type: form.trip_type === "round_trip" ? "patient_transport_roundtrip" : "patient_transport_oneway",
          distance_km: parseFloat(form.estimated_distance_km) || 0,
          patient_category: "general",
        }),
      });
      setRateCalc(data);
    } catch {}
  };

  const updateStatus = async (id: number, status: string) => {
    try {
      await apiFetch(`/fleet/transport-bookings/${id}/status`, { method: "PUT", body: JSON.stringify({ status }) });
      load();
    } catch (e: any) { alert(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Patient Transport Bookings</h2>
        <div className="flex gap-2">
          <Select value={filter} onValueChange={setFilter}>
            <SelectTrigger className="w-40 h-8 text-xs"><SelectValue placeholder="All statuses" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              {["booked", "confirmed", "driver_assigned", "en_route_pickup", "completed", "cancelled", "no_show"].map(s => (
                <SelectItem key={s} value={s}>{s.replace(/_/g, " ")}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" onClick={load}><RefreshCw className="w-3.5 h-3.5" /></Button>
          <Button size="sm" onClick={() => setShowForm(!showForm)}><Plus className="w-3.5 h-3.5 mr-1" />New Booking</Button>
        </div>
      </div>

      {showForm && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">New Transport Booking</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Pickup Address</Label><Textarea className="text-xs mt-1" value={form.pickup_address} onChange={e => setForm({ ...form, pickup_address: e.target.value })} /></div>
              <div><Label className="text-xs">Destination Address</Label><Textarea className="text-xs mt-1" value={form.destination_address} onChange={e => setForm({ ...form, destination_address: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-4 gap-3">
              <div><Label className="text-xs">Trip Date</Label><Input type="date" className="text-xs mt-1" value={form.trip_date} onChange={e => setForm({ ...form, trip_date: e.target.value })} /></div>
              <div><Label className="text-xs">Pickup Time</Label><Input type="time" className="text-xs mt-1" value={form.pickup_time} onChange={e => setForm({ ...form, pickup_time: e.target.value })} /></div>
              <div><Label className="text-xs">Trip Type</Label>
                <Select value={form.trip_type} onValueChange={v => setForm({ ...form, trip_type: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="one_way">One Way</SelectItem><SelectItem value="round_trip">Round Trip</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Patient Condition</Label>
                <Select value={form.patient_condition} onValueChange={v => setForm({ ...form, patient_condition: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {["ambulatory", "wheelchair", "stretcher", "bedridden"].map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-3">
              <div><Label className="text-xs">Billing Type</Label>
                <Select value={form.billing_type} onValueChange={v => setForm({ ...form, billing_type: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{["OPD", "IPD", "walkin", "corporate", "TPA"].map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Est. Distance (km)</Label><Input type="number" className="text-xs mt-1" value={form.estimated_distance_km} onChange={e => setForm({ ...form, estimated_distance_km: e.target.value })} /></div>
              <div className="flex items-center gap-2 pt-5"><Switch checked={form.oxygen_required} onCheckedChange={v => setForm({ ...form, oxygen_required: v })} /><Label className="text-xs">Oxygen Required</Label></div>
              <div className="flex items-center gap-2 pt-5"><Switch checked={form.attendant_required} onCheckedChange={v => setForm({ ...form, attendant_required: v })} /><Label className="text-xs">Attendant Required</Label></div>
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={form.is_recurring} onCheckedChange={v => setForm({ ...form, is_recurring: v, booking_type: v ? "recurring" : "single" })} />
              <Label className="text-xs">Recurring Booking (Dialysis / Chemotherapy)</Label>
            </div>
            {form.is_recurring && (
              <div className="grid grid-cols-3 gap-3 pl-4 border-l-2 border-blue-200">
                <div><Label className="text-xs">Pattern</Label>
                  <Select value={form.recurrence_pattern} onValueChange={v => setForm({ ...form, recurrence_pattern: v })}>
                    <SelectTrigger className="mt-1 text-xs"><SelectValue placeholder="Select" /></SelectTrigger>
                    <SelectContent>{["daily", "specific_days", "weekly", "custom"].map(p => <SelectItem key={p} value={p}>{p.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div><Label className="text-xs">End Date</Label><Input type="date" className="text-xs mt-1" value={form.recurrence_end_date} onChange={e => setForm({ ...form, recurrence_end_date: e.target.value })} /></div>
              </div>
            )}
            <div><Label className="text-xs">Notes</Label><Textarea className="text-xs mt-1" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></div>
            <div className="flex gap-2">
              <Button size="sm" onClick={submit}><Save className="w-3.5 h-3.5 mr-1" />Create Booking</Button>
              {form.estimated_distance_km && <Button size="sm" variant="outline" onClick={calcRate}><DollarSign className="w-3.5 h-3.5 mr-1" />Calculate Rate</Button>}
              {rateCalc && <span className="text-xs text-gray-600 pt-2">Base: {rateCalc.base_charge} + KM: {rateCalc.km_charges} + GST: {rateCalc.gst} = Total: {rateCalc.total}</span>}
            </div>
          </CardContent>
        </Card>
      )}

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-gray-50"><tr>
            <th className="p-2 text-left font-medium">Booking #</th>
            <th className="p-2 text-left font-medium">Date / Time</th>
            <th className="p-2 text-left font-medium">Pickup</th>
            <th className="p-2 text-left font-medium">Destination</th>
            <th className="p-2 text-left font-medium">Condition</th>
            <th className="p-2 text-left font-medium">Type</th>
            <th className="p-2 text-left font-medium">Vehicle</th>
            <th className="p-2 text-left font-medium">Status</th>
            <th className="p-2 text-left font-medium">Actions</th>
          </tr></thead>
          <tbody>{bookings.map((b: any) => (
            <tr key={b.id} className="border-t hover:bg-gray-50">
              <td className="p-2 font-mono">{b.booking_number}</td>
              <td className="p-2">{b.trip_date?.split("T")[0]} {b.pickup_time}</td>
              <td className="p-2 max-w-[120px] truncate">{b.pickup_address}</td>
              <td className="p-2 max-w-[120px] truncate">{b.destination_address}</td>
              <td className="p-2">{b.patient_condition}</td>
              <td className="p-2">{b.trip_type?.replace(/_/g, " ")}</td>
              <td className="p-2">{b.registration_number || "-"}</td>
              <td className="p-2"><StatusBadge status={b.status} /></td>
              <td className="p-2">
                <div className="flex gap-1">
                  {b.status === "booked" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateStatus(b.id, "confirmed")}>Confirm</Button>}
                  {b.status === "confirmed" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateStatus(b.id, "driver_assigned")}>Assign</Button>}
                  {b.status !== "completed" && b.status !== "cancelled" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateStatus(b.id, "completed")}>Complete</Button>}
                  {b.status !== "completed" && b.status !== "cancelled" && <Button size="sm" variant="ghost" className="h-6 text-[10px] text-red-600" onClick={() => updateStatus(b.id, "cancelled")}>Cancel</Button>}
                </div>
              </td>
            </tr>
          ))}</tbody>
        </table>
        {!bookings.length && <p className="text-center text-gray-400 py-6 text-sm">No transport bookings found</p>}
      </div>
    </div>
  );
}

// ==================== STAGE 5: MORTUARY TRANSPORT ====================
export function MortuaryTransportTab() {
  const [requests, setRequests] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({
    deceased_name: "", deceased_age: "", deceased_gender: "", death_date: "",
    request_type: "hospital_to_destination", is_mlc: false, embalming_required: false,
    next_of_kin_name: "", next_of_kin_relation: "", next_of_kin_phone: "",
    next_of_kin_id_proof_type: "", next_of_kin_id_number: "",
    destination_type: "home", destination_address: "", destination_city: "",
    destination_state: "", estimated_distance_km: "", is_inter_state: false,
  });
  const [selectedRequest, setSelectedRequest] = useState<any>(null);

  const load = useCallback(async () => {
    try { const data = await apiFetch("/fleet/mortuary-transport"); setRequests(data.requests || []); } catch {}
  }, []);
  useEffect(() => { load(); }, [load]);

  const submit = async () => {
    try {
      await apiFetch("/fleet/mortuary-transport", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false);
      load();
    } catch (e: any) { alert(e.message); }
  };

  const updateClearance = async (id: number, field: string, value: boolean) => {
    try {
      const data = await apiFetch(`/fleet/mortuary-transport/${id}/clearance`, { method: "PUT", body: JSON.stringify({ [field]: value }) });
      alert(data.message);
      load();
    } catch (e: any) { alert(e.message); }
  };

  const dispatch = async (id: number) => {
    try {
      await apiFetch(`/fleet/mortuary-transport/${id}/dispatch`, { method: "PUT", body: JSON.stringify({}) });
      load();
    } catch (e: any) { alert(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Dead Body Vehicle Management</h2>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={load}><RefreshCw className="w-3.5 h-3.5" /></Button>
          <Button size="sm" onClick={() => setShowForm(!showForm)}><Plus className="w-3.5 h-3.5 mr-1" />New Request</Button>
        </div>
      </div>

      {showForm && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">New Mortuary Transport Request</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-4 gap-3">
              <div><Label className="text-xs">Deceased Name</Label><Input className="text-xs mt-1" value={form.deceased_name} onChange={e => setForm({ ...form, deceased_name: e.target.value })} /></div>
              <div><Label className="text-xs">Age</Label><Input type="number" className="text-xs mt-1" value={form.deceased_age} onChange={e => setForm({ ...form, deceased_age: e.target.value })} /></div>
              <div><Label className="text-xs">Gender</Label>
                <Select value={form.deceased_gender} onValueChange={v => setForm({ ...form, deceased_gender: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent><SelectItem value="male">Male</SelectItem><SelectItem value="female">Female</SelectItem><SelectItem value="other">Other</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Death Date</Label><Input type="date" className="text-xs mt-1" value={form.death_date} onChange={e => setForm({ ...form, death_date: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="flex items-center gap-2"><Switch checked={form.is_mlc} onCheckedChange={v => setForm({ ...form, is_mlc: v })} /><Label className="text-xs">MLC Case</Label></div>
              <div className="flex items-center gap-2"><Switch checked={form.embalming_required} onCheckedChange={v => setForm({ ...form, embalming_required: v })} /><Label className="text-xs">Embalming Required</Label></div>
              <div className="flex items-center gap-2"><Switch checked={form.is_inter_state} onCheckedChange={v => setForm({ ...form, is_inter_state: v })} /><Label className="text-xs">Inter-State Transport</Label></div>
            </div>
            <div className="grid grid-cols-4 gap-3">
              <div><Label className="text-xs">Next of Kin Name</Label><Input className="text-xs mt-1" value={form.next_of_kin_name} onChange={e => setForm({ ...form, next_of_kin_name: e.target.value })} /></div>
              <div><Label className="text-xs">Relation</Label><Input className="text-xs mt-1" value={form.next_of_kin_relation} onChange={e => setForm({ ...form, next_of_kin_relation: e.target.value })} /></div>
              <div><Label className="text-xs">Phone</Label><Input className="text-xs mt-1" value={form.next_of_kin_phone} onChange={e => setForm({ ...form, next_of_kin_phone: e.target.value })} /></div>
              <div><Label className="text-xs">ID Number</Label><Input className="text-xs mt-1" value={form.next_of_kin_id_number} onChange={e => setForm({ ...form, next_of_kin_id_number: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-4 gap-3">
              <div><Label className="text-xs">Destination Type</Label>
                <Select value={form.destination_type} onValueChange={v => setForm({ ...form, destination_type: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{["home", "crematorium", "burial_ground", "mortuary_other", "inter_city", "inter_state"].map(t => <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="col-span-2"><Label className="text-xs">Destination Address</Label><Input className="text-xs mt-1" value={form.destination_address} onChange={e => setForm({ ...form, destination_address: e.target.value })} /></div>
              <div><Label className="text-xs">Est. Distance (km)</Label><Input type="number" className="text-xs mt-1" value={form.estimated_distance_km} onChange={e => setForm({ ...form, estimated_distance_km: e.target.value })} /></div>
            </div>
            <Button size="sm" onClick={submit}><Save className="w-3.5 h-3.5 mr-1" />Create Request</Button>
          </CardContent>
        </Card>
      )}

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-gray-50"><tr>
            <th className="p-2 text-left font-medium">Request #</th>
            <th className="p-2 text-left font-medium">Deceased</th>
            <th className="p-2 text-left font-medium">Death Date</th>
            <th className="p-2 text-left font-medium">Destination</th>
            <th className="p-2 text-left font-medium">MLC</th>
            <th className="p-2 text-left font-medium">Clearances</th>
            <th className="p-2 text-left font-medium">Status</th>
            <th className="p-2 text-left font-medium">Actions</th>
          </tr></thead>
          <tbody>{requests.map((r: any) => (
            <tr key={r.id} className="border-t hover:bg-gray-50">
              <td className="p-2 font-mono">{r.request_number}</td>
              <td className="p-2">{r.deceased_name} ({r.deceased_age}{r.deceased_gender ? `/${r.deceased_gender[0].toUpperCase()}` : ""})</td>
              <td className="p-2">{r.death_date?.split("T")[0]}</td>
              <td className="p-2 max-w-[120px] truncate">{r.destination_address || r.destination_type}</td>
              <td className="p-2">{r.is_mlc ? <Badge className="bg-red-100 text-red-800 text-[10px]">MLC</Badge> : "-"}</td>
              <td className="p-2">
                <div className="flex gap-1">
                  <span className={`w-2 h-2 rounded-full inline-block ${r.hospital_clearance_obtained ? "bg-green-500" : "bg-red-500"}`} title="Hospital Clearance" />
                  <span className={`w-2 h-2 rounded-full inline-block ${r.no_dues_cleared ? "bg-green-500" : "bg-red-500"}`} title="No Dues" />
                  {r.is_mlc && <span className={`w-2 h-2 rounded-full inline-block ${r.police_noc_obtained ? "bg-green-500" : "bg-red-500"}`} title="Police NOC" />}
                </div>
              </td>
              <td className="p-2"><StatusBadge status={r.status} /></td>
              <td className="p-2">
                <div className="flex gap-1">
                  {!r.all_clearances_obtained && (
                    <>
                      {!r.hospital_clearance_obtained && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateClearance(r.id, "hospital_clearance_obtained", true)}>Hosp Clear</Button>}
                      {!r.no_dues_cleared && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateClearance(r.id, "no_dues_cleared", true)}>No Dues</Button>}
                      {r.is_mlc && !r.police_noc_obtained && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateClearance(r.id, "police_noc_obtained", true)}>Police NOC</Button>}
                    </>
                  )}
                  {r.all_clearances_obtained && r.status !== "dispatched" && r.status !== "completed" && (
                    <Button size="sm" className="h-6 text-[10px]" onClick={() => dispatch(r.id)}>Dispatch</Button>
                  )}
                </div>
              </td>
            </tr>
          ))}</tbody>
        </table>
        {!requests.length && <p className="text-center text-gray-400 py-6 text-sm">No mortuary transport requests</p>}
      </div>
    </div>
  );
}

// ==================== STAGE 6: ADMIN BOOKINGS ====================
export function AdminBookingsTab() {
  const [bookings, setBookings] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [filter, setFilter] = useState("");
  const [form, setForm] = useState<any>({
    purpose_type: "administrative_errand", purpose_description: "", trip_date: "",
    departure_time: "", estimated_return_time: "", passenger_count: 1,
    requester_department: "", cost_center_department: "", is_cross_branch: false,
  });

  const PURPOSE_TYPES = [
    "staff_pickup_drop", "supply_collection", "pharmacy_delivery", "linen_pickup_drop",
    "biomedical_waste", "administrative_errand", "vendor_meeting", "government_office",
    "bank_post", "executive_travel", "airport_station", "medical_stores", "other",
  ];

  const load = useCallback(async () => {
    try {
      const data = await apiFetch(`/fleet/admin-bookings${filter ? `?status=${filter}` : ""}`);
      setBookings(data.bookings || []);
    } catch {}
  }, [filter]);
  useEffect(() => { load(); }, [load]);

  const submit = async () => {
    try {
      await apiFetch("/fleet/admin-bookings", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false);
      load();
    } catch (e: any) { alert(e.message); }
  };

  const approve = async (id: number, approved: boolean, reason?: string) => {
    try {
      await apiFetch(`/fleet/admin-bookings/${id}/approve`, { method: "PUT", body: JSON.stringify({ approved, reason }) });
      load();
    } catch (e: any) { alert(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Administrative Vehicle Bookings</h2>
        <div className="flex gap-2">
          <Select value={filter} onValueChange={setFilter}>
            <SelectTrigger className="w-40 h-8 text-xs"><SelectValue placeholder="All statuses" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              {["requested", "pending_approval", "approved", "rejected", "driver_assigned", "in_trip", "completed", "cancelled"].map(s => (
                <SelectItem key={s} value={s}>{s.replace(/_/g, " ")}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" onClick={load}><RefreshCw className="w-3.5 h-3.5" /></Button>
          <Button size="sm" onClick={() => setShowForm(!showForm)}><Plus className="w-3.5 h-3.5 mr-1" />New Booking</Button>
        </div>
      </div>

      {showForm && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">New Admin Vehicle Booking</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div><Label className="text-xs">Purpose</Label>
                <Select value={form.purpose_type} onValueChange={v => setForm({ ...form, purpose_type: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{PURPOSE_TYPES.map(t => <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Department</Label><Input className="text-xs mt-1" value={form.requester_department} onChange={e => setForm({ ...form, requester_department: e.target.value })} /></div>
              <div><Label className="text-xs">Passengers</Label><Input type="number" className="text-xs mt-1" value={form.passenger_count} onChange={e => setForm({ ...form, passenger_count: parseInt(e.target.value) || 1 })} /></div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div><Label className="text-xs">Trip Date</Label><Input type="date" className="text-xs mt-1" value={form.trip_date} onChange={e => setForm({ ...form, trip_date: e.target.value })} /></div>
              <div><Label className="text-xs">Departure Time</Label><Input type="time" className="text-xs mt-1" value={form.departure_time} onChange={e => setForm({ ...form, departure_time: e.target.value })} /></div>
              <div><Label className="text-xs">Est. Return Time</Label><Input type="time" className="text-xs mt-1" value={form.estimated_return_time} onChange={e => setForm({ ...form, estimated_return_time: e.target.value })} /></div>
            </div>
            <div><Label className="text-xs">Purpose Description</Label><Textarea className="text-xs mt-1" value={form.purpose_description} onChange={e => setForm({ ...form, purpose_description: e.target.value })} /></div>
            <Button size="sm" onClick={submit}><Save className="w-3.5 h-3.5 mr-1" />Submit Booking</Button>
          </CardContent>
        </Card>
      )}

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-gray-50"><tr>
            <th className="p-2 text-left font-medium">Booking #</th>
            <th className="p-2 text-left font-medium">Date</th>
            <th className="p-2 text-left font-medium">Purpose</th>
            <th className="p-2 text-left font-medium">Department</th>
            <th className="p-2 text-left font-medium">Passengers</th>
            <th className="p-2 text-left font-medium">Vehicle</th>
            <th className="p-2 text-left font-medium">Status</th>
            <th className="p-2 text-left font-medium">Actions</th>
          </tr></thead>
          <tbody>{bookings.map((b: any) => (
            <tr key={b.id} className="border-t hover:bg-gray-50">
              <td className="p-2 font-mono">{b.booking_number}</td>
              <td className="p-2">{b.trip_date?.split("T")[0]} {b.departure_time}</td>
              <td className="p-2">{b.purpose_type?.replace(/_/g, " ")}</td>
              <td className="p-2">{b.requester_department || "-"}</td>
              <td className="p-2">{b.passenger_count}</td>
              <td className="p-2">{b.registration_number || "-"}</td>
              <td className="p-2"><StatusBadge status={b.status} /></td>
              <td className="p-2">
                <div className="flex gap-1">
                  {b.status === "pending_approval" && (
                    <>
                      <Button size="sm" variant="outline" className="h-6 text-[10px] text-green-700" onClick={() => approve(b.id, true)}>Approve</Button>
                      <Button size="sm" variant="ghost" className="h-6 text-[10px] text-red-600" onClick={() => approve(b.id, false, "Not approved")}>Reject</Button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}</tbody>
        </table>
        {!bookings.length && <p className="text-center text-gray-400 py-6 text-sm">No admin bookings found</p>}
      </div>
    </div>
  );
}

// ==================== STAGE 7: FUEL MANAGEMENT ====================
export function FuelManagementTab() {
  const [logs, setLogs] = useState<any[]>([]);
  const [dashboard, setDashboard] = useState<any>(null);
  const [showForm, setShowForm] = useState(false);
  const [view, setView] = useState<"logs" | "dashboard">("dashboard");
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [form, setForm] = useState<any>({
    vehicle_id: "", driver_id: "", fill_type: "full_tank", fuel_type: "diesel",
    quantity_litres: "", rate_per_litre: "", amount: "", odometer_at_fill: "",
    fill_station_name: "", payment_mode: "cash", bill_number: "",
    expected_mileage_kmpl: "",
  });

  const load = useCallback(async () => {
    try {
      const [logsData, dashData, vData] = await Promise.all([
        apiFetch("/fleet/fuel-logs"),
        apiFetch("/fleet/fuel-dashboard"),
        apiFetch("/fleet/vehicles"),
      ]);
      setLogs(logsData.logs || []);
      setDashboard(dashData);
      setVehicles(vData.vehicles || []);
    } catch {}
  }, []);
  useEffect(() => { load(); }, [load]);

  const submit = async () => {
    try {
      const payload = { ...form, amount: parseFloat(form.amount) || 0, quantity_litres: parseFloat(form.quantity_litres) || null, odometer_at_fill: parseFloat(form.odometer_at_fill), vehicle_id: parseInt(form.vehicle_id), expected_mileage_kmpl: parseFloat(form.expected_mileage_kmpl) || null };
      const result = await apiFetch("/fleet/fuel-logs", { method: "POST", body: JSON.stringify(payload) });
      if (result.is_anomalous) alert(`Anomaly detected: ${result.anomaly_type?.replace(/_/g, " ")}`);
      setShowForm(false);
      load();
    } catch (e: any) { alert(e.message); }
  };

  const reviewAnomaly = async (id: number, notes: string) => {
    try {
      await apiFetch(`/fleet/fuel-logs/${id}/review`, { method: "PUT", body: JSON.stringify({ notes }) });
      load();
    } catch (e: any) { alert(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Fuel Management</h2>
        <div className="flex gap-2">
          <Button size="sm" variant={view === "dashboard" ? "default" : "outline"} onClick={() => setView("dashboard")}><BarChart3 className="w-3.5 h-3.5 mr-1" />Dashboard</Button>
          <Button size="sm" variant={view === "logs" ? "default" : "outline"} onClick={() => setView("logs")}><FileText className="w-3.5 h-3.5 mr-1" />Logs</Button>
          <Button size="sm" variant="outline" onClick={load}><RefreshCw className="w-3.5 h-3.5" /></Button>
          <Button size="sm" onClick={() => setShowForm(!showForm)}><Plus className="w-3.5 h-3.5 mr-1" />Log Fuel</Button>
        </div>
      </div>

      {showForm && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">New Fuel Log Entry</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-4 gap-3">
              <div><Label className="text-xs">Vehicle</Label>
                <Select value={form.vehicle_id} onValueChange={v => setForm({ ...form, vehicle_id: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue placeholder="Select vehicle" /></SelectTrigger>
                  <SelectContent>{vehicles.map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.registration_number} - {v.vehicle_name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Fill Type</Label>
                <Select value={form.fill_type} onValueChange={v => setForm({ ...form, fill_type: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="full_tank">Full Tank</SelectItem><SelectItem value="partial">Partial</SelectItem><SelectItem value="top_up">Top Up</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Fuel Type</Label>
                <Select value={form.fuel_type} onValueChange={v => setForm({ ...form, fuel_type: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="petrol">Petrol</SelectItem><SelectItem value="diesel">Diesel</SelectItem><SelectItem value="CNG">CNG</SelectItem><SelectItem value="electric_charge">Electric</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Payment Mode</Label>
                <Select value={form.payment_mode} onValueChange={v => setForm({ ...form, payment_mode: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="cash">Cash</SelectItem><SelectItem value="fuel_card">Fuel Card</SelectItem><SelectItem value="UPI">UPI</SelectItem><SelectItem value="petty_cash">Petty Cash</SelectItem></SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-3">
              <div><Label className="text-xs">Quantity (litres)</Label><Input type="number" step="0.1" className="text-xs mt-1" value={form.quantity_litres} onChange={e => setForm({ ...form, quantity_litres: e.target.value })} /></div>
              <div><Label className="text-xs">Rate/Litre</Label><Input type="number" step="0.01" className="text-xs mt-1" value={form.rate_per_litre} onChange={e => setForm({ ...form, rate_per_litre: e.target.value })} /></div>
              <div><Label className="text-xs">Amount</Label><Input type="number" step="0.01" className="text-xs mt-1" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} /></div>
              <div><Label className="text-xs">Odometer (km)</Label><Input type="number" step="0.1" className="text-xs mt-1" value={form.odometer_at_fill} onChange={e => setForm({ ...form, odometer_at_fill: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div><Label className="text-xs">Fill Station</Label><Input className="text-xs mt-1" value={form.fill_station_name} onChange={e => setForm({ ...form, fill_station_name: e.target.value })} /></div>
              <div><Label className="text-xs">Bill Number</Label><Input className="text-xs mt-1" value={form.bill_number} onChange={e => setForm({ ...form, bill_number: e.target.value })} /></div>
              <div><Label className="text-xs">Expected Mileage (km/l)</Label><Input type="number" step="0.1" className="text-xs mt-1" value={form.expected_mileage_kmpl} onChange={e => setForm({ ...form, expected_mileage_kmpl: e.target.value })} /></div>
            </div>
            <Button size="sm" onClick={submit}><Save className="w-3.5 h-3.5 mr-1" />Submit Fuel Log</Button>
          </CardContent>
        </Card>
      )}

      {view === "dashboard" && dashboard && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{dashboard.summary?.total_logs || 0}</p><p className="text-xs text-gray-500 mt-1">Fills This Month</p></CardContent></Card>
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{parseFloat(dashboard.summary?.total_cost || 0).toLocaleString()}</p><p className="text-xs text-gray-500 mt-1">Total Cost</p></CardContent></Card>
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{parseFloat(dashboard.summary?.total_litres || 0).toFixed(0)}</p><p className="text-xs text-gray-500 mt-1">Total Litres</p></CardContent></Card>
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{dashboard.summary?.avg_mileage || "-"}</p><p className="text-xs text-gray-500 mt-1">Avg Mileage (km/l)</p></CardContent></Card>
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold text-red-600">{dashboard.summary?.pending_anomalies || 0}</p><p className="text-xs text-gray-500 mt-1">Pending Anomalies</p></CardContent></Card>
          </div>
          {dashboard.by_vehicle?.length > 0 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Vehicle-wise Fuel Summary (This Month)</CardTitle></CardHeader>
              <CardContent>
                <table className="w-full text-xs">
                  <thead className="bg-gray-50"><tr>
                    <th className="p-2 text-left font-medium">Vehicle</th>
                    <th className="p-2 text-right font-medium">Fills</th>
                    <th className="p-2 text-right font-medium">Cost</th>
                    <th className="p-2 text-right font-medium">Litres</th>
                    <th className="p-2 text-right font-medium">Avg Mileage</th>
                  </tr></thead>
                  <tbody>{dashboard.by_vehicle.map((v: any) => (
                    <tr key={v.vehicle_id} className="border-t">
                      <td className="p-2">{v.registration_number} - {v.vehicle_name}</td>
                      <td className="p-2 text-right">{v.fills}</td>
                      <td className="p-2 text-right">{parseFloat(v.total_cost || 0).toLocaleString()}</td>
                      <td className="p-2 text-right">{parseFloat(v.total_litres || 0).toFixed(1)}</td>
                      <td className="p-2 text-right">{v.avg_mileage || "-"}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {view === "logs" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Date</th>
              <th className="p-2 text-left font-medium">Vehicle</th>
              <th className="p-2 text-left font-medium">Type</th>
              <th className="p-2 text-right font-medium">Qty (L)</th>
              <th className="p-2 text-right font-medium">Amount</th>
              <th className="p-2 text-right font-medium">Odometer</th>
              <th className="p-2 text-right font-medium">KM Since Last</th>
              <th className="p-2 text-right font-medium">Mileage</th>
              <th className="p-2 text-left font-medium">Anomaly</th>
              <th className="p-2 text-left font-medium">Actions</th>
            </tr></thead>
            <tbody>{logs.map((l: any) => (
              <tr key={l.id} className={`border-t ${l.is_anomalous && !l.anomaly_reviewed ? "bg-red-50" : "hover:bg-gray-50"}`}>
                <td className="p-2">{l.log_date?.split("T")[0]}</td>
                <td className="p-2">{l.registration_number}</td>
                <td className="p-2">{l.fill_type}</td>
                <td className="p-2 text-right">{l.quantity_litres || "-"}</td>
                <td className="p-2 text-right">{parseFloat(l.amount || 0).toLocaleString()}</td>
                <td className="p-2 text-right">{l.odometer_at_fill}</td>
                <td className="p-2 text-right">{l.km_since_last_fill || "-"}</td>
                <td className="p-2 text-right">{l.mileage_kmpl ? <span className={parseFloat(l.mileage_variance_percent || 0) < -30 ? "text-red-600 font-medium" : ""}>{l.mileage_kmpl}</span> : "-"}</td>
                <td className="p-2">{l.is_anomalous ? <Badge className="bg-red-100 text-red-800 text-[10px]">{l.anomaly_type?.replace(/_/g, " ")}</Badge> : "-"}</td>
                <td className="p-2">{l.is_anomalous && !l.anomaly_reviewed && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => reviewAnomaly(l.id, "Reviewed")}>Review</Button>}</td>
              </tr>
            ))}</tbody>
          </table>
          {!logs.length && <p className="text-center text-gray-400 py-6 text-sm">No fuel logs found</p>}
        </div>
      )}
    </div>
  );
}

// ==================== STAGE 8: MAINTENANCE ====================
export function MaintenanceTab() {
  const [records, setRecords] = useState<any[]>([]);
  const [breakdowns, setBreakdowns] = useState<any[]>([]);
  const [compliance, setCompliance] = useState<any[]>([]);
  const [view, setView] = useState<"records" | "breakdowns" | "compliance">("records");
  const [showForm, setShowForm] = useState(false);
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [form, setForm] = useState<any>({
    vehicle_id: "", record_type: "preventive", actual_date: "", vendor_garage_name: "",
    work_description: "", labour_cost: "", total_cost: "", odometer_at_service: "",
    next_service_km: "", next_service_date: "", vehicle_down_from: "", vehicle_available_from: "",
  });
  const [bdForm, setBdForm] = useState<any>({
    vehicle_id: "", breakdown_type: "other", breakdown_location: "", description: "",
  });
  const [showBdForm, setShowBdForm] = useState(false);

  const load = useCallback(async () => {
    try {
      const [mData, bData, cData, vData] = await Promise.all([
        apiFetch("/fleet/maintenance"),
        apiFetch("/fleet/breakdowns"),
        apiFetch("/fleet/document-compliance"),
        apiFetch("/fleet/vehicles"),
      ]);
      setRecords(mData.records || []);
      setBreakdowns(bData.reports || []);
      setCompliance(cData.vehicles || []);
      setVehicles(vData.vehicles || []);
    } catch {}
  }, []);
  useEffect(() => { load(); }, [load]);

  const submitMaintenance = async () => {
    try {
      await apiFetch("/fleet/maintenance", { method: "POST", body: JSON.stringify({ ...form, vehicle_id: parseInt(form.vehicle_id), labour_cost: parseFloat(form.labour_cost) || 0, total_cost: parseFloat(form.total_cost) || 0 }) });
      setShowForm(false);
      load();
    } catch (e: any) { alert(e.message); }
  };

  const submitBreakdown = async () => {
    try {
      await apiFetch("/fleet/breakdowns", { method: "POST", body: JSON.stringify({ ...bdForm, vehicle_id: parseInt(bdForm.vehicle_id) }) });
      setShowBdForm(false);
      load();
    } catch (e: any) { alert(e.message); }
  };

  const resolveBreakdown = async (id: number) => {
    try {
      await apiFetch(`/fleet/breakdowns/${id}/resolve`, { method: "PUT", body: JSON.stringify({ resolution: "repaired_on_spot", restore_vehicle: true }) });
      load();
    } catch (e: any) { alert(e.message); }
  };

  const isExpiringSoon = (date: string | null) => {
    if (!date) return false;
    const d = new Date(date);
    const diff = (d.getTime() - Date.now()) / (1000 * 60 * 60 * 24);
    return diff <= 30;
  };
  const isExpired = (date: string | null) => {
    if (!date) return false;
    return new Date(date) < new Date();
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Vehicle Maintenance & Compliance</h2>
        <div className="flex gap-2">
          <Button size="sm" variant={view === "records" ? "default" : "outline"} onClick={() => setView("records")}><Wrench className="w-3.5 h-3.5 mr-1" />Records</Button>
          <Button size="sm" variant={view === "breakdowns" ? "default" : "outline"} onClick={() => setView("breakdowns")}><AlertTriangle className="w-3.5 h-3.5 mr-1" />Breakdowns</Button>
          <Button size="sm" variant={view === "compliance" ? "default" : "outline"} onClick={() => setView("compliance")}><ClipboardCheck className="w-3.5 h-3.5 mr-1" />Compliance</Button>
          <Button size="sm" variant="outline" onClick={load}><RefreshCw className="w-3.5 h-3.5" /></Button>
          {view === "records" && <Button size="sm" onClick={() => setShowForm(!showForm)}><Plus className="w-3.5 h-3.5 mr-1" />Add Record</Button>}
          {view === "breakdowns" && <Button size="sm" onClick={() => setShowBdForm(!showBdForm)}><Plus className="w-3.5 h-3.5 mr-1" />Report Breakdown</Button>}
        </div>
      </div>

      {showForm && view === "records" && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">New Maintenance Record</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-4 gap-3">
              <div><Label className="text-xs">Vehicle</Label>
                <Select value={form.vehicle_id} onValueChange={v => setForm({ ...form, vehicle_id: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>{vehicles.map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.registration_number}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Type</Label>
                <Select value={form.record_type} onValueChange={v => setForm({ ...form, record_type: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{["preventive", "breakdown", "accident_repair", "tyre", "battery", "equipment_calibration", "other"].map(t => <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Date</Label><Input type="date" className="text-xs mt-1" value={form.actual_date} onChange={e => setForm({ ...form, actual_date: e.target.value })} /></div>
              <div><Label className="text-xs">Odometer</Label><Input type="number" className="text-xs mt-1" value={form.odometer_at_service} onChange={e => setForm({ ...form, odometer_at_service: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div><Label className="text-xs">Vendor/Garage</Label><Input className="text-xs mt-1" value={form.vendor_garage_name} onChange={e => setForm({ ...form, vendor_garage_name: e.target.value })} /></div>
              <div><Label className="text-xs">Labour Cost</Label><Input type="number" className="text-xs mt-1" value={form.labour_cost} onChange={e => setForm({ ...form, labour_cost: e.target.value })} /></div>
              <div><Label className="text-xs">Total Cost</Label><Input type="number" className="text-xs mt-1" value={form.total_cost} onChange={e => setForm({ ...form, total_cost: e.target.value })} /></div>
            </div>
            <div><Label className="text-xs">Work Description</Label><Textarea className="text-xs mt-1" value={form.work_description} onChange={e => setForm({ ...form, work_description: e.target.value })} /></div>
            <div className="grid grid-cols-3 gap-3">
              <div><Label className="text-xs">Next Service Date</Label><Input type="date" className="text-xs mt-1" value={form.next_service_date} onChange={e => setForm({ ...form, next_service_date: e.target.value })} /></div>
              <div><Label className="text-xs">Next Service KM</Label><Input type="number" className="text-xs mt-1" value={form.next_service_km} onChange={e => setForm({ ...form, next_service_km: e.target.value })} /></div>
            </div>
            <Button size="sm" onClick={submitMaintenance}><Save className="w-3.5 h-3.5 mr-1" />Save Record</Button>
          </CardContent>
        </Card>
      )}

      {showBdForm && view === "breakdowns" && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Report Breakdown</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div><Label className="text-xs">Vehicle</Label>
                <Select value={bdForm.vehicle_id} onValueChange={v => setBdForm({ ...bdForm, vehicle_id: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>{vehicles.map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.registration_number}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Type</Label>
                <Select value={bdForm.breakdown_type} onValueChange={v => setBdForm({ ...bdForm, breakdown_type: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{["engine", "tyre", "electrical", "fuel", "accident", "other"].map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Location</Label><Input className="text-xs mt-1" value={bdForm.breakdown_location} onChange={e => setBdForm({ ...bdForm, breakdown_location: e.target.value })} /></div>
            </div>
            <div><Label className="text-xs">Description</Label><Textarea className="text-xs mt-1" value={bdForm.description} onChange={e => setBdForm({ ...bdForm, description: e.target.value })} /></div>
            <Button size="sm" onClick={submitBreakdown}><Save className="w-3.5 h-3.5 mr-1" />Report Breakdown</Button>
          </CardContent>
        </Card>
      )}

      {view === "records" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Date</th>
              <th className="p-2 text-left font-medium">Vehicle</th>
              <th className="p-2 text-left font-medium">Type</th>
              <th className="p-2 text-left font-medium">Vendor</th>
              <th className="p-2 text-left font-medium">Work</th>
              <th className="p-2 text-right font-medium">Cost</th>
              <th className="p-2 text-left font-medium">Next Service</th>
            </tr></thead>
            <tbody>{records.map((r: any) => (
              <tr key={r.id} className="border-t hover:bg-gray-50">
                <td className="p-2">{r.actual_date?.split("T")[0]}</td>
                <td className="p-2">{r.registration_number}</td>
                <td className="p-2">{r.record_type?.replace(/_/g, " ")}</td>
                <td className="p-2">{r.vendor_garage_name || "-"}</td>
                <td className="p-2 max-w-[200px] truncate">{r.work_description || "-"}</td>
                <td className="p-2 text-right">{parseFloat(r.total_cost || 0).toLocaleString()}</td>
                <td className="p-2">{r.next_service_date?.split("T")[0] || "-"}</td>
              </tr>
            ))}</tbody>
          </table>
          {!records.length && <p className="text-center text-gray-400 py-6 text-sm">No maintenance records</p>}
        </div>
      )}

      {view === "breakdowns" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Date</th>
              <th className="p-2 text-left font-medium">Vehicle</th>
              <th className="p-2 text-left font-medium">Type</th>
              <th className="p-2 text-left font-medium">Location</th>
              <th className="p-2 text-left font-medium">Description</th>
              <th className="p-2 text-left font-medium">Status</th>
              <th className="p-2 text-left font-medium">Actions</th>
            </tr></thead>
            <tbody>{breakdowns.map((b: any) => (
              <tr key={b.id} className="border-t hover:bg-gray-50">
                <td className="p-2">{b.breakdown_date?.split("T")[0]}</td>
                <td className="p-2">{b.registration_number}</td>
                <td className="p-2">{b.breakdown_type}</td>
                <td className="p-2 max-w-[120px] truncate">{b.breakdown_location || "-"}</td>
                <td className="p-2 max-w-[200px] truncate">{b.description || "-"}</td>
                <td className="p-2"><StatusBadge status={b.status} /></td>
                <td className="p-2">{b.status !== "resolved" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => resolveBreakdown(b.id)}>Resolve</Button>}</td>
              </tr>
            ))}</tbody>
          </table>
          {!breakdowns.length && <p className="text-center text-gray-400 py-6 text-sm">No breakdown reports</p>}
        </div>
      )}

      {view === "compliance" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Vehicle</th>
              <th className="p-2 text-left font-medium">Type</th>
              <th className="p-2 text-left font-medium">Status</th>
              <th className="p-2 text-left font-medium">Insurance</th>
              <th className="p-2 text-left font-medium">Fitness</th>
              <th className="p-2 text-left font-medium">PUC</th>
              <th className="p-2 text-left font-medium">Permit</th>
            </tr></thead>
            <tbody>{compliance.map((v: any) => {
              const cellClass = (d: string | null) => isExpired(d) ? "text-red-700 font-bold bg-red-50" : isExpiringSoon(d) ? "text-yellow-700 font-medium bg-yellow-50" : "";
              return (
                <tr key={v.id} className={`border-t ${v.status === "grounded" ? "bg-red-50" : "hover:bg-gray-50"}`}>
                  <td className="p-2">{v.registration_number} - {v.vehicle_name}</td>
                  <td className="p-2">{v.vehicle_type?.replace(/_/g, " ")}</td>
                  <td className="p-2"><StatusBadge status={v.status} /></td>
                  <td className={`p-2 ${cellClass(v.insurance_valid_upto)}`}>{v.insurance_valid_upto?.split("T")[0] || "-"}</td>
                  <td className={`p-2 ${cellClass(v.fitness_valid_upto)}`}>{v.fitness_valid_upto?.split("T")[0] || "-"}</td>
                  <td className={`p-2 ${cellClass(v.puc_valid_upto)}`}>{v.puc_valid_upto?.split("T")[0] || "-"}</td>
                  <td className={`p-2 ${cellClass(v.permit_valid_upto)}`}>{v.permit_valid_upto?.split("T")[0] || "-"}</td>
                </tr>
              );
            })}</tbody>
          </table>
          {!compliance.length && <p className="text-center text-gray-400 py-6 text-sm">No vehicles found</p>}
        </div>
      )}
    </div>
  );
}

// ==================== STAGE 9: BILLING ====================
export function FleetBillingTab() {
  const [rates, setRates] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [view, setView] = useState<"rates" | "invoices">("rates");
  const [showRateForm, setShowRateForm] = useState(false);
  const [rateForm, setRateForm] = useState<any>({
    service_type: "emergency_dispatch", vehicle_type: "", patient_category: "general",
    billing_model: "flat_rate", base_charge: "", per_km_rate: "", minimum_km: "",
    free_km: "", is_gst_applicable: true, gst_rate: "18",
  });

  const SERVICE_TYPES = [
    "emergency_dispatch", "inter_hospital_transfer", "patient_transport_oneway",
    "patient_transport_roundtrip", "dead_body_transport", "admin_trip",
  ];

  const load = useCallback(async () => {
    try {
      const [rData, iData] = await Promise.all([apiFetch("/fleet/rate-master"), apiFetch("/fleet/invoices")]);
      setRates(rData.rates || []);
      setInvoices(iData.invoices || []);
    } catch {}
  }, []);
  useEffect(() => { load(); }, [load]);

  const submitRate = async () => {
    try {
      await apiFetch("/fleet/rate-master", { method: "POST", body: JSON.stringify({ ...rateForm, base_charge: parseFloat(rateForm.base_charge) || 0, per_km_rate: parseFloat(rateForm.per_km_rate) || null, gst_rate: parseFloat(rateForm.gst_rate) || 18 }) });
      setShowRateForm(false);
      load();
    } catch (e: any) { alert(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Fleet Billing & Charges</h2>
        <div className="flex gap-2">
          <Button size="sm" variant={view === "rates" ? "default" : "outline"} onClick={() => setView("rates")}><DollarSign className="w-3.5 h-3.5 mr-1" />Rate Master</Button>
          <Button size="sm" variant={view === "invoices" ? "default" : "outline"} onClick={() => setView("invoices")}><FileText className="w-3.5 h-3.5 mr-1" />Invoices</Button>
          <Button size="sm" variant="outline" onClick={load}><RefreshCw className="w-3.5 h-3.5" /></Button>
          {view === "rates" && <Button size="sm" onClick={() => setShowRateForm(!showRateForm)}><Plus className="w-3.5 h-3.5 mr-1" />Add Rate</Button>}
        </div>
      </div>

      {showRateForm && view === "rates" && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">New Rate Entry</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-4 gap-3">
              <div><Label className="text-xs">Service Type</Label>
                <Select value={rateForm.service_type} onValueChange={v => setRateForm({ ...rateForm, service_type: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{SERVICE_TYPES.map(s => <SelectItem key={s} value={s}>{s.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Patient Category</Label>
                <Select value={rateForm.patient_category} onValueChange={v => setRateForm({ ...rateForm, patient_category: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{["general", "staff", "vip", "corporate", "TPA", "BPL", "emergency"].map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Billing Model</Label>
                <Select value={rateForm.billing_model} onValueChange={v => setRateForm({ ...rateForm, billing_model: v })}>
                  <SelectTrigger className="mt-1 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{["flat_rate", "per_km", "base_plus_per_km", "package"].map(m => <SelectItem key={m} value={m}>{m.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Vehicle Type</Label><Input className="text-xs mt-1" value={rateForm.vehicle_type} onChange={e => setRateForm({ ...rateForm, vehicle_type: e.target.value })} /></div>
            </div>
            <div className="grid grid-cols-4 gap-3">
              <div><Label className="text-xs">Base Charge</Label><Input type="number" className="text-xs mt-1" value={rateForm.base_charge} onChange={e => setRateForm({ ...rateForm, base_charge: e.target.value })} /></div>
              <div><Label className="text-xs">Per KM Rate</Label><Input type="number" className="text-xs mt-1" value={rateForm.per_km_rate} onChange={e => setRateForm({ ...rateForm, per_km_rate: e.target.value })} /></div>
              <div><Label className="text-xs">Free KM</Label><Input type="number" className="text-xs mt-1" value={rateForm.free_km} onChange={e => setRateForm({ ...rateForm, free_km: e.target.value })} /></div>
              <div><Label className="text-xs">GST Rate (%)</Label><Input type="number" className="text-xs mt-1" value={rateForm.gst_rate} onChange={e => setRateForm({ ...rateForm, gst_rate: e.target.value })} /></div>
            </div>
            <Button size="sm" onClick={submitRate}><Save className="w-3.5 h-3.5 mr-1" />Save Rate</Button>
          </CardContent>
        </Card>
      )}

      {view === "rates" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Service Type</th>
              <th className="p-2 text-left font-medium">Vehicle Type</th>
              <th className="p-2 text-left font-medium">Category</th>
              <th className="p-2 text-left font-medium">Model</th>
              <th className="p-2 text-right font-medium">Base</th>
              <th className="p-2 text-right font-medium">Per KM</th>
              <th className="p-2 text-right font-medium">Free KM</th>
              <th className="p-2 text-right font-medium">GST%</th>
            </tr></thead>
            <tbody>{rates.map((r: any) => (
              <tr key={r.id} className="border-t hover:bg-gray-50">
                <td className="p-2">{r.service_type?.replace(/_/g, " ")}</td>
                <td className="p-2">{r.vehicle_type || "Any"}</td>
                <td className="p-2">{r.patient_category}</td>
                <td className="p-2">{r.billing_model?.replace(/_/g, " ")}</td>
                <td className="p-2 text-right">{parseFloat(r.base_charge || 0).toLocaleString()}</td>
                <td className="p-2 text-right">{r.per_km_rate || "-"}</td>
                <td className="p-2 text-right">{r.free_km || "-"}</td>
                <td className="p-2 text-right">{r.gst_rate}%</td>
              </tr>
            ))}</tbody>
          </table>
          {!rates.length && <p className="text-center text-gray-400 py-6 text-sm">No rates configured</p>}
        </div>
      )}

      {view === "invoices" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Invoice #</th>
              <th className="p-2 text-left font-medium">Type</th>
              <th className="p-2 text-left font-medium">Service</th>
              <th className="p-2 text-right font-medium">Distance</th>
              <th className="p-2 text-right font-medium">Base</th>
              <th className="p-2 text-right font-medium">KM Charges</th>
              <th className="p-2 text-right font-medium">GST</th>
              <th className="p-2 text-right font-medium">Total</th>
              <th className="p-2 text-left font-medium">Posted To</th>
              <th className="p-2 text-left font-medium">Payment</th>
            </tr></thead>
            <tbody>{invoices.map((i: any) => (
              <tr key={i.id} className="border-t hover:bg-gray-50">
                <td className="p-2 font-mono">{i.invoice_number}</td>
                <td className="p-2">{i.invoice_type}</td>
                <td className="p-2 max-w-[150px] truncate">{i.service_description || "-"}</td>
                <td className="p-2 text-right">{i.distance_km || "-"}</td>
                <td className="p-2 text-right">{parseFloat(i.base_charge || 0).toLocaleString()}</td>
                <td className="p-2 text-right">{parseFloat(i.km_charges || 0).toLocaleString()}</td>
                <td className="p-2 text-right">{parseFloat(i.gst_amount || 0).toLocaleString()}</td>
                <td className="p-2 text-right font-medium">{parseFloat(i.total_amount || 0).toLocaleString()}</td>
                <td className="p-2">{i.billing_posted_to?.replace(/_/g, " ")}</td>
                <td className="p-2"><StatusBadge status={i.payment_status} /></td>
              </tr>
            ))}</tbody>
          </table>
          {!invoices.length && <p className="text-center text-gray-400 py-6 text-sm">No invoices found</p>}
        </div>
      )}
    </div>
  );
}

// ==================== STAGE 10: ANALYTICS ====================
export function FleetAnalyticsTab() {
  const [view, setView] = useState<"emergency" | "utilization" | "drivers" | "maintenance" | "fuel">("emergency");
  const [emergencyData, setEmergencyData] = useState<any[]>([]);
  const [utilizationData, setUtilizationData] = useState<any[]>([]);
  const [driverData, setDriverData] = useState<any[]>([]);
  const [maintenanceData, setMaintenanceData] = useState<any[]>([]);
  const [fuelData, setFuelData] = useState<any[]>([]);

  const load = useCallback(async () => {
    try {
      const [eData, uData, dData, mData, fData] = await Promise.all([
        apiFetch("/fleet/analytics/emergency-response"),
        apiFetch("/fleet/analytics/utilization"),
        apiFetch("/fleet/analytics/driver-performance"),
        apiFetch("/fleet/analytics/maintenance-cost"),
        apiFetch("/fleet/analytics/fuel"),
      ]);
      setEmergencyData(eData.data || []);
      setUtilizationData(uData.vehicles || []);
      setDriverData(dData.drivers || []);
      setMaintenanceData(mData.vehicles || []);
      setFuelData(fData.monthly || []);
    } catch {}
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Fleet Analytics & Reports</h2>
        <div className="flex gap-2 flex-wrap">
          <Button size="sm" variant={view === "emergency" ? "default" : "outline"} onClick={() => setView("emergency")} className="text-xs">Emergency Response</Button>
          <Button size="sm" variant={view === "utilization" ? "default" : "outline"} onClick={() => setView("utilization")} className="text-xs">Utilization</Button>
          <Button size="sm" variant={view === "drivers" ? "default" : "outline"} onClick={() => setView("drivers")} className="text-xs">Driver Performance</Button>
          <Button size="sm" variant={view === "maintenance" ? "default" : "outline"} onClick={() => setView("maintenance")} className="text-xs">Maintenance Cost</Button>
          <Button size="sm" variant={view === "fuel" ? "default" : "outline"} onClick={() => setView("fuel")} className="text-xs">Fuel Analysis</Button>
          <Button size="sm" variant="outline" onClick={load}><RefreshCw className="w-3.5 h-3.5" /></Button>
        </div>
      </div>

      {view === "emergency" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Date</th>
              <th className="p-2 text-right font-medium">Total Calls</th>
              <th className="p-2 text-right font-medium">P1</th>
              <th className="p-2 text-right font-medium">P2</th>
              <th className="p-2 text-right font-medium">P3</th>
              <th className="p-2 text-right font-medium">Completed</th>
              <th className="p-2 text-right font-medium">Avg Response (min)</th>
              <th className="p-2 text-right font-medium">Breaches</th>
            </tr></thead>
            <tbody>{emergencyData.map((d: any, i: number) => (
              <tr key={i} className="border-t hover:bg-gray-50">
                <td className="p-2">{d.date?.split("T")[0]}</td>
                <td className="p-2 text-right">{d.total_calls}</td>
                <td className="p-2 text-right text-red-600 font-medium">{d.p1 || 0}</td>
                <td className="p-2 text-right text-orange-600">{d.p2 || 0}</td>
                <td className="p-2 text-right text-green-600">{d.p3 || 0}</td>
                <td className="p-2 text-right">{d.completed || 0}</td>
                <td className="p-2 text-right">{d.avg_response_mins || "-"}</td>
                <td className="p-2 text-right">{d.breaches > 0 ? <span className="text-red-600 font-medium">{d.breaches}</span> : "0"}</td>
              </tr>
            ))}</tbody>
          </table>
          {!emergencyData.length && <p className="text-center text-gray-400 py-6 text-sm">No emergency response data</p>}
        </div>
      )}

      {view === "utilization" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Vehicle</th>
              <th className="p-2 text-left font-medium">Type</th>
              <th className="p-2 text-right font-medium">Emergency Trips</th>
              <th className="p-2 text-right font-medium">Transport Trips</th>
              <th className="p-2 text-right font-medium">Admin Trips</th>
              <th className="p-2 text-right font-medium">Total Trips</th>
              <th className="p-2 text-right font-medium">Odometer (km)</th>
              <th className="p-2 text-right font-medium">Maint. Cost</th>
              <th className="p-2 text-right font-medium">Fuel Cost</th>
            </tr></thead>
            <tbody>{utilizationData.map((v: any) => (
              <tr key={v.id} className="border-t hover:bg-gray-50">
                <td className="p-2">{v.registration_number} - {v.vehicle_name}</td>
                <td className="p-2">{v.fleet_type}</td>
                <td className="p-2 text-right">{v.emergency_trips || 0}</td>
                <td className="p-2 text-right">{v.transport_trips || 0}</td>
                <td className="p-2 text-right">{v.admin_trips || 0}</td>
                <td className="p-2 text-right font-medium">{(parseInt(v.emergency_trips || 0) + parseInt(v.transport_trips || 0) + parseInt(v.admin_trips || 0))}</td>
                <td className="p-2 text-right">{v.current_odometer_km ? parseFloat(v.current_odometer_km).toLocaleString() : "-"}</td>
                <td className="p-2 text-right">{v.maintenance_cost ? parseFloat(v.maintenance_cost).toLocaleString() : "-"}</td>
                <td className="p-2 text-right">{v.fuel_cost ? parseFloat(v.fuel_cost).toLocaleString() : "-"}</td>
              </tr>
            ))}</tbody>
          </table>
          {!utilizationData.length && <p className="text-center text-gray-400 py-6 text-sm">No utilization data</p>}
        </div>
      )}

      {view === "drivers" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Driver</th>
              <th className="p-2 text-left font-medium">Status</th>
              <th className="p-2 text-right font-medium">Total Trips</th>
              <th className="p-2 text-right font-medium">Total KM</th>
              <th className="p-2 text-right font-medium">Emergency Trips</th>
              <th className="p-2 text-right font-medium">Avg Fuel Efficiency</th>
              <th className="p-2 text-right font-medium">Breakdowns</th>
            </tr></thead>
            <tbody>{driverData.map((d: any) => (
              <tr key={d.id} className="border-t hover:bg-gray-50">
                <td className="p-2">{d.first_name} {d.last_name} ({d.driver_number})</td>
                <td className="p-2"><StatusBadge status={d.status} /></td>
                <td className="p-2 text-right">{d.total_trips || 0}</td>
                <td className="p-2 text-right">{d.total_km_driven ? parseFloat(d.total_km_driven).toLocaleString() : "-"}</td>
                <td className="p-2 text-right">{d.total_emergency_trips || 0}</td>
                <td className="p-2 text-right">{d.avg_fuel_efficiency || "-"}</td>
                <td className="p-2 text-right">{d.breakdowns_reported || 0}</td>
              </tr>
            ))}</tbody>
          </table>
          {!driverData.length && <p className="text-center text-gray-400 py-6 text-sm">No driver data</p>}
        </div>
      )}

      {view === "maintenance" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Vehicle</th>
              <th className="p-2 text-left font-medium">Type</th>
              <th className="p-2 text-right font-medium">Services</th>
              <th className="p-2 text-right font-medium">Total Cost</th>
              <th className="p-2 text-right font-medium">Labour Cost</th>
              <th className="p-2 text-right font-medium">Downtime (days)</th>
              <th className="p-2 text-right font-medium">Cost/1000km</th>
            </tr></thead>
            <tbody>{maintenanceData.map((v: any) => (
              <tr key={v.id} className="border-t hover:bg-gray-50">
                <td className="p-2">{v.registration_number} - {v.vehicle_name}</td>
                <td className="p-2">{v.vehicle_type?.replace(/_/g, " ")}</td>
                <td className="p-2 text-right">{v.service_count || 0}</td>
                <td className="p-2 text-right">{v.total_cost ? parseFloat(v.total_cost).toLocaleString() : "-"}</td>
                <td className="p-2 text-right">{v.total_labour ? parseFloat(v.total_labour).toLocaleString() : "-"}</td>
                <td className="p-2 text-right">{v.total_downtime || "-"}</td>
                <td className="p-2 text-right">{v.cost_per_1000km || "-"}</td>
              </tr>
            ))}</tbody>
          </table>
          {!maintenanceData.length && <p className="text-center text-gray-400 py-6 text-sm">No maintenance cost data</p>}
        </div>
      )}

      {view === "fuel" && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50"><tr>
              <th className="p-2 text-left font-medium">Month</th>
              <th className="p-2 text-right font-medium">Total Cost</th>
              <th className="p-2 text-right font-medium">Total Litres</th>
              <th className="p-2 text-right font-medium">Avg Mileage (km/l)</th>
              <th className="p-2 text-right font-medium">Anomalies</th>
            </tr></thead>
            <tbody>{fuelData.map((f: any, i: number) => (
              <tr key={i} className="border-t hover:bg-gray-50">
                <td className="p-2">{f.month}</td>
                <td className="p-2 text-right">{f.total_cost ? parseFloat(f.total_cost).toLocaleString() : "-"}</td>
                <td className="p-2 text-right">{f.total_litres ? parseFloat(f.total_litres).toFixed(0) : "-"}</td>
                <td className="p-2 text-right">{f.avg_mileage || "-"}</td>
                <td className="p-2 text-right">{f.anomalies > 0 ? <span className="text-red-600 font-medium">{f.anomalies}</span> : "0"}</td>
              </tr>
            ))}</tbody>
          </table>
          {!fuelData.length && <p className="text-center text-gray-400 py-6 text-sm">No fuel analysis data</p>}
        </div>
      )}
    </div>
  );
}