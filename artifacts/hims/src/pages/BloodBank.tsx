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
} from "lucide-react";

const API_BASE = import.meta.env.VITE_API_URL || "/api";

function getToken() {
  return localStorage.getItem("hims_access_token") || "";
}

async function apiFetch(url: string, options: any = {}) {
  const res = await fetch(API_BASE + url, {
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

export default function BloodBank() {
  const [tab, setTab] = useState("config");

  return (
    <div className="p-6 max-w-[1400px] mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Blood Bank Management</h1>
          <p className="text-sm text-gray-500 mt-1">Stage 1: Master Setup & Configuration</p>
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
        </TabsList>

        <TabsContent value="config"><BloodBankConfig /></TabsContent>
        <TabsContent value="components"><BloodComponentsMaster /></TabsContent>
        <TabsContent value="blood-groups"><BloodGroupStock /></TabsContent>
        <TabsContent value="tti-tests"><TTITestsMaster /></TabsContent>
        <TabsContent value="equipment"><StorageEquipment /></TabsContent>
        <TabsContent value="deferrals"><DeferralMaster /></TabsContent>
        <TabsContent value="compatibility"><CompatibilityMatrix /></TabsContent>
      </Tabs>
    </div>
  );
}
