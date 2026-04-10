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
  UserPlus, ClipboardList, CheckCircle, XCircle, Clock, Phone, Calendar,
  Stethoscope, Briefcase, ShieldCheck, Heart, ChevronRight, List,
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

const REG_TYPES = [
  { value: "external_referral", label: "External Doctor Prescription", icon: Stethoscope, desc: "Patient has a referral from an external doctor" },
  { value: "self_referred", label: "Self-Referred", icon: UserPlus, desc: "Patient requests investigation without a prescription" },
  { value: "corporate_checkup", label: "Corporate Health Checkup", icon: Briefcase, desc: "Employee health checkup via company program" },
  { value: "insurance_direct", label: "Insurance / TPA Direct", icon: ShieldCheck, desc: "Patient with TPA authorization letter" },
  { value: "camp_referral", label: "Camp Referral", icon: Heart, desc: "Referred from health/blood camp" },
];

const PATIENT_CATEGORIES = [
  { value: "general", label: "General Public" },
  { value: "senior_citizen", label: "Senior Citizen (60+)" },
  { value: "hospital_staff", label: "Hospital Staff" },
  { value: "corporate", label: "Corporate" },
  { value: "tpa_insurance", label: "TPA / Insurance" },
  { value: "bpl_ews", label: "BPL / EWS (Concessional)" },
];

