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
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Settings2,
  Droplets,
  Thermometer,
  ShieldCheck,
  Save,
  Plus,
  Search,
  RefreshCw,
  Users,
  UserPlus,
  Calendar,
  MapPin,
  Eye,
  ArrowLeft,
  ClipboardCheck,
  Ban,
  Heart,
  ChevronLeft,
  ChevronRight,
  Package,
  Truck,
  FileText,
  Activity,
  Trash2,
  BarChart3,
  Shield,
  AlertOctagon,
  BookOpen,
} from "lucide-react";

const API_BASE = import.meta.env.VITE_API_URL || "/api";

function getToken() {
  return localStorage.getItem("hims_access_token") || "";
}

async function apiFetch(url: string, options: any = {}) {
  const res = await authFetch(API_BASE + url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + getToken(),
      ...options.headers,
    },
  });
  if (res.status === 401) {
    localStorage.clear();
    window.location.href = "/";
    throw new Error("Session expired");
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

function BloodBankConfig() {
  const [config, setConfig] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    apiFetch("/blood-bank/config").then((data) => {
      if (data) {
        setConfig(data);
        setForm(data);
      }
    });
  }, []);

  const save = async () => {
    setSaving(true);
    setMsg("");
    try {
      const result = await apiFetch("/blood-bank/config", {
        method: "POST",
        body: JSON.stringify(form),
      });
      setConfig(result);
      setForm(result);
      setMsg("Configuration saved");
      setTimeout(() => setMsg(""), 3000);
    } catch (err: any) {
      setMsg("Error: " + err.message);
    }
    setSaving(false);
  };

  const field = (label: string, key: string, type = "text", placeholder = "") => (
    <div className="space-y-1">
      <Label className="text-xs font-medium text-gray-600">{label}</Label>
      <Input
        type={type}
        value={form[key] || ""}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        placeholder={placeholder}
        className="h-9"
      />
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Blood Bank Configuration</h3>
        <div className="flex items-center gap-3">
          {msg && (
            <span className={msg.startsWith("Error") ? "text-red-600 text-sm" : "text-green-600 text-sm"}>
              {msg}
            </span>
          )}
          <Button onClick={save} disabled={saving} size="sm">
            <Save className="w-4 h-4 mr-1" />
            {saving ? "Saving..." : "Save Configuration"}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">General Information</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {field("Blood Bank Name", "blood_bank_name", "text", "Central Blood Bank")}
            {field("Address", "address", "text", "Building, Floor")}
            <div className="grid grid-cols-2 gap-3">
              {field("Phone", "phone", "tel")}
              {field("Email", "email", "email")}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Licensing & Registration</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {field("DCGI License Number", "dcgi_license_number")}
            {field("License Valid Until", "license_valid_upto", "date")}
            {field("NHVP Enrollment Number", "nhvp_enrollment_number")}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">e-Rakt Kosh Integration</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {field("Facility ID", "eraktkosh_facility_id")}
            {field("API Key (Encrypted)", "eraktkosh_api_key_encrypted", "password")}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Capabilities</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <Label className="text-sm">Component Separation Facility</Label>
              <Switch
                checked={form.has_component_facility || false}
                onCheckedChange={(v) => setForm({ ...form, has_component_facility: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <Label className="text-sm">Apheresis Capability</Label>
              <Switch
                checked={form.has_apheresis || false}
                onCheckedChange={(v) => setForm({ ...form, has_apheresis: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <Label className="text-sm">NAT Testing Available</Label>
              <Switch
                checked={form.has_nat_testing || false}
                onCheckedChange={(v) => setForm({ ...form, has_nat_testing: v })}
              />
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function BloodComponentsMaster() {
  const [components, setComponents] = useState<any[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<any>({});

  const load = useCallback(() => {
    apiFetch("/blood-bank/components").then(setComponents);
  }, []);

  useEffect(() => { load(); }, [load]);

  const saveEdit = async (id: number) => {
    await apiFetch("/blood-bank/components/" + id, {
      method: "PUT",
      body: JSON.stringify(editForm),
    });
    setEditing(null);
    load();
  };

  const STORAGE_TYPES: Record<string, string> = {
    refrigerator: "Refrigerator (2-6 C)",
    freezer: "Freezer (-18 C or below)",
    platelet_agitator: "Platelet Agitator (20-24 C)",
    room_temp: "Room Temperature",
  };

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold">Blood Components</h3>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Code</th>
              <th className="px-3 py-2 text-left font-medium">Component</th>
              <th className="px-3 py-2 text-left font-medium">Storage</th>
              <th className="px-3 py-2 text-center font-medium">Temp Range</th>
              <th className="px-3 py-2 text-center font-medium">Shelf Life</th>
              <th className="px-3 py-2 text-center font-medium">Volume (ml)</th>
              <th className="px-3 py-2 text-center font-medium">Agitation</th>
              <th className="px-3 py-2 text-center font-medium">Active</th>
              <th className="px-3 py-2 text-center font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {components.map((c) => (
              <tr key={c.id} className="hover:bg-gray-50">
                <td className="px-3 py-2 font-mono text-xs">{c.component_code}</td>
                <td className="px-3 py-2">{c.component_name}</td>
                <td className="px-3 py-2 text-xs">{STORAGE_TYPES[c.storage_equipment_type] || c.storage_equipment_type}</td>
                <td className="px-3 py-2 text-center text-xs">{c.storage_temp_min_celsius} to {c.storage_temp_max_celsius} C</td>
                <td className="px-3 py-2 text-center">{c.shelf_life_days}d</td>
                <td className="px-3 py-2 text-center text-xs">{c.volume_ml_min}-{c.volume_ml_max}</td>
                <td className="px-3 py-2 text-center">{c.requires_agitation ? <CheckCircle2 className="w-4 h-4 text-green-600 mx-auto" /> : <span className="text-gray-300">--</span>}</td>
                <td className="px-3 py-2 text-center">
                  <Badge variant={c.is_active ? "default" : "secondary"} className="text-xs">
                    {c.is_active ? "Active" : "Inactive"}
                  </Badge>
                </td>
                <td className="px-3 py-2 text-center">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => { setEditing(c.id); setEditForm(c); }}
                  >
                    Edit
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <Card className="border-blue-200 bg-blue-50/30">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Edit Component: {editForm.component_name}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-4 gap-3 mb-3">
              <div>
                <Label className="text-xs">Shelf Life (days)</Label>
                <Input type="number" value={editForm.shelf_life_days || ""} onChange={(e) => setEditForm({ ...editForm, shelf_life_days: parseInt(e.target.value) || 0 })} className="h-8" />
              </div>
              <div>
                <Label className="text-xs">Min Volume (ml)</Label>
                <Input type="number" value={editForm.volume_ml_min || ""} onChange={(e) => setEditForm({ ...editForm, volume_ml_min: parseInt(e.target.value) || 0 })} className="h-8" />
              </div>
              <div>
                <Label className="text-xs">Max Volume (ml)</Label>
                <Input type="number" value={editForm.volume_ml_max || ""} onChange={(e) => setEditForm({ ...editForm, volume_ml_max: parseInt(e.target.value) || 0 })} className="h-8" />
              </div>
              <div className="flex items-end gap-2">
                <Button size="sm" onClick={() => saveEdit(editing)}>Save</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function BloodGroupStock() {
  const [groups, setGroups] = useState<any[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editVals, setEditVals] = useState<any>({});

  const load = useCallback(() => {
    apiFetch("/blood-bank/stock-summary").then(setGroups);
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async (id: number) => {
    await apiFetch("/blood-bank/blood-groups/" + id, {
      method: "PUT",
      body: JSON.stringify(editVals),
    });
    setEditingId(null);
    load();
  };

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold">Blood Group Stock Thresholds</h3>
      <div className="grid grid-cols-4 gap-4">
        {groups.map((g) => {
          const isEditing = editingId === g.id;
          return (
            <Card key={g.id} className="relative">
              <CardContent className="pt-4">
                <div className="text-center mb-3">
                  <div className="text-3xl font-bold text-red-600">{g.full_label}</div>
                  <div className="text-xs text-gray-500 mt-1">
                    {g.abo_group} / Rh {g.rh_factor}
                  </div>
                </div>
                <Separator className="my-2" />
                <div className="text-center text-2xl font-semibold text-gray-800">
                  {g.available_units}
                  <span className="text-xs text-gray-500 ml-1">units</span>
                </div>
                <div className="mt-3 space-y-2">
                  {isEditing ? (
                    <>
                      <div>
                        <Label className="text-xs">Min Stock Alert</Label>
                        <Input type="number" value={editVals.minimum_stock_alert ?? g.minimum_stock_alert} onChange={(e) => setEditVals({ ...editVals, minimum_stock_alert: parseInt(e.target.value) })} className="h-7 text-xs" />
                      </div>
                      <div>
                        <Label className="text-xs">Critical Stock Alert</Label>
                        <Input type="number" value={editVals.critical_stock_alert ?? g.critical_stock_alert} onChange={(e) => setEditVals({ ...editVals, critical_stock_alert: parseInt(e.target.value) })} className="h-7 text-xs" />
                      </div>
                      <div className="flex gap-1">
                        <Button size="sm" className="flex-1 h-7 text-xs" onClick={() => save(g.id)}>Save</Button>
                        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditingId(null)}>Cancel</Button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex justify-between text-xs">
                        <span className="text-gray-500">Min Alert</span>
                        <span className="font-medium">{g.minimum_stock_alert}</span>
                      </div>
                      <div className="flex justify-between text-xs">
                        <span className="text-gray-500">Critical</span>
                        <span className="font-medium text-red-600">{g.critical_stock_alert}</span>
                      </div>
                      <Button size="sm" variant="outline" className="w-full h-7 text-xs mt-1" onClick={() => { setEditingId(g.id); setEditVals({}); }}>
                        Edit Thresholds
                      </Button>
                    </>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function TTITestsMaster() {
  const [tests, setTests] = useState<any[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [newForm, setNewForm] = useState<any>({});

  const load = useCallback(() => {
    apiFetch("/blood-bank/tti-tests").then(setTests);
  }, []);
  useEffect(() => { load(); }, [load]);

  const addTest = async () => {
    await apiFetch("/blood-bank/tti-tests", { method: "POST", body: JSON.stringify(newForm) });
    setShowAdd(false);
    setNewForm({});
    load();
  };

  const toggleActive = async (t: any) => {
    await apiFetch("/blood-bank/tti-tests/" + t.id, { method: "PUT", body: JSON.stringify({ is_active: !t.is_active }) });
    load();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">TTI Test Master</h3>
        <Button size="sm" onClick={() => setShowAdd(!showAdd)}>
          <Plus className="w-4 h-4 mr-1" /> Add Test
        </Button>
      </div>

      {showAdd && (
        <Card className="border-blue-200">
          <CardContent className="pt-4">
            <div className="grid grid-cols-4 gap-3">
              <div>
                <Label className="text-xs">Test Code</Label>
                <Input value={newForm.test_code || ""} onChange={(e) => setNewForm({ ...newForm, test_code: e.target.value })} className="h-8" />
              </div>
              <div>
                <Label className="text-xs">Test Name</Label>
                <Input value={newForm.test_name || ""} onChange={(e) => setNewForm({ ...newForm, test_name: e.target.value })} className="h-8" />
              </div>
              <div>
                <Label className="text-xs">Test Type</Label>
                <Select value={newForm.test_type || "not_set"} onValueChange={(v) => setNewForm({ ...newForm, test_type: v })}>
                  <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="not_set">Select...</SelectItem>
                    <SelectItem value="HIV">HIV</SelectItem>
                    <SelectItem value="HBsAg">HBsAg</SelectItem>
                    <SelectItem value="HCV">HCV</SelectItem>
                    <SelectItem value="VDRL">VDRL</SelectItem>
                    <SelectItem value="malaria">Malaria</SelectItem>
                    <SelectItem value="HTLV">HTLV</SelectItem>
                    <SelectItem value="CMV">CMV</SelectItem>
                    <SelectItem value="NAT_HIV">NAT HIV</SelectItem>
                    <SelectItem value="NAT_HBV">NAT HBV</SelectItem>
                    <SelectItem value="NAT_HCV">NAT HCV</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-end gap-2">
                <Button size="sm" onClick={addTest}>Add</Button>
                <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)}>Cancel</Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Code</th>
              <th className="px-3 py-2 text-left font-medium">Test Name</th>
              <th className="px-3 py-2 text-left font-medium">Type</th>
              <th className="px-3 py-2 text-center font-medium">Mandatory</th>
              <th className="px-3 py-2 text-left font-medium">Kit / Manufacturer</th>
              <th className="px-3 py-2 text-center font-medium">Status</th>
              <th className="px-3 py-2 text-center font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {tests.map((t) => (
              <tr key={t.id} className="hover:bg-gray-50">
                <td className="px-3 py-2 font-mono text-xs">{t.test_code}</td>
                <td className="px-3 py-2">{t.test_name}</td>
                <td className="px-3 py-2 text-xs">{t.test_type}</td>
                <td className="px-3 py-2 text-center">
                  {t.is_mandatory ? (
                    <Badge className="bg-red-100 text-red-700 text-xs">Mandatory</Badge>
                  ) : (
                    <Badge variant="secondary" className="text-xs">Optional</Badge>
                  )}
                </td>
                <td className="px-3 py-2 text-xs text-gray-600">{t.kit_name ? t.kit_name + " / " + (t.manufacturer || "N/A") : "--"}</td>
                <td className="px-3 py-2 text-center">
                  <Badge variant={t.is_active ? "default" : "secondary"} className="text-xs">
                    {t.is_active ? "Active" : "Inactive"}
                  </Badge>
                </td>
                <td className="px-3 py-2 text-center">
                  <Button variant="ghost" size="sm" className="text-xs" onClick={() => toggleActive(t)}>
                    {t.is_active ? "Deactivate" : "Activate"}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StorageEquipment() {
  const [equipment, setEquipment] = useState<any[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [newForm, setNewForm] = useState<any>({});

  const load = useCallback(() => {
    apiFetch("/blood-bank/storage-equipment").then(setEquipment);
  }, []);
  useEffect(() => { load(); }, [load]);

  const addEquipment = async () => {
    await apiFetch("/blood-bank/storage-equipment", { method: "POST", body: JSON.stringify(newForm) });
    setShowAdd(false);
    setNewForm({});
    load();
  };

  const EQUIP_TYPES: Record<string, string> = {
    blood_bank_refrigerator: "Blood Bank Refrigerator",
    platelet_agitator: "Platelet Agitator",
    ultra_low_freezer: "Ultra-Low Freezer",
    liquid_nitrogen: "Liquid Nitrogen Storage",
    cryo_freezer: "Cryo Freezer",
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Storage Equipment Register</h3>
        <Button size="sm" onClick={() => setShowAdd(!showAdd)}>
          <Plus className="w-4 h-4 mr-1" /> Add Equipment
        </Button>
      </div>

      {showAdd && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Equipment Name</Label>
                <Input value={newForm.equipment_name || ""} onChange={(e) => setNewForm({ ...newForm, equipment_name: e.target.value })} className="h-8" />
              </div>
              <div>
                <Label className="text-xs">Equipment Type</Label>
                <Select value={newForm.equipment_type || "not_set"} onValueChange={(v) => setNewForm({ ...newForm, equipment_type: v })}>
                  <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="not_set">Select type...</SelectItem>
                    <SelectItem value="blood_bank_refrigerator">Blood Bank Refrigerator</SelectItem>
                    <SelectItem value="platelet_agitator">Platelet Agitator</SelectItem>
                    <SelectItem value="ultra_low_freezer">Ultra-Low Freezer</SelectItem>
                    <SelectItem value="liquid_nitrogen">Liquid Nitrogen</SelectItem>
                    <SelectItem value="cryo_freezer">Cryo Freezer</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Location</Label>
                <Input value={newForm.location_description || ""} onChange={(e) => setNewForm({ ...newForm, location_description: e.target.value })} className="h-8" />
              </div>
            </div>
            <div className="grid grid-cols-5 gap-3">
              <div>
                <Label className="text-xs">Temp Min (C)</Label>
                <Input type="number" step="0.1" value={newForm.temp_min_celsius || ""} onChange={(e) => setNewForm({ ...newForm, temp_min_celsius: parseFloat(e.target.value) })} className="h-8" />
              </div>
              <div>
                <Label className="text-xs">Temp Max (C)</Label>
                <Input type="number" step="0.1" value={newForm.temp_max_celsius || ""} onChange={(e) => setNewForm({ ...newForm, temp_max_celsius: parseFloat(e.target.value) })} className="h-8" />
              </div>
              <div>
                <Label className="text-xs">Capacity (units)</Label>
                <Input type="number" value={newForm.capacity_units || ""} onChange={(e) => setNewForm({ ...newForm, capacity_units: parseInt(e.target.value) })} className="h-8" />
              </div>
              <div>
                <Label className="text-xs">Calibration Due</Label>
                <Input type="date" value={newForm.calibration_due_date || ""} onChange={(e) => setNewForm({ ...newForm, calibration_due_date: e.target.value })} className="h-8" />
              </div>
              <div className="flex items-end gap-2">
                <Button size="sm" onClick={addEquipment}>Add</Button>
                <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)}>Cancel</Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {equipment.map((eq) => {
          const calibDays = eq.calibration_due_date
            ? Math.ceil((new Date(eq.calibration_due_date).getTime() - Date.now()) / (86400000))
            : null;
          const occupancyPct = eq.capacity_units > 0 ? Math.round((eq.current_occupancy / eq.capacity_units) * 100) : 0;

          return (
            <Card key={eq.id} className={!eq.is_active ? "opacity-60" : ""}>
              <CardContent className="pt-4">
                <div className="flex items-start justify-between mb-2">
                  <div>
                    <div className="font-medium text-sm">{eq.equipment_name}</div>
                    <div className="text-xs text-gray-500 font-mono">{eq.equipment_code}</div>
                  </div>
                  <Badge variant={eq.is_active ? "default" : "secondary"} className="text-xs">
                    {eq.is_active ? "Active" : "Inactive"}
                  </Badge>
                </div>
                <div className="text-xs text-gray-600 mb-3">{EQUIP_TYPES[eq.equipment_type] || eq.equipment_type}</div>
                {eq.location_description && <div className="text-xs text-gray-500 mb-2">{eq.location_description}</div>}

                <div className="space-y-2">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">Temperature Range</span>
                    <span className="font-medium">{eq.temp_min_celsius} to {eq.temp_max_celsius} C</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">Occupancy</span>
                    <span className="font-medium">{eq.current_occupancy} / {eq.capacity_units} ({occupancyPct}%)</span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-1.5">
                    <div
                      className={"h-1.5 rounded-full " + (occupancyPct > 90 ? "bg-red-500" : occupancyPct > 70 ? "bg-amber-500" : "bg-green-500")}
                      style={{ width: occupancyPct + "%" }}
                    />
                  </div>
                  {calibDays !== null && (
                    <div className="flex justify-between text-xs">
                      <span className="text-gray-500">Calibration</span>
                      <Badge
                        variant={calibDays <= 0 ? "destructive" : calibDays <= 7 ? "secondary" : "default"}
                        className="text-xs"
                      >
                        {calibDays <= 0 ? "OVERDUE" : calibDays + " days remaining"}
                      </Badge>
                    </div>
                  )}
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-500">Monitoring</span>
                    <span className="font-medium capitalize">{eq.monitoring_type || "manual"} (every {eq.manual_log_frequency_hours || 4}h)</span>
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
        {equipment.length === 0 && (
          <div className="col-span-3 text-center text-gray-500 py-8">
            No storage equipment registered. Add equipment to get started.
          </div>
        )}
      </div>
    </div>
  );
}

function DeferralMaster() {
  const [deferrals, setDeferrals] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [newForm, setNewForm] = useState<any>({ deferral_type: "temporary", applicable_gender: "all" });

  const load = useCallback(() => {
    const url = search ? "/blood-bank/deferrals?search=" + encodeURIComponent(search) : "/blood-bank/deferrals";
    apiFetch(url).then(setDeferrals);
  }, [search]);
  useEffect(() => { load(); }, [load]);

  const addDeferral = async () => {
    await apiFetch("/blood-bank/deferrals", { method: "POST", body: JSON.stringify(newForm) });
    setShowAdd(false);
    setNewForm({ deferral_type: "temporary", applicable_gender: "all" });
    load();
  };

  const CATEGORIES: Record<string, string> = {
    TTI_reactive: "TTI Reactive",
    medical_condition: "Medical Condition",
    medication: "Medication",
    travel: "Travel History",
    lifestyle: "Lifestyle",
    low_hb: "Low Haemoglobin",
    recent_procedure: "Recent Procedure",
    pregnancy: "Pregnancy / Breastfeeding",
    recent_vaccination: "Vaccination",
    recent_tattoo: "Tattoo / Piercing",
    other: "Other",
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Deferral Criteria Master</h3>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2.5 top-2 text-gray-400" />
            <Input
              placeholder="Search deferrals..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 pl-8 w-64"
            />
          </div>
          <Button size="sm" onClick={() => setShowAdd(!showAdd)}>
            <Plus className="w-4 h-4 mr-1" /> Add Deferral
          </Button>
        </div>
      </div>

      {showAdd && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Deferral Type</Label>
                <Select value={newForm.deferral_type} onValueChange={(v) => setNewForm({ ...newForm, deferral_type: v })}>
                  <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="permanent">Permanent</SelectItem>
                    <SelectItem value="temporary">Temporary</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Category</Label>
                <Select value={newForm.category || "not_set"} onValueChange={(v) => setNewForm({ ...newForm, category: v })}>
                  <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="not_set">Select...</SelectItem>
                    {Object.entries(CATEGORIES).map(([k, v]) => (
                      <SelectItem key={k} value={k}>{v}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Gender</Label>
                <Select value={newForm.applicable_gender} onValueChange={(v) => setNewForm({ ...newForm, applicable_gender: v })}>
                  <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="male">Male</SelectItem>
                    <SelectItem value="female">Female</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Deferral Reason</Label>
                <Input value={newForm.deferral_reason || ""} onChange={(e) => setNewForm({ ...newForm, deferral_reason: e.target.value })} className="h-8" />
              </div>
              {newForm.deferral_type === "temporary" && (
                <div>
                  <Label className="text-xs">Deferral Period (days)</Label>
                  <Input type="number" value={newForm.deferral_period_days || ""} onChange={(e) => setNewForm({ ...newForm, deferral_period_days: parseInt(e.target.value) })} className="h-8" />
                </div>
              )}
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={addDeferral}>Add Deferral</Button>
              <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Code</th>
              <th className="px-3 py-2 text-left font-medium">Reason</th>
              <th className="px-3 py-2 text-center font-medium">Type</th>
              <th className="px-3 py-2 text-left font-medium">Category</th>
              <th className="px-3 py-2 text-center font-medium">Period</th>
              <th className="px-3 py-2 text-center font-medium">Gender</th>
              <th className="px-3 py-2 text-left font-medium">Reference</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {deferrals.map((d) => (
              <tr key={d.id} className="hover:bg-gray-50">
                <td className="px-3 py-2 font-mono text-xs">{d.deferral_code}</td>
                <td className="px-3 py-2">{d.deferral_reason}</td>
                <td className="px-3 py-2 text-center">
                  <Badge
                    variant={d.deferral_type === "permanent" ? "destructive" : "secondary"}
                    className="text-xs"
                  >
                    {d.deferral_type}
                  </Badge>
                </td>
                <td className="px-3 py-2 text-xs">{CATEGORIES[d.category] || d.category}</td>
                <td className="px-3 py-2 text-center text-xs">
                  {d.deferral_type === "permanent" ? "--" : d.deferral_period_days + " days"}
                </td>
                <td className="px-3 py-2 text-center text-xs capitalize">{d.applicable_gender}</td>
                <td className="px-3 py-2 text-xs text-gray-500">{d.regulatory_reference || "--"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CompatibilityMatrix() {
  const [matrix, setMatrix] = useState<any[]>([]);
  const [componentType, setComponentType] = useState("PRBC");
  const [groups, setGroups] = useState<any[]>([]);

  useEffect(() => {
    apiFetch("/blood-bank/blood-groups").then(setGroups);
  }, []);

  useEffect(() => {
    apiFetch("/blood-bank/compatibility-matrix?component_type=" + componentType).then(setMatrix);
  }, [componentType]);

  const isCompat = (patientGroup: string, donorGroup: string) => {
    return matrix.find((m) => m.patient_group === patientGroup && m.donor_group === donorGroup);
  };

  const uniqueLabels = groups.map((g) => g.full_label);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Blood Compatibility Matrix</h3>
        <Select value={componentType} onValueChange={setComponentType}>
          <SelectTrigger className="w-48 h-8"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="PRBC">PRBC (Red Cells)</SelectItem>
            <SelectItem value="FFP">FFP (Plasma)</SelectItem>
            <SelectItem value="platelet_concentrate">Platelets</SelectItem>
            <SelectItem value="whole_blood">Whole Blood</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Card>
        <CardContent className="pt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="px-2 py-2 text-left font-medium border-b bg-gray-50">Patient \ Donor</th>
                {uniqueLabels.map((label) => (
                  <th key={label} className="px-2 py-2 text-center font-medium border-b bg-gray-50 min-w-[60px]">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {uniqueLabels.map((patientLabel) => (
                <tr key={patientLabel}>
                  <td className="px-2 py-2 font-medium border-r bg-gray-50">{patientLabel}</td>
                  {uniqueLabels.map((donorLabel) => {
                    const entry = isCompat(patientLabel, donorLabel);
                    const compat = entry?.is_compatible;
                    const preferred = entry?.is_preferred;
                    return (
                      <td
                        key={donorLabel}
                        className={
                          "px-2 py-2 text-center border " +
                          (preferred ? "bg-green-100" : compat ? "bg-green-50" : "bg-red-50")
                        }
                      >
                        {compat ? (
                          <CheckCircle2 className={"w-5 h-5 mx-auto " + (preferred ? "text-green-600" : "text-green-400")} />
                        ) : (
                          <XCircle className="w-5 h-5 mx-auto text-red-400" />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex gap-4 mt-3 text-xs text-gray-500">
            <span className="flex items-center gap-1"><CheckCircle2 className="w-3 h-3 text-green-600" /> Preferred (same group)</span>
            <span className="flex items-center gap-1"><CheckCircle2 className="w-3 h-3 text-green-400" /> Compatible</span>
            <span className="flex items-center gap-1"><XCircle className="w-3 h-3 text-red-400" /> Incompatible</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function AlertsPanel() {
  const [alerts, setAlerts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch("/blood-bank/alerts")
      .then(setAlerts)
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="text-sm text-gray-500">Loading alerts...</div>;

  if (alerts.length === 0) {
    return (
      <Card>
        <CardContent className="py-6 text-center text-gray-500 text-sm">
          No active alerts. All systems are normal.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-2">
      {alerts.map((a, i) => (
        <Card key={i} className={a.severity === "critical" ? "border-red-300 bg-red-50" : a.severity === "warning" ? "border-amber-300 bg-amber-50" : "border-blue-200 bg-blue-50"}>
          <CardContent className="py-3 flex items-center gap-3">
            <AlertTriangle className={"w-5 h-5 " + (a.severity === "critical" ? "text-red-600" : a.severity === "warning" ? "text-amber-600" : "text-blue-600")} />
            <div>
              <div className="text-sm font-medium">{a.message}</div>
              <div className="text-xs text-gray-500 capitalize">{a.type.replace(/_/g, " ")}</div>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// STAGE 2: DONOR MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════

function DonorDashboard() {
  const [stats, setStats] = useState<any>(null);

  useEffect(() => {
    apiFetch("/blood-bank/donors/stats").then(setStats).catch(() => {});
  }, []);

  if (!stats) return <div className="text-sm text-gray-500 py-8 text-center">Loading stats...</div>;

  const statCards = [
    { label: "Total Active Donors", value: stats.total_active, color: "text-blue-700", bg: "bg-blue-50" },
    { label: "Eligible Now", value: stats.eligible_now, color: "text-green-700", bg: "bg-green-50" },
    { label: "Currently Deferred", value: stats.total_deferred, color: "text-red-700", bg: "bg-red-50" },
    { label: "Registered This Month", value: stats.registered_this_month, color: "text-violet-700", bg: "bg-violet-50" },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {statCards.map((s) => (
          <Card key={s.label} className={s.bg + " border-0"}>
            <CardContent className="py-4 text-center">
              <div className={"text-3xl font-bold " + s.color}>{s.value}</div>
              <div className="text-xs text-gray-600 mt-1">{s.label}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">By Type</CardTitle></CardHeader>
          <CardContent>
            {stats.by_type.length === 0 ? (
              <p className="text-xs text-gray-400">No donors registered yet</p>
            ) : (
              <div className="space-y-2">
                {stats.by_type.map((t: any) => (
                  <div key={t.donor_type} className="flex justify-between items-center">
                    <span className="text-sm capitalize">{t.donor_type}</span>
                    <Badge variant="outline">{t.cnt}</Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">By Category</CardTitle></CardHeader>
          <CardContent>
            {stats.by_category.length === 0 ? (
              <p className="text-xs text-gray-400">No donors registered yet</p>
            ) : (
              <div className="space-y-2">
                {stats.by_category.map((c: any) => (
                  <div key={c.donor_category} className="flex justify-between items-center">
                    <span className="text-sm capitalize">{c.donor_category}</span>
                    <Badge variant="outline">{c.cnt}</Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function DonorRegistration({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState<any>({
    gender: "male",
    donor_type: "voluntary",
  });
  const [bloodGroups, setBloodGroups] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    apiFetch("/blood-bank/blood-groups").then(setBloodGroups).catch(() => {});
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/donors", { method: "POST", body: JSON.stringify(form) });
      setMsg("Donor registered successfully");
      setTimeout(() => onDone(), 1000);
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const set = (key: string, val: any) => setForm((p: any) => ({ ...p, [key]: val }));

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 mb-2">
        <Button variant="ghost" size="sm" onClick={onDone}><ArrowLeft className="w-4 h-4 mr-1" /> Back</Button>
        <h3 className="text-lg font-semibold">New Donor Registration</h3>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-sm">Personal Information</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div><Label className="text-xs">First Name *</Label><Input value={form.first_name || ""} onChange={(e) => set("first_name", e.target.value)} /></div>
          <div><Label className="text-xs">Last Name *</Label><Input value={form.last_name || ""} onChange={(e) => set("last_name", e.target.value)} /></div>
          <div><Label className="text-xs">Date of Birth *</Label><Input type="date" value={form.date_of_birth || ""} onChange={(e) => set("date_of_birth", e.target.value)} /></div>
          <div>
            <Label className="text-xs">Gender *</Label>
            <Select value={form.gender} onValueChange={(v) => set("gender", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="male">Male</SelectItem>
                <SelectItem value="female">Female</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Blood Group</Label>
            <Select value={form.blood_group_id ? String(form.blood_group_id) : "unknown"} onValueChange={(v) => set("blood_group_id", v === "unknown" ? null : parseInt(v))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="unknown">Unknown</SelectItem>
                {bloodGroups.map((bg: any) => (
                  <SelectItem key={bg.id} value={String(bg.id)}>{bg.full_label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Donor Type</Label>
            <Select value={form.donor_type} onValueChange={(v) => set("donor_type", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="voluntary">Voluntary</SelectItem>
                <SelectItem value="replacement">Replacement</SelectItem>
                <SelectItem value="autologous">Autologous</SelectItem>
                <SelectItem value="directed">Directed</SelectItem>
                <SelectItem value="apheresis">Apheresis</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Contact Information</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div><Label className="text-xs">Phone *</Label><Input value={form.phone || ""} onChange={(e) => set("phone", e.target.value)} /></div>
          <div><Label className="text-xs">Alt Phone</Label><Input value={form.alt_phone || ""} onChange={(e) => set("alt_phone", e.target.value)} /></div>
          <div><Label className="text-xs">Email</Label><Input type="email" value={form.email || ""} onChange={(e) => set("email", e.target.value)} /></div>
          <div className="md:col-span-2"><Label className="text-xs">Address Line 1</Label><Input value={form.address_line1 || ""} onChange={(e) => set("address_line1", e.target.value)} /></div>
          <div><Label className="text-xs">Address Line 2</Label><Input value={form.address_line2 || ""} onChange={(e) => set("address_line2", e.target.value)} /></div>
          <div><Label className="text-xs">City</Label><Input value={form.city || ""} onChange={(e) => set("city", e.target.value)} /></div>
          <div><Label className="text-xs">State</Label><Input value={form.state || ""} onChange={(e) => set("state", e.target.value)} /></div>
          <div><Label className="text-xs">Pincode</Label><Input value={form.pincode || ""} onChange={(e) => set("pincode", e.target.value)} /></div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Identity & Physical</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <Label className="text-xs">ID Type</Label>
            <Select value={form.id_type || "none_selected"} onValueChange={(v) => set("id_type", v === "none_selected" ? null : v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none_selected">Select</SelectItem>
                <SelectItem value="aadhaar">Aadhaar</SelectItem>
                <SelectItem value="pan">PAN</SelectItem>
                <SelectItem value="passport">Passport</SelectItem>
                <SelectItem value="driving_license">Driving License</SelectItem>
                <SelectItem value="voter_id">Voter ID</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">ID Number</Label><Input value={form.id_number || ""} onChange={(e) => set("id_number", e.target.value)} /></div>
          <div><Label className="text-xs">Weight (kg)</Label><Input type="number" value={form.weight_kg || ""} onChange={(e) => set("weight_kg", e.target.value ? parseFloat(e.target.value) : null)} /></div>
          <div><Label className="text-xs">Height (cm)</Label><Input type="number" value={form.height_cm || ""} onChange={(e) => set("height_cm", e.target.value ? parseFloat(e.target.value) : null)} /></div>
          <div><Label className="text-xs">Linked Patient MRN</Label><Input value={form.linked_patient_mrn || ""} onChange={(e) => set("linked_patient_mrn", e.target.value)} /></div>
        </CardContent>
      </Card>

      {msg && (
        <div className={"p-3 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>
      )}

      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={saving}>
          <Save className="w-4 h-4 mr-2" /> {saving ? "Saving..." : "Register Donor"}
        </Button>
      </div>
    </div>
  );
}

function DonorDetail({ donorId, onBack }: { donorId: number; onBack: () => void }) {
  const [donor, setDonor] = useState<any>(null);
  const [screeningOpen, setScreeningOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadDonor = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/donors/" + donorId)
      .then(setDonor)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [donorId]);

  useEffect(() => { loadDonor(); }, [loadDonor]);

  if (loading) return <div className="text-sm text-gray-500 py-8 text-center">Loading...</div>;
  if (!donor) return <div className="text-sm text-red-500 py-8 text-center">Donor not found</div>;

  const age = donor.date_of_birth
    ? Math.floor((Date.now() - new Date(donor.date_of_birth).getTime()) / (365.25 * 24 * 60 * 60 * 1000))
    : null;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="w-4 h-4 mr-1" /> Back</Button>
        <h3 className="text-lg font-semibold">Donor: {donor.first_name} {donor.last_name}</h3>
        <Badge variant="outline" className="ml-2">{donor.donor_id}</Badge>
        {donor.blood_group_label && <Badge className="bg-red-100 text-red-800 border-0">{donor.blood_group_label}</Badge>}
        <Badge variant={donor.is_active ? "default" : "secondary"}>{donor.is_active ? "Active" : "Inactive"}</Badge>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Demographics</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <div><span className="text-gray-500">Age:</span> {age ? age + " years" : "N/A"}</div>
            <div><span className="text-gray-500">Gender:</span> <span className="capitalize">{donor.gender}</span></div>
            <div><span className="text-gray-500">Phone:</span> {donor.phone}</div>
            {donor.email && <div><span className="text-gray-500">Email:</span> {donor.email}</div>}
            <div><span className="text-gray-500">Type:</span> <span className="capitalize">{donor.donor_type}</span></div>
            <div><span className="text-gray-500">Category:</span> <span className="capitalize">{donor.donor_category}</span></div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Physical</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <div><span className="text-gray-500">Weight:</span> {donor.weight_kg ? donor.weight_kg + " kg" : "N/A"}</div>
            <div><span className="text-gray-500">Height:</span> {donor.height_cm ? donor.height_cm + " cm" : "N/A"}</div>
            <div><span className="text-gray-500">Hemoglobin:</span> {donor.hemoglobin_gm_dl ? donor.hemoglobin_gm_dl + " g/dL" : "N/A"}</div>
            <div><span className="text-gray-500">BP:</span> {donor.blood_pressure_systolic ? donor.blood_pressure_systolic + "/" + donor.blood_pressure_diastolic + " mmHg" : "N/A"}</div>
            <div><span className="text-gray-500">Pulse:</span> {donor.pulse_rate ? donor.pulse_rate + " bpm" : "N/A"}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Donation History</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <div><span className="text-gray-500">Total Donations:</span> {donor.total_donations}</div>
            <div><span className="text-gray-500">Last Donation:</span> {donor.last_donation_date ? new Date(donor.last_donation_date).toLocaleDateString() : "Never"}</div>
            <div><span className="text-gray-500">Next Eligible:</span> {donor.next_eligible_date ? new Date(donor.next_eligible_date).toLocaleDateString() : "Now"}</div>
            {donor.id_type && <div><span className="text-gray-500">ID:</span> <span className="capitalize">{donor.id_type.replace(/_/g, " ")}</span> - {donor.id_number}</div>}
          </CardContent>
        </Card>
      </div>

      <div className="flex gap-2">
        <Button size="sm" onClick={() => setScreeningOpen(true)}>
          <ClipboardCheck className="w-4 h-4 mr-1" /> New Screening
        </Button>
      </div>

      {screeningOpen && (
        <DonorScreeningForm donorId={donorId} onDone={() => { setScreeningOpen(false); loadDonor(); }} onCancel={() => setScreeningOpen(false)} />
      )}

      {donor.deferrals && donor.deferrals.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-sm">Deferral History</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500">
                <th className="py-2 pr-3">Type</th><th className="pr-3">Reason</th><th className="pr-3">Start</th><th className="pr-3">End</th><th>Status</th>
              </tr></thead>
              <tbody>
                {donor.deferrals.map((dd: any) => (
                  <tr key={dd.id} className="border-b last:border-0">
                    <td className="py-2 pr-3 capitalize">{dd.deferral_type}</td>
                    <td className="pr-3">{dd.deferral_reason_text || dd.custom_reason || "-"}</td>
                    <td className="pr-3">{new Date(dd.start_date).toLocaleDateString()}</td>
                    <td className="pr-3">{dd.end_date ? new Date(dd.end_date).toLocaleDateString() : "Permanent"}</td>
                    <td>
                      {dd.is_active
                        ? <Badge variant="destructive" className="text-xs">Active</Badge>
                        : <Badge variant="secondary" className="text-xs">Reinstated</Badge>
                      }
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {donor.screenings && donor.screenings.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-sm">Screening History</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500">
                <th className="py-2 pr-3">Date</th><th className="pr-3">Hb</th><th className="pr-3">BP</th><th className="pr-3">Weight</th><th className="pr-3">Vein</th><th>Result</th>
              </tr></thead>
              <tbody>
                {donor.screenings.map((s: any) => (
                  <tr key={s.id} className="border-b last:border-0">
                    <td className="py-2 pr-3">{new Date(s.screening_date).toLocaleDateString()}</td>
                    <td className="pr-3">{s.hemoglobin_gm_dl ? s.hemoglobin_gm_dl + " g/dL" : "-"}</td>
                    <td className="pr-3">{s.bp_systolic ? s.bp_systolic + "/" + s.bp_diastolic : "-"}</td>
                    <td className="pr-3">{s.weight_kg ? s.weight_kg + " kg" : "-"}</td>
                    <td className="pr-3 capitalize">{s.vein_assessment || "-"}</td>
                    <td>
                      <Badge variant={s.screening_result === "fit" ? "default" : s.screening_result === "pending" ? "secondary" : "destructive"} className="text-xs capitalize">
                        {s.screening_result.replace(/_/g, " ")}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function DonorScreeningForm({ donorId, onDone, onCancel }: { donorId: number; onDone: () => void; onCancel: () => void }) {
  const [form, setForm] = useState<any>({ screening_result: "pending", consent_given: false });
  const [deferrals, setDeferrals] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    apiFetch("/blood-bank/deferrals").then(setDeferrals).catch(() => {});
  }, []);

  const set = (key: string, val: any) => setForm((p: any) => ({ ...p, [key]: val }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/donors/" + donorId + "/screening", { method: "POST", body: JSON.stringify(form) });
      setMsg("Screening saved");
      setTimeout(onDone, 800);
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const isDeferred = form.screening_result === "temporarily_deferred" || form.screening_result === "permanently_deferred";

  return (
    <Card className="border-blue-200">
      <CardHeader><CardTitle className="text-sm">Donor Screening</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div><Label className="text-xs">Weight (kg)</Label><Input type="number" step="0.1" value={form.weight_kg || ""} onChange={(e) => set("weight_kg", e.target.value ? parseFloat(e.target.value) : null)} /></div>
          <div><Label className="text-xs">Hemoglobin (g/dL)</Label><Input type="number" step="0.1" value={form.hemoglobin_gm_dl || ""} onChange={(e) => set("hemoglobin_gm_dl", e.target.value ? parseFloat(e.target.value) : null)} /></div>
          <div><Label className="text-xs">BP Systolic</Label><Input type="number" value={form.bp_systolic || ""} onChange={(e) => set("bp_systolic", e.target.value ? parseInt(e.target.value) : null)} /></div>
          <div><Label className="text-xs">BP Diastolic</Label><Input type="number" value={form.bp_diastolic || ""} onChange={(e) => set("bp_diastolic", e.target.value ? parseInt(e.target.value) : null)} /></div>
          <div><Label className="text-xs">Pulse Rate</Label><Input type="number" value={form.pulse_rate || ""} onChange={(e) => set("pulse_rate", e.target.value ? parseInt(e.target.value) : null)} /></div>
          <div><Label className="text-xs">Temperature (C)</Label><Input type="number" step="0.1" value={form.temperature_celsius || ""} onChange={(e) => set("temperature_celsius", e.target.value ? parseFloat(e.target.value) : null)} /></div>
          <div>
            <Label className="text-xs">Vein Assessment</Label>
            <Select value={form.vein_assessment || "none_selected"} onValueChange={(v) => set("vein_assessment", v === "none_selected" ? null : v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none_selected">Select</SelectItem>
                <SelectItem value="good">Good</SelectItem>
                <SelectItem value="fair">Fair</SelectItem>
                <SelectItem value="poor">Poor</SelectItem>
                <SelectItem value="rejected">Rejected</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Result</Label>
            <Select value={form.screening_result} onValueChange={(v) => set("screening_result", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="fit">Fit to Donate</SelectItem>
                <SelectItem value="temporarily_deferred">Temporarily Deferred</SelectItem>
                <SelectItem value="permanently_deferred">Permanently Deferred</SelectItem>
                <SelectItem value="medically_unfit">Medically Unfit</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {isDeferred && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3 bg-red-50 rounded">
            <div>
              <Label className="text-xs">Deferral Reason</Label>
              <Select value={form.deferral_reason_id ? String(form.deferral_reason_id) : "none_selected"} onValueChange={(v) => set("deferral_reason_id", v === "none_selected" ? null : parseInt(v))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none_selected">Select reason</SelectItem>
                  {deferrals.map((d: any) => (
                    <SelectItem key={d.id} value={String(d.id)}>{d.deferral_reason}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Custom Reason</Label><Input value={form.deferral_custom_reason || ""} onChange={(e) => set("deferral_custom_reason", e.target.value)} /></div>
            {form.screening_result === "temporarily_deferred" && (
              <div><Label className="text-xs">Deferral End Date</Label><Input type="date" value={form.deferral_end_date || ""} onChange={(e) => set("deferral_end_date", e.target.value)} /></div>
            )}
          </div>
        )}

        <div>
          <Label className="text-xs">Physical Exam Notes</Label>
          <Textarea value={form.physical_exam_notes || ""} onChange={(e) => set("physical_exam_notes", e.target.value)} rows={2} />
        </div>

        <div className="flex items-center gap-2">
          <Switch checked={form.consent_given} onCheckedChange={(v) => set("consent_given", v)} />
          <Label className="text-sm">Donor consent obtained</Label>
        </div>

        {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}

        <div className="flex gap-2 justify-end">
          <Button variant="outline" size="sm" onClick={onCancel}>Cancel</Button>
          <Button size="sm" onClick={handleSave} disabled={saving}><Save className="w-4 h-4 mr-1" /> {saving ? "Saving..." : "Save Screening"}</Button>
        </div>
      </CardContent>
    </Card>
  );
}

function DonorList() {
  const [donors, setDonors] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedDonor, setSelectedDonor] = useState<number | null>(null);
  const [showRegister, setShowRegister] = useState(false);
  const [loading, setLoading] = useState(false);

  const loadDonors = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (typeFilter !== "all") params.set("donor_type", typeFilter);
    if (categoryFilter !== "all") params.set("donor_category", categoryFilter);
    if (statusFilter !== "all") params.set("status", statusFilter);
    params.set("page", String(page));
    apiFetch("/blood-bank/donors?" + params.toString())
      .then((data) => { setDonors(data.donors); setTotal(data.total); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [search, typeFilter, categoryFilter, statusFilter, page]);

  useEffect(() => { loadDonors(); }, [loadDonors]);

  if (selectedDonor !== null) {
    return <DonorDetail donorId={selectedDonor} onBack={() => { setSelectedDonor(null); loadDonors(); }} />;
  }

  if (showRegister) {
    return <DonorRegistration onDone={() => { setShowRegister(false); loadDonors(); }} />;
  }

  const totalPages = Math.ceil(total / 20);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <Input className="pl-9" placeholder="Search donors..." value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <Select value={typeFilter} onValueChange={(v) => { setTypeFilter(v); setPage(1); }}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Type" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Types</SelectItem>
            <SelectItem value="voluntary">Voluntary</SelectItem>
            <SelectItem value="replacement">Replacement</SelectItem>
            <SelectItem value="autologous">Autologous</SelectItem>
            <SelectItem value="directed">Directed</SelectItem>
            <SelectItem value="apheresis">Apheresis</SelectItem>
          </SelectContent>
        </Select>
        <Select value={categoryFilter} onValueChange={(v) => { setCategoryFilter(v); setPage(1); }}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Category" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Categories</SelectItem>
            <SelectItem value="new">New</SelectItem>
            <SelectItem value="repeat">Repeat</SelectItem>
            <SelectItem value="regular">Regular</SelectItem>
            <SelectItem value="lapsed">Lapsed</SelectItem>
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(1); }}>
          <SelectTrigger className="w-[130px]"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
            <SelectItem value="deferred">Deferred</SelectItem>
          </SelectContent>
        </Select>
        <Button onClick={() => setShowRegister(true)}><UserPlus className="w-4 h-4 mr-2" /> Register Donor</Button>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
          ) : donors.length === 0 ? (
            <div className="py-8 text-center text-sm text-gray-400">No donors found</div>
          ) : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Donor ID</th>
                <th className="px-3">Name</th>
                <th className="px-3">Blood Group</th>
                <th className="px-3">Phone</th>
                <th className="px-3">Type</th>
                <th className="px-3">Category</th>
                <th className="px-3">Donations</th>
                <th className="px-3">Actions</th>
              </tr></thead>
              <tbody>
                {donors.map((d: any) => (
                  <tr key={d.id} className="border-b last:border-0 hover:bg-gray-50 cursor-pointer" onClick={() => setSelectedDonor(d.id)}>
                    <td className="py-3 px-4 font-mono text-xs">{d.donor_id}</td>
                    <td className="px-3">{d.first_name} {d.last_name}</td>
                    <td className="px-3">{d.blood_group_label ? <Badge className="bg-red-100 text-red-800 border-0 text-xs">{d.blood_group_label}</Badge> : <span className="text-gray-400">-</span>}</td>
                    <td className="px-3">{d.phone}</td>
                    <td className="px-3 capitalize">{d.donor_type}</td>
                    <td className="px-3"><Badge variant="outline" className="text-xs capitalize">{d.donor_category}</Badge></td>
                    <td className="px-3">{d.total_donations}</td>
                    <td className="px-3">
                      <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); setSelectedDonor(d.id); }}>
                        <Eye className="w-4 h-4" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {totalPages > 1 && (
        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-500">{total} donors total</span>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft className="w-4 h-4" /></Button>
            <span className="text-xs px-2">Page {page} of {totalPages}</span>
            <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage(page + 1)}><ChevronRight className="w-4 h-4" /></Button>
          </div>
        </div>
      )}
    </div>
  );
}

function ActiveDeferrals() {
  const [deferrals, setDeferrals] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/donor-deferrals/active")
      .then(setDeferrals)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  const reinstate = async (id: number) => {
    try {
      await apiFetch("/blood-bank/donor-deferrals/" + id + "/reinstate", {
        method: "POST",
        body: JSON.stringify({ notes: "Reinstated by officer" }),
      });
      load();
    } catch (err: any) {
      alert("Error: " + err.message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Active Donor Deferrals</h3>
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-3.5 h-3.5 mr-1" /> Refresh</Button>
      </div>
      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : deferrals.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No active deferrals</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Donor</th><th className="px-3">Type</th><th className="px-3">Reason</th><th className="px-3">Start</th><th className="px-3">End</th><th className="px-3">Actions</th>
              </tr></thead>
              <tbody>
                {deferrals.map((dd: any) => (
                  <tr key={dd.id} className="border-b last:border-0">
                    <td className="py-3 px-4">
                      <div className="font-medium">{dd.first_name} {dd.last_name}</div>
                      <div className="text-xs text-gray-500">{dd.donor_code}</div>
                    </td>
                    <td className="px-3">
                      <Badge variant={dd.deferral_type === "permanent" ? "destructive" : "secondary"} className="text-xs capitalize">{dd.deferral_type}</Badge>
                    </td>
                    <td className="px-3">{dd.deferral_reason_text || dd.custom_reason || "-"}</td>
                    <td className="px-3">{new Date(dd.start_date).toLocaleDateString()}</td>
                    <td className="px-3">{dd.end_date ? new Date(dd.end_date).toLocaleDateString() : "Permanent"}</td>
                    <td className="px-3">
                      <Button variant="outline" size="sm" onClick={() => reinstate(dd.id)} className="text-xs">Reinstate</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function DonationCamps() {
  const [camps, setCamps] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/camps")
      .then(setCamps)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  const set = (key: string, val: any) => setForm((p: any) => ({ ...p, [key]: val }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/camps", { method: "POST", body: JSON.stringify(form) });
      setMsg("Camp created");
      setShowForm(false);
      setForm({});
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const updateStatus = async (id: number, status: string) => {
    try {
      await apiFetch("/blood-bank/camps/" + id, { method: "PUT", body: JSON.stringify({ status }) });
      load();
    } catch (err: any) {
      alert("Error: " + err.message);
    }
  };

  const statusColor = (s: string) => {
    if (s === "active") return "bg-green-100 text-green-800";
    if (s === "completed") return "bg-blue-100 text-blue-800";
    if (s === "cancelled") return "bg-red-100 text-red-800";
    return "bg-gray-100 text-gray-800";
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Blood Donation Camps</h3>
        <Button size="sm" onClick={() => setShowForm(!showForm)}>
          <Plus className="w-4 h-4 mr-1" /> New Camp
        </Button>
      </div>

      {showForm && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div><Label className="text-xs">Camp Name *</Label><Input value={form.camp_name || ""} onChange={(e) => set("camp_name", e.target.value)} /></div>
              <div><Label className="text-xs">Organizer</Label><Input value={form.organizer || ""} onChange={(e) => set("organizer", e.target.value)} /></div>
              <div><Label className="text-xs">Date *</Label><Input type="date" value={form.camp_date || ""} onChange={(e) => set("camp_date", e.target.value)} /></div>
              <div><Label className="text-xs">Venue</Label><Input value={form.venue || ""} onChange={(e) => set("venue", e.target.value)} /></div>
              <div><Label className="text-xs">City</Label><Input value={form.city || ""} onChange={(e) => set("city", e.target.value)} /></div>
              <div><Label className="text-xs">Target Units</Label><Input type="number" value={form.target_units || ""} onChange={(e) => set("target_units", parseInt(e.target.value) || 0)} /></div>
              <div><Label className="text-xs">Start Time</Label><Input type="time" value={form.start_time || ""} onChange={(e) => set("start_time", e.target.value)} /></div>
              <div><Label className="text-xs">End Time</Label><Input type="time" value={form.end_time || ""} onChange={(e) => set("end_time", e.target.value)} /></div>
              <div><Label className="text-xs">Coordinator</Label><Input value={form.coordinator_name || ""} onChange={(e) => set("coordinator_name", e.target.value)} /></div>
              <div><Label className="text-xs">Coordinator Phone</Label><Input value={form.coordinator_phone || ""} onChange={(e) => set("coordinator_phone", e.target.value)} /></div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => { setShowForm(false); setForm({}); }}>Cancel</Button>
              <Button size="sm" onClick={handleSave} disabled={saving}><Save className="w-4 h-4 mr-1" /> {saving ? "Saving..." : "Create Camp"}</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : camps.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No camps registered</CardContent></Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {camps.map((c: any) => (
            <Card key={c.id}>
              <CardContent className="pt-4">
                <div className="flex items-start justify-between mb-2">
                  <div>
                    <div className="font-medium">{c.camp_name}</div>
                    <div className="text-xs text-gray-500">{c.camp_code}</div>
                  </div>
                  <Badge className={"text-xs border-0 " + statusColor(c.status)}>{c.status}</Badge>
                </div>
                <div className="text-sm space-y-1 mb-3">
                  {c.organizer && <div className="text-gray-600">{c.organizer}</div>}
                  <div className="flex items-center gap-1 text-gray-500"><Calendar className="w-3.5 h-3.5" /> {new Date(c.camp_date).toLocaleDateString()}{c.start_time ? " " + c.start_time + (c.end_time ? " - " + c.end_time : "") : ""}</div>
                  {c.venue && <div className="flex items-center gap-1 text-gray-500"><MapPin className="w-3.5 h-3.5" /> {c.venue}{c.city ? ", " + c.city : ""}</div>}
                  <div className="flex gap-4 text-xs mt-2">
                    <span>Target: {c.target_units}</span>
                    <span>Collected: {c.collected_units}</span>
                    <span>Registered: {c.registered_donors}</span>
                  </div>
                </div>
                <div className="flex gap-1">
                  {c.status === "planned" && (
                    <Button variant="outline" size="sm" className="text-xs" onClick={() => updateStatus(c.id, "active")}>Start Camp</Button>
                  )}
                  {c.status === "active" && (
                    <Button variant="outline" size="sm" className="text-xs" onClick={() => updateStatus(c.id, "completed")}>Complete</Button>
                  )}
                  {(c.status === "planned" || c.status === "active") && (
                    <Button variant="outline" size="sm" className="text-xs text-red-600" onClick={() => updateStatus(c.id, "cancelled")}>Cancel</Button>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function DonorAppointments() {
  const [appointments, setAppointments] = useState<any[]>([]);
  const [dateFilter, setDateFilter] = useState(new Date().toISOString().split("T")[0]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (dateFilter) params.set("date", dateFilter);
    apiFetch("/blood-bank/appointments?" + params.toString())
      .then(setAppointments)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [dateFilter]);

  useEffect(() => { load(); }, [load]);

  const updateStatus = async (id: number, status: string) => {
    try {
      await apiFetch("/blood-bank/appointments/" + id + "/status", {
        method: "PUT",
        body: JSON.stringify({ status }),
      });
      load();
    } catch (err: any) {
      alert("Error: " + err.message);
    }
  };

  const statusColor = (s: string) => {
    if (s === "completed") return "bg-green-100 text-green-800";
    if (s === "screening" || s === "donating") return "bg-blue-100 text-blue-800";
    if (s === "checked_in") return "bg-amber-100 text-amber-800";
    if (s === "no_show" || s === "cancelled") return "bg-red-100 text-red-800";
    return "bg-gray-100 text-gray-800";
  };

  const nextStatus: Record<string, string> = {
    scheduled: "checked_in",
    checked_in: "screening",
    screening: "donating",
    donating: "completed",
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Donor Appointments</h3>
        <div className="flex items-center gap-2">
          <Input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="w-[180px]" />
          <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-3.5 h-3.5" /></Button>
        </div>
      </div>

      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : appointments.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No appointments for this date</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Time</th><th className="px-3">Donor</th><th className="px-3">Blood Group</th><th className="px-3">Type</th><th className="px-3">Status</th><th className="px-3">Actions</th>
              </tr></thead>
              <tbody>
                {appointments.map((a: any) => (
                  <tr key={a.id} className="border-b last:border-0">
                    <td className="py-3 px-4">{a.appointment_time || "-"}</td>
                    <td className="px-3">
                      {a.donor_code ? (
                        <div><span className="font-medium">{a.first_name} {a.last_name}</span><div className="text-xs text-gray-500">{a.donor_code}</div></div>
                      ) : (
                        <div><span className="font-medium">{a.walk_in_name}</span><div className="text-xs text-gray-500">Walk-in</div></div>
                      )}
                    </td>
                    <td className="px-3">{a.blood_group_label || "-"}</td>
                    <td className="px-3 capitalize">{a.appointment_type.replace(/_/g, " ")}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + statusColor(a.status)}>{a.status.replace(/_/g, " ")}</Badge></td>
                    <td className="px-3">
                      {nextStatus[a.status] && (
                        <Button variant="outline" size="sm" className="text-xs capitalize" onClick={() => updateStatus(a.id, nextStatus[a.status])}>
                          {nextStatus[a.status].replace(/_/g, " ")}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// STAGE 3: COLLECTION & DONATION RECORDING
// ═══════════════════════════════════════════════════════════════════════

function CollectionDashboard() {
  const [stats, setStats] = useState<any>(null);

  useEffect(() => {
    apiFetch("/blood-bank/donations/stats").then(setStats).catch(() => {});
  }, []);

  if (!stats) return <div className="text-sm text-gray-500 py-8 text-center">Loading...</div>;

  const cards = [
    { label: "Donations Today", value: stats.today, color: "text-blue-700", bg: "bg-blue-50" },
    { label: "This Month", value: stats.this_month, color: "text-indigo-700", bg: "bg-indigo-50" },
    { label: "Completed", value: stats.completed, color: "text-green-700", bg: "bg-green-50" },
    { label: "Aborted", value: stats.aborted, color: "text-red-700", bg: "bg-red-50" },
    { label: "Adverse Reactions", value: stats.adverse_reactions, color: "text-amber-700", bg: "bg-amber-50" },
    { label: "Avg Volume (ml)", value: stats.avg_volume_ml, color: "text-violet-700", bg: "bg-violet-50" },
  ];

  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
      {cards.map((c) => (
        <Card key={c.label} className={c.bg + " border-0"}>
          <CardContent className="py-4 text-center">
            <div className={"text-2xl font-bold " + c.color}>{c.value}</div>
            <div className="text-xs text-gray-600 mt-1">{c.label}</div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function NewDonationForm({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState<any>({ donation_type: "whole_blood", bag_type: "triple", collection_site: "blood_bank", needle_gauge: 16, volume_collected_ml: 450 });
  const [donors, setDonors] = useState<any[]>([]);
  const [donorSearch, setDonorSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [eligibility, setEligibility] = useState<any>(null);

  const searchDonors = useCallback(() => {
    if (donorSearch.length < 2) return;
    apiFetch("/blood-bank/donors?search=" + encodeURIComponent(donorSearch) + "&status=active&limit=10")
      .then((d) => setDonors(d.donors))
      .catch(() => {});
  }, [donorSearch]);

  useEffect(() => {
    const t = setTimeout(searchDonors, 300);
    return () => clearTimeout(t);
  }, [searchDonors]);

  const selectDonor = async (donor: any) => {
    setForm((p: any) => ({ ...p, donor_id: donor.id }));
    setDonorSearch(donor.first_name + " " + donor.last_name + " (" + donor.donor_id + ")");
    setDonors([]);
    try {
      const elig = await apiFetch("/blood-bank/donors/" + donor.id + "/eligibility");
      setEligibility(elig);
    } catch { setEligibility(null); }
  };

  const set = (key: string, val: any) => setForm((p: any) => ({ ...p, [key]: val }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/donations", { method: "POST", body: JSON.stringify(form) });
      setMsg("Donation started successfully");
      setTimeout(onDone, 1000);
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}><ArrowLeft className="w-4 h-4 mr-1" /> Back</Button>
        <h3 className="text-lg font-semibold">Start New Donation</h3>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-sm">Donor Selection</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="relative">
            <Label className="text-xs">Search Donor *</Label>
            <Input value={donorSearch} onChange={(e) => setDonorSearch(e.target.value)} placeholder="Search by name, ID, or phone..." />
            {donors.length > 0 && (
              <div className="absolute z-10 mt-1 w-full bg-white border rounded shadow-lg max-h-40 overflow-auto">
                {donors.map((d: any) => (
                  <div key={d.id} className="px-3 py-2 hover:bg-gray-50 cursor-pointer text-sm flex justify-between" onClick={() => selectDonor(d)}>
                    <span>{d.first_name} {d.last_name} ({d.donor_id})</span>
                    {d.blood_group_label && <Badge className="bg-red-100 text-red-800 border-0 text-xs">{d.blood_group_label}</Badge>}
                  </div>
                ))}
              </div>
            )}
          </div>
          {eligibility && (
            <div className={"p-3 rounded text-sm " + (eligibility.eligible ? "bg-green-50 border border-green-200" : "bg-red-50 border border-red-200")}>
              <div className="font-medium">{eligibility.eligible ? "Eligible to donate" : "Not eligible"}</div>
              {eligibility.issues.length > 0 && (
                <ul className="mt-1 text-xs list-disc pl-4">
                  {eligibility.issues.map((i: string, idx: number) => <li key={idx}>{i}</li>)}
                </ul>
              )}
              <div className="text-xs mt-1 text-gray-500">Total donations: {eligibility.total_donations} | Last: {eligibility.last_donation_date ? new Date(eligibility.last_donation_date).toLocaleDateString() : "Never"}</div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Collection Details</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div>
            <Label className="text-xs">Donation Type</Label>
            <Select value={form.donation_type} onValueChange={(v) => set("donation_type", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="whole_blood">Whole Blood</SelectItem>
                <SelectItem value="single_donor_platelet">SDP (Platelet)</SelectItem>
                <SelectItem value="single_donor_plasma">SDP (Plasma)</SelectItem>
                <SelectItem value="double_red_cell">Double Red Cell</SelectItem>
                <SelectItem value="granulocyte_apheresis">Granulocyte Apheresis</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Collection Site</Label>
            <Select value={form.collection_site} onValueChange={(v) => set("collection_site", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="blood_bank">Blood Bank</SelectItem>
                <SelectItem value="camp">Camp</SelectItem>
                <SelectItem value="mobile_unit">Mobile Unit</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Bag Type</Label>
            <Select value={form.bag_type} onValueChange={(v) => set("bag_type", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="single">Single</SelectItem>
                <SelectItem value="double">Double</SelectItem>
                <SelectItem value="triple">Triple</SelectItem>
                <SelectItem value="quadruple">Quadruple</SelectItem>
                <SelectItem value="penta">Penta</SelectItem>
                <SelectItem value="apheresis_kit">Apheresis Kit</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Arm Used</Label>
            <Select value={form.arm_used || "none_selected"} onValueChange={(v) => set("arm_used", v === "none_selected" ? null : v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none_selected">Select</SelectItem>
                <SelectItem value="left">Left</SelectItem>
                <SelectItem value="right">Right</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">Primary Bag ID *</Label><Input value={form.primary_bag_id || ""} onChange={(e) => set("primary_bag_id", e.target.value)} placeholder="Bag barcode/ID" /></div>
          <div><Label className="text-xs">Bag Lot Number</Label><Input value={form.bag_lot_number || ""} onChange={(e) => set("bag_lot_number", e.target.value)} /></div>
          <div><Label className="text-xs">Bag Manufacturer</Label><Input value={form.bag_manufacturer || ""} onChange={(e) => set("bag_manufacturer", e.target.value)} /></div>
          <div><Label className="text-xs">Needle Gauge</Label><Input type="number" value={form.needle_gauge} onChange={(e) => set("needle_gauge", parseInt(e.target.value) || 16)} /></div>
          <div><Label className="text-xs">Volume (ml)</Label><Input type="number" value={form.volume_collected_ml} onChange={(e) => set("volume_collected_ml", parseInt(e.target.value) || 450)} /></div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Pre-Donation Vitals</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div><Label className="text-xs">BP Systolic</Label><Input type="number" value={form.pre_donation_bp_systolic || ""} onChange={(e) => set("pre_donation_bp_systolic", parseInt(e.target.value) || null)} /></div>
          <div><Label className="text-xs">BP Diastolic</Label><Input type="number" value={form.pre_donation_bp_diastolic || ""} onChange={(e) => set("pre_donation_bp_diastolic", parseInt(e.target.value) || null)} /></div>
          <div><Label className="text-xs">Pulse</Label><Input type="number" value={form.pre_donation_pulse || ""} onChange={(e) => set("pre_donation_pulse", parseInt(e.target.value) || null)} /></div>
          <div><Label className="text-xs">Temp (C)</Label><Input type="number" step="0.1" value={form.pre_donation_temp || ""} onChange={(e) => set("pre_donation_temp", parseFloat(e.target.value) || null)} /></div>
          <div><Label className="text-xs">Hemoglobin (g/dL)</Label><Input type="number" step="0.1" value={form.pre_donation_hb || ""} onChange={(e) => set("pre_donation_hb", parseFloat(e.target.value) || null)} /></div>
        </CardContent>
      </Card>

      {msg && <div className={"p-3 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}

      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={saving || (eligibility && !eligibility.eligible)}>
          <Heart className="w-4 h-4 mr-2" /> {saving ? "Starting..." : "Start Donation"}
        </Button>
      </div>
    </div>
  );
}

function DonationDetail({ donationId, onBack }: { donationId: number; onBack: () => void }) {
  const [donation, setDonation] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [completeForm, setCompleteForm] = useState<any>({});
  const [abortReason, setAbortReason] = useState("");
  const [showComplete, setShowComplete] = useState(false);
  const [showAbort, setShowAbort] = useState(false);
  const [actionMsg, setActionMsg] = useState("");

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/donations/" + donationId)
      .then(setDonation)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [donationId]);

  useEffect(() => { load(); }, [load]);

  const completeDonation = async () => {
    setActionMsg("");
    try {
      await apiFetch("/blood-bank/donations/" + donationId + "/complete", {
        method: "PUT",
        body: JSON.stringify(completeForm),
      });
      setActionMsg("Donation completed successfully");
      setShowComplete(false);
      load();
    } catch (err: any) {
      setActionMsg("Error: " + err.message);
    }
  };

  const abortDonation = async () => {
    if (!abortReason) { setActionMsg("Error: Please enter abort reason"); return; }
    setActionMsg("");
    try {
      await apiFetch("/blood-bank/donations/" + donationId + "/abort", {
        method: "PUT",
        body: JSON.stringify({ discard_reason: abortReason }),
      });
      setActionMsg("Donation aborted");
      setShowAbort(false);
      load();
    } catch (err: any) {
      setActionMsg("Error: " + err.message);
    }
  };

  if (loading) return <div className="text-sm text-gray-500 py-8 text-center">Loading...</div>;
  if (!donation) return <div className="text-sm text-red-500 py-8 text-center">Donation not found</div>;

  const statusColor = (s: string) => {
    if (s === "completed") return "bg-green-100 text-green-800";
    if (s === "in_progress") return "bg-blue-100 text-blue-800";
    if (s === "aborted" || s === "discarded") return "bg-red-100 text-red-800";
    return "bg-gray-100 text-gray-800";
  };

  const cSet = (k: string, v: any) => setCompleteForm((p: any) => ({ ...p, [k]: v }));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="w-4 h-4 mr-1" /> Back</Button>
        <h3 className="text-lg font-semibold">Donation: {donation.donation_number}</h3>
        <Badge className={"text-xs border-0 " + statusColor(donation.status)}>{donation.status.replace(/_/g, " ")}</Badge>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Donor</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <div className="font-medium">{donation.first_name} {donation.last_name}</div>
            <div className="text-xs text-gray-500">{donation.donor_code}</div>
            {donation.blood_group_label && <Badge className="bg-red-100 text-red-800 border-0 text-xs">{donation.blood_group_label}</Badge>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Collection Info</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <div><span className="text-gray-500">Type:</span> <span className="capitalize">{donation.donation_type.replace(/_/g, " ")}</span></div>
            <div><span className="text-gray-500">Site:</span> <span className="capitalize">{donation.collection_site.replace(/_/g, " ")}</span></div>
            <div><span className="text-gray-500">Bag:</span> {donation.primary_bag_id} ({donation.bag_type})</div>
            <div><span className="text-gray-500">Volume:</span> {donation.volume_collected_ml} ml</div>
            {donation.arm_used && <div><span className="text-gray-500">Arm:</span> <span className="capitalize">{donation.arm_used}</span></div>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Pre-Donation Vitals</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <div><span className="text-gray-500">BP:</span> {donation.pre_donation_bp_systolic ? donation.pre_donation_bp_systolic + "/" + donation.pre_donation_bp_diastolic + " mmHg" : "N/A"}</div>
            <div><span className="text-gray-500">Pulse:</span> {donation.pre_donation_pulse ? donation.pre_donation_pulse + " bpm" : "N/A"}</div>
            <div><span className="text-gray-500">Temp:</span> {donation.pre_donation_temp ? donation.pre_donation_temp + " C" : "N/A"}</div>
            <div><span className="text-gray-500">Hb:</span> {donation.pre_donation_hb ? donation.pre_donation_hb + " g/dL" : "N/A"}</div>
          </CardContent>
        </Card>
      </div>

      {donation.status === "in_progress" && (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => setShowComplete(true)} className="bg-green-600 hover:bg-green-700">
            <CheckCircle2 className="w-4 h-4 mr-1" /> Complete Donation
          </Button>
          <Button size="sm" variant="destructive" onClick={() => setShowAbort(true)}>
            <XCircle className="w-4 h-4 mr-1" /> Abort
          </Button>
        </div>
      )}

      {showComplete && (
        <Card className="border-green-200">
          <CardHeader><CardTitle className="text-sm">Complete Donation</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div><Label className="text-xs">Final Volume (ml)</Label><Input type="number" value={completeForm.volume_collected_ml || ""} onChange={(e) => cSet("volume_collected_ml", parseInt(e.target.value) || null)} placeholder="450" /></div>
              <div><Label className="text-xs">Duration (min)</Label><Input type="number" value={completeForm.collection_duration_min || ""} onChange={(e) => cSet("collection_duration_min", parseInt(e.target.value) || null)} /></div>
              <div><Label className="text-xs">Post BP Systolic</Label><Input type="number" value={completeForm.post_donation_bp_systolic || ""} onChange={(e) => cSet("post_donation_bp_systolic", parseInt(e.target.value) || null)} /></div>
              <div><Label className="text-xs">Post BP Diastolic</Label><Input type="number" value={completeForm.post_donation_bp_diastolic || ""} onChange={(e) => cSet("post_donation_bp_diastolic", parseInt(e.target.value) || null)} /></div>
              <div><Label className="text-xs">Post Pulse</Label><Input type="number" value={completeForm.post_donation_pulse || ""} onChange={(e) => cSet("post_donation_pulse", parseInt(e.target.value) || null)} /></div>
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={completeForm.adverse_reaction || false} onCheckedChange={(v) => cSet("adverse_reaction", v)} />
              <Label className="text-sm">Adverse reaction occurred</Label>
            </div>
            {completeForm.adverse_reaction && (
              <div className="grid grid-cols-2 gap-3 p-3 bg-red-50 rounded">
                <div>
                  <Label className="text-xs">Reaction Type</Label>
                  <Select value={completeForm.reaction_type || "none_selected"} onValueChange={(v) => cSet("reaction_type", v === "none_selected" ? null : v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none_selected">Select</SelectItem>
                      <SelectItem value="vasovagal_mild">Vasovagal - Mild</SelectItem>
                      <SelectItem value="vasovagal_moderate">Vasovagal - Moderate</SelectItem>
                      <SelectItem value="vasovagal_severe">Vasovagal - Severe</SelectItem>
                      <SelectItem value="hematoma">Hematoma</SelectItem>
                      <SelectItem value="nerve_injury">Nerve Injury</SelectItem>
                      <SelectItem value="arterial_puncture">Arterial Puncture</SelectItem>
                      <SelectItem value="delayed_faint">Delayed Faint</SelectItem>
                      <SelectItem value="allergic">Allergic</SelectItem>
                      <SelectItem value="other">Other</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div><Label className="text-xs">Details</Label><Input value={completeForm.reaction_details || ""} onChange={(e) => cSet("reaction_details", e.target.value)} /></div>
              </div>
            )}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowComplete(false)}>Cancel</Button>
              <Button size="sm" className="bg-green-600 hover:bg-green-700" onClick={completeDonation}>Confirm Complete</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {showAbort && (
        <Card className="border-red-200">
          <CardHeader><CardTitle className="text-sm">Abort Donation</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div><Label className="text-xs">Reason for Abort *</Label><Textarea value={abortReason} onChange={(e) => setAbortReason(e.target.value)} rows={2} /></div>
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowAbort(false)}>Cancel</Button>
              <Button size="sm" variant="destructive" onClick={abortDonation}>Confirm Abort</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {actionMsg && <div className={"p-2 rounded text-sm " + (actionMsg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{actionMsg}</div>}

      {donation.bags && donation.bags.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-sm">Blood Bags</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500">
                <th className="py-2 pr-3">Bag Number</th><th className="pr-3">Type</th><th className="pr-3">Component</th><th className="pr-3">Blood Group</th><th className="pr-3">Volume</th><th className="pr-3">Status</th><th>TTI</th>
              </tr></thead>
              <tbody>
                {donation.bags.map((b: any) => (
                  <tr key={b.id} className="border-b last:border-0">
                    <td className="py-2 pr-3 font-mono text-xs">{b.bag_number}</td>
                    <td className="pr-3 capitalize">{b.bag_type.replace(/_/g, " ")}</td>
                    <td className="pr-3">{b.component_name || "Whole Blood"}</td>
                    <td className="pr-3">{b.blood_group_label || "-"}</td>
                    <td className="pr-3">{b.volume_ml ? b.volume_ml + " ml" : "-"}</td>
                    <td className="pr-3"><Badge variant="outline" className="text-xs capitalize">{b.processing_status.replace(/_/g, " ")}</Badge></td>
                    <td><Badge variant={b.tti_status === "non_reactive" ? "default" : b.tti_status === "reactive" ? "destructive" : "secondary"} className="text-xs capitalize">{b.tti_status.replace(/_/g, " ")}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {donation.adverse_reaction && donation.reactions && donation.reactions.length > 0 && (
        <Card className="border-amber-200">
          <CardHeader><CardTitle className="text-sm">Adverse Reactions</CardTitle></CardHeader>
          <CardContent>
            {donation.reactions.map((r: any) => (
              <div key={r.id} className="text-sm space-y-1 p-2 bg-amber-50 rounded mb-2">
                <div className="flex gap-2">
                  <Badge variant="destructive" className="text-xs capitalize">{r.reaction_severity}</Badge>
                  <span className="capitalize">{r.reaction_type.replace(/_/g, " ")}</span>
                </div>
                {r.symptoms && <div className="text-xs text-gray-600">{r.symptoms}</div>}
                {r.intervention && <div className="text-xs"><span className="text-gray-500">Intervention:</span> {r.intervention}</div>}
                {r.outcome && <div className="text-xs"><span className="text-gray-500">Outcome:</span> <span className="capitalize">{r.outcome}</span></div>}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function DonationsList() {
  const [donations, setDonations] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedDonation, setSelectedDonation] = useState<number | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (statusFilter !== "all") params.set("status", statusFilter);
    params.set("page", String(page));
    apiFetch("/blood-bank/donations?" + params.toString())
      .then((d) => { setDonations(d.donations); setTotal(d.total); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [statusFilter, page]);

  useEffect(() => { load(); }, [load]);

  if (selectedDonation !== null) {
    return <DonationDetail donationId={selectedDonation} onBack={() => { setSelectedDonation(null); load(); }} />;
  }
  if (showNew) {
    return <NewDonationForm onDone={() => { setShowNew(false); load(); }} />;
  }

  const totalPages = Math.ceil(total / 20);
  const statusColor = (s: string) => {
    if (s === "completed") return "bg-green-100 text-green-800";
    if (s === "in_progress") return "bg-blue-100 text-blue-800";
    if (s === "aborted" || s === "discarded") return "bg-red-100 text-red-800";
    return "bg-gray-100 text-gray-800";
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(1); }}>
          <SelectTrigger className="w-[150px]"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="in_progress">In Progress</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
            <SelectItem value="aborted">Aborted</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex-1" />
        <Button onClick={() => setShowNew(true)}><Plus className="w-4 h-4 mr-2" /> New Donation</Button>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
          ) : donations.length === 0 ? (
            <div className="py-8 text-center text-sm text-gray-400">No donations recorded</div>
          ) : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Donation #</th>
                <th className="px-3">Donor</th>
                <th className="px-3">Blood Group</th>
                <th className="px-3">Type</th>
                <th className="px-3">Volume</th>
                <th className="px-3">Date</th>
                <th className="px-3">Status</th>
                <th className="px-3">Actions</th>
              </tr></thead>
              <tbody>
                {donations.map((d: any) => (
                  <tr key={d.id} className="border-b last:border-0 hover:bg-gray-50 cursor-pointer" onClick={() => setSelectedDonation(d.id)}>
                    <td className="py-3 px-4 font-mono text-xs">{d.donation_number}</td>
                    <td className="px-3">{d.first_name} {d.last_name}</td>
                    <td className="px-3">{d.blood_group_label ? <Badge className="bg-red-100 text-red-800 border-0 text-xs">{d.blood_group_label}</Badge> : "-"}</td>
                    <td className="px-3 capitalize text-xs">{d.donation_type.replace(/_/g, " ")}</td>
                    <td className="px-3">{d.volume_collected_ml} ml</td>
                    <td className="px-3">{new Date(d.donation_date).toLocaleDateString()}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + statusColor(d.status)}>{d.status.replace(/_/g, " ")}</Badge></td>
                    <td className="px-3"><Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); setSelectedDonation(d.id); }}><Eye className="w-4 h-4" /></Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {totalPages > 1 && (
        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-500">{total} donations total</span>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft className="w-4 h-4" /></Button>
            <span className="text-xs px-2">Page {page} of {totalPages}</span>
            <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage(page + 1)}><ChevronRight className="w-4 h-4" /></Button>
          </div>
        </div>
      )}
    </div>
  );
}

function BloodBagInventory() {
  const [bags, setBags] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("all");
  const [ttiFilter, setTtiFilter] = useState("all");
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (ttiFilter !== "all") params.set("tti_status", ttiFilter);
    params.set("page", String(page));
    apiFetch("/blood-bank/bags?" + params.toString())
      .then((d) => { setBags(d.bags); setTotal(d.total); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [statusFilter, ttiFilter, page]);

  useEffect(() => { load(); }, [load]);

  const totalPages = Math.ceil(total / 20);

  const statusColor = (s: string) => {
    if (s === "released") return "bg-green-100 text-green-800";
    if (s === "processed") return "bg-blue-100 text-blue-800";
    if (s === "quarantine") return "bg-amber-100 text-amber-800";
    if (s === "discarded" || s === "expired") return "bg-red-100 text-red-800";
    return "bg-gray-100 text-gray-800";
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-semibold">Blood Bag Inventory</h3>
        <div className="flex-1" />
        <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(1); }}>
          <SelectTrigger className="w-[150px]"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="unprocessed">Unprocessed</SelectItem>
            <SelectItem value="processing">Processing</SelectItem>
            <SelectItem value="processed">Processed</SelectItem>
            <SelectItem value="quarantine">Quarantine</SelectItem>
            <SelectItem value="released">Released</SelectItem>
            <SelectItem value="discarded">Discarded</SelectItem>
          </SelectContent>
        </Select>
        <Select value={ttiFilter} onValueChange={(v) => { setTtiFilter(v); setPage(1); }}>
          <SelectTrigger className="w-[150px]"><SelectValue placeholder="TTI" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All TTI</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="non_reactive">Non-Reactive</SelectItem>
            <SelectItem value="reactive">Reactive</SelectItem>
            <SelectItem value="indeterminate">Indeterminate</SelectItem>
          </SelectContent>
        </Select>
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-3.5 h-3.5" /></Button>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
          ) : bags.length === 0 ? (
            <div className="py-8 text-center text-sm text-gray-400">No blood bags found</div>
          ) : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Bag #</th>
                <th className="px-3">Donation #</th>
                <th className="px-3">Component</th>
                <th className="px-3">Blood Group</th>
                <th className="px-3">Volume</th>
                <th className="px-3">Status</th>
                <th className="px-3">TTI</th>
                <th className="px-3">Donor</th>
              </tr></thead>
              <tbody>
                {bags.map((b: any) => (
                  <tr key={b.id} className="border-b last:border-0">
                    <td className="py-3 px-4 font-mono text-xs">{b.bag_number}</td>
                    <td className="px-3 font-mono text-xs">{b.donation_number}</td>
                    <td className="px-3">{b.component_name || "Whole Blood"}</td>
                    <td className="px-3">{b.blood_group_label ? <Badge className="bg-red-100 text-red-800 border-0 text-xs">{b.blood_group_label}</Badge> : "-"}</td>
                    <td className="px-3">{b.volume_ml ? b.volume_ml + " ml" : "-"}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + statusColor(b.processing_status)}>{b.processing_status.replace(/_/g, " ")}</Badge></td>
                    <td className="px-3"><Badge variant={b.tti_status === "non_reactive" ? "default" : b.tti_status === "reactive" ? "destructive" : "secondary"} className="text-xs capitalize">{b.tti_status.replace(/_/g, " ")}</Badge></td>
                    <td className="px-3 text-xs">{b.donor_first_name ? b.donor_first_name + " " + b.donor_last_name : "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {totalPages > 1 && (
        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-500">{total} bags total</span>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft className="w-4 h-4" /></Button>
            <span className="text-xs px-2">Page {page} of {totalPages}</span>
            <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage(page + 1)}><ChevronRight className="w-4 h-4" /></Button>
          </div>
        </div>
      )}
    </div>
  );
}

function AdverseReactionsLog() {
  const [reactions, setReactions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch("/blood-bank/adverse-reactions")
      .then(setReactions)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const severityColor = (s: string) => {
    if (s === "severe" || s === "life_threatening") return "bg-red-100 text-red-800";
    if (s === "moderate") return "bg-amber-100 text-amber-800";
    return "bg-yellow-100 text-yellow-800";
  };

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold">Adverse Reactions Log</h3>
      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : reactions.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No adverse reactions recorded</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Time</th><th className="px-3">Donor</th><th className="px-3">Donation</th><th className="px-3">Severity</th><th className="px-3">Type</th><th className="px-3">Outcome</th>
              </tr></thead>
              <tbody>
                {reactions.map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="py-3 px-4">{new Date(r.reaction_time).toLocaleString()}</td>
                    <td className="px-3">{r.first_name} {r.last_name}<div className="text-xs text-gray-500">{r.donor_code}</div></td>
                    <td className="px-3 font-mono text-xs">{r.donation_number}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + severityColor(r.reaction_severity)}>{r.reaction_severity}</Badge></td>
                    <td className="px-3 capitalize">{r.reaction_type.replace(/_/g, " ")}</td>
                    <td className="px-3 capitalize">{r.outcome || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// STAGE 4: COMPONENT SEPARATION & PROCESSING
// ═══════════════════════════════════════════════════════════════════════

function ComponentSeparation() {
  const [records, setRecords] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ separation_method: "centrifugation" });
  const [bags, setBags] = useState<any[]>([]);
  const [components, setComponents] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/component-separation")
      .then(setRecords)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    apiFetch("/blood-bank/bags?status=unprocessed&limit=50").then((d) => setBags(d.bags)).catch(() => {});
    apiFetch("/blood-bank/components").then(setComponents).catch(() => {});
  }, []);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const startSeparation = async () => {
    setSaving(true);
    setMsg("");
    try {
      const selectedBag = bags.find((b: any) => b.id === form.source_bag_id);
      await apiFetch("/blood-bank/component-separation", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          donation_id: selectedBag?.donation_id || form.donation_id,
        }),
      });
      setMsg("Separation started");
      setShowForm(false);
      setForm({ separation_method: "centrifugation" });
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const completeSeparation = async (id: number) => {
    try {
      await apiFetch("/blood-bank/component-separation/" + id + "/complete", { method: "PUT", body: JSON.stringify({ produced_bags: [] }) });
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    }
  };

  const statusColor = (s: string) => {
    if (s === "completed") return "bg-green-100 text-green-800";
    if (s === "in_progress") return "bg-blue-100 text-blue-800";
    if (s === "failed") return "bg-red-100 text-red-800";
    return "bg-gray-100 text-gray-800";
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Component Separation</h3>
        <Button size="sm" onClick={() => setShowForm(!showForm)}><Plus className="w-4 h-4 mr-1" /> New Separation</Button>
      </div>

      {showForm && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Source Bag *</Label>
                <Select value={form.source_bag_id ? String(form.source_bag_id) : "none_selected"} onValueChange={(v) => set("source_bag_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue placeholder="Select bag" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select bag</SelectItem>
                    {bags.map((b: any) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.bag_number} - {b.blood_group_label || "Unknown"}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Method</Label>
                <Select value={form.separation_method} onValueChange={(v) => set("separation_method", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="centrifugation">Centrifugation</SelectItem>
                    <SelectItem value="apheresis">Apheresis</SelectItem>
                    <SelectItem value="filtration">Filtration</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Centrifuge Type</Label>
                <Select value={form.centrifuge_type || "none_selected"} onValueChange={(v) => set("centrifuge_type", v === "none_selected" ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    <SelectItem value="heavy_spin">Heavy Spin</SelectItem>
                    <SelectItem value="light_spin">Light Spin</SelectItem>
                    <SelectItem value="double_spin">Double Spin</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Speed (RPM)</Label><Input type="number" value={form.centrifuge_speed_rpm || ""} onChange={(e) => set("centrifuge_speed_rpm", parseInt(e.target.value) || null)} /></div>
              <div><Label className="text-xs">Duration (min)</Label><Input type="number" value={form.centrifuge_duration_min || ""} onChange={(e) => set("centrifuge_duration_min", parseInt(e.target.value) || null)} /></div>
              <div><Label className="text-xs">Temp (C)</Label><Input type="number" step="0.1" value={form.centrifuge_temperature || ""} onChange={(e) => set("centrifuge_temperature", parseFloat(e.target.value) || null)} /></div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button size="sm" onClick={startSeparation} disabled={saving || !form.source_bag_id}><Save className="w-4 h-4 mr-1" /> Start</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : records.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No separation records</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Date</th><th className="px-3">Donation</th><th className="px-3">Source Bag</th><th className="px-3">Donor</th><th className="px-3">Method</th><th className="px-3">Components</th><th className="px-3">Status</th>
              </tr></thead>
              <tbody>
                {records.map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="py-3 px-4">{new Date(r.separation_date).toLocaleDateString()}</td>
                    <td className="px-3 font-mono text-xs">{r.donation_number}</td>
                    <td className="px-3 font-mono text-xs">{r.source_bag_number}</td>
                    <td className="px-3">{r.first_name} {r.last_name}</td>
                    <td className="px-3 capitalize">{r.separation_method}</td>
                    <td className="px-3">{r.components_produced}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + statusColor(r.separation_status)}>{r.separation_status.replace(/_/g, " ")}</Badge></td>
                    <td className="px-3">
                      {r.separation_status === "in_progress" && (
                        <Button variant="outline" size="sm" className="text-xs h-7" onClick={() => completeSeparation(r.id)}>Complete</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ComponentProcessing() {
  const [records, setRecords] = useState<any[]>([]);
  const [bags, setBags] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/component-processing")
      .then(setRecords)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    apiFetch("/blood-bank/bags?limit=100").then((d) => setBags(d.bags)).catch(() => {});
  }, []);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/component-processing", { method: "POST", body: JSON.stringify(form) });
      setMsg("Processing started");
      setShowForm(false);
      setForm({});
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const completeProcessing = async (id: number) => {
    try {
      await apiFetch("/blood-bank/component-processing/" + id + "/complete", { method: "PUT", body: JSON.stringify({}) });
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    }
  };

  const statusColor = (s: string) => {
    if (s === "completed") return "bg-green-100 text-green-800";
    if (s === "in_progress") return "bg-blue-100 text-blue-800";
    if (s === "failed") return "bg-red-100 text-red-800";
    return "bg-gray-100 text-gray-800";
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Component Processing</h3>
        <Button size="sm" onClick={() => setShowForm(!showForm)}><Plus className="w-4 h-4 mr-1" /> New Processing</Button>
      </div>

      {showForm && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Blood Bag *</Label>
                <Select value={form.bag_id ? String(form.bag_id) : "none_selected"} onValueChange={(v) => set("bag_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue placeholder="Select bag" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    {bags.map((b: any) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.bag_number} - {b.component_name || "Whole Blood"}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Processing Type *</Label>
                <Select value={form.processing_type || "none_selected"} onValueChange={(v) => set("processing_type", v === "none_selected" ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    <SelectItem value="leukoreduction">Leukoreduction</SelectItem>
                    <SelectItem value="irradiation">Irradiation</SelectItem>
                    <SelectItem value="washing">Washing</SelectItem>
                    <SelectItem value="volume_reduction">Volume Reduction</SelectItem>
                    <SelectItem value="pathogen_inactivation">Pathogen Inactivation</SelectItem>
                    <SelectItem value="freezing">Freezing</SelectItem>
                    <SelectItem value="thawing">Thawing</SelectItem>
                    <SelectItem value="pooling">Pooling</SelectItem>
                    <SelectItem value="aliquoting">Aliquoting</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Equipment Used</Label><Input value={form.equipment_used || ""} onChange={(e) => set("equipment_used", e.target.value)} /></div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button size="sm" onClick={handleSave} disabled={saving || !form.bag_id || !form.processing_type}><Save className="w-4 h-4 mr-1" /> Start</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : records.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No processing records</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Date</th><th className="px-3">Bag</th><th className="px-3">Component</th><th className="px-3">Type</th><th className="px-3">Equipment</th><th className="px-3">Status</th><th className="px-3">Action</th>
              </tr></thead>
              <tbody>
                {records.map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="py-3 px-4 text-xs">{new Date(r.processing_date || r.created_at).toLocaleDateString()}</td>
                    <td className="px-3 font-mono text-xs">{r.bag_number}</td>
                    <td className="px-3 text-xs">{r.component_name || "-"}</td>
                    <td className="px-3 capitalize text-xs">{r.processing_type.replace(/_/g, " ")}</td>
                    <td className="px-3 text-xs">{r.equipment_used || "-"}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + statusColor(r.processing_status)}>{r.processing_status.replace(/_/g, " ")}</Badge></td>
                    <td className="px-3">
                      {r.processing_status === "in_progress" && (
                        <Button variant="outline" size="sm" className="text-xs h-7" onClick={() => completeProcessing(r.id)}>Complete</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function QualityControl() {
  const [bags, setBags] = useState<any[]>([]);
  const [selectedBag, setSelectedBag] = useState<number | null>(null);
  const [qcRecords, setQcRecords] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ result: "pending" });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    apiFetch("/blood-bank/bags?limit=50").then((d) => setBags(d.bags)).catch(() => {});
  }, []);

  useEffect(() => {
    if (selectedBag) {
      apiFetch("/blood-bank/quality-control/" + selectedBag).then(setQcRecords).catch(() => {});
    }
  }, [selectedBag]);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/quality-control", {
        method: "POST",
        body: JSON.stringify({ ...form, bag_id: selectedBag }),
      });
      setMsg("QC record saved");
      setShowForm(false);
      setForm({ result: "pending" });
      if (selectedBag) {
        apiFetch("/blood-bank/quality-control/" + selectedBag).then(setQcRecords).catch(() => {});
      }
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const resultColor = (r: string) => {
    if (r === "pass") return "bg-green-100 text-green-800";
    if (r === "fail") return "bg-red-100 text-red-800";
    if (r === "borderline") return "bg-amber-100 text-amber-800";
    return "bg-gray-100 text-gray-800";
  };

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold">Quality Control</h3>
      <div className="flex gap-3 items-end">
        <div className="flex-1">
          <Label className="text-xs">Select Blood Bag</Label>
          <Select value={selectedBag ? String(selectedBag) : "none_selected"} onValueChange={(v) => setSelectedBag(v === "none_selected" ? null : parseInt(v))}>
            <SelectTrigger><SelectValue placeholder="Select bag" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none_selected">Select a bag</SelectItem>
              {bags.map((b: any) => (
                <SelectItem key={b.id} value={String(b.id)}>{b.bag_number} - {b.component_name || "Whole Blood"} {b.blood_group_label ? "(" + b.blood_group_label + ")" : ""}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {selectedBag && (
          <Button size="sm" onClick={() => setShowForm(true)}><Plus className="w-4 h-4 mr-1" /> Add QC Test</Button>
        )}
      </div>

      {showForm && selectedBag && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <Label className="text-xs">QC Type *</Label>
                <Select value={form.qc_type || "none_selected"} onValueChange={(v) => set("qc_type", v === "none_selected" ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    <SelectItem value="volume">Volume</SelectItem>
                    <SelectItem value="hemoglobin">Hemoglobin</SelectItem>
                    <SelectItem value="platelet_count">Platelet Count</SelectItem>
                    <SelectItem value="wbc_count">WBC Count</SelectItem>
                    <SelectItem value="hematocrit">Hematocrit</SelectItem>
                    <SelectItem value="ph">pH</SelectItem>
                    <SelectItem value="swirl_test">Swirl Test</SelectItem>
                    <SelectItem value="sterility">Sterility</SelectItem>
                    <SelectItem value="visual_inspection">Visual Inspection</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Expected Value</Label><Input value={form.expected_value || ""} onChange={(e) => set("expected_value", e.target.value)} /></div>
              <div><Label className="text-xs">Observed Value</Label><Input value={form.observed_value || ""} onChange={(e) => set("observed_value", e.target.value)} /></div>
              <div><Label className="text-xs">Unit</Label><Input value={form.unit || ""} onChange={(e) => set("unit", e.target.value)} placeholder="ml, g/dL, etc." /></div>
              <div>
                <Label className="text-xs">Result</Label>
                <Select value={form.result} onValueChange={(v) => set("result", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="pass">Pass</SelectItem>
                    <SelectItem value="fail">Fail</SelectItem>
                    <SelectItem value="borderline">Borderline</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="md:col-span-3"><Label className="text-xs">Remarks</Label><Input value={form.remarks || ""} onChange={(e) => set("remarks", e.target.value)} /></div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button size="sm" onClick={handleSave} disabled={saving || !form.qc_type}><Save className="w-4 h-4 mr-1" /> Save</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {selectedBag && qcRecords.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Date</th><th className="px-3">Type</th><th className="px-3">Expected</th><th className="px-3">Observed</th><th className="px-3">Unit</th><th className="px-3">Result</th><th className="px-3">Remarks</th>
              </tr></thead>
              <tbody>
                {qcRecords.map((q: any) => (
                  <tr key={q.id} className="border-b last:border-0">
                    <td className="py-3 px-4">{new Date(q.sample_date).toLocaleDateString()}</td>
                    <td className="px-3 capitalize">{q.qc_type.replace(/_/g, " ")}</td>
                    <td className="px-3">{q.expected_value || "-"}</td>
                    <td className="px-3">{q.observed_value || "-"}</td>
                    <td className="px-3">{q.unit || "-"}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + resultColor(q.result)}>{q.result}</Badge></td>
                    <td className="px-3 text-xs">{q.remarks || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {selectedBag && qcRecords.length === 0 && (
        <Card><CardContent className="py-6 text-center text-sm text-gray-400">No QC records for this bag</CardContent></Card>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// STAGE 5: TTI TESTING & BLOOD GROUPING
// ═══════════════════════════════════════════════════════════════════════

function TTITesting() {
  const [summary, setSummary] = useState<any>(null);
  const [bags, setBags] = useState<any[]>([]);
  const [selectedBag, setSelectedBag] = useState<number | null>(null);
  const [ttiResults, setTtiResults] = useState<any[]>([]);
  const [ttiTests, setTtiTests] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ result: "pending" });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [selectedBagInfo, setSelectedBagInfo] = useState<any>(null);

  useEffect(() => {
    apiFetch("/blood-bank/tti-results-summary").then(setSummary).catch(() => {});
    apiFetch("/blood-bank/bags?limit=100").then((d) => setBags(d.bags)).catch(() => {});
    apiFetch("/blood-bank/tti-tests").then(setTtiTests).catch(() => {});
  }, []);

  useEffect(() => {
    if (selectedBag) {
      apiFetch("/blood-bank/tti-results/" + selectedBag).then(setTtiResults).catch(() => {});
      const info = bags.find((b: any) => b.id === selectedBag);
      setSelectedBagInfo(info || null);
    }
  }, [selectedBag, bags]);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      const bagInfo = bags.find((b: any) => b.id === selectedBag);
      await apiFetch("/blood-bank/tti-results", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          bag_id: selectedBag,
          donation_id: bagInfo?.donation_id,
          donor_id: bagInfo?.donor_id,
        }),
      });
      setMsg("TTI result saved");
      setShowForm(false);
      setForm({ result: "pending" });
      if (selectedBag) apiFetch("/blood-bank/tti-results/" + selectedBag).then(setTtiResults).catch(() => {});
      apiFetch("/blood-bank/tti-results-summary").then(setSummary).catch(() => {});
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const resultColor = (r: string) => {
    if (r === "non_reactive") return "bg-green-100 text-green-800";
    if (r === "reactive") return "bg-red-100 text-red-800";
    if (r === "indeterminate") return "bg-amber-100 text-amber-800";
    return "bg-gray-100 text-gray-800";
  };

  return (
    <div className="space-y-4">
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Card className="bg-gray-50 border-0"><CardContent className="py-3 text-center"><div className="text-xl font-bold text-gray-700">{summary.pending}</div><div className="text-xs text-gray-500">Pending</div></CardContent></Card>
          <Card className="bg-blue-50 border-0"><CardContent className="py-3 text-center"><div className="text-xl font-bold text-blue-700">{summary.in_progress}</div><div className="text-xs text-gray-500">In Progress</div></CardContent></Card>
          <Card className="bg-green-50 border-0"><CardContent className="py-3 text-center"><div className="text-xl font-bold text-green-700">{summary.non_reactive}</div><div className="text-xs text-gray-500">Non-Reactive</div></CardContent></Card>
          <Card className="bg-red-50 border-0"><CardContent className="py-3 text-center"><div className="text-xl font-bold text-red-700">{summary.reactive}</div><div className="text-xs text-gray-500">Reactive</div></CardContent></Card>
        </div>
      )}

      <div className="flex gap-3 items-end">
        <div className="flex-1">
          <Label className="text-xs">Select Blood Bag for TTI Testing</Label>
          <Select value={selectedBag ? String(selectedBag) : "none_selected"} onValueChange={(v) => setSelectedBag(v === "none_selected" ? null : parseInt(v))}>
            <SelectTrigger><SelectValue placeholder="Select bag" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none_selected">Select a bag</SelectItem>
              {bags.map((b: any) => (
                <SelectItem key={b.id} value={String(b.id)}>
                  {b.bag_number} - {b.blood_group_label || "?"} [{b.tti_status}]
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {selectedBag && <Button size="sm" onClick={() => setShowForm(true)}><Plus className="w-4 h-4 mr-1" /> Add Result</Button>}
      </div>

      {showForm && selectedBag && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <Label className="text-xs">TTI Test *</Label>
                <Select value={form.tti_test_id ? String(form.tti_test_id) : "none_selected"} onValueChange={(v) => set("tti_test_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select test</SelectItem>
                    {ttiTests.map((t: any) => (
                      <SelectItem key={t.id} value={String(t.id)}>{t.test_name} {t.is_mandatory ? "(M)" : "(O)"}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Method</Label>
                <Select value={form.test_method || "none_selected"} onValueChange={(v) => set("test_method", v === "none_selected" ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    <SelectItem value="elisa">ELISA</SelectItem>
                    <SelectItem value="rapid">Rapid</SelectItem>
                    <SelectItem value="nat">NAT</SelectItem>
                    <SelectItem value="clia">CLIA</SelectItem>
                    <SelectItem value="chemiluminescence">Chemiluminescence</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Result *</Label>
                <Select value={form.result} onValueChange={(v) => set("result", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="non_reactive">Non-Reactive</SelectItem>
                    <SelectItem value="reactive">Reactive</SelectItem>
                    <SelectItem value="indeterminate">Indeterminate</SelectItem>
                    <SelectItem value="invalid">Invalid</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Sample ID</Label><Input value={form.sample_id || ""} onChange={(e) => set("sample_id", e.target.value)} /></div>
              <div><Label className="text-xs">Kit Name</Label><Input value={form.kit_name || ""} onChange={(e) => set("kit_name", e.target.value)} /></div>
              <div><Label className="text-xs">Kit Lot #</Label><Input value={form.kit_lot_number || ""} onChange={(e) => set("kit_lot_number", e.target.value)} /></div>
              <div><Label className="text-xs">OD Value</Label><Input type="number" step="0.001" value={form.optical_density || ""} onChange={(e) => set("optical_density", parseFloat(e.target.value) || null)} /></div>
              <div><Label className="text-xs">Cut-off Value</Label><Input type="number" step="0.001" value={form.cutoff_value || ""} onChange={(e) => set("cutoff_value", parseFloat(e.target.value) || null)} /></div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button size="sm" onClick={handleSave} disabled={saving || !form.tti_test_id}><Save className="w-4 h-4 mr-1" /> Save</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {selectedBag && ttiResults.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Test</th><th className="px-3">Method</th><th className="px-3">OD</th><th className="px-3">Cut-off</th><th className="px-3">Kit</th><th className="px-3">Result</th><th className="px-3">Date</th>
              </tr></thead>
              <tbody>
                {ttiResults.map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="py-3 px-4">{r.test_name} {r.is_mandatory ? <Badge variant="outline" className="text-xs ml-1">M</Badge> : ""}</td>
                    <td className="px-3 uppercase text-xs">{r.test_method || "-"}</td>
                    <td className="px-3">{r.optical_density || "-"}</td>
                    <td className="px-3">{r.cutoff_value || "-"}</td>
                    <td className="px-3 text-xs">{r.kit_name || "-"}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + resultColor(r.result)}>{r.result.replace(/_/g, " ")}</Badge></td>
                    <td className="px-3 text-xs">{new Date(r.test_date).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {selectedBag && ttiResults.length === 0 && (
        <Card><CardContent className="py-6 text-center text-sm text-gray-400">No TTI results for this bag</CardContent></Card>
      )}
    </div>
  );
}

function BloodGrouping() {
  const [bags, setBags] = useState<any[]>([]);
  const [bloodGroups, setBloodGroups] = useState<any[]>([]);
  const [selectedBag, setSelectedBag] = useState<number | null>(null);
  const [groupingRecords, setGroupingRecords] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ grouping_status: "pending", test_method: "tube" });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    apiFetch("/blood-bank/bags?limit=100").then((d) => setBags(d.bags)).catch(() => {});
    apiFetch("/blood-bank/blood-groups").then(setBloodGroups).catch(() => {});
  }, []);

  useEffect(() => {
    if (selectedBag) {
      apiFetch("/blood-bank/blood-grouping/" + selectedBag).then(setGroupingRecords).catch(() => {});
    }
  }, [selectedBag]);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      const bagInfo = bags.find((b: any) => b.id === selectedBag);
      await apiFetch("/blood-bank/blood-grouping", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          bag_id: selectedBag,
          donation_id: bagInfo?.donation_id,
          donor_id: bagInfo?.donor_id,
        }),
      });
      setMsg("Blood grouping saved");
      setShowForm(false);
      setForm({ grouping_status: "pending", test_method: "tube" });
      if (selectedBag) apiFetch("/blood-bank/blood-grouping/" + selectedBag).then(setGroupingRecords).catch(() => {});
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const reactionSelect = (label: string, key: string) => (
    <div>
      <Label className="text-xs">{label}</Label>
      <Select value={form[key] || "none_selected"} onValueChange={(v) => set(key, v === "none_selected" ? null : v)}>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="none_selected">-</SelectItem>
          <SelectItem value="positive">+</SelectItem>
          <SelectItem value="negative">-ve</SelectItem>
          <SelectItem value="weak">W+</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold">Blood Grouping & Typing</h3>

      <div className="flex gap-3 items-end">
        <div className="flex-1">
          <Label className="text-xs">Select Blood Bag</Label>
          <Select value={selectedBag ? String(selectedBag) : "none_selected"} onValueChange={(v) => setSelectedBag(v === "none_selected" ? null : parseInt(v))}>
            <SelectTrigger><SelectValue placeholder="Select bag" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none_selected">Select a bag</SelectItem>
              {bags.map((b: any) => (
                <SelectItem key={b.id} value={String(b.id)}>{b.bag_number} - {b.blood_group_label || "Untyped"}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {selectedBag && <Button size="sm" onClick={() => setShowForm(true)}><Plus className="w-4 h-4 mr-1" /> New Grouping</Button>}
      </div>

      {showForm && selectedBag && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-4">
            <div>
              <h4 className="text-xs font-semibold text-gray-600 mb-2">Forward Grouping (Cell)</h4>
              <div className="grid grid-cols-4 gap-3">
                {reactionSelect("Anti-A", "forward_anti_a")}
                {reactionSelect("Anti-B", "forward_anti_b")}
                {reactionSelect("Anti-D", "forward_anti_d")}
                {reactionSelect("Anti-AB", "forward_anti_ab")}
              </div>
            </div>
            <div>
              <h4 className="text-xs font-semibold text-gray-600 mb-2">Reverse Grouping (Serum)</h4>
              <div className="grid grid-cols-4 gap-3">
                {reactionSelect("A1 Cells", "reverse_a1_cells")}
                {reactionSelect("B Cells", "reverse_b_cells")}
                <div>
                  <Label className="text-xs">ABO Group</Label>
                  <Input value={form.abo_group || ""} onChange={(e) => set("abo_group", e.target.value)} placeholder="A, B, AB, O" />
                </div>
                <div>
                  <Label className="text-xs">Rh Factor</Label>
                  <Select value={form.rh_factor || "none_selected"} onValueChange={(v) => set("rh_factor", v === "none_selected" ? null : v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none_selected">Select</SelectItem>
                      <SelectItem value="positive">Positive</SelectItem>
                      <SelectItem value="negative">Negative</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <Label className="text-xs">Determined Blood Group</Label>
                <Select value={form.determined_blood_group_id ? String(form.determined_blood_group_id) : "none_selected"} onValueChange={(v) => set("determined_blood_group_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    {bloodGroups.map((bg: any) => (
                      <SelectItem key={bg.id} value={String(bg.id)}>{bg.full_label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Method</Label>
                <Select value={form.test_method} onValueChange={(v) => set("test_method", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="tube">Tube</SelectItem>
                    <SelectItem value="gel_card">Gel Card</SelectItem>
                    <SelectItem value="microplate">Microplate</SelectItem>
                    <SelectItem value="automated">Automated</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Status</Label>
                <Select value={form.grouping_status} onValueChange={(v) => set("grouping_status", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="discrepancy">Discrepancy</SelectItem>
                    <SelectItem value="resolved">Resolved</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2 pt-4">
                <Switch checked={form.antibody_screen_done || false} onCheckedChange={(v) => set("antibody_screen_done", v)} />
                <Label className="text-xs">Antibody Screen</Label>
              </div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button size="sm" onClick={handleSave} disabled={saving}><Save className="w-4 h-4 mr-1" /> Save</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {selectedBag && groupingRecords.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Date</th><th className="px-3">Anti-A</th><th className="px-3">Anti-B</th><th className="px-3">Anti-D</th><th className="px-3">A1 Cells</th><th className="px-3">B Cells</th><th className="px-3">Group</th><th className="px-3">Method</th><th className="px-3">Status</th>
              </tr></thead>
              <tbody>
                {groupingRecords.map((g: any) => (
                  <tr key={g.id} className="border-b last:border-0">
                    <td className="py-3 px-4 text-xs">{new Date(g.test_date).toLocaleDateString()}</td>
                    <td className="px-3">{g.forward_anti_a === "positive" ? "+" : g.forward_anti_a === "negative" ? "-" : g.forward_anti_a === "weak" ? "W+" : "-"}</td>
                    <td className="px-3">{g.forward_anti_b === "positive" ? "+" : g.forward_anti_b === "negative" ? "-" : g.forward_anti_b === "weak" ? "W+" : "-"}</td>
                    <td className="px-3">{g.forward_anti_d === "positive" ? "+" : g.forward_anti_d === "negative" ? "-" : g.forward_anti_d === "weak" ? "W+" : "-"}</td>
                    <td className="px-3">{g.reverse_a1_cells === "positive" ? "+" : g.reverse_a1_cells === "negative" ? "-" : "-"}</td>
                    <td className="px-3">{g.reverse_b_cells === "positive" ? "+" : g.reverse_b_cells === "negative" ? "-" : "-"}</td>
                    <td className="px-3"><Badge className="bg-red-100 text-red-800 border-0 text-xs">{g.determined_group_label || (g.abo_group ? g.abo_group + " " + (g.rh_factor || "") : "-")}</Badge></td>
                    <td className="px-3 capitalize text-xs">{g.test_method.replace(/_/g, " ")}</td>
                    <td className="px-3"><Badge variant={g.grouping_status === "completed" ? "default" : g.grouping_status === "discrepancy" ? "destructive" : "secondary"} className="text-xs capitalize">{g.grouping_status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {selectedBag && groupingRecords.length === 0 && (
        <Card><CardContent className="py-6 text-center text-sm text-gray-400">No grouping records for this bag</CardContent></Card>
      )}
    </div>
  );
}

function CrossmatchPanel() {
  const [records, setRecords] = useState<any[]>([]);
  const [bags, setBags] = useState<any[]>([]);
  const [bloodGroups, setBloodGroups] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ crossmatch_result: "pending", crossmatch_method: "tube" });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/crossmatch")
      .then(setRecords)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
    apiFetch("/blood-bank/bags?status=released&limit=100").then((d) => setBags(d.bags)).catch(() => {});
    apiFetch("/blood-bank/blood-groups").then(setBloodGroups).catch(() => {});
  }, [load]);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/crossmatch", { method: "POST", body: JSON.stringify(form) });
      setMsg("Crossmatch saved");
      setShowForm(false);
      setForm({ crossmatch_result: "pending", crossmatch_method: "tube" });
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const resultColor = (r: string) => {
    if (r === "compatible") return "bg-green-100 text-green-800";
    if (r === "incompatible") return "bg-red-100 text-red-800";
    if (r === "cancelled") return "bg-gray-100 text-gray-800";
    return "bg-amber-100 text-amber-800";
  };

  const phaseIcon = (v: string | null) => {
    if (v === "compatible") return <CheckCircle2 className="w-4 h-4 text-green-600" />;
    if (v === "incompatible") return <XCircle className="w-4 h-4 text-red-600" />;
    return <span className="text-gray-400">-</span>;
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Crossmatch Testing</h3>
        <Button size="sm" onClick={() => setShowForm(!showForm)}><Plus className="w-4 h-4 mr-1" /> New Crossmatch</Button>
      </div>

      {showForm && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <Label className="text-xs">Blood Bag *</Label>
                <Select value={form.bag_id ? String(form.bag_id) : "none_selected"} onValueChange={(v) => set("bag_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue placeholder="Select bag" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    {bags.map((b: any) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.bag_number} {b.blood_group_label ? "(" + b.blood_group_label + ")" : ""}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Patient MRN *</Label><Input value={form.patient_mrn || ""} onChange={(e) => set("patient_mrn", e.target.value)} /></div>
              <div><Label className="text-xs">Patient Name</Label><Input value={form.patient_name || ""} onChange={(e) => set("patient_name", e.target.value)} /></div>
              <div>
                <Label className="text-xs">Patient Blood Group</Label>
                <Select value={form.patient_blood_group_id ? String(form.patient_blood_group_id) : "none_selected"} onValueChange={(v) => set("patient_blood_group_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    {bloodGroups.map((bg: any) => (<SelectItem key={bg.id} value={String(bg.id)}>{bg.full_label}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <Label className="text-xs">IS Phase</Label>
                <Select value={form.immediate_spin || "none_selected"} onValueChange={(v) => set("immediate_spin", v === "none_selected" ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="none_selected">-</SelectItem><SelectItem value="compatible">Compatible</SelectItem><SelectItem value="incompatible">Incompatible</SelectItem></SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">37C Phase</Label>
                <Select value={form.incubation_37c || "none_selected"} onValueChange={(v) => set("incubation_37c", v === "none_selected" ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="none_selected">-</SelectItem><SelectItem value="compatible">Compatible</SelectItem><SelectItem value="incompatible">Incompatible</SelectItem></SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">IAT Phase</Label>
                <Select value={form.iat_phase || "none_selected"} onValueChange={(v) => set("iat_phase", v === "none_selected" ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="none_selected">-</SelectItem><SelectItem value="compatible">Compatible</SelectItem><SelectItem value="incompatible">Incompatible</SelectItem></SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Overall Result</Label>
                <Select value={form.crossmatch_result} onValueChange={(v) => set("crossmatch_result", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="compatible">Compatible</SelectItem>
                    <SelectItem value="incompatible">Incompatible</SelectItem>
                    <SelectItem value="cancelled">Cancelled</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button size="sm" onClick={handleSave} disabled={saving || !form.bag_id || !form.patient_mrn}><Save className="w-4 h-4 mr-1" /> Save</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : records.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No crossmatch records</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Date</th><th className="px-3">Bag</th><th className="px-3">Patient</th><th className="px-3">IS</th><th className="px-3">37C</th><th className="px-3">IAT</th><th className="px-3">Result</th><th className="px-3">Method</th>
              </tr></thead>
              <tbody>
                {records.map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="py-3 px-4 text-xs">{new Date(r.crossmatch_date).toLocaleDateString()}</td>
                    <td className="px-3 font-mono text-xs">{r.bag_number}</td>
                    <td className="px-3"><div>{r.patient_name || "-"}</div><div className="text-xs text-gray-500">{r.patient_mrn}</div></td>
                    <td className="px-3">{phaseIcon(r.immediate_spin)}</td>
                    <td className="px-3">{phaseIcon(r.incubation_37c)}</td>
                    <td className="px-3">{phaseIcon(r.iat_phase)}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + resultColor(r.crossmatch_result)}>{r.crossmatch_result}</Badge></td>
                    <td className="px-3 capitalize text-xs">{r.crossmatch_method.replace(/_/g, " ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// STAGE 6: INVENTORY & STOCK MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════

function BloodStockDashboard() {
  const [summary, setSummary] = useState<any>(null);
  const [stock, setStock] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState("available");
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/stock/summary").then(setSummary).catch(() => {});
    apiFetch("/blood-bank/stock?status=" + statusFilter)
      .then(setStock)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [statusFilter]);

  useEffect(() => { load(); }, [load]);

  const statusColor = (s: string) => {
    if (s === "available") return "bg-green-100 text-green-800";
    if (s === "reserved") return "bg-blue-100 text-blue-800";
    if (s === "issued") return "bg-purple-100 text-purple-800";
    if (s === "expired") return "bg-red-100 text-red-800";
    if (s === "discarded") return "bg-gray-100 text-gray-800";
    if (s === "quarantine") return "bg-amber-100 text-amber-800";
    return "bg-gray-100 text-gray-800";
  };

  const isExpiringSoon = (d: string) => {
    const exp = new Date(d);
    const now = new Date();
    const diff = (exp.getTime() - now.getTime()) / 86400000;
    return diff <= 7 && diff > 0;
  };

  return (
    <div className="space-y-4">
      {summary && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Card className="bg-green-50 border-0"><CardContent className="py-3 text-center"><div className="text-2xl font-bold text-green-700">{summary.total_available}</div><div className="text-xs text-gray-500">Available</div></CardContent></Card>
            <Card className="bg-blue-50 border-0"><CardContent className="py-3 text-center"><div className="text-2xl font-bold text-blue-700">{summary.reserved}</div><div className="text-xs text-gray-500">Reserved</div></CardContent></Card>
            <Card className="bg-amber-50 border-0"><CardContent className="py-3 text-center"><div className="text-2xl font-bold text-amber-700">{summary.expiring_soon}</div><div className="text-xs text-gray-500">Expiring (7d)</div></CardContent></Card>
            <Card className="bg-red-50 border-0"><CardContent className="py-3 text-center"><div className="text-2xl font-bold text-red-700">{summary.expired}</div><div className="text-xs text-gray-500">Expired</div></CardContent></Card>
          </div>
          {summary.by_group && summary.by_group.length > 0 && (
            <Card>
              <CardContent className="py-3">
                <div className="text-xs font-semibold text-gray-500 mb-2">Available by Blood Group</div>
                <div className="flex flex-wrap gap-2">
                  {summary.by_group.map((g: any) => (
                    <Badge key={g.group_id} className="bg-red-100 text-red-800 border-0">{g.full_label}: {g.cnt}</Badge>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </>
      )}

      <div className="flex items-center gap-3">
        <h3 className="text-sm font-semibold">Stock Inventory</h3>
        <div className="flex-1" />
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="available">Available</SelectItem>
            <SelectItem value="reserved">Reserved</SelectItem>
            <SelectItem value="issued">Issued</SelectItem>
            <SelectItem value="expired">Expired</SelectItem>
            <SelectItem value="discarded">Discarded</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" onClick={load}><RefreshCw className="w-4 h-4" /></Button>
      </div>

      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : stock.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No stock records</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Bag #</th><th className="px-3">Component</th><th className="px-3">Group</th><th className="px-3">Vol</th><th className="px-3">Storage</th><th className="px-3">Shelf</th><th className="px-3">Expiry</th><th className="px-3">Status</th>
              </tr></thead>
              <tbody>
                {stock.map((s: any) => (
                  <tr key={s.id} className="border-b last:border-0">
                    <td className="py-3 px-4 font-mono text-xs">{s.bag_number}</td>
                    <td className="px-3 text-xs">{s.component_name || "Whole Blood"}</td>
                    <td className="px-3"><Badge className="bg-red-100 text-red-800 border-0 text-xs">{s.blood_group_label || "-"}</Badge></td>
                    <td className="px-3">{s.volume_ml ? s.volume_ml + " ml" : "-"}</td>
                    <td className="px-3 text-xs">{s.storage_name || "-"}</td>
                    <td className="px-3 text-xs">{s.shelf_number || "-"}</td>
                    <td className={"px-3 text-xs " + (isExpiringSoon(s.expiry_date) ? "text-amber-600 font-semibold" : new Date(s.expiry_date) < new Date() ? "text-red-600 font-semibold" : "")}>{new Date(s.expiry_date).toLocaleDateString()}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + statusColor(s.stock_status)}>{s.stock_status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function AddToInventory() {
  const [bags, setBags] = useState<any[]>([]);
  const [equipment, setEquipment] = useState<any[]>([]);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    apiFetch("/blood-bank/bags?status=released&limit=100").then((d) => setBags(d.bags)).catch(() => {});
    apiFetch("/blood-bank/storage-equipment").then(setEquipment).catch(() => {});
  }, []);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/stock/add-to-inventory", { method: "POST", body: JSON.stringify(form) });
      setMsg("Added to inventory");
      setForm({});
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold">Add Released Bag to Inventory</h3>
      <Card className="border-blue-200">
        <CardContent className="pt-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Released Bag *</Label>
              <Select value={form.bag_id ? String(form.bag_id) : "none_selected"} onValueChange={(v) => set("bag_id", v === "none_selected" ? null : parseInt(v))}>
                <SelectTrigger><SelectValue placeholder="Select bag" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none_selected">Select bag</SelectItem>
                  {bags.map((b: any) => (
                    <SelectItem key={b.id} value={String(b.id)}>{b.bag_number} - {b.blood_group_label || "?"} ({b.component_name || "Whole Blood"})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Storage Equipment</Label>
              <Select value={form.storage_location_id ? String(form.storage_location_id) : "none_selected"} onValueChange={(v) => set("storage_location_id", v === "none_selected" ? null : parseInt(v))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none_selected">Select</SelectItem>
                  {equipment.map((e: any) => (
                    <SelectItem key={e.id} value={String(e.id)}>{e.equipment_name} ({e.equipment_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Shelf/Position</Label><Input value={form.shelf_number || ""} onChange={(e) => set("shelf_number", e.target.value)} placeholder="e.g. A-3" /></div>
            <div><Label className="text-xs">Storage Temp (C)</Label><Input type="number" step="0.1" value={form.temperature_at_storage || ""} onChange={(e) => set("temperature_at_storage", parseFloat(e.target.value) || null)} /></div>
            <div><Label className="text-xs">Expiry Date (auto if blank)</Label><Input type="date" value={form.expiry_date || ""} onChange={(e) => set("expiry_date", e.target.value)} /></div>
          </div>
          {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
          <div className="flex gap-2 justify-end">
            <Button size="sm" onClick={handleSave} disabled={saving || !form.bag_id}><Package className="w-4 h-4 mr-1" /> Add to Inventory</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function StockDiscards() {
  const [records, setRecords] = useState<any[]>([]);
  const [bags, setBags] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/stock/discards")
      .then(setRecords)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    apiFetch("/blood-bank/bags?limit=100").then((d) => setBags(d.bags)).catch(() => {});
  }, []);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/stock/discard", { method: "POST", body: JSON.stringify(form) });
      setMsg("Bag discarded");
      setShowForm(false);
      setForm({});
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Discard Log</h3>
        <Button size="sm" variant="destructive" onClick={() => setShowForm(!showForm)}><Trash2 className="w-4 h-4 mr-1" /> Discard Bag</Button>
      </div>

      {showForm && (
        <Card className="border-red-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Blood Bag *</Label>
                <Select value={form.bag_id ? String(form.bag_id) : "none_selected"} onValueChange={(v) => set("bag_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue placeholder="Select bag" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    {bags.map((b: any) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.bag_number} - {b.blood_group_label || "?"}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Reason *</Label>
                <Select value={form.discard_reason || "none_selected"} onValueChange={(v) => set("discard_reason", v === "none_selected" ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    <SelectItem value="expired">Expired</SelectItem>
                    <SelectItem value="tti_reactive">TTI Reactive</SelectItem>
                    <SelectItem value="hemolyzed">Hemolyzed</SelectItem>
                    <SelectItem value="clotted">Clotted</SelectItem>
                    <SelectItem value="contaminated">Contaminated</SelectItem>
                    <SelectItem value="damaged">Damaged</SelectItem>
                    <SelectItem value="leaking">Leaking</SelectItem>
                    <SelectItem value="qc_failed">QC Failed</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Method</Label>
                <Select value={form.discard_method || "none_selected"} onValueChange={(v) => set("discard_method", v === "none_selected" ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    <SelectItem value="incineration">Incineration</SelectItem>
                    <SelectItem value="autoclaving">Autoclaving</SelectItem>
                    <SelectItem value="chemical">Chemical</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button variant="destructive" size="sm" onClick={handleSave} disabled={saving || !form.bag_id || !form.discard_reason}><Trash2 className="w-4 h-4 mr-1" /> Discard</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : records.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No discard records</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Date</th><th className="px-3">Bag</th><th className="px-3">Component</th><th className="px-3">Group</th><th className="px-3">Reason</th><th className="px-3">Method</th>
              </tr></thead>
              <tbody>
                {records.map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="py-3 px-4 text-xs">{new Date(r.discard_date).toLocaleDateString()}</td>
                    <td className="px-3 font-mono text-xs">{r.bag_number}</td>
                    <td className="px-3 text-xs">{r.component_name || "-"}</td>
                    <td className="px-3"><Badge className="bg-red-100 text-red-800 border-0 text-xs">{r.blood_group_label || "-"}</Badge></td>
                    <td className="px-3 capitalize text-xs">{r.discard_reason.replace(/_/g, " ")}</td>
                    <td className="px-3 capitalize text-xs">{r.discard_method?.replace(/_/g, " ") || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function TemperatureMonitoring() {
  const [equipment, setEquipment] = useState<any[]>([]);
  const [selectedEquip, setSelectedEquip] = useState<number | null>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    apiFetch("/blood-bank/storage-equipment").then(setEquipment).catch(() => {});
  }, []);

  useEffect(() => {
    if (selectedEquip) {
      apiFetch("/blood-bank/temperature-log/" + selectedEquip).then(setLogs).catch(() => {});
    }
  }, [selectedEquip]);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/temperature-log", {
        method: "POST",
        body: JSON.stringify({ ...form, equipment_id: selectedEquip }),
      });
      setMsg("Temperature recorded");
      setShowForm(false);
      setForm({});
      if (selectedEquip) apiFetch("/blood-bank/temperature-log/" + selectedEquip).then(setLogs).catch(() => {});
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold">Temperature Monitoring</h3>
      <div className="flex gap-3 items-end">
        <div className="flex-1">
          <Label className="text-xs">Select Equipment</Label>
          <Select value={selectedEquip ? String(selectedEquip) : "none_selected"} onValueChange={(v) => setSelectedEquip(v === "none_selected" ? null : parseInt(v))}>
            <SelectTrigger><SelectValue placeholder="Select equipment" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none_selected">Select</SelectItem>
              {equipment.map((e: any) => (
                <SelectItem key={e.id} value={String(e.id)}>{e.equipment_name} ({e.equipment_type})</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {selectedEquip && <Button size="sm" onClick={() => setShowForm(true)}><Plus className="w-4 h-4 mr-1" /> Log Temp</Button>}
      </div>

      {showForm && selectedEquip && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div><Label className="text-xs">Temperature (C) *</Label><Input type="number" step="0.1" value={form.recorded_temperature ?? ""} onChange={(e) => set("recorded_temperature", parseFloat(e.target.value))} /></div>
              <div><Label className="text-xs">Min Temp</Label><Input type="number" step="0.1" value={form.min_temperature ?? ""} onChange={(e) => set("min_temperature", parseFloat(e.target.value) || null)} /></div>
              <div><Label className="text-xs">Max Temp</Label><Input type="number" step="0.1" value={form.max_temperature ?? ""} onChange={(e) => set("max_temperature", parseFloat(e.target.value) || null)} /></div>
              <div><Label className="text-xs">Deviation Action</Label><Input value={form.deviation_action_taken || ""} onChange={(e) => set("deviation_action_taken", e.target.value)} /></div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button size="sm" onClick={handleSave} disabled={saving || form.recorded_temperature === undefined}><Save className="w-4 h-4 mr-1" /> Save</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {selectedEquip && logs.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Time</th><th className="px-3">Temp (C)</th><th className="px-3">Min</th><th className="px-3">Max</th><th className="px-3">In Range</th><th className="px-3">Action</th>
              </tr></thead>
              <tbody>
                {logs.map((l: any) => (
                  <tr key={l.id} className={"border-b last:border-0 " + (!l.is_within_range ? "bg-red-50" : "")}>
                    <td className="py-3 px-4 text-xs">{new Date(l.recorded_at).toLocaleString()}</td>
                    <td className="px-3 font-semibold">{l.recorded_temperature}</td>
                    <td className="px-3">{l.min_temperature ?? "-"}</td>
                    <td className="px-3">{l.max_temperature ?? "-"}</td>
                    <td className="px-3">{l.is_within_range ? <CheckCircle2 className="w-4 h-4 text-green-600" /> : <XCircle className="w-4 h-4 text-red-600" />}</td>
                    <td className="px-3 text-xs">{l.deviation_action_taken || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {selectedEquip && logs.length === 0 && (
        <Card><CardContent className="py-6 text-center text-sm text-gray-400">No temperature logs for this equipment</CardContent></Card>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// STAGE 7: REQUISITION & ISSUE
// ═══════════════════════════════════════════════════════════════════════

function RequisitionDashboard() {
  const [stats, setStats] = useState<any>(null);
  useEffect(() => {
    apiFetch("/blood-bank/requisition-stats").then(setStats).catch(() => {});
  }, []);

  if (!stats) return <div className="py-8 text-center text-sm text-gray-500">Loading...</div>;

  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      <Card className="bg-amber-50 border-0"><CardContent className="py-4 text-center"><div className="text-2xl font-bold text-amber-700">{stats.pending}</div><div className="text-xs text-gray-500">Pending Requests</div></CardContent></Card>
      <Card className="bg-green-50 border-0"><CardContent className="py-4 text-center"><div className="text-2xl font-bold text-green-700">{stats.approved}</div><div className="text-xs text-gray-500">Approved</div></CardContent></Card>
      <Card className="bg-blue-50 border-0"><CardContent className="py-4 text-center"><div className="text-2xl font-bold text-blue-700">{stats.issued}</div><div className="text-xs text-gray-500">Issued</div></CardContent></Card>
      <Card className="bg-red-50 border-0"><CardContent className="py-4 text-center"><div className="text-2xl font-bold text-red-700">{stats.emergency_pending}</div><div className="text-xs text-gray-500">Emergency Pending</div></CardContent></Card>
    </div>
  );
}

function RequisitionList() {
  const [records, setRecords] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ units_requested: 1, urgency: "routine" });
  const [bloodGroups, setBloodGroups] = useState<any[]>([]);
  const [components, setComponents] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/requisitions?status=" + statusFilter)
      .then(setRecords)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [statusFilter]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    apiFetch("/blood-bank/blood-groups").then(setBloodGroups).catch(() => {});
    apiFetch("/blood-bank/components").then(setComponents).catch(() => {});
  }, []);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleSave = async () => {
    setSaving(true);
    setMsg("");
    try {
      await apiFetch("/blood-bank/requisitions", { method: "POST", body: JSON.stringify(form) });
      setMsg("Requisition created");
      setShowForm(false);
      setForm({ units_requested: 1, urgency: "routine" });
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const approve = async (id: number) => {
    try {
      await apiFetch("/blood-bank/requisitions/" + id + "/approve", { method: "PUT" });
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    }
  };

  const reject = async (id: number) => {
    try {
      await apiFetch("/blood-bank/requisitions/" + id + "/reject", { method: "PUT", body: JSON.stringify({ rejection_reason: "Not clinically indicated" }) });
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    }
  };

  const statusColor = (s: string) => {
    if (s === "approved") return "bg-green-100 text-green-800";
    if (s === "pending") return "bg-amber-100 text-amber-800";
    if (s === "fully_issued") return "bg-blue-100 text-blue-800";
    if (s === "partially_issued") return "bg-purple-100 text-purple-800";
    if (s === "rejected" || s === "cancelled") return "bg-red-100 text-red-800";
    return "bg-gray-100 text-gray-800";
  };

  const urgencyColor = (u: string) => {
    if (u === "emergency" || u === "massive_transfusion") return "bg-red-100 text-red-800";
    if (u === "urgent") return "bg-amber-100 text-amber-800";
    return "bg-gray-100 text-gray-800";
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h3 className="text-sm font-semibold">Blood Requisitions</h3>
        <div className="flex-1" />
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v)}>
          <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="partially_issued">Partially Issued</SelectItem>
            <SelectItem value="fully_issued">Fully Issued</SelectItem>
            <SelectItem value="rejected">Rejected</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" onClick={() => setShowForm(!showForm)}><Plus className="w-4 h-4 mr-1" /> New Request</Button>
      </div>

      {showForm && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div><Label className="text-xs">Patient MRN *</Label><Input value={form.patient_mrn || ""} onChange={(e) => set("patient_mrn", e.target.value)} /></div>
              <div><Label className="text-xs">Patient Name *</Label><Input value={form.patient_name || ""} onChange={(e) => set("patient_name", e.target.value)} /></div>
              <div><Label className="text-xs">Age</Label><Input type="number" value={form.patient_age || ""} onChange={(e) => set("patient_age", parseInt(e.target.value) || null)} /></div>
              <div>
                <Label className="text-xs">Gender</Label>
                <Select value={form.patient_gender || "none_selected"} onValueChange={(v) => set("patient_gender", v === "none_selected" ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    <SelectItem value="male">Male</SelectItem>
                    <SelectItem value="female">Female</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Blood Group</Label>
                <Select value={form.patient_blood_group_id ? String(form.patient_blood_group_id) : "none_selected"} onValueChange={(v) => set("patient_blood_group_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    {bloodGroups.map((bg: any) => (<SelectItem key={bg.id} value={String(bg.id)}>{bg.full_label}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Component</Label>
                <Select value={form.component_id ? String(form.component_id) : "none_selected"} onValueChange={(v) => set("component_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Any / Whole Blood</SelectItem>
                    {components.map((c: any) => (<SelectItem key={c.id} value={String(c.id)}>{c.component_name}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Units *</Label><Input type="number" min={1} value={form.units_requested} onChange={(e) => set("units_requested", parseInt(e.target.value) || 1)} /></div>
              <div>
                <Label className="text-xs">Urgency</Label>
                <Select value={form.urgency} onValueChange={(v) => set("urgency", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="routine">Routine</SelectItem>
                    <SelectItem value="urgent">Urgent</SelectItem>
                    <SelectItem value="emergency">Emergency</SelectItem>
                    <SelectItem value="massive_transfusion">Massive Transfusion</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Ward</Label><Input value={form.ward || ""} onChange={(e) => set("ward", e.target.value)} /></div>
              <div><Label className="text-xs">Bed</Label><Input value={form.bed_number || ""} onChange={(e) => set("bed_number", e.target.value)} /></div>
              <div><Label className="text-xs">Requesting Doctor</Label><Input value={form.requesting_doctor || ""} onChange={(e) => set("requesting_doctor", e.target.value)} /></div>
              <div><Label className="text-xs">Diagnosis</Label><Input value={form.diagnosis || ""} onChange={(e) => set("diagnosis", e.target.value)} /></div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button size="sm" onClick={handleSave} disabled={saving || !form.patient_mrn || !form.patient_name}><Save className="w-4 h-4 mr-1" /> Submit</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : records.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No requisitions</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Req #</th><th className="px-3">Patient</th><th className="px-3">Group</th><th className="px-3">Component</th><th className="px-3">Units</th><th className="px-3">Urgency</th><th className="px-3">Ward</th><th className="px-3">Status</th><th className="px-3">Action</th>
              </tr></thead>
              <tbody>
                {records.map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="py-3 px-4 font-mono text-xs">{r.requisition_number}</td>
                    <td className="px-3"><div>{r.patient_name}</div><div className="text-xs text-gray-500">{r.patient_mrn}</div></td>
                    <td className="px-3"><Badge className="bg-red-100 text-red-800 border-0 text-xs">{r.patient_blood_group_label || "-"}</Badge></td>
                    <td className="px-3 text-xs">{r.component_name || "Any"}</td>
                    <td className="px-3">{r.units_issued}/{r.units_requested}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + urgencyColor(r.urgency)}>{r.urgency.replace(/_/g, " ")}</Badge></td>
                    <td className="px-3 text-xs">{r.ward || "-"}{r.bed_number ? " / " + r.bed_number : ""}</td>
                    <td className="px-3"><Badge className={"text-xs border-0 " + statusColor(r.requisition_status)}>{r.requisition_status.replace(/_/g, " ")}</Badge></td>
                    <td className="px-3">
                      {r.requisition_status === "pending" && (
                        <div className="flex gap-1">
                          <Button variant="outline" size="sm" className="text-xs h-7 text-green-700" onClick={() => approve(r.id)}>Approve</Button>
                          <Button variant="outline" size="sm" className="text-xs h-7 text-red-700" onClick={() => reject(r.id)}>Reject</Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function BloodIssue() {
  const [issues, setIssues] = useState<any[]>([]);
  const [requisitions, setRequisitions] = useState<any[]>([]);
  const [bags, setBags] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ issue_type: "crossmatched", compatibility_verified: false });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    apiFetch("/blood-bank/issues")
      .then(setIssues)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    apiFetch("/blood-bank/requisitions?status=approved").then(setRequisitions).catch(() => {});
    apiFetch("/blood-bank/stock?status=available").then(setStock).catch(() => {});
  }, []);

  const [stock, setStock] = useState<any[]>([]);
  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleIssue = async () => {
    setSaving(true);
    setMsg("");
    try {
      const stockItem = stock.find((s: any) => s.bag_id === form.bag_id);
      await apiFetch("/blood-bank/issue", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          stock_id: stockItem?.id || null,
        }),
      });
      setMsg("Blood issued");
      setShowForm(false);
      setForm({ issue_type: "crossmatched", compatibility_verified: false });
      load();
      apiFetch("/blood-bank/requisitions?status=approved").then(setRequisitions).catch(() => {});
    } catch (err: any) {
      setMsg("Error: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  const markReturn = async (id: number, status: string) => {
    try {
      await apiFetch("/blood-bank/issues/" + id + "/return", {
        method: "PUT",
        body: JSON.stringify({ return_status: status }),
      });
      load();
    } catch (err: any) {
      setMsg("Error: " + err.message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Blood Issue</h3>
        <Button size="sm" onClick={() => setShowForm(!showForm)}><Truck className="w-4 h-4 mr-1" /> Issue Blood</Button>
      </div>

      {showForm && (
        <Card className="border-blue-200">
          <CardContent className="pt-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Requisition *</Label>
                <Select value={form.requisition_id ? String(form.requisition_id) : "none_selected"} onValueChange={(v) => set("requisition_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    {requisitions.map((r: any) => (
                      <SelectItem key={r.id} value={String(r.id)}>{r.requisition_number} - {r.patient_name} ({r.units_issued}/{r.units_requested})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Blood Bag (from stock) *</Label>
                <Select value={form.bag_id ? String(form.bag_id) : "none_selected"} onValueChange={(v) => set("bag_id", v === "none_selected" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select</SelectItem>
                    {stock.map((s: any) => (
                      <SelectItem key={s.id} value={String(s.bag_id)}>{s.bag_number} - {s.blood_group_label || "?"} ({s.component_name || "WB"})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Issue Type</Label>
                <Select value={form.issue_type} onValueChange={(v) => set("issue_type", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="crossmatched">Crossmatched</SelectItem>
                    <SelectItem value="emergency_uncrossmatched">Emergency Uncrossmatched</SelectItem>
                    <SelectItem value="autologous">Autologous</SelectItem>
                    <SelectItem value="directed">Directed</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Received By</Label><Input value={form.received_by_name || ""} onChange={(e) => set("received_by_name", e.target.value)} /></div>
              <div><Label className="text-xs">Designation</Label><Input value={form.received_by_designation || ""} onChange={(e) => set("received_by_designation", e.target.value)} /></div>
              <div className="flex items-center gap-2 pt-4">
                <Switch checked={form.compatibility_verified} onCheckedChange={(v) => set("compatibility_verified", v)} />
                <Label className="text-xs">Compatibility Verified</Label>
              </div>
            </div>
            {msg && <div className={"p-2 rounded text-sm " + (msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700")}>{msg}</div>}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button size="sm" onClick={handleIssue} disabled={saving || !form.requisition_id || !form.bag_id}><Truck className="w-4 h-4 mr-1" /> Issue</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : issues.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No issue records</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Issue #</th><th className="px-3">Date</th><th className="px-3">Patient</th><th className="px-3">Bag</th><th className="px-3">Component</th><th className="px-3">Type</th><th className="px-3">Return</th><th className="px-3">Action</th>
              </tr></thead>
              <tbody>
                {issues.map((i: any) => (
                  <tr key={i.id} className="border-b last:border-0">
                    <td className="py-3 px-4 font-mono text-xs">{i.issue_number}</td>
                    <td className="px-3 text-xs">{new Date(i.issue_date).toLocaleDateString()}</td>
                    <td className="px-3"><div>{i.patient_name || "-"}</div><div className="text-xs text-gray-500">{i.patient_mrn}</div></td>
                    <td className="px-3 font-mono text-xs">{i.bag_number}</td>
                    <td className="px-3 text-xs">{i.component_name || "WB"}</td>
                    <td className="px-3 capitalize text-xs">{i.issue_type.replace(/_/g, " ")}</td>
                    <td className="px-3 capitalize text-xs">{i.return_status?.replace(/_/g, " ") || "pending"}</td>
                    <td className="px-3">
                      {(!i.return_status || i.return_status === "not_returned") && (
                        <div className="flex gap-1">
                          <Button variant="outline" size="sm" className="text-xs h-6" onClick={() => markReturn(i.id, "transfused")}>Transfused</Button>
                          <Button variant="outline" size="sm" className="text-xs h-6" onClick={() => markReturn(i.id, "returned_unused")}>Return</Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function TransfusionRecords() {
  const [records, setRecords] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch("/blood-bank/transfusions")
      .then(setRecords)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold">Transfusion Records</h3>
      {loading ? (
        <div className="py-8 text-center text-sm text-gray-500">Loading...</div>
      ) : records.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-gray-400">No transfusion records</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-gray-500 bg-gray-50">
                <th className="py-3 px-4">Date</th><th className="px-3">Patient</th><th className="px-3">Bag</th><th className="px-3">Component</th><th className="px-3">Volume</th><th className="px-3">Reaction</th><th className="px-3">Outcome</th>
              </tr></thead>
              <tbody>
                {records.map((t: any) => (
                  <tr key={t.id} className={"border-b last:border-0 " + (t.transfusion_reaction ? "bg-red-50" : "")}>
                    <td className="py-3 px-4 text-xs">{t.transfusion_start ? new Date(t.transfusion_start).toLocaleDateString() : new Date(t.created_at).toLocaleDateString()}</td>
                    <td className="px-3"><div>{t.patient_name || "-"}</div><div className="text-xs text-gray-500">{t.patient_mrn}</div></td>
                    <td className="px-3 font-mono text-xs">{t.bag_number}</td>
                    <td className="px-3 text-xs">{t.component_name || "WB"}</td>
                    <td className="px-3">{t.volume_transfused_ml ? t.volume_transfused_ml + " ml" : "-"}</td>
                    <td className="px-3">
                      {t.transfusion_reaction ? (
                        <Badge className="bg-red-100 text-red-800 border-0 text-xs">{t.reaction_severity || "Yes"}</Badge>
                      ) : (
                        <span className="text-gray-400 text-xs">None</span>
                      )}
                    </td>
                    <td className="px-3 capitalize text-xs">{t.transfusion_outcome?.replace(/_/g, " ") || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// STAGE 8: REPORTS & ANALYTICS
// ═══════════════════════════════════════════════════════════════════════

function DonorStatisticsReport() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch("/blood-bank/reports/donor-statistics")
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="text-center py-8 text-gray-500">Loading donor statistics...</div>;
  if (!data) return <div className="text-center py-8 text-red-500">Failed to load data</div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold">{data.total_donors}</div>
          <div className="text-xs text-gray-500">Total Donors</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-green-600">{data.active_donors}</div>
          <div className="text-xs text-gray-500">Active Donors</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-blue-600">{data.repeat_donors}</div>
          <div className="text-xs text-gray-500">Repeat Donors</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-purple-600">{data.first_time_donors}</div>
          <div className="text-xs text-gray-500">First-time Donors</div>
        </CardContent></Card>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-sm">Gender Distribution</CardTitle></CardHeader>
          <CardContent>
            <div className="flex gap-6 items-center">
              <div className="flex-1 bg-blue-50 p-4 rounded text-center">
                <div className="text-xl font-bold text-blue-700">{data.male}</div>
                <div className="text-xs text-gray-500">Male</div>
              </div>
              <div className="flex-1 bg-pink-50 p-4 rounded text-center">
                <div className="text-xl font-bold text-pink-700">{data.female}</div>
                <div className="text-xs text-gray-500">Female</div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">By Blood Group</CardTitle></CardHeader>
          <CardContent>
            <div className="grid grid-cols-4 gap-2">
              {(data.by_blood_group || []).map((g: any) => (
                <div key={g.full_label} className="bg-red-50 rounded p-2 text-center">
                  <div className="font-bold text-sm text-red-700">{g.full_label || "Unknown"}</div>
                  <div className="text-xs text-gray-500">{g.cnt}</div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">By Donor Category</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="border-b"><th className="text-left py-1">Category</th><th className="text-right py-1">Count</th></tr></thead>
              <tbody>
                {(data.by_category || []).map((c: any) => (
                  <tr key={c.donor_category} className="border-b"><td className="py-1 capitalize">{(c.donor_category || "").replace(/_/g, " ")}</td><td className="text-right py-1">{c.cnt}</td></tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Monthly Registrations (12 months)</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-1">
              {(data.monthly_registrations || []).map((m: any) => {
                const max = Math.max(...(data.monthly_registrations || []).map((x: any) => parseInt(x.cnt)), 1);
                return (
                  <div key={m.month} className="flex items-center gap-2 text-xs">
                    <span className="w-16 text-gray-500">{m.month}</span>
                    <div className="flex-1 bg-gray-100 rounded h-4 relative">
                      <div className="bg-blue-500 h-4 rounded" style={{ width: `${(parseInt(m.cnt) / max) * 100}%` }} />
                    </div>
                    <span className="w-8 text-right">{m.cnt}</span>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function CollectionTrendsReport() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch("/blood-bank/reports/collection-trends")
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="text-center py-8 text-gray-500">Loading collection trends...</div>;
  if (!data) return <div className="text-center py-8 text-red-500">Failed to load data</div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold">{data.total_collected}</div>
          <div className="text-xs text-gray-500">Total Collections</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-blue-600">{data.avg_volume_ml} ml</div>
          <div className="text-xs text-gray-500">Avg Volume</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-orange-600">{data.deferral_rate_pct}%</div>
          <div className="text-xs text-gray-500">Deferral Rate</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-red-600">{data.adverse_reaction_rate_pct}%</div>
          <div className="text-xs text-gray-500">Adverse Reaction Rate</div>
        </CardContent></Card>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-sm">By Donation Source</CardTitle></CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-2">
              {(data.by_source || []).map((s: any) => (
                <div key={s.donation_type} className="bg-green-50 rounded p-3 text-center">
                  <div className="font-bold text-green-700 capitalize">{(s.donation_type || "").replace(/_/g, " ")}</div>
                  <div className="text-sm text-gray-500">{s.cnt}</div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Monthly Donations (12 months)</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-1">
              {(data.monthly_donations || []).map((m: any) => (
                <div key={m.month} className="flex items-center gap-2 text-xs">
                  <span className="w-16 text-gray-500">{m.month}</span>
                  <div className="flex gap-1 flex-1">
                    <Badge variant="outline" className="text-green-600">{m.completed} done</Badge>
                    <Badge variant="outline" className="text-red-600">{m.aborted} abort</Badge>
                  </div>
                  <span className="w-8 text-right font-medium">{m.total}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function WastageAnalysisReport() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch("/blood-bank/reports/wastage-analysis")
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="text-center py-8 text-gray-500">Loading wastage analysis...</div>;
  if (!data) return <div className="text-center py-8 text-red-500">Failed to load data</div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-red-600">{data.total_discarded}</div>
          <div className="text-xs text-gray-500">Total Discarded</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-orange-600">{data.wastage_rate_pct}%</div>
          <div className="text-xs text-gray-500">Wastage Rate</div>
        </CardContent></Card>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-sm">By Discard Reason</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="border-b"><th className="text-left py-1">Reason</th><th className="text-right py-1">Count</th></tr></thead>
              <tbody>
                {(data.by_reason || []).map((r: any) => (
                  <tr key={r.discard_reason} className="border-b"><td className="py-1 capitalize">{(r.discard_reason || "").replace(/_/g, " ")}</td><td className="text-right py-1">{r.cnt}</td></tr>
                ))}
                {(data.by_reason || []).length === 0 && <tr><td colSpan={2} className="text-center py-4 text-gray-400">No discards recorded</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">By Component</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="border-b"><th className="text-left py-1">Component</th><th className="text-right py-1">Count</th></tr></thead>
              <tbody>
                {(data.by_component || []).map((c: any) => (
                  <tr key={c.component_name} className="border-b"><td className="py-1">{c.component_name || "Unknown"}</td><td className="text-right py-1">{c.cnt}</td></tr>
                ))}
                {(data.by_component || []).length === 0 && <tr><td colSpan={2} className="text-center py-4 text-gray-400">No data</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card className="md:col-span-2">
          <CardHeader><CardTitle className="text-sm">Monthly Wastage (12 months)</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-1">
              {(data.monthly_wastage || []).map((m: any) => {
                const max = Math.max(...(data.monthly_wastage || []).map((x: any) => parseInt(x.cnt)), 1);
                return (
                  <div key={m.month} className="flex items-center gap-2 text-xs">
                    <span className="w-16 text-gray-500">{m.month}</span>
                    <div className="flex-1 bg-gray-100 rounded h-4 relative">
                      <div className="bg-red-400 h-4 rounded" style={{ width: `${(parseInt(m.cnt) / max) * 100}%` }} />
                    </div>
                    <span className="w-8 text-right">{m.cnt}</span>
                  </div>
                );
              })}
              {(data.monthly_wastage || []).length === 0 && <div className="text-center py-4 text-gray-400">No data</div>}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function StockUtilizationReport() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch("/blood-bank/reports/stock-utilization")
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="text-center py-8 text-gray-500">Loading stock utilization...</div>;
  if (!data) return <div className="text-center py-8 text-red-500">Failed to load data</div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold">{data.total_issued}</div>
          <div className="text-xs text-gray-500">Total Issued</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-green-600">{data.total_transfused}</div>
          <div className="text-xs text-gray-500">Transfused</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-orange-600">{data.total_returned}</div>
          <div className="text-xs text-gray-500">Returned</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-blue-600">{data.utilization_rate_pct}%</div>
          <div className="text-xs text-gray-500">Utilization Rate</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-purple-600">{data.ct_ratio}</div>
          <div className="text-xs text-gray-500">C/T Ratio</div>
        </CardContent></Card>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-sm">Issued by Blood Group</CardTitle></CardHeader>
          <CardContent>
            <div className="grid grid-cols-4 gap-2">
              {(data.issued_by_group || []).map((g: any) => (
                <div key={g.full_label} className="bg-red-50 rounded p-2 text-center">
                  <div className="font-bold text-sm text-red-700">{g.full_label || "Unknown"}</div>
                  <div className="text-xs text-gray-500">{g.cnt}</div>
                </div>
              ))}
            </div>
            {(data.issued_by_group || []).length === 0 && <div className="text-center py-4 text-gray-400">No data</div>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Issued by Component</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="border-b"><th className="text-left py-1">Component</th><th className="text-right py-1">Count</th></tr></thead>
              <tbody>
                {(data.issued_by_component || []).map((c: any) => (
                  <tr key={c.component_name} className="border-b"><td className="py-1">{c.component_name || "Unknown"}</td><td className="text-right py-1">{c.cnt}</td></tr>
                ))}
                {(data.issued_by_component || []).length === 0 && <tr><td colSpan={2} className="text-center py-4 text-gray-400">No data</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card className="md:col-span-2">
          <CardHeader><CardTitle className="text-sm">Monthly Issues (12 months)</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-1">
              {(data.monthly_issues || []).map((m: any) => {
                const max = Math.max(...(data.monthly_issues || []).map((x: any) => parseInt(x.cnt)), 1);
                return (
                  <div key={m.month} className="flex items-center gap-2 text-xs">
                    <span className="w-16 text-gray-500">{m.month}</span>
                    <div className="flex-1 bg-gray-100 rounded h-4 relative">
                      <div className="bg-green-500 h-4 rounded" style={{ width: `${(parseInt(m.cnt) / max) * 100}%` }} />
                    </div>
                    <span className="w-8 text-right">{m.cnt}</span>
                  </div>
                );
              })}
              {(data.monthly_issues || []).length === 0 && <div className="text-center py-4 text-gray-400">No data</div>}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function TTIPositivityReport() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch("/blood-bank/reports/tti-positivity")
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="text-center py-8 text-gray-500">Loading TTI positivity data...</div>;
  if (!data) return <div className="text-center py-8 text-red-500">Failed to load data</div>;

  return (
    <div className="space-y-6">
      <Card>
        <CardContent className="pt-4">
          <div className="text-center mb-4">
            <div className="text-3xl font-bold text-red-600">{data.overall_positivity_pct}%</div>
            <div className="text-sm text-gray-500">Overall TTI Positivity Rate</div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Positivity by Test</CardTitle></CardHeader>
        <CardContent>
          <table className="w-full text-sm">
            <thead><tr className="border-b text-gray-500"><th className="text-left py-2">Test</th><th className="text-right py-2">Total</th><th className="text-right py-2">Reactive</th><th className="text-right py-2">Non-Reactive</th><th className="text-right py-2">Rate %</th></tr></thead>
            <tbody>
              {(data.by_test || []).map((t: any) => (
                <tr key={t.test_code} className="border-b">
                  <td className="py-2">{t.test_name} <span className="text-xs text-gray-400">({t.test_code})</span></td>
                  <td className="text-right py-2">{t.total_tested}</td>
                  <td className="text-right py-2 text-red-600 font-medium">{t.reactive}</td>
                  <td className="text-right py-2 text-green-600">{t.non_reactive}</td>
                  <td className="text-right py-2">
                    <Badge variant={parseFloat(t.positivity_pct || 0) > 1 ? "destructive" : "outline"}>
                      {t.positivity_pct || "0.00"}%
                    </Badge>
                  </td>
                </tr>
              ))}
              {(data.by_test || []).length === 0 && <tr><td colSpan={5} className="text-center py-4 text-gray-400">No TTI data</td></tr>}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Monthly Positivity (12 months)</CardTitle></CardHeader>
        <CardContent>
          <div className="space-y-1">
            {(data.monthly_positivity || []).map((m: any) => (
              <div key={m.month} className="flex items-center gap-2 text-xs">
                <span className="w-16 text-gray-500">{m.month}</span>
                <Badge variant="outline" className="text-green-600">{m.total} tested</Badge>
                <Badge variant={parseInt(m.reactive) > 0 ? "destructive" : "outline"}>{m.reactive} reactive</Badge>
              </div>
            ))}
            {(data.monthly_positivity || []).length === 0 && <div className="text-center py-4 text-gray-400">No data</div>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function ComponentProductionReport() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch("/blood-bank/reports/component-production")
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="text-center py-8 text-gray-500">Loading component production data...</div>;
  if (!data) return <div className="text-center py-8 text-red-500">Failed to load data</div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-sm">Components by Type</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="border-b"><th className="text-left py-1">Component</th><th className="text-left py-1">Code</th><th className="text-right py-1">Count</th></tr></thead>
              <tbody>
                {(data.by_component || []).map((c: any) => (
                  <tr key={c.component_code} className="border-b"><td className="py-1">{c.component_name}</td><td className="py-1 text-gray-400 text-xs">{c.component_code}</td><td className="text-right py-1 font-medium">{c.cnt}</td></tr>
                ))}
                {(data.by_component || []).length === 0 && <tr><td colSpan={3} className="text-center py-4 text-gray-400">No data</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Processing by Type</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="border-b"><th className="text-left py-1">Type</th><th className="text-right py-1">Total</th><th className="text-right py-1">Completed</th></tr></thead>
              <tbody>
                {(data.processing_by_type || []).map((p: any) => (
                  <tr key={p.processing_type} className="border-b">
                    <td className="py-1 capitalize">{(p.processing_type || "").replace(/_/g, " ")}</td>
                    <td className="text-right py-1">{p.cnt}</td>
                    <td className="text-right py-1 text-green-600">{p.completed}</td>
                  </tr>
                ))}
                {(data.processing_by_type || []).length === 0 && <tr><td colSpan={3} className="text-center py-4 text-gray-400">No data</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">QC Summary</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="border-b"><th className="text-left py-1">QC Type</th><th className="text-right py-1">Total</th><th className="text-right py-1">Pass</th><th className="text-right py-1">Fail</th></tr></thead>
              <tbody>
                {(data.qc_summary || []).map((q: any) => (
                  <tr key={q.qc_type} className="border-b">
                    <td className="py-1 capitalize">{(q.qc_type || "").replace(/_/g, " ")}</td>
                    <td className="text-right py-1">{q.total}</td>
                    <td className="text-right py-1 text-green-600">{q.passed}</td>
                    <td className="text-right py-1 text-red-600">{q.failed}</td>
                  </tr>
                ))}
                {(data.qc_summary || []).length === 0 && <tr><td colSpan={4} className="text-center py-4 text-gray-400">No data</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Monthly Separations (12 months)</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-1">
              {(data.monthly_separation || []).map((m: any) => (
                <div key={m.month} className="flex items-center gap-2 text-xs">
                  <span className="w-16 text-gray-500">{m.month}</span>
                  <Badge variant="outline">{m.separations} sep</Badge>
                  <Badge variant="outline" className="text-blue-600">{m.components} comp</Badge>
                </div>
              ))}
              {(data.monthly_separation || []).length === 0 && <div className="text-center py-4 text-gray-400">No data</div>}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// STAGE 9: HEMOVIGILANCE & REGULATORY
// ═══════════════════════════════════════════════════════════════════════

const REACTION_CATEGORIES: Record<string, string> = {
  acute_hemolytic: "Acute Hemolytic", delayed_hemolytic: "Delayed Hemolytic",
  febrile_non_hemolytic: "Febrile Non-Hemolytic", allergic: "Allergic",
  anaphylactic: "Anaphylactic", taco: "TACO", trali: "TRALI",
  tta: "TTA", bacterial_contamination: "Bacterial Contamination",
  ptp: "PTP", ta_gvhd: "TA-GvHD", hypotensive: "Hypotensive", other: "Other",
};
const SEVERITY_LABELS: Record<string, string> = {
  grade_1: "Grade 1 (Mild)", grade_2: "Grade 2 (Moderate)",
  grade_3: "Grade 3 (Severe)", grade_4: "Grade 4 (Life-threatening)",
  fatal: "Fatal",
};
const IMPUTABILITY_LABELS: Record<string, string> = {
  definite: "Definite", probable: "Probable", possible: "Possible",
  unlikely: "Unlikely", excluded: "Excluded", not_assessable: "Not Assessable",
};

function TransfusionReactionsHV() {
  const [reactions, setReactions] = useState<any[]>([]);
  const [filter, setFilter] = useState("all");
  const [summary, setSummary] = useState<any>(null);
  const [showForm, setShowForm] = useState(false);
  const [showInvestigate, setShowInvestigate] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [invForm, setInvForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const load = useCallback(() => {
    apiFetch(`/blood-bank/transfusion-reactions?status=${filter}`).then(setReactions).catch(() => {});
    apiFetch("/blood-bank/transfusion-reactions/summary").then(setSummary).catch(() => {});
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleReport = async () => {
    try {
      setMsg("");
      await apiFetch("/blood-bank/transfusion-reactions", { method: "POST", body: JSON.stringify(form) });
      setMsg("Reaction reported");
      setShowForm(false);
      setForm({});
      load();
    } catch (e: any) { setMsg(e.message); }
  };

  const handleInvestigate = async () => {
    try {
      setMsg("");
      await apiFetch(`/blood-bank/transfusion-reactions/${showInvestigate.id}/investigate`, {
        method: "PUT", body: JSON.stringify(invForm),
      });
      setMsg("Investigation updated");
      setShowInvestigate(null);
      setInvForm({});
      load();
    } catch (e: any) { setMsg(e.message); }
  };

  return (
    <div className="space-y-4">
      {summary && (
        <div className="grid grid-cols-3 gap-4">
          <Card><CardContent className="pt-4 text-center">
            <div className="text-2xl font-bold">{summary.total}</div>
            <div className="text-xs text-gray-500">Total Reactions</div>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <div className="text-2xl font-bold text-yellow-600">{summary.pending}</div>
            <div className="text-xs text-gray-500">Pending Investigation</div>
          </CardContent></Card>
          <Card><CardContent className="pt-4 text-center">
            <div className="text-2xl font-bold text-blue-600">{summary.under_investigation}</div>
            <div className="text-xs text-gray-500">Under Investigation</div>
          </CardContent></Card>
        </div>
      )}

      {msg && <div className="text-sm text-blue-600 bg-blue-50 p-2 rounded">{msg}</div>}

      <div className="flex items-center gap-2">
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="under_investigation">Under Investigation</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
            <SelectItem value="closed">Closed</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" onClick={() => { setShowForm(true); setShowInvestigate(null); }}>
          <Plus className="w-4 h-4 mr-1" /> Report Reaction
        </Button>
      </div>

      {showForm && (
        <Card>
          <CardHeader><CardTitle className="text-sm">Report Transfusion Reaction</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div><Label className="text-xs">Bag ID *</Label><Input type="number" value={form.bag_id || ""} onChange={e => set("bag_id", parseInt(e.target.value))} /></div>
              <div><Label className="text-xs">Patient MRN *</Label><Input value={form.patient_mrn || ""} onChange={e => set("patient_mrn", e.target.value)} /></div>
              <div><Label className="text-xs">Patient Name</Label><Input value={form.patient_name || ""} onChange={e => set("patient_name", e.target.value)} /></div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Reaction Category *</Label>
                <Select value={form.reaction_category || "none_selected"} onValueChange={v => set("reaction_category", v === "none_selected" ? "" : v)}>
                  <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select...</SelectItem>
                    {Object.entries(REACTION_CATEGORIES).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Severity *</Label>
                <Select value={form.reaction_severity || "none_selected"} onValueChange={v => set("reaction_severity", v === "none_selected" ? "" : v)}>
                  <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select...</SelectItem>
                    {Object.entries(SEVERITY_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Imputability</Label>
                <Select value={form.imputability || "none_selected"} onValueChange={v => set("imputability", v === "none_selected" ? "" : v)}>
                  <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select...</SelectItem>
                    {Object.entries(IMPUTABILITY_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Onset Time</Label><Input type="datetime-local" value={form.onset_time || ""} onChange={e => set("onset_time", e.target.value)} /></div>
              <div><Label className="text-xs">Outcome</Label>
                <Select value={form.outcome || "none_selected"} onValueChange={v => set("outcome", v === "none_selected" ? "" : v)}>
                  <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select...</SelectItem>
                    <SelectItem value="recovered">Recovered</SelectItem>
                    <SelectItem value="recovered_sequelae">Recovered with Sequelae</SelectItem>
                    <SelectItem value="not_recovered">Not Recovered</SelectItem>
                    <SelectItem value="fatal">Fatal</SelectItem>
                    <SelectItem value="unknown">Unknown</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div><Label className="text-xs">Symptoms</Label><Textarea value={form.symptoms || ""} onChange={e => set("symptoms", e.target.value)} rows={2} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Clinical Findings</Label><Textarea value={form.clinical_findings || ""} onChange={e => set("clinical_findings", e.target.value)} rows={2} /></div>
              <div><Label className="text-xs">Management Actions</Label><Textarea value={form.management_actions || ""} onChange={e => set("management_actions", e.target.value)} rows={2} /></div>
            </div>
            <div><Label className="text-xs">Reported By</Label><Input value={form.reported_by || ""} onChange={e => set("reported_by", e.target.value)} /></div>
            <div className="flex gap-2">
              <Button size="sm" onClick={handleReport}>Report Reaction</Button>
              <Button size="sm" variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {showInvestigate && (
        <Card>
          <CardHeader><CardTitle className="text-sm">Investigate Reaction #{showInvestigate.id} - {showInvestigate.bag_number}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Investigation Status</Label>
                <Select value={invForm.investigation_status || showInvestigate.investigation_status} onValueChange={v => setInvForm((p: any) => ({ ...p, investigation_status: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="under_investigation">Under Investigation</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="closed">Closed</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Investigated By</Label><Input value={invForm.investigated_by || ""} onChange={e => setInvForm((p: any) => ({ ...p, investigated_by: e.target.value }))} /></div>
            </div>
            <div><Label className="text-xs">Investigation Findings</Label><Textarea value={invForm.investigation_findings || ""} onChange={e => setInvForm((p: any) => ({ ...p, investigation_findings: e.target.value }))} rows={2} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Corrective Actions</Label><Textarea value={invForm.corrective_actions || ""} onChange={e => setInvForm((p: any) => ({ ...p, corrective_actions: e.target.value }))} rows={2} /></div>
              <div><Label className="text-xs">Preventive Actions</Label><Textarea value={invForm.preventive_actions || ""} onChange={e => setInvForm((p: any) => ({ ...p, preventive_actions: e.target.value }))} rows={2} /></div>
            </div>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2">
                <Switch checked={invForm.shot_reported || false} onCheckedChange={v => setInvForm((p: any) => ({ ...p, shot_reported: v }))} />
                <Label className="text-xs">SHOT Reported</Label>
              </div>
              {invForm.shot_reported && <Input placeholder="SHOT Reference" value={invForm.shot_reference || ""} onChange={e => setInvForm((p: any) => ({ ...p, shot_reference: e.target.value }))} className="w-48" />}
              <div className="flex items-center gap-2">
                <Switch checked={invForm.notified_to_authority || false} onCheckedChange={v => setInvForm((p: any) => ({ ...p, notified_to_authority: v }))} />
                <Label className="text-xs">Notified to Authority</Label>
              </div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={handleInvestigate}>Update Investigation</Button>
              <Button size="sm" variant="outline" onClick={() => setShowInvestigate(null)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="pt-4">
          <table className="w-full text-xs">
            <thead><tr className="border-b text-gray-500">
              <th className="text-left py-2">ID</th><th className="text-left py-2">Bag</th><th className="text-left py-2">Patient</th>
              <th className="text-left py-2">Category</th><th className="text-left py-2">Severity</th><th className="text-left py-2">Status</th>
              <th className="text-left py-2">Reported</th><th className="text-right py-2">Actions</th>
            </tr></thead>
            <tbody>
              {reactions.map((r: any) => (
                <tr key={r.id} className="border-b hover:bg-gray-50">
                  <td className="py-2">{r.id}</td>
                  <td className="py-2">{r.bag_number}</td>
                  <td className="py-2">{r.patient_mrn} - {r.patient_name}</td>
                  <td className="py-2"><Badge variant="outline" className="text-xs">{REACTION_CATEGORIES[r.reaction_category] || r.reaction_category}</Badge></td>
                  <td className="py-2">
                    <Badge variant={r.reaction_severity === "fatal" ? "destructive" : r.reaction_severity === "grade_4" ? "destructive" : "outline"} className="text-xs">
                      {SEVERITY_LABELS[r.reaction_severity] || r.reaction_severity}
                    </Badge>
                  </td>
                  <td className="py-2">
                    <Badge variant={r.investigation_status === "pending" ? "destructive" : r.investigation_status === "completed" ? "outline" : "secondary"} className="text-xs capitalize">
                      {(r.investigation_status || "").replace(/_/g, " ")}
                    </Badge>
                  </td>
                  <td className="py-2">{r.reported_date ? new Date(r.reported_date).toLocaleDateString() : "-"}</td>
                  <td className="py-2 text-right">
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => { setShowInvestigate(r); setInvForm({}); setShowForm(false); }}>
                      <Eye className="w-3 h-3 mr-1" /> Investigate
                    </Button>
                  </td>
                </tr>
              ))}
              {reactions.length === 0 && <tr><td colSpan={8} className="text-center py-8 text-gray-400">No transfusion reactions recorded</td></tr>}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

function LookbackTraceback() {
  const [cases, setCases] = useState<any[]>([]);
  const [filter, setFilter] = useState("all");
  const [showForm, setShowForm] = useState(false);
  const [showUpdate, setShowUpdate] = useState<any>(null);
  const [form, setForm] = useState<any>({ case_type: "lookback" });
  const [updForm, setUpdForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const load = useCallback(() => {
    apiFetch(`/blood-bank/lookback-traceback?case_type=${filter}`).then(setCases).catch(() => {});
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleCreate = async () => {
    try {
      setMsg("");
      await apiFetch("/blood-bank/lookback-traceback", { method: "POST", body: JSON.stringify(form) });
      setMsg("Case created");
      setShowForm(false);
      setForm({ case_type: "lookback" });
      load();
    } catch (e: any) { setMsg(e.message); }
  };

  const handleUpdate = async () => {
    try {
      setMsg("");
      await apiFetch(`/blood-bank/lookback-traceback/${showUpdate.id}`, {
        method: "PUT", body: JSON.stringify(updForm),
      });
      setMsg("Case updated");
      setShowUpdate(null);
      setUpdForm({});
      load();
    } catch (e: any) { setMsg(e.message); }
  };

  return (
    <div className="space-y-4">
      {msg && <div className="text-sm text-blue-600 bg-blue-50 p-2 rounded">{msg}</div>}
      <div className="flex items-center gap-2">
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Cases</SelectItem>
            <SelectItem value="lookback">Lookback</SelectItem>
            <SelectItem value="traceback">Traceback</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" onClick={() => { setShowForm(true); setShowUpdate(null); }}>
          <Plus className="w-4 h-4 mr-1" /> New Case
        </Button>
      </div>

      {showForm && (
        <Card>
          <CardHeader><CardTitle className="text-sm">New Lookback/Traceback Case</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Case Type *</Label>
                <Select value={form.case_type} onValueChange={v => set("case_type", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="lookback">Lookback</SelectItem>
                    <SelectItem value="traceback">Traceback</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Donor ID (if applicable)</Label><Input type="number" value={form.donor_id || ""} onChange={e => set("donor_id", e.target.value ? parseInt(e.target.value) : null)} /></div>
              <div><Label className="text-xs">Patient MRN (if applicable)</Label><Input value={form.patient_mrn || ""} onChange={e => set("patient_mrn", e.target.value)} /></div>
            </div>
            <div><Label className="text-xs">Trigger Event *</Label><Textarea value={form.trigger_event || ""} onChange={e => set("trigger_event", e.target.value)} rows={2} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Bag IDs (comma-separated)</Label><Input value={form.bag_ids || ""} onChange={e => set("bag_ids", e.target.value)} /></div>
              <div><Label className="text-xs">Initiated By</Label><Input value={form.initiated_by || ""} onChange={e => set("initiated_by", e.target.value)} /></div>
            </div>
            <div><Label className="text-xs">Affected Components</Label><Input value={form.affected_components || ""} onChange={e => set("affected_components", e.target.value)} /></div>
            <div className="flex gap-2">
              <Button size="sm" onClick={handleCreate}>Create Case</Button>
              <Button size="sm" variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {showUpdate && (
        <Card>
          <CardHeader><CardTitle className="text-sm">Update Case {showUpdate.reference_number}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Status</Label>
                <Select value={updForm.investigation_status || showUpdate.investigation_status} onValueChange={v => setUpdForm((p: any) => ({ ...p, investigation_status: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="initiated">Initiated</SelectItem>
                    <SelectItem value="in_progress">In Progress</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="closed">Closed</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Completed By</Label><Input value={updForm.completed_by || ""} onChange={e => setUpdForm((p: any) => ({ ...p, completed_by: e.target.value }))} /></div>
            </div>
            <div><Label className="text-xs">Findings</Label><Textarea value={updForm.findings || ""} onChange={e => setUpdForm((p: any) => ({ ...p, findings: e.target.value }))} rows={2} /></div>
            <div><Label className="text-xs">Actions Taken</Label><Textarea value={updForm.actions_taken || ""} onChange={e => setUpdForm((p: any) => ({ ...p, actions_taken: e.target.value }))} rows={2} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Recipients Notified</Label><Input type="number" value={updForm.recipients_notified ?? ""} onChange={e => setUpdForm((p: any) => ({ ...p, recipients_notified: parseInt(e.target.value) || 0 }))} /></div>
              <div><Label className="text-xs">Recipients Tested</Label><Input type="number" value={updForm.recipients_tested ?? ""} onChange={e => setUpdForm((p: any) => ({ ...p, recipients_tested: parseInt(e.target.value) || 0 }))} /></div>
            </div>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2">
                <Switch checked={updForm.follow_up_required || false} onCheckedChange={v => setUpdForm((p: any) => ({ ...p, follow_up_required: v }))} />
                <Label className="text-xs">Follow-up Required</Label>
              </div>
            </div>
            {updForm.follow_up_required && (
              <div><Label className="text-xs">Follow-up Notes</Label><Textarea value={updForm.follow_up_notes || ""} onChange={e => setUpdForm((p: any) => ({ ...p, follow_up_notes: e.target.value }))} rows={2} /></div>
            )}
            <div className="flex gap-2">
              <Button size="sm" onClick={handleUpdate}>Update Case</Button>
              <Button size="sm" variant="outline" onClick={() => setShowUpdate(null)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="pt-4">
          <table className="w-full text-xs">
            <thead><tr className="border-b text-gray-500">
              <th className="text-left py-2">Ref</th><th className="text-left py-2">Type</th><th className="text-left py-2">Trigger Event</th>
              <th className="text-left py-2">Donor</th><th className="text-left py-2">Patient</th><th className="text-left py-2">Status</th>
              <th className="text-left py-2">Created</th><th className="text-right py-2">Actions</th>
            </tr></thead>
            <tbody>
              {cases.map((c: any) => (
                <tr key={c.id} className="border-b hover:bg-gray-50">
                  <td className="py-2 font-mono text-xs">{c.reference_number}</td>
                  <td className="py-2"><Badge variant={c.case_type === "lookback" ? "outline" : "secondary"} className="text-xs capitalize">{c.case_type}</Badge></td>
                  <td className="py-2 max-w-[200px] truncate">{c.trigger_event}</td>
                  <td className="py-2">{c.donor_code ? `${c.donor_code} - ${c.first_name} ${c.last_name}` : "-"}</td>
                  <td className="py-2">{c.patient_mrn || "-"}</td>
                  <td className="py-2"><Badge variant={c.investigation_status === "completed" ? "outline" : "secondary"} className="text-xs capitalize">{(c.investigation_status || "").replace(/_/g, " ")}</Badge></td>
                  <td className="py-2">{c.created_at ? new Date(c.created_at).toLocaleDateString() : "-"}</td>
                  <td className="py-2 text-right">
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => { setShowUpdate(c); setUpdForm({}); setShowForm(false); }}>
                      <Eye className="w-3 h-3 mr-1" /> Update
                    </Button>
                  </td>
                </tr>
              ))}
              {cases.length === 0 && <tr><td colSpan={8} className="text-center py-8 text-gray-400">No lookback/traceback cases</td></tr>}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

const COMPLIANCE_TYPES: Record<string, string> = {
  license_renewal: "License Renewal", inspection: "Inspection", audit: "Audit",
  accreditation: "Accreditation", sop_review: "SOP Review",
  equipment_calibration: "Equipment Calibration", staff_training: "Staff Training",
  proficiency_testing: "Proficiency Testing", external_qa: "External QA",
};

function RegulatoryCompliance() {
  const [items, setItems] = useState<any[]>([]);
  const [filter, setFilter] = useState("all");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const load = useCallback(() => {
    apiFetch(`/blood-bank/regulatory-compliance?status=${filter}`).then(setItems).catch(() => {});
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const handleCreate = async () => {
    try {
      setMsg("");
      await apiFetch("/blood-bank/regulatory-compliance", { method: "POST", body: JSON.stringify(form) });
      setMsg("Compliance item created");
      setShowForm(false);
      setForm({});
      load();
    } catch (e: any) { setMsg(e.message); }
  };

  const handleUpdateStatus = async (id: number, status: string) => {
    try {
      await apiFetch(`/blood-bank/regulatory-compliance/${id}`, {
        method: "PUT",
        body: JSON.stringify({
          compliance_status: status,
          completed_date: status === "completed" ? new Date().toISOString().split("T")[0] : null,
        }),
      });
      load();
    } catch (e: any) { setMsg(e.message); }
  };

  const overdue = items.filter(i => i.compliance_status !== "completed" && i.compliance_status !== "waived" && new Date(i.due_date) < new Date()).length;
  const pending = items.filter(i => i.compliance_status === "pending").length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-4">
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold">{items.length}</div>
          <div className="text-xs text-gray-500">Total Items</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-yellow-600">{pending}</div>
          <div className="text-xs text-gray-500">Pending</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4 text-center">
          <div className="text-2xl font-bold text-red-600">{overdue}</div>
          <div className="text-xs text-gray-500">Overdue</div>
        </CardContent></Card>
      </div>

      {msg && <div className="text-sm text-blue-600 bg-blue-50 p-2 rounded">{msg}</div>}

      <div className="flex items-center gap-2">
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="in_progress">In Progress</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
            <SelectItem value="overdue">Overdue</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" onClick={() => setShowForm(true)}>
          <Plus className="w-4 h-4 mr-1" /> Add Item
        </Button>
      </div>

      {showForm && (
        <Card>
          <CardHeader><CardTitle className="text-sm">New Compliance Item</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Type *</Label>
                <Select value={form.compliance_type || "none_selected"} onValueChange={v => set("compliance_type", v === "none_selected" ? "" : v)}>
                  <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_selected">Select...</SelectItem>
                    {Object.entries(COMPLIANCE_TYPES).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Title *</Label><Input value={form.title || ""} onChange={e => set("title", e.target.value)} /></div>
            </div>
            <div><Label className="text-xs">Description</Label><Textarea value={form.description || ""} onChange={e => set("description", e.target.value)} rows={2} /></div>
            <div className="grid grid-cols-3 gap-3">
              <div><Label className="text-xs">Due Date *</Label><Input type="date" value={form.due_date || ""} onChange={e => set("due_date", e.target.value)} /></div>
              <div><Label className="text-xs">Responsible Person</Label><Input value={form.responsible_person || ""} onChange={e => set("responsible_person", e.target.value)} /></div>
              <div><Label className="text-xs">Authority</Label><Input value={form.authority_name || ""} onChange={e => set("authority_name", e.target.value)} /></div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={handleCreate}>Create</Button>
              <Button size="sm" variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="pt-4">
          <table className="w-full text-xs">
            <thead><tr className="border-b text-gray-500">
              <th className="text-left py-2">Type</th><th className="text-left py-2">Title</th><th className="text-left py-2">Due Date</th>
              <th className="text-left py-2">Responsible</th><th className="text-left py-2">Status</th><th className="text-right py-2">Actions</th>
            </tr></thead>
            <tbody>
              {items.map((item: any) => {
                const isOverdue = item.compliance_status !== "completed" && item.compliance_status !== "waived" && new Date(item.due_date) < new Date();
                return (
                  <tr key={item.id} className={`border-b hover:bg-gray-50 ${isOverdue ? "bg-red-50" : ""}`}>
                    <td className="py-2"><Badge variant="outline" className="text-xs">{COMPLIANCE_TYPES[item.compliance_type] || item.compliance_type}</Badge></td>
                    <td className="py-2">{item.title}</td>
                    <td className="py-2">{item.due_date ? new Date(item.due_date).toLocaleDateString() : "-"} {isOverdue && <Badge variant="destructive" className="text-xs ml-1">Overdue</Badge>}</td>
                    <td className="py-2">{item.responsible_person || "-"}</td>
                    <td className="py-2"><Badge variant={item.compliance_status === "completed" ? "outline" : item.compliance_status === "overdue" ? "destructive" : "secondary"} className="text-xs capitalize">{(item.compliance_status || "").replace(/_/g, " ")}</Badge></td>
                    <td className="py-2 text-right">
                      {item.compliance_status !== "completed" && (
                        <div className="flex gap-1 justify-end">
                          {item.compliance_status === "pending" && <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => handleUpdateStatus(item.id, "in_progress")}>Start</Button>}
                          <Button size="sm" variant="ghost" className="h-6 text-xs text-green-600" onClick={() => handleUpdateStatus(item.id, "completed")}>Complete</Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {items.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-gray-400">No compliance items</td></tr>}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

export default function BloodBank() {
  const [tab, setTab] = useState("config");

  return (
    <div className="p-6 max-w-[1400px] mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Blood Bank Management</h1>
          <p className="text-sm text-gray-500 mt-1">Complete Blood Bank Information System</p>
        </div>
        <div className="flex items-center gap-2">
          <AlertsPanel />
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-6 flex-wrap h-auto gap-1">
          <TabsTrigger value="config" className="text-xs gap-1">
            <Settings2 className="w-3.5 h-3.5" /> Configuration
          </TabsTrigger>
          <TabsTrigger value="components" className="text-xs gap-1">
            <Droplets className="w-3.5 h-3.5" /> Components
          </TabsTrigger>
          <TabsTrigger value="blood-groups" className="text-xs gap-1">
            <Droplets className="w-3.5 h-3.5" /> Blood Groups
          </TabsTrigger>
          <TabsTrigger value="tti-tests" className="text-xs gap-1">
            <ShieldCheck className="w-3.5 h-3.5" /> TTI Tests
          </TabsTrigger>
          <TabsTrigger value="equipment" className="text-xs gap-1">
            <Thermometer className="w-3.5 h-3.5" /> Storage Equipment
          </TabsTrigger>
          <TabsTrigger value="deferrals" className="text-xs gap-1">
            <AlertTriangle className="w-3.5 h-3.5" /> Deferrals
          </TabsTrigger>
          <TabsTrigger value="compatibility" className="text-xs gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Compatibility
          </TabsTrigger>
          <Separator orientation="vertical" className="h-6 mx-1" />
          <TabsTrigger value="donor-dashboard" className="text-xs gap-1">
            <Heart className="w-3.5 h-3.5" /> Donor Dashboard
          </TabsTrigger>
          <TabsTrigger value="donor-list" className="text-xs gap-1">
            <Users className="w-3.5 h-3.5" /> Donors
          </TabsTrigger>
          <TabsTrigger value="donor-deferrals" className="text-xs gap-1">
            <Ban className="w-3.5 h-3.5" /> Active Deferrals
          </TabsTrigger>
          <TabsTrigger value="camps" className="text-xs gap-1">
            <MapPin className="w-3.5 h-3.5" /> Camps
          </TabsTrigger>
          <TabsTrigger value="appointments" className="text-xs gap-1">
            <Calendar className="w-3.5 h-3.5" /> Appointments
          </TabsTrigger>
          <Separator orientation="vertical" className="h-6 mx-1" />
          <TabsTrigger value="collection-dashboard" className="text-xs gap-1">
            <Heart className="w-3.5 h-3.5" /> Collection Stats
          </TabsTrigger>
          <TabsTrigger value="donations" className="text-xs gap-1">
            <Droplets className="w-3.5 h-3.5" /> Donations
          </TabsTrigger>
          <TabsTrigger value="blood-bags" className="text-xs gap-1">
            <Droplets className="w-3.5 h-3.5" /> Blood Bags
          </TabsTrigger>
          <TabsTrigger value="adverse-reactions" className="text-xs gap-1">
            <AlertTriangle className="w-3.5 h-3.5" /> Reactions
          </TabsTrigger>
          <Separator orientation="vertical" className="h-6 mx-1" />
          <TabsTrigger value="separation" className="text-xs gap-1">
            <Droplets className="w-3.5 h-3.5" /> Separation
          </TabsTrigger>
          <TabsTrigger value="processing" className="text-xs gap-1">
            <RefreshCw className="w-3.5 h-3.5" /> Processing
          </TabsTrigger>
          <TabsTrigger value="quality-control" className="text-xs gap-1">
            <ClipboardCheck className="w-3.5 h-3.5" /> QC
          </TabsTrigger>
          <TabsTrigger value="tti-testing" className="text-xs gap-1">
            <ShieldCheck className="w-3.5 h-3.5" /> TTI Testing
          </TabsTrigger>
          <TabsTrigger value="blood-grouping" className="text-xs gap-1">
            <Droplets className="w-3.5 h-3.5" /> Grouping
          </TabsTrigger>
          <TabsTrigger value="crossmatch" className="text-xs gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Crossmatch
          </TabsTrigger>
          <Separator orientation="vertical" className="h-6 mx-1" />
          <TabsTrigger value="stock-dashboard" className="text-xs gap-1">
            <Package className="w-3.5 h-3.5" /> Stock
          </TabsTrigger>
          <TabsTrigger value="add-inventory" className="text-xs gap-1">
            <Plus className="w-3.5 h-3.5" /> Add to Stock
          </TabsTrigger>
          <TabsTrigger value="discards" className="text-xs gap-1">
            <Trash2 className="w-3.5 h-3.5" /> Discards
          </TabsTrigger>
          <TabsTrigger value="temp-monitoring" className="text-xs gap-1">
            <Thermometer className="w-3.5 h-3.5" /> Temp Log
          </TabsTrigger>
          <Separator orientation="vertical" className="h-6 mx-1" />
          <TabsTrigger value="req-dashboard" className="text-xs gap-1">
            <FileText className="w-3.5 h-3.5" /> Req Stats
          </TabsTrigger>
          <TabsTrigger value="requisitions" className="text-xs gap-1">
            <FileText className="w-3.5 h-3.5" /> Requisitions
          </TabsTrigger>
          <TabsTrigger value="blood-issue" className="text-xs gap-1">
            <Truck className="w-3.5 h-3.5" /> Issue
          </TabsTrigger>
          <TabsTrigger value="transfusions" className="text-xs gap-1">
            <Activity className="w-3.5 h-3.5" /> Transfusions
          </TabsTrigger>
          <Separator orientation="vertical" className="h-6 mx-1" />
          <TabsTrigger value="rpt-donors" className="text-xs gap-1">
            <BarChart3 className="w-3.5 h-3.5" /> Donor Stats
          </TabsTrigger>
          <TabsTrigger value="rpt-collections" className="text-xs gap-1">
            <BarChart3 className="w-3.5 h-3.5" /> Collection Trends
          </TabsTrigger>
          <TabsTrigger value="rpt-wastage" className="text-xs gap-1">
            <BarChart3 className="w-3.5 h-3.5" /> Wastage
          </TabsTrigger>
          <TabsTrigger value="rpt-utilization" className="text-xs gap-1">
            <BarChart3 className="w-3.5 h-3.5" /> Utilization
          </TabsTrigger>
          <TabsTrigger value="rpt-tti" className="text-xs gap-1">
            <ShieldCheck className="w-3.5 h-3.5" /> TTI Rates
          </TabsTrigger>
          <TabsTrigger value="rpt-components" className="text-xs gap-1">
            <BarChart3 className="w-3.5 h-3.5" /> Production
          </TabsTrigger>
          <Separator orientation="vertical" className="h-6 mx-1" />
          <TabsTrigger value="hv-reactions" className="text-xs gap-1">
            <AlertOctagon className="w-3.5 h-3.5" /> Reactions HV
          </TabsTrigger>
          <TabsTrigger value="hv-lookback" className="text-xs gap-1">
            <BookOpen className="w-3.5 h-3.5" /> Lookback
          </TabsTrigger>
          <TabsTrigger value="hv-compliance" className="text-xs gap-1">
            <Shield className="w-3.5 h-3.5" /> Compliance
          </TabsTrigger>
        </TabsList>

        <TabsContent value="config"><BloodBankConfig /></TabsContent>
        <TabsContent value="components"><BloodComponentsMaster /></TabsContent>
        <TabsContent value="blood-groups"><BloodGroupStock /></TabsContent>
        <TabsContent value="tti-tests"><TTITestsMaster /></TabsContent>
        <TabsContent value="equipment"><StorageEquipment /></TabsContent>
        <TabsContent value="deferrals"><DeferralMaster /></TabsContent>
        <TabsContent value="compatibility"><CompatibilityMatrix /></TabsContent>
        <TabsContent value="donor-dashboard"><DonorDashboard /></TabsContent>
        <TabsContent value="donor-list"><DonorList /></TabsContent>
        <TabsContent value="donor-deferrals"><ActiveDeferrals /></TabsContent>
        <TabsContent value="camps"><DonationCamps /></TabsContent>
        <TabsContent value="appointments"><DonorAppointments /></TabsContent>
        <TabsContent value="collection-dashboard"><CollectionDashboard /></TabsContent>
        <TabsContent value="donations"><DonationsList /></TabsContent>
        <TabsContent value="blood-bags"><BloodBagInventory /></TabsContent>
        <TabsContent value="adverse-reactions"><AdverseReactionsLog /></TabsContent>
        <TabsContent value="separation"><ComponentSeparation /></TabsContent>
        <TabsContent value="processing"><ComponentProcessing /></TabsContent>
        <TabsContent value="quality-control"><QualityControl /></TabsContent>
        <TabsContent value="tti-testing"><TTITesting /></TabsContent>
        <TabsContent value="blood-grouping"><BloodGrouping /></TabsContent>
        <TabsContent value="crossmatch"><CrossmatchPanel /></TabsContent>
        <TabsContent value="stock-dashboard"><BloodStockDashboard /></TabsContent>
        <TabsContent value="add-inventory"><AddToInventory /></TabsContent>
        <TabsContent value="discards"><StockDiscards /></TabsContent>
        <TabsContent value="temp-monitoring"><TemperatureMonitoring /></TabsContent>
        <TabsContent value="req-dashboard"><RequisitionDashboard /></TabsContent>
        <TabsContent value="requisitions"><RequisitionList /></TabsContent>
        <TabsContent value="blood-issue"><BloodIssue /></TabsContent>
        <TabsContent value="transfusions"><TransfusionRecords /></TabsContent>
        <TabsContent value="rpt-donors"><DonorStatisticsReport /></TabsContent>
        <TabsContent value="rpt-collections"><CollectionTrendsReport /></TabsContent>
        <TabsContent value="rpt-wastage"><WastageAnalysisReport /></TabsContent>
        <TabsContent value="rpt-utilization"><StockUtilizationReport /></TabsContent>
        <TabsContent value="rpt-tti"><TTIPositivityReport /></TabsContent>
        <TabsContent value="rpt-components"><ComponentProductionReport /></TabsContent>
        <TabsContent value="hv-reactions"><TransfusionReactionsHV /></TabsContent>
        <TabsContent value="hv-lookback"><LookbackTraceback /></TabsContent>
        <TabsContent value="hv-compliance"><RegulatoryCompliance /></TabsContent>
      </Tabs>
    </div>
  );
}
