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
  Settings2, Save, Plus, Search, RefreshCw, Eye,
  ArrowLeft, Trash2, ScanLine, Shield,
  Syringe, BrainCircuit, Building2, Users, AlertTriangle, FileText, Radiation,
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

const MODALITY_TYPES = [
  "X-ray","CT","MRI","USG","Echo","Mammography","fluoroscopy",
  "nuclear_medicine","PET_CT","DEXA","OPG","interventional","C_arm","portable_X-ray","portable_USG"
];
const CATEGORIES = ["plain","contrast","special_procedure","interventional","screening"];
const RADIATION_TYPES = ["ionising","non_ionising"];
const CONTRAST_TYPES = ["iodinated","gadolinium","microbubble","none"];
const DOSE_CATEGORIES = ["low","medium","high","non_ionising"];
const REFERRAL_TYPES = ["doctor","clinic","hospital","corporate","tpa","camp"];
const MRI_SAFETY = ["mri_safe","mri_conditional","mri_unsafe"];
const SEVERITY_LEVELS = ["critical","significant"];
const DOSE_SOURCES = ["AERB","IAEA","ICRP","local"];
const OSMOLALITY = ["iso","low","high"];

function RadiologyConfig() {
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    apiFetch("/radiology/config").then((data) => {
      if (data) { setForm(data); }
    });
  }, []);

  const save = async () => {
    setSaving(true); setMsg("");
    try {
      const result = await apiFetch("/radiology/config", { method: "POST", body: JSON.stringify(form) });
      setForm(result);
      setMsg("Configuration saved"); setTimeout(() => setMsg(""), 3000);
    } catch (err: any) { setMsg("Error: " + err.message); }
    setSaving(false);
  };

  const field = (label: string, key: string, type = "text", placeholder = "") => (
    <div className="space-y-1">
      <Label className="text-xs font-medium text-gray-600">{label}</Label>
      <Input type={type} value={form[key] || ""} onChange={(e) => setForm({ ...form, [key]: e.target.value })} placeholder={placeholder} className="h-9" />
    </div>
  );

  const toggle = (label: string, key: string) => (
    <div className="flex items-center justify-between py-2">
      <Label className="text-sm">{label}</Label>
      <Switch checked={!!form[key]} onCheckedChange={(v) => setForm({ ...form, [key]: v })} />
    </div>
  );

  return (
    <div className="space-y-6">
      {msg && <div className={`p-3 rounded text-sm ${msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700"}`}>{msg}</div>}

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">General & AERB Configuration</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {field("AERB Registration Number", "aerb_registration_number", "text", "AERB-XXXX")}
            {field("AERB Valid Upto", "aerb_valid_upto", "date")}
            {field("RSO AERB License Number", "rso_aerb_license_number", "text")}
            {field("Peer Review Percentage (%)", "peer_review_percentage", "number")}
            {field("Critical Result Timeout (mins)", "critical_result_timeout_mins", "number")}
            {field("Report Letterhead URL", "report_letterhead_url", "text")}
          </div>
          <Separator className="my-4" />
          <div className="space-y-2">
            {toggle("Digital Signature Enabled", "digital_signature_enabled")}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">DICOM / PACS Configuration</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {field("PACS Server URL", "pacs_server_url")}
            {field("PACS AE Title", "pacs_ae_title")}
            {field("PACS Port", "pacs_port", "number")}
            {field("MWL Server URL", "mwl_server_url")}
            {field("MWL AE Title", "mwl_ae_title")}
            {field("MWL Port", "mwl_port", "number")}
            {field("DICOM Store AE Title", "dicom_store_ae_title")}
          </div>
          <Separator className="my-4" />
          {toggle("HL7 Enabled", "hl7_enabled")}
          {form.hl7_enabled && field("HL7 Endpoint", "hl7_endpoint")}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Walk-in Settings</CardTitle></CardHeader>
        <CardContent>
          <div className="space-y-2">
            {toggle("Walk-in Self-Referral Requires Radiologist Approval", "walkin_self_referral_requires_approval")}
            {toggle("Walk-in Patient Portal Enabled", "walkin_portal_enabled")}
          </div>
          <Separator className="my-4" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {field("Walk-in Report Validity (days)", "walkin_report_validity_days", "number")}
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Report Delivery Modes</Label>
              <div className="flex flex-wrap gap-3 pt-1">
                {["whatsapp","email","sms","print","portal"].map((mode) => {
                  const modes = form.walkin_report_delivery_modes || [];
                  const checked = modes.includes(mode);
                  return (
                    <label key={mode} className="flex items-center gap-1.5 text-sm">
                      <input type="checkbox" checked={checked} onChange={() => {
                        const updated = checked ? modes.filter((m: string) => m !== mode) : [...modes, mode];
                        setForm({ ...form, walkin_report_delivery_modes: updated });
                      }} className="rounded" />
                      {mode}
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={save} disabled={saving}><Save className="w-4 h-4 mr-2" />{saving ? "Saving..." : "Save Configuration"}</Button>
      </div>
    </div>
  );
}

function InvestigationMaster() {
  const [items, setItems] = useState<any[]>([]);
  const [filter, setFilter] = useState("all");
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const load = useCallback(() => {
    apiFetch(`/radiology/investigations?modality=${filter}`).then(setItems).catch(() => {});
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  const save = async () => {
    try {
      if (editItem) {
        await apiFetch(`/radiology/investigations/${editItem.id}`, { method: "PUT", body: JSON.stringify(form) });
      } else {
        await apiFetch("/radiology/investigations", { method: "POST", body: JSON.stringify(form) });
      }
      setShowForm(false); setEditItem(null); setForm({}); load();
      setMsg("Saved"); setTimeout(() => setMsg(""), 2000);
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  const openEdit = (item: any) => { setEditItem(item); setForm(item); setShowForm(true); };
  const openNew = () => { setEditItem(null); setForm({ modality: "X-ray", category: "plain", radiation_type: "ionising", contrast_type: "none", aerb_dose_category: "non_ionising", walkin_allowed: true, self_referral_allowed: true }); setShowForm(true); };

  if (showForm) return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setEditItem(null); }}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
      {msg && <div className={`p-2 rounded text-sm ${msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700"}`}>{msg}</div>}
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">{editItem ? "Edit Investigation" : "New Investigation"}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Investigation Name *</Label>
              <Input value={form.investigation_name || ""} onChange={(e) => setForm({ ...form, investigation_name: e.target.value })} className="h-9" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Modality *</Label>
              <Select value={form.modality || "X-ray"} onValueChange={(v) => setForm({ ...form, modality: v })}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>{MODALITY_TYPES.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Body Region</Label>
              <Input value={form.body_region || ""} onChange={(e) => setForm({ ...form, body_region: e.target.value })} className="h-9" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Category</Label>
              <Select value={form.category || "plain"} onValueChange={(v) => setForm({ ...form, category: v })}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>{CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Duration (mins)</Label>
              <Input type="number" value={form.standard_duration_mins || ""} onChange={(e) => setForm({ ...form, standard_duration_mins: parseInt(e.target.value) || null })} className="h-9" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Radiation Type</Label>
              <Select value={form.radiation_type || "ionising"} onValueChange={(v) => setForm({ ...form, radiation_type: v })}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>{RADIATION_TYPES.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">AERB Dose Category</Label>
              <Select value={form.aerb_dose_category || "non_ionising"} onValueChange={(v) => setForm({ ...form, aerb_dose_category: v })}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>{DOSE_CATEGORIES.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">CPT Code</Label>
              <Input value={form.cpt_code || ""} onChange={(e) => setForm({ ...form, cpt_code: e.target.value })} className="h-9" />
            </div>
          </div>
          <Separator />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="flex items-center justify-between"><Label className="text-sm">Contrast Required</Label><Switch checked={!!form.contrast_required} onCheckedChange={(v) => setForm({ ...form, contrast_required: v })} /></div>
            {form.contrast_required && (
              <div className="space-y-1">
                <Label className="text-xs font-medium text-gray-600">Contrast Type</Label>
                <Select value={form.contrast_type || "none"} onValueChange={(v) => setForm({ ...form, contrast_type: v })}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>{CONTRAST_TYPES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <div className="flex items-center justify-between"><Label className="text-sm">Laterality Applicable</Label><Switch checked={!!form.laterality_applicable} onCheckedChange={(v) => setForm({ ...form, laterality_applicable: v })} /></div>
            <div className="flex items-center justify-between"><Label className="text-sm">Fasting Required</Label><Switch checked={!!form.fasting_required} onCheckedChange={(v) => setForm({ ...form, fasting_required: v })} /></div>
            <div className="flex items-center justify-between"><Label className="text-sm">Full Bladder</Label><Switch checked={!!form.full_bladder_required} onCheckedChange={(v) => setForm({ ...form, full_bladder_required: v })} /></div>
            <div className="flex items-center justify-between"><Label className="text-sm">Sedation Possible</Label><Switch checked={!!form.sedation_possible} onCheckedChange={(v) => setForm({ ...form, sedation_possible: v })} /></div>
            <div className="flex items-center justify-between"><Label className="text-sm">Portable Possible</Label><Switch checked={!!form.portable_possible} onCheckedChange={(v) => setForm({ ...form, portable_possible: v })} /></div>
            <div className="flex items-center justify-between"><Label className="text-sm">Walk-in Allowed</Label><Switch checked={!!form.walkin_allowed} onCheckedChange={(v) => setForm({ ...form, walkin_allowed: v })} /></div>
            <div className="flex items-center justify-between"><Label className="text-sm">Self-Referral Allowed</Label><Switch checked={!!form.self_referral_allowed} onCheckedChange={(v) => setForm({ ...form, self_referral_allowed: v })} /></div>
            <div className="flex items-center justify-between"><Label className="text-sm">Requires Radiologist Approval</Label><Switch checked={!!form.self_referral_requires_radiologist_approval} onCheckedChange={(v) => setForm({ ...form, self_referral_requires_radiologist_approval: v })} /></div>
          </div>
          <Separator />
          <div className="space-y-1">
            <Label className="text-xs font-medium text-gray-600">Preparation Instructions</Label>
            <Textarea value={form.preparation_instructions || ""} onChange={(e) => setForm({ ...form, preparation_instructions: e.target.value })} rows={3} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => { setShowForm(false); setEditItem(null); }}>Cancel</Button>
            <Button onClick={save}><Save className="w-4 h-4 mr-2" />Save</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );

  return (
    <div className="space-y-4">
      {msg && <div className="p-2 rounded text-sm bg-green-50 text-green-700">{msg}</div>}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Select value={filter} onValueChange={setFilter}>
            <SelectTrigger className="h-9 w-48"><SelectValue placeholder="Filter by modality" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Modalities</SelectItem>
              {MODALITY_TYPES.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-4 h-4" /></Button>
        </div>
        <Button size="sm" onClick={openNew}><Plus className="w-4 h-4 mr-1" />Add Investigation</Button>
      </div>
      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="text-left p-3 font-medium text-gray-600">Code</th>
                  <th className="text-left p-3 font-medium text-gray-600">Investigation</th>
                  <th className="text-left p-3 font-medium text-gray-600">Modality</th>
                  <th className="text-left p-3 font-medium text-gray-600">Category</th>
                  <th className="text-left p-3 font-medium text-gray-600">Duration</th>
                  <th className="text-left p-3 font-medium text-gray-600">Radiation</th>
                  <th className="text-left p-3 font-medium text-gray-600">Walk-in</th>
                  <th className="text-left p-3 font-medium text-gray-600">Status</th>
                  <th className="text-left p-3 font-medium text-gray-600">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr><td colSpan={9} className="p-8 text-center text-gray-500">No investigations found. Click "Add Investigation" to create one.</td></tr>
                ) : items.map((item) => (
                  <tr key={item.id} className="border-b hover:bg-gray-50">
                    <td className="p-3 font-mono text-xs">{item.investigation_code}</td>
                    <td className="p-3 font-medium">{item.investigation_name}</td>
                    <td className="p-3"><Badge variant="outline">{item.modality}</Badge></td>
                    <td className="p-3">{item.category}</td>
                    <td className="p-3">{item.standard_duration_mins} min</td>
                    <td className="p-3"><Badge variant={item.radiation_type === "ionising" ? "destructive" : "secondary"}>{item.radiation_type}</Badge></td>
                    <td className="p-3">{item.walkin_allowed ? <Badge variant="outline" className="text-green-700 border-green-300">Yes</Badge> : <Badge variant="outline" className="text-gray-400">No</Badge>}</td>
                    <td className="p-3">{item.is_active ? <Badge className="bg-green-100 text-green-700">Active</Badge> : <Badge variant="secondary">Inactive</Badge>}</td>
                    <td className="p-3"><Button variant="ghost" size="sm" onClick={() => openEdit(item)}><Eye className="w-4 h-4" /></Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function ModalityManager() {
  const [items, setItems] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const load = useCallback(() => { apiFetch("/radiology/modalities").then(setItems).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    try {
      if (editItem) {
        await apiFetch(`/radiology/modalities/${editItem.id}`, { method: "PUT", body: JSON.stringify(form) });
      } else {
        await apiFetch("/radiology/modalities", { method: "POST", body: JSON.stringify(form) });
      }
      setShowForm(false); setEditItem(null); setForm({}); load();
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  const openNew = () => {
    setEditItem(null);
    setForm({ modality_type: "X-ray", status: "active", slot_duration_mins: 15, operational_hours_start: "08:00", operational_hours_end: "20:00", walkin_slots_per_day: 5, scheduled_slots_per_day: 20, emergency_slots_per_day: 3 });
    setShowForm(true);
  };

  if (showForm) return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setEditItem(null); }}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
      {msg && <div className="p-2 rounded text-sm bg-red-50 text-red-700">{msg}</div>}
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">{editItem ? "Edit Modality / Equipment" : "New Modality / Equipment"}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Modality Name *</Label><Input value={form.modality_name || ""} onChange={(e) => setForm({ ...form, modality_name: e.target.value })} className="h-9" /></div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Modality Type *</Label>
              <Select value={form.modality_type || "X-ray"} onValueChange={(v) => setForm({ ...form, modality_type: v })}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>{MODALITY_TYPES.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Equipment Name</Label><Input value={form.equipment_name || ""} onChange={(e) => setForm({ ...form, equipment_name: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Manufacturer</Label><Input value={form.manufacturer || ""} onChange={(e) => setForm({ ...form, manufacturer: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Model Number</Label><Input value={form.model_number || ""} onChange={(e) => setForm({ ...form, model_number: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Serial Number</Label><Input value={form.serial_number || ""} onChange={(e) => setForm({ ...form, serial_number: e.target.value })} className="h-9" /></div>
          </div>
          <Separator />
          <p className="text-sm font-medium text-gray-700">AERB & DICOM</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">AERB Registration No.</Label><Input value={form.aerb_registration_number || ""} onChange={(e) => setForm({ ...form, aerb_registration_number: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">AERB Valid Upto</Label><Input type="date" value={form.aerb_valid_upto || ""} onChange={(e) => setForm({ ...form, aerb_valid_upto: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">DICOM AE Title</Label><Input value={form.dicom_ae_title || ""} onChange={(e) => setForm({ ...form, dicom_ae_title: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">DICOM IP</Label><Input value={form.dicom_ip || ""} onChange={(e) => setForm({ ...form, dicom_ip: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">DICOM Port</Label><Input type="number" value={form.dicom_port || ""} onChange={(e) => setForm({ ...form, dicom_port: parseInt(e.target.value) || null })} className="h-9" /></div>
          </div>
          <Separator />
          <p className="text-sm font-medium text-gray-700">Location & Operations</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Room</Label><Input value={form.location_room || ""} onChange={(e) => setForm({ ...form, location_room: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Floor</Label><Input value={form.floor || ""} onChange={(e) => setForm({ ...form, floor: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Slot Duration (mins)</Label><Input type="number" value={form.slot_duration_mins || ""} onChange={(e) => setForm({ ...form, slot_duration_mins: parseInt(e.target.value) || null })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Hours Start</Label><Input type="time" value={form.operational_hours_start || "08:00"} onChange={(e) => setForm({ ...form, operational_hours_start: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Hours End</Label><Input type="time" value={form.operational_hours_end || "20:00"} onChange={(e) => setForm({ ...form, operational_hours_end: e.target.value })} className="h-9" /></div>
          </div>
          <Separator />
          <p className="text-sm font-medium text-gray-700">Slot Pool Distribution</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Walk-in Slots / Day</Label><Input type="number" value={form.walkin_slots_per_day ?? ""} onChange={(e) => setForm({ ...form, walkin_slots_per_day: parseInt(e.target.value) || 0 })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Scheduled Slots / Day</Label><Input type="number" value={form.scheduled_slots_per_day ?? ""} onChange={(e) => setForm({ ...form, scheduled_slots_per_day: parseInt(e.target.value) || 0 })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Emergency Slots / Day</Label><Input type="number" value={form.emergency_slots_per_day ?? ""} onChange={(e) => setForm({ ...form, emergency_slots_per_day: parseInt(e.target.value) || 0 })} className="h-9" /></div>
          </div>
          {editItem && (
            <>
              <Separator />
              <p className="text-sm font-medium text-gray-700">Maintenance</p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-1">
                  <Label className="text-xs font-medium text-gray-600">Status</Label>
                  <Select value={form.status || "active"} onValueChange={(v) => setForm({ ...form, status: v })}>
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {["active","down","maintenance","decommissioned"].map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Downtime Reason</Label><Input value={form.downtime_reason || ""} onChange={(e) => setForm({ ...form, downtime_reason: e.target.value })} className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Next PM Date</Label><Input type="date" value={form.next_preventive_maintenance || ""} onChange={(e) => setForm({ ...form, next_preventive_maintenance: e.target.value })} className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">AMC Vendor</Label><Input value={form.amc_vendor || ""} onChange={(e) => setForm({ ...form, amc_vendor: e.target.value })} className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">AMC Valid Upto</Label><Input type="date" value={form.amc_valid_upto || ""} onChange={(e) => setForm({ ...form, amc_valid_upto: e.target.value })} className="h-9" /></div>
              </div>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => { setShowForm(false); setEditItem(null); }}>Cancel</Button>
            <Button onClick={save}><Save className="w-4 h-4 mr-2" />Save</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );

  const statusColor: Record<string, string> = { active: "bg-green-100 text-green-700", down: "bg-red-100 text-red-700", maintenance: "bg-yellow-100 text-yellow-700", decommissioned: "bg-gray-100 text-gray-500" };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
        <Button size="sm" onClick={openNew}><Plus className="w-4 h-4 mr-1" />Add Equipment</Button>
      </div>
      <Card><CardContent className="p-0"><div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b"><tr>
            <th className="text-left p-3 font-medium text-gray-600">Name</th>
            <th className="text-left p-3 font-medium text-gray-600">Type</th>
            <th className="text-left p-3 font-medium text-gray-600">Manufacturer</th>
            <th className="text-left p-3 font-medium text-gray-600">Room</th>
            <th className="text-left p-3 font-medium text-gray-600">Slots (W/S/E)</th>
            <th className="text-left p-3 font-medium text-gray-600">Status</th>
            <th className="text-left p-3 font-medium text-gray-600">Actions</th>
          </tr></thead>
          <tbody>
            {items.length === 0 ? (
              <tr><td colSpan={7} className="p-8 text-center text-gray-500">No equipment configured.</td></tr>
            ) : items.map((item) => (
              <tr key={item.id} className="border-b hover:bg-gray-50">
                <td className="p-3 font-medium">{item.modality_name}</td>
                <td className="p-3"><Badge variant="outline">{item.modality_type}</Badge></td>
                <td className="p-3">{item.manufacturer || "-"} {item.model_number || ""}</td>
                <td className="p-3">{item.location_room || "-"}{item.floor ? `, Floor ${item.floor}` : ""}</td>
                <td className="p-3 font-mono text-xs">{item.walkin_slots_per_day}/{item.scheduled_slots_per_day}/{item.emergency_slots_per_day}</td>
                <td className="p-3"><Badge className={statusColor[item.status] || ""}>{item.status}</Badge></td>
                <td className="p-3"><Button variant="ghost" size="sm" onClick={() => { setEditItem(item); setForm(item); setShowForm(true); }}><Eye className="w-4 h-4" /></Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></CardContent></Card>
    </div>
  );
}

function ReportTemplateManager() {
  const [items, setItems] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const load = useCallback(() => { apiFetch("/radiology/report-templates").then(setItems).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    try {
      if (editItem) {
        await apiFetch(`/radiology/report-templates/${editItem.id}`, { method: "PUT", body: JSON.stringify(form) });
      } else {
        await apiFetch("/radiology/report-templates", { method: "POST", body: JSON.stringify(form) });
      }
      setShowForm(false); setEditItem(null); setForm({}); load();
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  const addSection = () => {
    const sections = form.sections || [];
    setForm({ ...form, sections: [...sections, { section_key: "", section_label: "", is_mandatory: false, input_type: "free_text", options: null, default_text: "" }] });
  };

  const updateSection = (idx: number, key: string, val: any) => {
    const sections = [...(form.sections || [])];
    sections[idx] = { ...sections[idx], [key]: val };
    setForm({ ...form, sections });
  };

  const removeSection = (idx: number) => {
    const sections = [...(form.sections || [])];
    sections.splice(idx, 1);
    setForm({ ...form, sections });
  };

  if (showForm) return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setEditItem(null); }}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
      {msg && <div className="p-2 rounded text-sm bg-red-50 text-red-700">{msg}</div>}
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">{editItem ? "Edit Template" : "New Report Template"}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Template Name *</Label><Input value={form.template_name || ""} onChange={(e) => setForm({ ...form, template_name: e.target.value })} className="h-9" /></div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Modality</Label>
              <Select value={form.modality || "none_selected"} onValueChange={(v) => setForm({ ...form, modality: v === "none_selected" ? null : v })}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="none_selected">-- Any --</SelectItem>{MODALITY_TYPES.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="flex items-center justify-between"><Label className="text-sm">Walk-in Template</Label><Switch checked={!!form.walkin_template} onCheckedChange={(v) => setForm({ ...form, walkin_template: v })} /></div>
            <div className="flex items-center justify-between"><Label className="text-sm">Default Template</Label><Switch checked={!!form.is_default} onCheckedChange={(v) => setForm({ ...form, is_default: v })} /></div>
          </div>
          <Separator />
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-gray-700">Sections</p>
            <Button variant="outline" size="sm" onClick={addSection}><Plus className="w-4 h-4 mr-1" />Add Section</Button>
          </div>
          {(form.sections || []).map((sec: any, idx: number) => (
            <div key={idx} className="border rounded p-3 space-y-2">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                <Input placeholder="Section Key" value={sec.section_key || ""} onChange={(e) => updateSection(idx, "section_key", e.target.value)} className="h-8 text-sm" />
                <Input placeholder="Section Label" value={sec.section_label || ""} onChange={(e) => updateSection(idx, "section_label", e.target.value)} className="h-8 text-sm" />
                <Select value={sec.input_type || "free_text"} onValueChange={(v) => updateSection(idx, "input_type", v)}>
                  <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {["free_text","structured","dropdown","checkbox"].map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                  </SelectContent>
                </Select>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={!!sec.is_mandatory} onChange={(e) => updateSection(idx, "is_mandatory", e.target.checked)} />Mandatory</label>
                  <Button variant="ghost" size="sm" onClick={() => removeSection(idx)}><Trash2 className="w-3.5 h-3.5 text-red-500" /></Button>
                </div>
              </div>
              <Textarea placeholder="Default text" value={sec.default_text || ""} onChange={(e) => updateSection(idx, "default_text", e.target.value)} rows={2} className="text-sm" />
            </div>
          ))}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => { setShowForm(false); setEditItem(null); }}>Cancel</Button>
            <Button onClick={save}><Save className="w-4 h-4 mr-2" />Save</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
        <Button size="sm" onClick={() => { setEditItem(null); setForm({ sections: [], walkin_template: false, is_default: false }); setShowForm(true); }}><Plus className="w-4 h-4 mr-1" />Add Template</Button>
      </div>
      <Card><CardContent className="p-0"><div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b"><tr>
            <th className="text-left p-3 font-medium text-gray-600">Template Name</th>
            <th className="text-left p-3 font-medium text-gray-600">Modality</th>
            <th className="text-left p-3 font-medium text-gray-600">Sections</th>
            <th className="text-left p-3 font-medium text-gray-600">Walk-in</th>
            <th className="text-left p-3 font-medium text-gray-600">Default</th>
            <th className="text-left p-3 font-medium text-gray-600">Actions</th>
          </tr></thead>
          <tbody>
            {items.length === 0 ? (
              <tr><td colSpan={6} className="p-8 text-center text-gray-500">No templates yet.</td></tr>
            ) : items.map((item) => (
              <tr key={item.id} className="border-b hover:bg-gray-50">
                <td className="p-3 font-medium">{item.template_name}</td>
                <td className="p-3">{item.modality || "Any"}</td>
                <td className="p-3">{(item.sections || []).length} sections</td>
                <td className="p-3">{item.walkin_template ? <Badge variant="outline" className="text-blue-600 border-blue-300">Yes</Badge> : "-"}</td>
                <td className="p-3">{item.is_default ? <Badge className="bg-green-100 text-green-700">Default</Badge> : "-"}</td>
                <td className="p-3"><Button variant="ghost" size="sm" onClick={() => { setEditItem(item); setForm(item); setShowForm(true); }}><Eye className="w-4 h-4" /></Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></CardContent></Card>
    </div>
  );
}

function DoseReferenceLevels() {
  const [items, setItems] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({});
  const [investigations, setInvestigations] = useState<any[]>([]);
  const [msg, setMsg] = useState("");

  const load = useCallback(() => {
    apiFetch("/radiology/dose-reference-levels").then(setItems).catch(() => {});
    apiFetch("/radiology/investigations?active_only=true").then(setInvestigations).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    try {
      await apiFetch("/radiology/dose-reference-levels", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false); setForm({}); load();
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  if (showForm) return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => setShowForm(false)}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
      {msg && <div className="p-2 rounded text-sm bg-red-50 text-red-700">{msg}</div>}
      <Card><CardContent className="space-y-4 pt-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1">
            <Label className="text-xs font-medium text-gray-600">Investigation</Label>
            <Select value={form.investigation_id ? String(form.investigation_id) : "none_selected"} onValueChange={(v) => setForm({ ...form, investigation_id: v === "none_selected" ? null : parseInt(v) })}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="none_selected">-- Select --</SelectItem>{investigations.map((inv) => <SelectItem key={inv.id} value={String(inv.id)}>{inv.investigation_name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Modality</Label><Input value={form.modality || ""} onChange={(e) => setForm({ ...form, modality: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Body Region</Label><Input value={form.body_region || ""} onChange={(e) => setForm({ ...form, body_region: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Adult CTDIvol (mGy)</Label><Input type="number" step="0.01" value={form.adult_ctdi_vol_mgy || ""} onChange={(e) => setForm({ ...form, adult_ctdi_vol_mgy: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Adult DLP (mGy.cm)</Label><Input type="number" step="0.01" value={form.adult_dlp_mgy_cm || ""} onChange={(e) => setForm({ ...form, adult_dlp_mgy_cm: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Adult DAP (mGy.cm2)</Label><Input type="number" step="0.01" value={form.adult_dap_mgy_cm2 || ""} onChange={(e) => setForm({ ...form, adult_dap_mgy_cm2: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Paediatric CTDIvol (mGy)</Label><Input type="number" step="0.01" value={form.paediatric_ctdi_vol_mgy || ""} onChange={(e) => setForm({ ...form, paediatric_ctdi_vol_mgy: e.target.value })} className="h-9" /></div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-gray-600">Reference Source</Label>
            <Select value={form.reference_source || "AERB"} onValueChange={(v) => setForm({ ...form, reference_source: v })}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>{DOSE_SOURCES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
          <Button onClick={save}><Save className="w-4 h-4 mr-2" />Save</Button>
        </div>
      </CardContent></Card>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
        <Button size="sm" onClick={() => { setForm({ reference_source: "AERB" }); setShowForm(true); }}><Plus className="w-4 h-4 mr-1" />Add DRL</Button>
      </div>
      <Card><CardContent className="p-0"><div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b"><tr>
            <th className="text-left p-3 font-medium text-gray-600">Investigation</th>
            <th className="text-left p-3 font-medium text-gray-600">Modality</th>
            <th className="text-left p-3 font-medium text-gray-600">Body Region</th>
            <th className="text-left p-3 font-medium text-gray-600">CTDIvol</th>
            <th className="text-left p-3 font-medium text-gray-600">DLP</th>
            <th className="text-left p-3 font-medium text-gray-600">DAP</th>
            <th className="text-left p-3 font-medium text-gray-600">Source</th>
          </tr></thead>
          <tbody>
            {items.length === 0 ? (
              <tr><td colSpan={7} className="p-8 text-center text-gray-500">No dose reference levels configured.</td></tr>
            ) : items.map((item) => (
              <tr key={item.id} className="border-b hover:bg-gray-50">
                <td className="p-3">{item.investigation_name || "-"}</td>
                <td className="p-3">{item.modality || "-"}</td>
                <td className="p-3">{item.body_region || "-"}</td>
                <td className="p-3 font-mono text-xs">{item.adult_ctdi_vol_mgy || "-"}</td>
                <td className="p-3 font-mono text-xs">{item.adult_dlp_mgy_cm || "-"}</td>
                <td className="p-3 font-mono text-xs">{item.adult_dap_mgy_cm2 || "-"}</td>
                <td className="p-3"><Badge variant="outline">{item.reference_source}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></CardContent></Card>
    </div>
  );
}

function ContrastAgentManager() {
  const [items, setItems] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const load = useCallback(() => { apiFetch("/radiology/contrast-agents").then(setItems).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    try {
      if (editItem) {
        await apiFetch(`/radiology/contrast-agents/${editItem.id}`, { method: "PUT", body: JSON.stringify(form) });
      } else {
        await apiFetch("/radiology/contrast-agents", { method: "POST", body: JSON.stringify(form) });
      }
      setShowForm(false); setEditItem(null); setForm({}); load();
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  if (showForm) return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setEditItem(null); }}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
      {msg && <div className="p-2 rounded text-sm bg-red-50 text-red-700">{msg}</div>}
      <Card><CardContent className="space-y-4 pt-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Agent Name *</Label><Input value={form.agent_name || ""} onChange={(e) => setForm({ ...form, agent_name: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Manufacturer</Label><Input value={form.manufacturer || ""} onChange={(e) => setForm({ ...form, manufacturer: e.target.value })} className="h-9" /></div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-gray-600">Agent Type *</Label>
            <Select value={form.agent_type || "iodinated"} onValueChange={(v) => setForm({ ...form, agent_type: v })}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>{["iodinated","gadolinium","microbubble"].map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Concentration</Label><Input value={form.concentration || ""} onChange={(e) => setForm({ ...form, concentration: e.target.value })} className="h-9" /></div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-gray-600">Osmolality</Label>
            <Select value={form.osmolality || "low"} onValueChange={(v) => setForm({ ...form, osmolality: v })}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>{OSMOLALITY.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Adult Dose (ml)</Label><Input type="number" value={form.standard_adult_dose_ml || ""} onChange={(e) => setForm({ ...form, standard_adult_dose_ml: parseInt(e.target.value) || null })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Paed Dose (ml/kg)</Label><Input type="number" step="0.1" value={form.standard_paediatric_dose_ml_per_kg || ""} onChange={(e) => setForm({ ...form, standard_paediatric_dose_ml_per_kg: e.target.value })} className="h-9" /></div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => { setShowForm(false); setEditItem(null); }}>Cancel</Button>
          <Button onClick={save}><Save className="w-4 h-4 mr-2" />Save</Button>
        </div>
      </CardContent></Card>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
        <Button size="sm" onClick={() => { setEditItem(null); setForm({ agent_type: "iodinated", osmolality: "low" }); setShowForm(true); }}><Plus className="w-4 h-4 mr-1" />Add Agent</Button>
      </div>
      <Card><CardContent className="p-0"><div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b"><tr>
            <th className="text-left p-3 font-medium text-gray-600">Agent Name</th>
            <th className="text-left p-3 font-medium text-gray-600">Manufacturer</th>
            <th className="text-left p-3 font-medium text-gray-600">Type</th>
            <th className="text-left p-3 font-medium text-gray-600">Concentration</th>
            <th className="text-left p-3 font-medium text-gray-600">Osmolality</th>
            <th className="text-left p-3 font-medium text-gray-600">Adult Dose</th>
            <th className="text-left p-3 font-medium text-gray-600">Actions</th>
          </tr></thead>
          <tbody>
            {items.length === 0 ? (
              <tr><td colSpan={7} className="p-8 text-center text-gray-500">No contrast agents configured.</td></tr>
            ) : items.map((item) => (
              <tr key={item.id} className="border-b hover:bg-gray-50">
                <td className="p-3 font-medium">{item.agent_name}</td>
                <td className="p-3">{item.manufacturer || "-"}</td>
                <td className="p-3"><Badge variant="outline">{item.agent_type}</Badge></td>
                <td className="p-3">{item.concentration || "-"}</td>
                <td className="p-3">{item.osmolality}</td>
                <td className="p-3">{item.standard_adult_dose_ml ? `${item.standard_adult_dose_ml} ml` : "-"}</td>
                <td className="p-3"><Button variant="ghost" size="sm" onClick={() => { setEditItem(item); setForm(item); setShowForm(true); }}><Eye className="w-4 h-4" /></Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></CardContent></Card>
    </div>
  );
}

function MriImplantManager() {
  const [items, setItems] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const load = useCallback(() => { apiFetch(`/radiology/mri-implants?search=${search}`).then(setItems).catch(() => {}); }, [search]);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    try {
      await apiFetch("/radiology/mri-implants", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false); setForm({}); load();
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  const safetyColor: Record<string, string> = { mri_safe: "bg-green-100 text-green-700", mri_conditional: "bg-yellow-100 text-yellow-700", mri_unsafe: "bg-red-100 text-red-700" };

  if (showForm) return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => setShowForm(false)}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
      {msg && <div className="p-2 rounded text-sm bg-red-50 text-red-700">{msg}</div>}
      <Card><CardContent className="space-y-4 pt-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Implant Name *</Label><Input value={form.implant_name || ""} onChange={(e) => setForm({ ...form, implant_name: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Manufacturer</Label><Input value={form.manufacturer || ""} onChange={(e) => setForm({ ...form, manufacturer: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Model</Label><Input value={form.model || ""} onChange={(e) => setForm({ ...form, model: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Category</Label><Input value={form.implant_category || ""} onChange={(e) => setForm({ ...form, implant_category: e.target.value })} className="h-9" /></div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-gray-600">MRI Safety Status *</Label>
            <Select value={form.mri_safety_status || "mri_conditional"} onValueChange={(v) => setForm({ ...form, mri_safety_status: v })}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>{MRI_SAFETY.map((s) => <SelectItem key={s} value={s}>{s.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Field Strength Limit (T)</Label><Input type="number" step="0.1" value={form.field_strength_limit_tesla || ""} onChange={(e) => setForm({ ...form, field_strength_limit_tesla: e.target.value })} className="h-9" /></div>
        </div>
        <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Conditions</Label><Textarea value={form.conditions || ""} onChange={(e) => setForm({ ...form, conditions: e.target.value })} rows={3} /></div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
          <Button onClick={save}><Save className="w-4 h-4 mr-2" />Save</Button>
        </div>
      </CardContent></Card>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="relative"><Search className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" /><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search implants..." className="pl-9 h-9 w-64" /></div>
        </div>
        <Button size="sm" onClick={() => { setForm({ mri_safety_status: "mri_conditional" }); setShowForm(true); }}><Plus className="w-4 h-4 mr-1" />Add Implant</Button>
      </div>
      <Card><CardContent className="p-0"><div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b"><tr>
            <th className="text-left p-3 font-medium text-gray-600">Implant Name</th>
            <th className="text-left p-3 font-medium text-gray-600">Manufacturer</th>
            <th className="text-left p-3 font-medium text-gray-600">Model</th>
            <th className="text-left p-3 font-medium text-gray-600">Category</th>
            <th className="text-left p-3 font-medium text-gray-600">Safety Status</th>
            <th className="text-left p-3 font-medium text-gray-600">Field Limit (T)</th>
          </tr></thead>
          <tbody>
            {items.length === 0 ? (
              <tr><td colSpan={6} className="p-8 text-center text-gray-500">No implants in database. Add entries for MRI safety screening.</td></tr>
            ) : items.map((item) => (
              <tr key={item.id} className="border-b hover:bg-gray-50">
                <td className="p-3 font-medium">{item.implant_name}</td>
                <td className="p-3">{item.manufacturer || "-"}</td>
                <td className="p-3">{item.model || "-"}</td>
                <td className="p-3">{item.implant_category || "-"}</td>
                <td className="p-3"><Badge className={safetyColor[item.mri_safety_status] || ""}>{item.mri_safety_status?.replace(/_/g, " ")}</Badge></td>
                <td className="p-3">{item.field_strength_limit_tesla || "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></CardContent></Card>
    </div>
  );
}

function ReferralSourceManager() {
  const [items, setItems] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const load = useCallback(() => { apiFetch(`/radiology/referral-sources?search=${search}&source_type=${typeFilter}`).then(setItems).catch(() => {}); }, [search, typeFilter]);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    try {
      if (editItem) {
        await apiFetch(`/radiology/referral-sources/${editItem.id}`, { method: "PUT", body: JSON.stringify(form) });
      } else {
        await apiFetch("/radiology/referral-sources", { method: "POST", body: JSON.stringify(form) });
      }
      setShowForm(false); setEditItem(null); setForm({}); load();
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  if (showForm) return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setEditItem(null); }}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
      {msg && <div className="p-2 rounded text-sm bg-red-50 text-red-700">{msg}</div>}
      <Card><CardContent className="space-y-4 pt-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1">
            <Label className="text-xs font-medium text-gray-600">Source Type *</Label>
            <Select value={form.source_type || "doctor"} onValueChange={(v) => setForm({ ...form, source_type: v })}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>{REFERRAL_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Doctor Name</Label><Input value={form.doctor_name || ""} onChange={(e) => setForm({ ...form, doctor_name: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Qualification</Label><Input value={form.qualification || ""} onChange={(e) => setForm({ ...form, qualification: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Registration Number</Label><Input value={form.registration_number || ""} onChange={(e) => setForm({ ...form, registration_number: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Clinic / Hospital</Label><Input value={form.clinic_hospital_name || ""} onChange={(e) => setForm({ ...form, clinic_hospital_name: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Phone</Label><Input value={form.phone || ""} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Email</Label><Input value={form.email || ""} onChange={(e) => setForm({ ...form, email: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">City</Label><Input value={form.city || ""} onChange={(e) => setForm({ ...form, city: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">State</Label><Input value={form.state || ""} onChange={(e) => setForm({ ...form, state: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Pincode</Label><Input value={form.pincode || ""} onChange={(e) => setForm({ ...form, pincode: e.target.value })} className="h-9" /></div>
        </div>
        <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Address</Label><Textarea value={form.address || ""} onChange={(e) => setForm({ ...form, address: e.target.value })} rows={2} /></div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => { setShowForm(false); setEditItem(null); }}>Cancel</Button>
          <Button onClick={save}><Save className="w-4 h-4 mr-2" />Save</Button>
        </div>
      </CardContent></Card>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="relative"><Search className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" /><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search referrers..." className="pl-9 h-9 w-48" /></div>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All Types</SelectItem>{REFERRAL_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <Button size="sm" onClick={() => { setEditItem(null); setForm({ source_type: "doctor" }); setShowForm(true); }}><Plus className="w-4 h-4 mr-1" />Add Source</Button>
      </div>
      <Card><CardContent className="p-0"><div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b"><tr>
            <th className="text-left p-3 font-medium text-gray-600">Type</th>
            <th className="text-left p-3 font-medium text-gray-600">Doctor Name</th>
            <th className="text-left p-3 font-medium text-gray-600">Clinic / Hospital</th>
            <th className="text-left p-3 font-medium text-gray-600">City</th>
            <th className="text-left p-3 font-medium text-gray-600">Phone</th>
            <th className="text-left p-3 font-medium text-gray-600">Referrals</th>
            <th className="text-left p-3 font-medium text-gray-600">Frequent</th>
            <th className="text-left p-3 font-medium text-gray-600">Actions</th>
          </tr></thead>
          <tbody>
            {items.length === 0 ? (
              <tr><td colSpan={8} className="p-8 text-center text-gray-500">No referral sources found.</td></tr>
            ) : items.map((item) => (
              <tr key={item.id} className="border-b hover:bg-gray-50">
                <td className="p-3"><Badge variant="outline">{item.source_type}</Badge></td>
                <td className="p-3 font-medium">{item.doctor_name || "-"}</td>
                <td className="p-3">{item.clinic_hospital_name || "-"}</td>
                <td className="p-3">{item.city || "-"}</td>
                <td className="p-3">{item.phone || "-"}</td>
                <td className="p-3 font-mono">{item.total_referrals}</td>
                <td className="p-3">{item.is_frequent_referrer ? <Badge className="bg-blue-100 text-blue-700">Frequent</Badge> : "-"}</td>
                <td className="p-3"><Button variant="ghost" size="sm" onClick={() => { setEditItem(item); setForm(item); setShowForm(true); }}><Eye className="w-4 h-4" /></Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></CardContent></Card>
    </div>
  );
}

function CorporateAccountManager() {
  const [accounts, setAccounts] = useState<any[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  const [selectedAccount, setSelectedAccount] = useState<any>(null);
  const [showAccForm, setShowAccForm] = useState(false);
  const [showEmpForm, setShowEmpForm] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const loadAccounts = useCallback(() => { apiFetch("/radiology/corporate-accounts").then(setAccounts).catch(() => {}); }, []);
  useEffect(() => { loadAccounts(); }, [loadAccounts]);

  const loadEmployees = useCallback((accId: number) => {
    apiFetch(`/radiology/corporate-employees?account_id=${accId}`).then(setEmployees).catch(() => {});
  }, []);

  const saveAccount = async () => {
    try {
      if (editItem) {
        await apiFetch(`/radiology/corporate-accounts/${editItem.id}`, { method: "PUT", body: JSON.stringify(form) });
      } else {
        await apiFetch("/radiology/corporate-accounts", { method: "POST", body: JSON.stringify(form) });
      }
      setShowAccForm(false); setEditItem(null); setForm({}); loadAccounts();
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  const saveEmployee = async () => {
    try {
      await apiFetch("/radiology/corporate-employees", { method: "POST", body: JSON.stringify({ ...form, corporate_account_id: selectedAccount.id }) });
      setShowEmpForm(false); setForm({}); loadEmployees(selectedAccount.id);
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  if (selectedAccount) return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => { setSelectedAccount(null); setEmployees([]); }}><ArrowLeft className="w-4 h-4 mr-1" />Back to Accounts</Button>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base">{selectedAccount.company_name} - Employees</CardTitle>
            <div className="flex items-center gap-2">
              <Badge variant="outline">Credit Limit: {Number(selectedAccount.credit_limit || 0).toLocaleString("en-IN", { style: "currency", currency: "INR" })}</Badge>
              <Badge variant="outline">Outstanding: {Number(selectedAccount.current_outstanding || 0).toLocaleString("en-IN", { style: "currency", currency: "INR" })}</Badge>
            </div>
          </div>
        </CardHeader>
      </Card>

      {showEmpForm ? (
        <Card><CardContent className="space-y-4 pt-6">
          {msg && <div className="p-2 rounded text-sm bg-red-50 text-red-700">{msg}</div>}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Employee Name *</Label><Input value={form.employee_name || ""} onChange={(e) => setForm({ ...form, employee_name: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Employee ID *</Label><Input value={form.employee_id || ""} onChange={(e) => setForm({ ...form, employee_id: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">DOB</Label><Input type="date" value={form.date_of_birth || ""} onChange={(e) => setForm({ ...form, date_of_birth: e.target.value })} className="h-9" /></div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Gender</Label>
              <Select value={form.gender || "none_selected"} onValueChange={(v) => setForm({ ...form, gender: v === "none_selected" ? null : v })}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="none_selected">--</SelectItem><SelectItem value="male">Male</SelectItem><SelectItem value="female">Female</SelectItem><SelectItem value="other">Other</SelectItem></SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Designation</Label><Input value={form.designation || ""} onChange={(e) => setForm({ ...form, designation: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Department</Label><Input value={form.department || ""} onChange={(e) => setForm({ ...form, department: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Phone</Label><Input value={form.phone || ""} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Email</Label><Input value={form.email || ""} onChange={(e) => setForm({ ...form, email: e.target.value })} className="h-9" /></div>
            <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Package Authorized</Label><Input value={form.package_authorized || ""} onChange={(e) => setForm({ ...form, package_authorized: e.target.value })} className="h-9" /></div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => { setShowEmpForm(false); setForm({}); }}>Cancel</Button>
            <Button onClick={saveEmployee}><Save className="w-4 h-4 mr-2" />Save</Button>
          </div>
        </CardContent></Card>
      ) : (
        <div className="flex justify-end"><Button size="sm" onClick={() => { setForm({}); setShowEmpForm(true); }}><Plus className="w-4 h-4 mr-1" />Add Employee</Button></div>
      )}

      <Card><CardContent className="p-0"><div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b"><tr>
            <th className="text-left p-3 font-medium text-gray-600">Employee ID</th>
            <th className="text-left p-3 font-medium text-gray-600">Name</th>
            <th className="text-left p-3 font-medium text-gray-600">Designation</th>
            <th className="text-left p-3 font-medium text-gray-600">Department</th>
            <th className="text-left p-3 font-medium text-gray-600">Package</th>
            <th className="text-left p-3 font-medium text-gray-600">Phone</th>
          </tr></thead>
          <tbody>
            {employees.length === 0 ? (
              <tr><td colSpan={6} className="p-8 text-center text-gray-500">No employees listed.</td></tr>
            ) : employees.map((emp) => (
              <tr key={emp.id} className="border-b hover:bg-gray-50">
                <td className="p-3 font-mono text-xs">{emp.employee_id}</td>
                <td className="p-3 font-medium">{emp.employee_name}</td>
                <td className="p-3">{emp.designation || "-"}</td>
                <td className="p-3">{emp.department || "-"}</td>
                <td className="p-3">{emp.package_authorized || "-"}</td>
                <td className="p-3">{emp.phone || "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></CardContent></Card>
    </div>
  );

  if (showAccForm) return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => { setShowAccForm(false); setEditItem(null); }}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
      {msg && <div className="p-2 rounded text-sm bg-red-50 text-red-700">{msg}</div>}
      <Card><CardContent className="space-y-4 pt-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Company Name *</Label><Input value={form.company_name || ""} onChange={(e) => setForm({ ...form, company_name: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Industry</Label><Input value={form.industry || ""} onChange={(e) => setForm({ ...form, industry: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">HR Contact Name</Label><Input value={form.hr_contact_name || ""} onChange={(e) => setForm({ ...form, hr_contact_name: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">HR Phone</Label><Input value={form.hr_phone || ""} onChange={(e) => setForm({ ...form, hr_phone: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">HR Email</Label><Input value={form.hr_email || ""} onChange={(e) => setForm({ ...form, hr_email: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Credit Limit</Label><Input type="number" value={form.credit_limit || ""} onChange={(e) => setForm({ ...form, credit_limit: e.target.value })} className="h-9" /></div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Payment Cycle (days)</Label><Input type="number" value={form.payment_cycle_days || ""} onChange={(e) => setForm({ ...form, payment_cycle_days: parseInt(e.target.value) || null })} className="h-9" /></div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => { setShowAccForm(false); setEditItem(null); }}>Cancel</Button>
          <Button onClick={saveAccount}><Save className="w-4 h-4 mr-2" />Save</Button>
        </div>
      </CardContent></Card>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Button variant="outline" size="sm" onClick={loadAccounts}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
        <Button size="sm" onClick={() => { setEditItem(null); setForm({ payment_cycle_days: 30 }); setShowAccForm(true); }}><Plus className="w-4 h-4 mr-1" />Add Company</Button>
      </div>
      <Card><CardContent className="p-0"><div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b"><tr>
            <th className="text-left p-3 font-medium text-gray-600">Company</th>
            <th className="text-left p-3 font-medium text-gray-600">Industry</th>
            <th className="text-left p-3 font-medium text-gray-600">HR Contact</th>
            <th className="text-left p-3 font-medium text-gray-600">Employees</th>
            <th className="text-left p-3 font-medium text-gray-600">Credit Limit</th>
            <th className="text-left p-3 font-medium text-gray-600">Outstanding</th>
            <th className="text-left p-3 font-medium text-gray-600">Actions</th>
          </tr></thead>
          <tbody>
            {accounts.length === 0 ? (
              <tr><td colSpan={7} className="p-8 text-center text-gray-500">No corporate accounts.</td></tr>
            ) : accounts.map((acc) => (
              <tr key={acc.id} className="border-b hover:bg-gray-50">
                <td className="p-3 font-medium">{acc.company_name}</td>
                <td className="p-3">{acc.industry || "-"}</td>
                <td className="p-3">{acc.hr_contact_name || "-"}</td>
                <td className="p-3 font-mono">{acc.employee_count || 0}</td>
                <td className="p-3">{Number(acc.credit_limit || 0).toLocaleString("en-IN", { style: "currency", currency: "INR" })}</td>
                <td className="p-3">{Number(acc.current_outstanding || 0).toLocaleString("en-IN", { style: "currency", currency: "INR" })}</td>
                <td className="p-3 flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => { setEditItem(acc); setForm(acc); setShowAccForm(true); }}><Eye className="w-4 h-4" /></Button>
                  <Button variant="ghost" size="sm" onClick={() => { setSelectedAccount(acc); loadEmployees(acc.id); }}><Users className="w-4 h-4" /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></CardContent></Card>
    </div>
  );
}

function CriticalFindingsManager() {
  const [items, setItems] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [msg, setMsg] = useState("");

  const load = useCallback(() => { apiFetch("/radiology/critical-findings").then(setItems).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    try {
      if (editItem) {
        await apiFetch(`/radiology/critical-findings/${editItem.id}`, { method: "PUT", body: JSON.stringify(form) });
      } else {
        await apiFetch("/radiology/critical-findings", { method: "POST", body: JSON.stringify(form) });
      }
      setShowForm(false); setEditItem(null); setForm({}); load();
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  if (showForm) return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setEditItem(null); }}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
      {msg && <div className="p-2 rounded text-sm bg-red-50 text-red-700">{msg}</div>}
      <Card><CardContent className="space-y-4 pt-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Finding Name *</Label><Input value={form.finding_name || ""} onChange={(e) => setForm({ ...form, finding_name: e.target.value })} className="h-9" /></div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-gray-600">Modality</Label>
            <Select value={form.modality || "none_selected"} onValueChange={(v) => setForm({ ...form, modality: v === "none_selected" ? null : v })}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="none_selected">-- Any --</SelectItem>{MODALITY_TYPES.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-gray-600">Severity *</Label>
            <Select value={form.severity || "critical"} onValueChange={(v) => setForm({ ...form, severity: v })}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>{SEVERITY_LEVELS.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Notification Timeout (mins)</Label><Input type="number" value={form.notification_timeout_mins || ""} onChange={(e) => setForm({ ...form, notification_timeout_mins: parseInt(e.target.value) || null })} className="h-9" /></div>
        </div>
        <div className="flex items-center justify-between py-2"><Label className="text-sm">Notification Required</Label><Switch checked={form.notification_required !== false} onCheckedChange={(v) => setForm({ ...form, notification_required: v })} /></div>
        <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Walk-in Escalation Protocol</Label><Textarea value={form.walkin_escalation_protocol || ""} onChange={(e) => setForm({ ...form, walkin_escalation_protocol: e.target.value })} rows={3} placeholder="Steps for escalation when walk-in patient has critical finding..." /></div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => { setShowForm(false); setEditItem(null); }}>Cancel</Button>
          <Button onClick={save}><Save className="w-4 h-4 mr-2" />Save</Button>
        </div>
      </CardContent></Card>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
        <Button size="sm" onClick={() => { setEditItem(null); setForm({ severity: "critical", notification_required: true, notification_timeout_mins: 15 }); setShowForm(true); }}><Plus className="w-4 h-4 mr-1" />Add Finding</Button>
      </div>
      <Card><CardContent className="p-0"><div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b"><tr>
            <th className="text-left p-3 font-medium text-gray-600">Finding</th>
            <th className="text-left p-3 font-medium text-gray-600">Modality</th>
            <th className="text-left p-3 font-medium text-gray-600">Severity</th>
            <th className="text-left p-3 font-medium text-gray-600">Notification</th>
            <th className="text-left p-3 font-medium text-gray-600">Timeout</th>
            <th className="text-left p-3 font-medium text-gray-600">Actions</th>
          </tr></thead>
          <tbody>
            {items.length === 0 ? (
              <tr><td colSpan={6} className="p-8 text-center text-gray-500">No critical findings configured.</td></tr>
            ) : items.map((item) => (
              <tr key={item.id} className="border-b hover:bg-gray-50">
                <td className="p-3 font-medium">{item.finding_name}</td>
                <td className="p-3">{item.modality || "Any"}</td>
                <td className="p-3"><Badge className={item.severity === "critical" ? "bg-red-100 text-red-700" : "bg-yellow-100 text-yellow-700"}>{item.severity}</Badge></td>
                <td className="p-3">{item.notification_required ? <Badge className="bg-green-100 text-green-700">Required</Badge> : "-"}</td>
                <td className="p-3">{item.notification_timeout_mins} min</td>
                <td className="p-3"><Button variant="ghost" size="sm" onClick={() => { setEditItem(item); setForm(item); setShowForm(true); }}><Eye className="w-4 h-4" /></Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></CardContent></Card>
    </div>
  );
}

export default function Radiology() {
  const [activeTab, setActiveTab] = useState("config");

  return (
    <div className="p-6 space-y-6 max-w-[1400px] mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Radiology (RIS)</h1>
          <p className="text-sm text-gray-500 mt-1">Radiology Information System - Master Setup & Configuration</p>
        </div>
        <Badge variant="outline" className="text-xs">Stage 1: Master Setup</Badge>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <div className="overflow-x-auto">
          <TabsList className="flex w-max">
            <TabsTrigger value="config" className="text-xs"><Settings2 className="w-3.5 h-3.5 mr-1" />Config</TabsTrigger>
            <TabsTrigger value="investigations" className="text-xs"><ScanLine className="w-3.5 h-3.5 mr-1" />Investigations</TabsTrigger>
            <TabsTrigger value="modalities" className="text-xs"><Radiation className="w-3.5 h-3.5 mr-1" />Modalities</TabsTrigger>
            <TabsTrigger value="templates" className="text-xs"><FileText className="w-3.5 h-3.5 mr-1" />Templates</TabsTrigger>
            <TabsTrigger value="dose-levels" className="text-xs"><Shield className="w-3.5 h-3.5 mr-1" />Dose Levels</TabsTrigger>
            <TabsTrigger value="contrast" className="text-xs"><Syringe className="w-3.5 h-3.5 mr-1" />Contrast Agents</TabsTrigger>
            <TabsTrigger value="mri-implants" className="text-xs"><BrainCircuit className="w-3.5 h-3.5 mr-1" />MRI Implants</TabsTrigger>
            <TabsTrigger value="referrals" className="text-xs"><Users className="w-3.5 h-3.5 mr-1" />Referral Sources</TabsTrigger>
            <TabsTrigger value="corporate" className="text-xs"><Building2 className="w-3.5 h-3.5 mr-1" />Corporate</TabsTrigger>
            <TabsTrigger value="critical" className="text-xs"><AlertTriangle className="w-3.5 h-3.5 mr-1" />Critical Findings</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="config"><RadiologyConfig /></TabsContent>
        <TabsContent value="investigations"><InvestigationMaster /></TabsContent>
        <TabsContent value="modalities"><ModalityManager /></TabsContent>
        <TabsContent value="templates"><ReportTemplateManager /></TabsContent>
        <TabsContent value="dose-levels"><DoseReferenceLevels /></TabsContent>
        <TabsContent value="contrast"><ContrastAgentManager /></TabsContent>
        <TabsContent value="mri-implants"><MriImplantManager /></TabsContent>
        <TabsContent value="referrals"><ReferralSourceManager /></TabsContent>
        <TabsContent value="corporate"><CorporateAccountManager /></TabsContent>
        <TabsContent value="critical"><CriticalFindingsManager /></TabsContent>
      </Tabs>
    </div>
  );
}