function WalkinRegistration() {
  const [step, setStep] = useState(1);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [patientHistory, setPatientHistory] = useState<any>(null);
  const [isNewPatient, setIsNewPatient] = useState(false);
  const [newPatientForm, setNewPatientForm] = useState<any>({ gender: "male" });
  const [regType, setRegType] = useState("");
  const [regForm, setRegForm] = useState<any>({});
  const [investigations, setInvestigations] = useState<any[]>([]);
  const [selectedInvestigations, setSelectedInvestigations] = useState<any[]>([]);
  const [clinicalIndication, setClinicalIndication] = useState("");
  const [patientCategory, setPatientCategory] = useState("general");
  const [referralSources, setReferralSources] = useState<any[]>([]);
  const [corporateAccounts, setCorporateAccounts] = useState<any[]>([]);
  const [corpEmployees, setCorpEmployees] = useState<any[]>([]);
  const [msg, setMsg] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [completedReg, setCompletedReg] = useState<any>(null);

  useEffect(() => {
    apiFetch("/radiology/referral-sources?source_type=all&search=").then(setReferralSources).catch(() => {});
    apiFetch("/radiology/corporate-accounts").then(setCorporateAccounts).catch(() => {});
  }, []);

  const searchPatients = async () => {
    if (searchQuery.length < 2) return;
    try {
      const results = await apiFetch(`/radiology/walkin/patient-search?q=${encodeURIComponent(searchQuery)}`);
      setSearchResults(results);
    } catch (err: any) { setMsg("Error: " + err.message); }
  };

  const selectPatient = async (patient: any) => {
    setSelectedPatient(patient);
    setIsNewPatient(false);
    const dob = new Date(patient.date_of_birth);
    const age = Math.floor((Date.now() - dob.getTime()) / (365.25 * 24 * 60 * 60 * 1000));
    if (age >= 60) setPatientCategory("senior_citizen");
    try {
      const history = await apiFetch(`/radiology/walkin/patient-history/${patient.id}`);
      setPatientHistory(history);
    } catch {}
    setStep(2);
  };

  const registerNewPatient = async () => {
    setMsg("");
    const f = newPatientForm;
    if (!f.first_name || !f.last_name || !f.gender || !f.phone) {
      setMsg("First name, last name, gender, and mobile number are required"); return;
    }
    try {
      const result = await apiFetch("/radiology/walkin/quick-register", { method: "POST", body: JSON.stringify(f) });
      setSelectedPatient(result);
      setIsNewPatient(true);
      setStep(2);
    } catch (err: any) {
      if (err.message.includes("already exists")) {
        setMsg("A patient with this phone number already exists. Please search instead.");
      } else { setMsg("Error: " + err.message); }
    }
  };

  const loadInvestigations = async () => {
    try {
      const selfRef = regType === "self_referred" ? "&self_referral=true" : "";
      const inv = await apiFetch(`/radiology/walkin/available-investigations?${selfRef}`);
      setInvestigations(inv);
    } catch {}
  };

  const selectRegType = (type: string) => {
    setRegType(type);
    setRegForm({});
    setStep(3);
    loadInvestigations();
  };

  const loadCorpEmployees = async (accId: number) => {
    try {
      const emps = await apiFetch(`/radiology/corporate-employees?account_id=${accId}`);
      setCorpEmployees(emps);
    } catch {}
  };

  const toggleInvestigation = (inv: any) => {
    const exists = selectedInvestigations.find((s) => s.id === inv.id);
    if (exists) {
      setSelectedInvestigations(selectedInvestigations.filter((s) => s.id !== inv.id));
    } else {
      setSelectedInvestigations([...selectedInvestigations, inv]);
    }
  };

  const submitRegistration = async () => {
    setSubmitting(true); setMsg("");
    try {
      const needsApproval = regType === "self_referred" && selectedInvestigations.some((inv) => inv.self_referral_requires_radiologist_approval);
      const body: any = {
        patient_id: selectedPatient.id,
        registration_type: regType,
        patient_category: patientCategory,
        clinical_indication: clinicalIndication,
        selected_investigations: selectedInvestigations.map((inv) => ({ id: inv.id, investigation_name: inv.investigation_name, modality: inv.modality })),
        radiologist_approval_required: needsApproval,
      };
      if (regType === "external_referral") {
        Object.assign(body, {
          referral_source_id: regForm.referral_source_id || null,
          referring_doctor_name: regForm.referring_doctor_name,
          referring_doctor_qualification: regForm.referring_doctor_qualification,
          referring_doctor_reg_number: regForm.referring_doctor_reg_number,
          referring_clinic_hospital: regForm.referring_clinic_hospital,
          referring_doctor_phone: regForm.referring_doctor_phone,
          prescription_date: regForm.prescription_date,
        });
      }
      if (regType === "self_referred") {
        body.self_referral_reason = regForm.self_referral_reason;
      }
      if (regType === "corporate_checkup") {
        Object.assign(body, {
          corporate_account_id: regForm.corporate_account_id,
          corporate_employee_id: regForm.corporate_employee_id,
          corporate_voucher_number: regForm.corporate_voucher_number,
          corporate_package_authorized: regForm.corporate_package_authorized,
        });
      }
      if (regType === "insurance_direct") {
        Object.assign(body, {
          tpa_id: regForm.tpa_id,
          insurance_policy_number: regForm.insurance_policy_number,
          tpa_auth_number: regForm.tpa_auth_number,
          tpa_auth_valid_upto: regForm.tpa_auth_valid_upto,
        });
      }
      if (regType === "camp_referral") {
        Object.assign(body, {
          camp_reference_number: regForm.camp_reference_number,
          camp_name: regForm.camp_name,
        });
      }
      const result = await apiFetch("/radiology/walkin/registrations", { method: "POST", body: JSON.stringify(body) });
      setCompletedReg(result);
      setStep(5);
    } catch (err: any) { setMsg("Error: " + err.message); }
    setSubmitting(false);
  };

  const reset = () => {
    setStep(1); setSearchQuery(""); setSearchResults([]); setSelectedPatient(null);
    setPatientHistory(null); setIsNewPatient(false); setNewPatientForm({ gender: "male" });
    setRegType(""); setRegForm({}); setSelectedInvestigations([]); setClinicalIndication("");
    setPatientCategory("general"); setCompletedReg(null); setMsg("");
  };

  const stepLabels = ["Patient", "Type", "Details", "Review", "Done"];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 mb-4">
        {stepLabels.map((label, idx) => {
          const stepNum = idx + 1;
          const active = step === stepNum;
          const done = step > stepNum;
          return (
            <div key={label} className="flex items-center gap-1">
              <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-medium ${active ? "bg-black text-white" : done ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-400"}`}>
                {done ? <CheckCircle className="w-4 h-4" /> : stepNum}
              </div>
              <span className={`text-xs ${active ? "font-medium" : "text-gray-400"}`}>{label}</span>
              {idx < 4 && <ChevronRight className="w-3.5 h-3.5 text-gray-300" />}
            </div>
          );
        })}
      </div>
      {msg && <div className={`p-3 rounded text-sm ${msg.startsWith("Error") ? "bg-red-50 text-red-700" : "bg-yellow-50 text-yellow-700"}`}>{msg}</div>}

      {step === 1 && (
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Step 1: Patient Identification</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" />
                  <Input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && searchPatients()} placeholder="Search by phone, name, MRN, or Aadhaar last 4 digits..." className="pl-9 h-9" />
                </div>
                <Button size="sm" onClick={searchPatients}><Search className="w-4 h-4 mr-1" />Search</Button>
              </div>

              {searchResults.length > 0 && (
                <div className="border rounded">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 border-b"><tr>
                      <th className="text-left p-2 font-medium text-gray-600">MRN</th>
                      <th className="text-left p-2 font-medium text-gray-600">Name</th>
                      <th className="text-left p-2 font-medium text-gray-600">Gender</th>
                      <th className="text-left p-2 font-medium text-gray-600">Phone</th>
                      <th className="text-left p-2 font-medium text-gray-600">Walk-in Visits</th>
                      <th className="text-left p-2 font-medium text-gray-600">Action</th>
                    </tr></thead>
                    <tbody>
                      {searchResults.map((p) => (
                        <tr key={p.id} className="border-b hover:bg-gray-50">
                          <td className="p-2 font-mono text-xs">{p.mrn}</td>
                          <td className="p-2 font-medium">{p.first_name} {p.last_name}</td>
                          <td className="p-2">{p.gender}</td>
                          <td className="p-2">{p.phone}</td>
                          <td className="p-2">{p.walkin_count || 0}</td>
                          <td className="p-2"><Button variant="outline" size="sm" onClick={() => selectPatient(p)}>Select</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <Separator />
              <p className="text-sm font-medium">New Patient? Quick Registration</p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">First Name *</Label><Input value={newPatientForm.first_name || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, first_name: e.target.value })} className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Last Name *</Label><Input value={newPatientForm.last_name || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, last_name: e.target.value })} className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Date of Birth</Label><Input type="date" value={newPatientForm.date_of_birth || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, date_of_birth: e.target.value })} className="h-9" /></div>
                <div className="space-y-1">
                  <Label className="text-xs font-medium text-gray-600">Gender *</Label>
                  <Select value={newPatientForm.gender || "male"} onValueChange={(v) => setNewPatientForm({ ...newPatientForm, gender: v })}>
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="male">Male</SelectItem><SelectItem value="female">Female</SelectItem><SelectItem value="other">Other</SelectItem></SelectContent>
                  </Select>
                </div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Mobile Number *</Label><Input value={newPatientForm.phone || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, phone: e.target.value })} className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Email</Label><Input value={newPatientForm.email || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, email: e.target.value })} className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">City</Label><Input value={newPatientForm.city || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, city: e.target.value })} className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Pincode</Label><Input value={newPatientForm.pincode || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, pincode: e.target.value })} className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Known Allergies</Label><Input value={newPatientForm.allergies || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, allergies: e.target.value })} placeholder="e.g., contrast dye, shellfish" className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Medical Conditions</Label><Input value={newPatientForm.medical_history || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, medical_history: e.target.value })} placeholder="e.g., diabetes, renal disease" className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Emergency Contact</Label><Input value={newPatientForm.emergency_contact || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, emergency_contact: e.target.value })} className="h-9" /></div>
                <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Emergency Phone</Label><Input value={newPatientForm.emergency_phone || ""} onChange={(e) => setNewPatientForm({ ...newPatientForm, emergency_phone: e.target.value })} className="h-9" /></div>
              </div>
              <div className="flex justify-end">
                <Button onClick={registerNewPatient}><UserPlus className="w-4 h-4 mr-1" />Register & Continue</Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {step === 2 && selectedPatient && (
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">Patient: {selectedPatient.first_name} {selectedPatient.last_name}</CardTitle>
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="font-mono">{selectedPatient.mrn}</Badge>
                  <Badge variant="outline"><Phone className="w-3 h-3 mr-1" />{selectedPatient.phone}</Badge>
                  {selectedPatient.allergies && <Badge className="bg-red-50 text-red-700">Allergies: {selectedPatient.allergies}</Badge>}
                </div>
              </div>
            </CardHeader>
            {patientHistory && patientHistory.registrations.length > 0 && (
              <CardContent className="pt-0">
                <p className="text-xs font-medium text-gray-500 mb-2">Previous Walk-in Visits ({patientHistory.registrations.length})</p>
                <div className="flex gap-2 flex-wrap">
                  {patientHistory.registrations.slice(0, 5).map((r: any) => (
                    <Badge key={r.id} variant="outline" className="text-xs">
                      {r.walkin_number} - {r.registration_type} - {new Date(r.created_at).toLocaleDateString()}
                    </Badge>
                  ))}
                </div>
              </CardContent>
            )}
          </Card>

          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Step 2: Patient Category & Registration Type</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <Label className="text-xs font-medium text-gray-600">Patient Category</Label>
                <Select value={patientCategory} onValueChange={setPatientCategory}>
                  <SelectTrigger className="h-9 w-64"><SelectValue /></SelectTrigger>
                  <SelectContent>{PATIENT_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <Separator />
              <p className="text-sm font-medium">Select Registration Type</p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {REG_TYPES.map((rt) => {
                  const Icon = rt.icon;
                  return (
                    <div key={rt.value} onClick={() => selectRegType(rt.value)} className="border rounded-lg p-4 cursor-pointer hover:border-black hover:bg-gray-50 transition-colors">
                      <div className="flex items-start gap-3">
                        <div className="p-2 bg-gray-100 rounded"><Icon className="w-5 h-5" /></div>
                        <div>
                          <p className="text-sm font-medium">{rt.label}</p>
                          <p className="text-xs text-gray-500 mt-0.5">{rt.desc}</p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
          <Button variant="ghost" size="sm" onClick={() => { setStep(1); setSelectedPatient(null); }}><ArrowLeft className="w-4 h-4 mr-1" />Back to Search</Button>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">Step 3: {REG_TYPES.find((r) => r.value === regType)?.label} Details</CardTitle>
                <Badge variant="outline">{selectedPatient?.first_name} {selectedPatient?.last_name} ({selectedPatient?.mrn})</Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {regType === "external_referral" && (
                <div className="space-y-4">
                  <div className="space-y-1">
                    <Label className="text-xs font-medium text-gray-600">Search Existing Referral Source</Label>
                    <Select value={regForm.referral_source_id ? String(regForm.referral_source_id) : "none_selected"} onValueChange={(v) => {
                      if (v !== "none_selected") {
                        const src = referralSources.find((s: any) => s.id === parseInt(v));
                        if (src) setRegForm({ ...regForm, referral_source_id: src.id, referring_doctor_name: src.doctor_name, referring_doctor_qualification: src.qualification, referring_doctor_reg_number: src.registration_number, referring_clinic_hospital: src.clinic_hospital_name, referring_doctor_phone: src.phone });
                      } else {
                        setRegForm({ ...regForm, referral_source_id: null });
                      }
                    }}>
                      <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="none_selected">-- New Referrer --</SelectItem>{referralSources.map((s: any) => <SelectItem key={s.id} value={String(s.id)}>{s.doctor_name || s.clinic_hospital_name} ({s.source_type})</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Doctor Name</Label><Input value={regForm.referring_doctor_name || ""} onChange={(e) => setRegForm({ ...regForm, referring_doctor_name: e.target.value })} className="h-9" /></div>
                    <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Qualification</Label><Input value={regForm.referring_doctor_qualification || ""} onChange={(e) => setRegForm({ ...regForm, referring_doctor_qualification: e.target.value })} className="h-9" /></div>
                    <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Registration No.</Label><Input value={regForm.referring_doctor_reg_number || ""} onChange={(e) => setRegForm({ ...regForm, referring_doctor_reg_number: e.target.value })} className="h-9" /></div>
                    <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Clinic / Hospital</Label><Input value={regForm.referring_clinic_hospital || ""} onChange={(e) => setRegForm({ ...regForm, referring_clinic_hospital: e.target.value })} className="h-9" /></div>
                    <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Doctor Phone</Label><Input value={regForm.referring_doctor_phone || ""} onChange={(e) => setRegForm({ ...regForm, referring_doctor_phone: e.target.value })} className="h-9" /></div>
                    <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Prescription Date</Label><Input type="date" value={regForm.prescription_date || ""} onChange={(e) => setRegForm({ ...regForm, prescription_date: e.target.value })} className="h-9" /></div>
                  </div>
                </div>
              )}

              {regType === "self_referred" && (
                <div className="space-y-3">
                  <div className="p-3 bg-yellow-50 rounded text-sm text-yellow-700">
                    Self-referral: Some investigations (CT, MRI, PET, Nuclear) may require radiologist approval before proceeding.
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs font-medium text-gray-600">Reason for Visit / Symptoms</Label>
                    <Textarea value={regForm.self_referral_reason || ""} onChange={(e) => setRegForm({ ...regForm, self_referral_reason: e.target.value })} rows={3} placeholder="Describe symptoms or reason for requesting investigation..." />
                  </div>
                </div>
              )}

              {regType === "corporate_checkup" && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs font-medium text-gray-600">Company *</Label>
                      <Select value={regForm.corporate_account_id ? String(regForm.corporate_account_id) : "none_selected"} onValueChange={(v) => {
                        if (v !== "none_selected") {
                          setRegForm({ ...regForm, corporate_account_id: parseInt(v), corporate_employee_id: null });
                          loadCorpEmployees(parseInt(v));
                        }
                      }}>
                        <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="none_selected">-- Select Company --</SelectItem>{corporateAccounts.map((a: any) => <SelectItem key={a.id} value={String(a.id)}>{a.company_name}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                    {corpEmployees.length > 0 && (
                      <div className="space-y-1">
                        <Label className="text-xs font-medium text-gray-600">Employee</Label>
                        <Select value={regForm.corporate_employee_id ? String(regForm.corporate_employee_id) : "none_selected"} onValueChange={(v) => {
                          if (v !== "none_selected") {
                            const emp = corpEmployees.find((e: any) => e.id === parseInt(v));
                            setRegForm({ ...regForm, corporate_employee_id: parseInt(v), corporate_package_authorized: emp?.package_authorized || "" });
                          }
                        }}>
                          <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                          <SelectContent><SelectItem value="none_selected">-- Select --</SelectItem>{corpEmployees.map((e: any) => <SelectItem key={e.id} value={String(e.id)}>{e.employee_name} ({e.employee_id})</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                    )}
                    <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Voucher Number</Label><Input value={regForm.corporate_voucher_number || ""} onChange={(e) => setRegForm({ ...regForm, corporate_voucher_number: e.target.value })} className="h-9" /></div>
                    <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Package Authorized</Label><Input value={regForm.corporate_package_authorized || ""} onChange={(e) => setRegForm({ ...regForm, corporate_package_authorized: e.target.value })} className="h-9" /></div>
                  </div>
                </div>
              )}

              {regType === "insurance_direct" && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">TPA / Insurance Name</Label><Input value={regForm.tpa_name || ""} onChange={(e) => setRegForm({ ...regForm, tpa_name: e.target.value })} className="h-9" /></div>
                  <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Policy Number</Label><Input value={regForm.insurance_policy_number || ""} onChange={(e) => setRegForm({ ...regForm, insurance_policy_number: e.target.value })} className="h-9" /></div>
                  <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Pre-Auth Number</Label><Input value={regForm.tpa_auth_number || ""} onChange={(e) => setRegForm({ ...regForm, tpa_auth_number: e.target.value })} className="h-9" /></div>
                  <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Auth Valid Upto</Label><Input type="date" value={regForm.tpa_auth_valid_upto || ""} onChange={(e) => setRegForm({ ...regForm, tpa_auth_valid_upto: e.target.value })} className="h-9" /></div>
                </div>
              )}

              {regType === "camp_referral" && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Camp Name</Label><Input value={regForm.camp_name || ""} onChange={(e) => setRegForm({ ...regForm, camp_name: e.target.value })} className="h-9" /></div>
                  <div className="space-y-1"><Label className="text-xs font-medium text-gray-600">Camp Reference Number</Label><Input value={regForm.camp_reference_number || ""} onChange={(e) => setRegForm({ ...regForm, camp_reference_number: e.target.value })} className="h-9" /></div>
                </div>
              )}

              <Separator />
              <p className="text-sm font-medium">Select Investigations</p>
              {investigations.length === 0 ? (
                <p className="text-sm text-gray-500">No walk-in investigations available. Add investigations in the Investigations master tab first.</p>
              ) : (
                <div className="border rounded max-h-64 overflow-y-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 border-b sticky top-0"><tr>
                      <th className="text-left p-2 w-8"></th>
                      <th className="text-left p-2 font-medium text-gray-600">Investigation</th>
                      <th className="text-left p-2 font-medium text-gray-600">Modality</th>
                      <th className="text-left p-2 font-medium text-gray-600">Category</th>
                      <th className="text-left p-2 font-medium text-gray-600">Duration</th>
                      {regType === "self_referred" && <th className="text-left p-2 font-medium text-gray-600">Approval</th>}
                    </tr></thead>
                    <tbody>
                      {investigations.map((inv) => {
                        const selected = selectedInvestigations.some((s) => s.id === inv.id);
                        return (
                          <tr key={inv.id} className={`border-b cursor-pointer ${selected ? "bg-blue-50" : "hover:bg-gray-50"}`} onClick={() => toggleInvestigation(inv)}>
                            <td className="p-2"><input type="checkbox" checked={selected} readOnly className="rounded" /></td>
                            <td className="p-2 font-medium">{inv.investigation_name}</td>
                            <td className="p-2"><Badge variant="outline">{inv.modality}</Badge></td>
                            <td className="p-2">{inv.category}</td>
                            <td className="p-2">{inv.standard_duration_mins} min</td>
                            {regType === "self_referred" && <td className="p-2">{inv.self_referral_requires_radiologist_approval ? <Badge className="bg-yellow-100 text-yellow-700">Needs Approval</Badge> : <Badge className="bg-green-100 text-green-700">Auto</Badge>}</td>}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="space-y-1">
                <Label className="text-xs font-medium text-gray-600">Clinical Indication / Symptoms</Label>
                <Textarea value={clinicalIndication} onChange={(e) => setClinicalIndication(e.target.value)} rows={2} placeholder="Describe clinical indication or presenting symptoms..." />
              </div>

              <div className="flex justify-between">
                <Button variant="ghost" size="sm" onClick={() => setStep(2)}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
                <Button onClick={() => setStep(4)} disabled={selectedInvestigations.length === 0}>Review & Submit<ChevronRight className="w-4 h-4 ml-1" /></Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {step === 4 && (
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Step 4: Review & Submit</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <p className="text-xs font-medium text-gray-500 uppercase">Patient</p>
                  <p className="text-sm font-medium">{selectedPatient?.first_name} {selectedPatient?.last_name}</p>
                  <p className="text-xs text-gray-500">MRN: {selectedPatient?.mrn} | Phone: {selectedPatient?.phone} | Gender: {selectedPatient?.gender}</p>
                  {selectedPatient?.allergies && <p className="text-xs text-red-600">Allergies: {selectedPatient.allergies}</p>}
                </div>
                <div className="space-y-2">
                  <p className="text-xs font-medium text-gray-500 uppercase">Registration</p>
                  <p className="text-sm font-medium">{REG_TYPES.find((r) => r.value === regType)?.label}</p>
                  <p className="text-xs text-gray-500">Category: {PATIENT_CATEGORIES.find((c) => c.value === patientCategory)?.label}</p>
                  {regType === "external_referral" && regForm.referring_doctor_name && <p className="text-xs text-gray-500">Referrer: Dr. {regForm.referring_doctor_name}</p>}
                  {regType === "corporate_checkup" && regForm.corporate_package_authorized && <p className="text-xs text-gray-500">Package: {regForm.corporate_package_authorized}</p>}
                </div>
              </div>
              <Separator />
              <p className="text-xs font-medium text-gray-500 uppercase">Selected Investigations ({selectedInvestigations.length})</p>
              <div className="flex flex-wrap gap-2">
                {selectedInvestigations.map((inv) => (
                  <Badge key={inv.id} variant="outline" className="py-1">
                    {inv.investigation_name} ({inv.modality})
                  </Badge>
                ))}
              </div>
              {clinicalIndication && (
                <>
                  <p className="text-xs font-medium text-gray-500 uppercase">Clinical Indication</p>
                  <p className="text-sm text-gray-700">{clinicalIndication}</p>
                </>
              )}
              {regType === "self_referred" && selectedInvestigations.some((inv) => inv.self_referral_requires_radiologist_approval) && (
                <div className="p-3 bg-yellow-50 border border-yellow-200 rounded text-sm text-yellow-700">
                  Some selected investigations require radiologist approval. The registration will be created with "Awaiting Approval" status.
                </div>
              )}
              <div className="flex justify-between">
                <Button variant="ghost" size="sm" onClick={() => setStep(3)}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
                <Button onClick={submitRegistration} disabled={submitting}><Save className="w-4 h-4 mr-2" />{submitting ? "Submitting..." : "Submit Registration"}</Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {step === 5 && completedReg && (
        <Card>
          <CardContent className="py-12 text-center space-y-4">
            <CheckCircle className="w-16 h-16 mx-auto text-green-600" />
            <h3 className="text-xl font-semibold">Walk-in Registration Complete</h3>
            <div className="space-y-1">
              <p className="text-lg font-mono font-medium">{completedReg.walkin_number}</p>
              <p className="text-sm text-gray-500">Patient: {selectedPatient?.first_name} {selectedPatient?.last_name} ({selectedPatient?.mrn})</p>
              <p className="text-sm text-gray-500">Type: {REG_TYPES.find((r) => r.value === completedReg.registration_type)?.label}</p>
              <p className="text-sm text-gray-500">Investigations: {selectedInvestigations.length} selected</p>
              {completedReg.status === "awaiting_approval" && (
                <Badge className="bg-yellow-100 text-yellow-700 mt-2">Awaiting Radiologist Approval</Badge>
              )}
              {completedReg.status === "registered" && (
                <Badge className="bg-green-100 text-green-700 mt-2">Ready to Proceed</Badge>
              )}
            </div>
            <div className="pt-4">
              <Button onClick={reset}><Plus className="w-4 h-4 mr-1" />New Walk-in Registration</Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function WalkinRegistrationList() {
  const [items, setItems] = useState<any[]>([]);
  const [dateFilter, setDateFilter] = useState(new Date().toISOString().slice(0, 10));
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");

  const load = useCallback(() => {
    let url = `/radiology/walkin/registrations?date=${dateFilter}&status=${statusFilter}&registration_type=${typeFilter}`;
    apiFetch(url).then(setItems).catch(() => {});
  }, [dateFilter, statusFilter, typeFilter]);

  useEffect(() => { load(); }, [load]);

  const statusColor: Record<string, string> = {
    registered: "bg-green-100 text-green-700",
    awaiting_approval: "bg-yellow-100 text-yellow-700",
    declined: "bg-red-100 text-red-700",
    completed: "bg-blue-100 text-blue-700",
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <Input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="h-9 w-40" />
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="registered">Registered</SelectItem>
              <SelectItem value="awaiting_approval">Awaiting Approval</SelectItem>
              <SelectItem value="declined">Declined</SelectItem>
              <SelectItem value="completed">Completed</SelectItem>
            </SelectContent>
          </Select>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              {REG_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
      </div>
      <Card><CardContent className="p-0"><div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b"><tr>
            <th className="text-left p-3 font-medium text-gray-600">Walk-in #</th>
            <th className="text-left p-3 font-medium text-gray-600">Patient</th>
            <th className="text-left p-3 font-medium text-gray-600">MRN</th>
            <th className="text-left p-3 font-medium text-gray-600">Phone</th>
            <th className="text-left p-3 font-medium text-gray-600">Type</th>
            <th className="text-left p-3 font-medium text-gray-600">Category</th>
            <th className="text-left p-3 font-medium text-gray-600">Investigations</th>
            <th className="text-left p-3 font-medium text-gray-600">Status</th>
            <th className="text-left p-3 font-medium text-gray-600">Time</th>
          </tr></thead>
          <tbody>
            {items.length === 0 ? (
              <tr><td colSpan={9} className="p-8 text-center text-gray-500">No walk-in registrations for the selected filters.</td></tr>
            ) : items.map((item) => (
              <tr key={item.id} className="border-b hover:bg-gray-50">
                <td className="p-3 font-mono text-xs font-medium">{item.walkin_number}</td>
                <td className="p-3 font-medium">{item.first_name} {item.last_name}</td>
                <td className="p-3 font-mono text-xs">{item.mrn}</td>
                <td className="p-3">{item.phone}</td>
                <td className="p-3"><Badge variant="outline" className="text-xs">{item.registration_type?.replace(/_/g, " ")}</Badge></td>
                <td className="p-3 text-xs">{item.patient_category}</td>
                <td className="p-3 text-xs">{(item.selected_investigations || []).length} items</td>
                <td className="p-3"><Badge className={statusColor[item.status] || ""}>{item.status?.replace(/_/g, " ")}</Badge></td>
                <td className="p-3 text-xs">{new Date(item.created_at).toLocaleTimeString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></CardContent></Card>
    </div>
  );
}

function PendingApprovals() {
  const [items, setItems] = useState<any[]>([]);
  const [approvalNotes, setApprovalNotes] = useState<Record<number, string>>({});

  const load = useCallback(() => { apiFetch("/radiology/walkin/pending-approvals").then(setItems).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  const handleApproval = async (id: number, approved: boolean) => {
    try {
      await apiFetch(`/radiology/walkin/registrations/${id}/approve`, {
        method: "POST",
        body: JSON.stringify({ approved, approval_notes: approvalNotes[id] || "" }),
      });
      load();
    } catch {}
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-500">Self-referral registrations awaiting radiologist approval</p>
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
      </div>
      {items.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-gray-500">No pending approvals.</CardContent></Card>
      ) : items.map((item) => (
        <Card key={item.id}>
          <CardContent className="py-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium">{item.first_name} {item.last_name} <span className="text-xs text-gray-500">({item.mrn})</span></p>
                <p className="text-xs text-gray-500">Walk-in: {item.walkin_number} | Phone: {item.phone} | Gender: {item.gender}</p>
              </div>
              <Badge className="bg-yellow-100 text-yellow-700"><Clock className="w-3 h-3 mr-1" />Pending</Badge>
            </div>
            {item.self_referral_reason && (
              <div className="p-2 bg-gray-50 rounded text-sm"><span className="font-medium text-xs text-gray-500">Patient's reason:</span> {item.self_referral_reason}</div>
            )}
            <div className="flex flex-wrap gap-2">
              <p className="text-xs font-medium text-gray-500 w-full">Requested Investigations:</p>
              {(item.selected_investigations || []).map((inv: any, idx: number) => (
                <Badge key={idx} variant="outline">{inv.investigation_name} ({inv.modality})</Badge>
              ))}
            </div>
            <div className="space-y-1">
              <Label className="text-xs font-medium text-gray-600">Approval Notes</Label>
              <Textarea value={approvalNotes[item.id] || ""} onChange={(e) => setApprovalNotes({ ...approvalNotes, [item.id]: e.target.value })} rows={2} placeholder="Clinical justification or reason for decline..." />
            </div>
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" className="text-red-600 border-red-200 hover:bg-red-50" onClick={() => handleApproval(item.id, false)}>
                <XCircle className="w-4 h-4 mr-1" />Decline
              </Button>
              <Button size="sm" className="bg-green-600 hover:bg-green-700" onClick={() => handleApproval(item.id, true)}>
                <CheckCircle className="w-4 h-4 mr-1" />Approve
              </Button>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export default function Radiology() {
  const [activeTab, setActiveTab] = useState("walkin-register");

  return (
    <div className="p-6 space-y-6 max-w-[1400px] mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Radiology (RIS)</h1>
          <p className="text-sm text-gray-500 mt-1">Radiology Information System</p>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <div className="overflow-x-auto">
          <TabsList className="flex w-max">
            <TabsTrigger value="walkin-register" className="text-xs"><UserPlus className="w-3.5 h-3.5 mr-1" />Walk-in Register</TabsTrigger>
            <TabsTrigger value="walkin-list" className="text-xs"><List className="w-3.5 h-3.5 mr-1" />Registrations</TabsTrigger>
            <TabsTrigger value="pending-approvals" className="text-xs"><Clock className="w-3.5 h-3.5 mr-1" />Approvals</TabsTrigger>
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

        <TabsContent value="walkin-register"><WalkinRegistration /></TabsContent>
        <TabsContent value="walkin-list"><WalkinRegistrationList /></TabsContent>
        <TabsContent value="pending-approvals"><PendingApprovals /></TabsContent>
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
