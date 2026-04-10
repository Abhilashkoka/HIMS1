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
  LayoutList, PlusCircle, CalendarClock, CalendarCheck, ClipboardCheck,
  Camera, Pen, Lock, PhoneCall, Edit, Send, Printer, Disc, Package,
  Truck, BedDouble, Repeat, PlayCircle, BarChart3, DollarSign, TrendingUp,
  CreditCard, Receipt, Building,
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

// ═══════════════════════════════════════════════════════════════
// STAGE 3: Order Management
// ═══════════════════════════════════════════════════════════════

const SOURCE_LABELS: Record<string,string> = {
  OPD: "OPD", IPD: "IPD", emergency: "Emergency", day_care: "Day Care",
  walkin_external: "Walk-in External", walkin_self: "Walk-in Self",
  walkin_corporate: "Corporate", walkin_insurance: "Insurance", walkin_camp: "Camp",
  health_checkup: "Health Checkup"
};
const SOURCE_COLORS: Record<string,string> = {
  OPD: "bg-blue-100 text-blue-800", IPD: "bg-purple-100 text-purple-800",
  emergency: "bg-red-100 text-red-800", walkin_external: "bg-orange-100 text-orange-800",
  walkin_self: "bg-amber-100 text-amber-800", walkin_corporate: "bg-teal-100 text-teal-800",
  walkin_insurance: "bg-cyan-100 text-cyan-800", walkin_camp: "bg-green-100 text-green-800",
  health_checkup: "bg-indigo-100 text-indigo-800", day_care: "bg-pink-100 text-pink-800"
};
const STATUS_LABELS: Record<string,string> = {
  prescribed: "Prescribed", awaiting_radiologist_approval: "Awaiting Approval",
  payment_pending: "Payment Pending", slot_booking: "Slot Booking", scheduled: "Scheduled",
  checked_in: "Checked In", preparation: "Preparation", in_progress: "In Progress",
  images_acquired: "Images Acquired", report_pending: "Report Pending", report_draft: "Draft Report",
  report_finalized: "Finalized", report_amended: "Amended", cancelled: "Cancelled"
};
const STATUS_COLORS: Record<string,string> = {
  prescribed: "bg-gray-100 text-gray-700", awaiting_radiologist_approval: "bg-amber-100 text-amber-800",
  payment_pending: "bg-yellow-100 text-yellow-800", slot_booking: "bg-blue-100 text-blue-700",
  scheduled: "bg-indigo-100 text-indigo-800", checked_in: "bg-green-100 text-green-700",
  preparation: "bg-cyan-100 text-cyan-800", in_progress: "bg-teal-100 text-teal-800",
  images_acquired: "bg-emerald-100 text-emerald-800", report_pending: "bg-orange-100 text-orange-800",
  report_draft: "bg-violet-100 text-violet-800", report_finalized: "bg-green-200 text-green-900",
  report_amended: "bg-lime-100 text-lime-800", cancelled: "bg-red-100 text-red-800"
};
const URGENCY_COLORS: Record<string,string> = {
  routine: "bg-gray-50 text-gray-600", urgent: "bg-orange-100 text-orange-700",
  emergency: "bg-red-100 text-red-700", STAT: "bg-red-200 text-red-900"
};

function OrderDashboard() {
  const [stats, setStats] = useState<any>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState({ status: "all", source: "all", urgency: "all", date: "" });
  const [selectedOrder, setSelectedOrder] = useState<any>(null);
  const [paymentModal, setPaymentModal] = useState<any>(null);
  const [payForm, setPayForm] = useState({ amount: "", payment_mode: "cash", payment_reference: "" });
  const [loading, setLoading] = useState(false);

  const loadStats = useCallback(async () => {
    try { const s = await apiFetch("/radiology/orders/stats/summary"); setStats(s); } catch {}
  }, []);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (filters.status !== "all") params.set("status", filters.status);
      if (filters.source !== "all") params.set("source", filters.source);
      if (filters.urgency !== "all") params.set("urgency", filters.urgency);
      if (filters.date) params.set("date", filters.date);
      const data = await apiFetch(`/radiology/orders?${params}`);
      setOrders(data.orders || []); setTotal(data.total || 0);
    } catch {}
    setLoading(false);
  }, [filters]);

  useEffect(() => { loadStats(); loadOrders(); }, [loadStats, loadOrders]);

  const collectPayment = async () => {
    if (!paymentModal) return;
    try {
      await apiFetch(`/radiology/orders/${paymentModal.id}/collect-payment`, {
        method: "POST", body: JSON.stringify(payForm)
      });
      setPaymentModal(null); setPayForm({ amount: "", payment_mode: "cash", payment_reference: "" });
      loadOrders(); loadStats();
    } catch {}
  };

  const updateStatus = async (id: number, status: string) => {
    try {
      await apiFetch(`/radiology/orders/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
      loadOrders(); loadStats();
    } catch {}
  };

  const approveOrder = async (id: number, action: string, notes: string = "") => {
    try {
      await apiFetch(`/radiology/orders/${id}/approve`, { method: "POST", body: JSON.stringify({ action, notes }) });
      loadOrders(); loadStats();
    } catch {}
  };

  return (
    <div className="space-y-4">
      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
          {[
            { label: "Today's Orders", val: stats.today_orders, color: "text-blue-600" },
            { label: "Active", val: stats.active_orders, color: "text-green-600" },
            { label: "Payment Pending", val: stats.payment_pending, color: "text-yellow-600" },
            { label: "Awaiting Approval", val: stats.awaiting_approval, color: "text-amber-600" },
            { label: "Slot Booking", val: stats.slot_booking, color: "text-indigo-600" },
            { label: "Scheduled", val: stats.scheduled, color: "text-purple-600" },
            { label: "Checked In", val: stats.checked_in, color: "text-teal-600" },
            { label: "In Progress", val: stats.in_progress, color: "text-cyan-600" },
            { label: "Report Pending", val: stats.report_pending, color: "text-orange-600" },
            { label: "Emergency", val: stats.emergency, color: "text-red-600" },
          ].map(s => (
            <Card key={s.label} className="p-3">
              <p className="text-xs text-gray-500">{s.label}</p>
              <p className={`text-xl font-bold ${s.color}`}>{s.val || 0}</p>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <CardTitle className="text-lg">Order Queue</CardTitle>
            <div className="flex items-center gap-2 flex-wrap">
              <Input type="date" className="w-40" value={filters.date} onChange={e => setFilters(f => ({ ...f, date: e.target.value }))} />
              <Select value={filters.status} onValueChange={v => setFilters(f => ({ ...f, status: v }))}>
                <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Statuses</SelectItem>
                  {Object.entries(STATUS_LABELS).map(([k,v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={filters.source} onValueChange={v => setFilters(f => ({ ...f, source: v }))}>
                <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Sources</SelectItem>
                  {Object.entries(SOURCE_LABELS).map(([k,v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={filters.urgency} onValueChange={v => setFilters(f => ({ ...f, urgency: v }))}>
                <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Urgency</SelectItem>
                  <SelectItem value="routine">Routine</SelectItem>
                  <SelectItem value="urgent">Urgent</SelectItem>
                  <SelectItem value="emergency">Emergency</SelectItem>
                  <SelectItem value="STAT">STAT</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" onClick={() => { loadOrders(); loadStats(); }}><RefreshCw className="w-4 h-4" /></Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? <p className="text-sm text-gray-500 py-4">Loading...</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b bg-gray-50">
                  <th className="text-left p-2 font-medium">Order #</th>
                  <th className="text-left p-2 font-medium">Accession</th>
                  <th className="text-left p-2 font-medium">Patient</th>
                  <th className="text-left p-2 font-medium">Investigation</th>
                  <th className="text-left p-2 font-medium">Source</th>
                  <th className="text-left p-2 font-medium">Urgency</th>
                  <th className="text-left p-2 font-medium">Status</th>
                  <th className="text-left p-2 font-medium">Payment</th>
                  <th className="text-left p-2 font-medium">Actions</th>
                </tr></thead>
                <tbody>
                  {orders.map((o: any) => (
                    <tr key={o.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => setSelectedOrder(selectedOrder?.id === o.id ? null : o)}>
                      <td className="p-2 font-mono text-xs">{o.order_number}</td>
                      <td className="p-2 font-mono text-xs">{o.accession_number}</td>
                      <td className="p-2">
                        <div className="font-medium">{o.first_name} {o.last_name}</div>
                        <div className="text-xs text-gray-500">{o.mrn} | {o.phone}</div>
                      </td>
                      <td className="p-2">{o.inv_name || o.investigation_name || "-"}</td>
                      <td className="p-2"><Badge className={`text-xs ${SOURCE_COLORS[o.source] || "bg-gray-100"}`}>{SOURCE_LABELS[o.source] || o.source}</Badge></td>
                      <td className="p-2"><Badge className={`text-xs ${URGENCY_COLORS[o.urgency] || ""}`}>{o.urgency}</Badge></td>
                      <td className="p-2"><Badge className={`text-xs ${STATUS_COLORS[o.status] || ""}`}>{STATUS_LABELS[o.status] || o.status}</Badge></td>
                      <td className="p-2"><Badge variant={o.payment_status === "paid" ? "default" : "outline"} className="text-xs">{o.payment_status}</Badge></td>
                      <td className="p-2">
                        <div className="flex gap-1">
                          {o.status === "payment_pending" && <Button size="sm" variant="outline" className="text-xs h-7" onClick={e => { e.stopPropagation(); setPaymentModal(o); setPayForm(f => ({ ...f, amount: o.base_price || "" })); }}>Collect</Button>}
                          {o.status === "awaiting_radiologist_approval" && (
                            <>
                              <Button size="sm" variant="outline" className="text-xs h-7 text-green-700" onClick={e => { e.stopPropagation(); approveOrder(o.id, "approve"); }}>Approve</Button>
                              <Button size="sm" variant="outline" className="text-xs h-7 text-red-700" onClick={e => { e.stopPropagation(); approveOrder(o.id, "decline", "Not clinically justified"); }}>Decline</Button>
                            </>
                          )}
                          {o.status === "cancelled" ? null : <Button size="sm" variant="ghost" className="text-xs h-7 text-red-600" onClick={e => { e.stopPropagation(); updateStatus(o.id, "cancelled"); }}>Cancel</Button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {orders.length === 0 && <tr><td colSpan={9} className="text-center py-8 text-gray-400">No orders found</td></tr>}
                </tbody>
              </table>
              {total > 0 && <p className="text-xs text-gray-400 mt-2">Showing {orders.length} of {total} orders</p>}
            </div>
          )}
        </CardContent>
      </Card>

      {selectedOrder && (
        <Card className="border-blue-200">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Order Details: {selectedOrder.order_number}</CardTitle>
              <Button variant="ghost" size="sm" onClick={() => setSelectedOrder(null)}><XCircle className="w-4 h-4" /></Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
              <div><p className="text-xs text-gray-500">Accession #</p><p className="font-mono">{selectedOrder.accession_number}</p></div>
              <div><p className="text-xs text-gray-500">Patient</p><p>{selectedOrder.first_name} {selectedOrder.last_name}</p><p className="text-xs text-gray-400">{selectedOrder.mrn}</p></div>
              <div><p className="text-xs text-gray-500">Investigation</p><p>{selectedOrder.inv_name || selectedOrder.investigation_name}</p></div>
              <div><p className="text-xs text-gray-500">Body Region</p><p>{selectedOrder.body_region || "-"} ({selectedOrder.laterality})</p></div>
              <div><p className="text-xs text-gray-500">Urgency</p><Badge className={URGENCY_COLORS[selectedOrder.urgency]}>{selectedOrder.urgency}</Badge></div>
              <div><p className="text-xs text-gray-500">Contrast</p><p>{selectedOrder.contrast_required ? "Yes" + (selectedOrder.contrast_name ? ` (${selectedOrder.contrast_name})` : "") : "No"}</p></div>
              <div><p className="text-xs text-gray-500">Clinical Indication</p><p>{selectedOrder.clinical_indication || "-"}</p></div>
              <div><p className="text-xs text-gray-500">Referring Doctor</p><p>{selectedOrder.external_doctor_name || selectedOrder.referring_doctor_id || "-"}</p></div>
              <div><p className="text-xs text-gray-500">Scheduled</p><p>{selectedOrder.scheduled_datetime ? new Date(selectedOrder.scheduled_datetime).toLocaleString() : "Not scheduled"}</p></div>
              <div><p className="text-xs text-gray-500">Special Instructions</p><p>{selectedOrder.special_instructions || "-"}</p></div>
            </div>
          </CardContent>
        </Card>
      )}

      {paymentModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center" onClick={() => setPaymentModal(null)}>
          <Card className="w-[400px]" onClick={e => e.stopPropagation()}>
            <CardHeader><CardTitle className="text-base">Collect Payment - Radiology Reception</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm">Patient: <strong>{paymentModal.first_name} {paymentModal.last_name}</strong></p>
              <p className="text-sm">Investigation: {paymentModal.inv_name || paymentModal.investigation_name}</p>
              <div><Label className="text-xs">Amount</Label><Input type="number" value={payForm.amount} onChange={e => setPayForm(f => ({ ...f, amount: e.target.value }))} /></div>
              <div><Label className="text-xs">Payment Mode</Label>
                <Select value={payForm.payment_mode} onValueChange={v => setPayForm(f => ({ ...f, payment_mode: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="upi">UPI</SelectItem>
                    <SelectItem value="card">Card</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Reference #</Label><Input value={payForm.payment_reference} onChange={e => setPayForm(f => ({ ...f, payment_reference: e.target.value }))} /></div>
              <div className="flex gap-2 pt-2">
                <Button className="flex-1" onClick={collectPayment}>Confirm Payment</Button>
                <Button variant="outline" onClick={() => setPaymentModal(null)}>Cancel</Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

function CreateOrder() {
  const [patients, setPatients] = useState<any[]>([]);
  const [searchQ, setSearchQ] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<any>(null);
  const [investigations, setInvestigations] = useState<any[]>([]);
  const [contrastAgents, setContrastAgents] = useState<any[]>([]);
  const [referralSources, setReferralSources] = useState<any[]>([]);
  const [walkins, setWalkins] = useState<any[]>([]);
  const [form, setForm] = useState<any>({
    source: "walkin_external", urgency: "routine", laterality: "not_applicable",
    contrast_required: false, portable_required: false, sedation_required: false,
    referring_doctor_type: "external"
  });
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<any>(null);

  useEffect(() => {
    apiFetch("/radiology/walkin/available-investigations").then(setInvestigations).catch(() => {});
    apiFetch("/radiology/contrast-agents").then(setContrastAgents).catch(() => {});
    apiFetch("/radiology/referral-sources").then(setReferralSources).catch(() => {});
  }, []);

  const searchPatients = async () => {
    if (!searchQ.trim()) return;
    try {
      const data = await apiFetch(`/radiology/walkin/patient-search?q=${encodeURIComponent(searchQ)}`);
      setPatients(data);
    } catch {}
  };

  const loadWalkins = async (patientId: number) => {
    try {
      const data = await apiFetch(`/radiology/walkin/registrations?patient_id=${patientId}`);
      setWalkins(data.registrations || data || []);
    } catch { setWalkins([]); }
  };

  const submit = async () => {
    if (!selectedPatient || !form.investigation_id) return;
    setSubmitting(true);
    try {
      const inv = investigations.find((i: any) => i.id === parseInt(form.investigation_id));
      const payload = {
        ...form,
        patient_id: selectedPatient.id,
        investigation_name: inv?.investigation_name,
        modality: inv?.modality,
      };
      const data = await apiFetch("/radiology/orders", { method: "POST", body: JSON.stringify(payload) });
      setResult(data);
    } catch {}
    setSubmitting(false);
  };

  if (result) {
    return (
      <Card className="max-w-lg mx-auto">
        <CardContent className="pt-6 text-center space-y-4">
          <CheckCircle className="w-12 h-12 text-green-600 mx-auto" />
          <h3 className="text-lg font-semibold">Order Created</h3>
          <div className="text-sm space-y-1">
            <p>Order #: <strong className="font-mono">{result.order_number}</strong></p>
            <p>Accession #: <strong className="font-mono">{result.accession_number}</strong></p>
            <p>Status: <Badge className={STATUS_COLORS[result.status]}>{STATUS_LABELS[result.status] || result.status}</Badge></p>
            <p>Payment: <Badge variant="outline">{result.payment_status}</Badge></p>
          </div>
          <Button onClick={() => { setResult(null); setSelectedPatient(null); setForm({ source: "walkin_external", urgency: "routine", laterality: "not_applicable", contrast_required: false, portable_required: false, sedation_required: false, referring_doctor_type: "external" }); }}>
            Create Another Order
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4 max-w-4xl">
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">1. Select Patient</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex gap-2">
            <Input placeholder="Search by name, phone, MRN..." value={searchQ} onChange={e => setSearchQ(e.target.value)} onKeyDown={e => e.key === "Enter" && searchPatients()} />
            <Button variant="outline" onClick={searchPatients}><Search className="w-4 h-4" /></Button>
          </div>
          {patients.length > 0 && !selectedPatient && (
            <div className="border rounded-md max-h-48 overflow-y-auto">
              {patients.map((p: any) => (
                <div key={p.id} className="p-2 border-b hover:bg-blue-50 cursor-pointer flex justify-between items-center" onClick={() => { setSelectedPatient(p); setPatients([]); loadWalkins(p.id); }}>
                  <div><span className="font-medium">{p.first_name} {p.last_name}</span><span className="text-xs text-gray-400 ml-2">{p.mrn}</span></div>
                  <span className="text-xs text-gray-500">{p.phone}</span>
                </div>
              ))}
            </div>
          )}
          {selectedPatient && (
            <div className="p-3 bg-blue-50 rounded-md flex justify-between items-center">
              <div>
                <p className="font-medium">{selectedPatient.first_name} {selectedPatient.last_name}</p>
                <p className="text-xs text-gray-500">{selectedPatient.mrn} | {selectedPatient.phone} | {selectedPatient.gender}</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => { setSelectedPatient(null); setWalkins([]); }}><XCircle className="w-4 h-4" /></Button>
            </div>
          )}
        </CardContent>
      </Card>

      {selectedPatient && (
        <>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">2. Order Details</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                <div>
                  <Label className="text-xs">Source</Label>
                  <Select value={form.source} onValueChange={v => setForm((f: any) => ({ ...f, source: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {Object.entries(SOURCE_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Investigation</Label>
                  <Select value={form.investigation_id || "none_sel"} onValueChange={v => setForm((f: any) => ({ ...f, investigation_id: v === "none_sel" ? "" : v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none_sel">-- Select --</SelectItem>
                      {investigations.map((inv: any) => <SelectItem key={inv.id} value={String(inv.id)}>{inv.investigation_name} ({inv.modality})</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Urgency</Label>
                  <Select value={form.urgency} onValueChange={v => setForm((f: any) => ({ ...f, urgency: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="routine">Routine</SelectItem>
                      <SelectItem value="urgent">Urgent</SelectItem>
                      <SelectItem value="emergency">Emergency</SelectItem>
                      <SelectItem value="STAT">STAT</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Body Region</Label>
                  <Input value={form.body_region || ""} onChange={e => setForm((f: any) => ({ ...f, body_region: e.target.value }))} />
                </div>
                <div>
                  <Label className="text-xs">Laterality</Label>
                  <Select value={form.laterality} onValueChange={v => setForm((f: any) => ({ ...f, laterality: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="not_applicable">N/A</SelectItem>
                      <SelectItem value="left">Left</SelectItem>
                      <SelectItem value="right">Right</SelectItem>
                      <SelectItem value="bilateral">Bilateral</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">ICD-10 Code</Label>
                  <Input value={form.icd10_code || ""} onChange={e => setForm((f: any) => ({ ...f, icd10_code: e.target.value }))} placeholder="e.g., R51.9" />
                </div>
              </div>
              <div>
                <Label className="text-xs">Clinical Indication</Label>
                <Textarea value={form.clinical_indication || ""} onChange={e => setForm((f: any) => ({ ...f, clinical_indication: e.target.value }))} rows={2} />
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div className="flex items-center gap-2"><Switch checked={form.contrast_required} onCheckedChange={v => setForm((f: any) => ({ ...f, contrast_required: v }))} /><Label className="text-xs">Contrast Required</Label></div>
                <div className="flex items-center gap-2"><Switch checked={form.portable_required} onCheckedChange={v => setForm((f: any) => ({ ...f, portable_required: v }))} /><Label className="text-xs">Portable</Label></div>
                <div className="flex items-center gap-2"><Switch checked={form.sedation_required} onCheckedChange={v => setForm((f: any) => ({ ...f, sedation_required: v }))} /><Label className="text-xs">Sedation</Label></div>
              </div>
              {form.contrast_required && (
                <div>
                  <Label className="text-xs">Contrast Agent</Label>
                  <Select value={form.contrast_agent_id || "none_sel"} onValueChange={v => setForm((f: any) => ({ ...f, contrast_agent_id: v === "none_sel" ? null : v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none_sel">-- Select --</SelectItem>
                      {contrastAgents.map((a: any) => <SelectItem key={a.id} value={String(a.id)}>{a.agent_name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div>
                <Label className="text-xs">Special Instructions</Label>
                <Textarea value={form.special_instructions || ""} onChange={e => setForm((f: any) => ({ ...f, special_instructions: e.target.value }))} rows={2} />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">3. Referring Doctor</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs">Doctor Type</Label>
                  <Select value={form.referring_doctor_type} onValueChange={v => setForm((f: any) => ({ ...f, referring_doctor_type: v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="external">External</SelectItem>
                      <SelectItem value="internal">Internal</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {form.referring_doctor_type === "external" && (
                  <>
                    <div>
                      <Label className="text-xs">Referral Source</Label>
                      <Select value={form.external_referral_source_id || "none_sel"} onValueChange={v => setForm((f: any) => ({ ...f, external_referral_source_id: v === "none_sel" ? null : v }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none_sel">-- None --</SelectItem>
                          {referralSources.map((r: any) => <SelectItem key={r.id} value={String(r.id)}>{r.source_name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label className="text-xs">Doctor Name</Label>
                      <Input value={form.external_doctor_name || ""} onChange={e => setForm((f: any) => ({ ...f, external_doctor_name: e.target.value }))} />
                    </div>
                    <div>
                      <Label className="text-xs">Registration No.</Label>
                      <Input value={form.external_doctor_reg_number || ""} onChange={e => setForm((f: any) => ({ ...f, external_doctor_reg_number: e.target.value }))} />
                    </div>
                  </>
                )}
              </div>
            </CardContent>
          </Card>

          {walkins.length > 0 && (
            <Card>
              <CardHeader className="pb-3"><CardTitle className="text-base">Link Walk-in Registration</CardTitle></CardHeader>
              <CardContent>
                <Select value={form.walkin_registration_id || "none_sel"} onValueChange={v => setForm((f: any) => ({ ...f, walkin_registration_id: v === "none_sel" ? null : parseInt(v) }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none_sel">-- No Walk-in --</SelectItem>
                    {walkins.map((w: any) => <SelectItem key={w.id} value={String(w.id)}>{w.walkin_number} - {w.registration_type}</SelectItem>)}
                  </SelectContent>
                </Select>
              </CardContent>
            </Card>
          )}

          <Button className="w-full" disabled={!form.investigation_id || submitting} onClick={submit}>
            {submitting ? "Creating..." : "Create Radiology Order"}
          </Button>
        </>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
// STAGE 4: Appointment Scheduling
// ═══════════════════════════════════════════════════════════════

function SlotScheduling() {
  const [modalities, setModalities] = useState<any[]>([]);
  const [selectedModality, setSelectedModality] = useState<any>(null);
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split("T")[0]);
  const [slots, setSlots] = useState<any[]>([]);
  const [availability, setAvailability] = useState<any[]>([]);
  const [poolFilter, setPoolFilter] = useState("all");
  const [generating, setGenerating] = useState(false);
  const [genForm, setGenForm] = useState({ start_time: "08:00", end_time: "18:00", slot_duration_mins: 15, walkin_count: 10, scheduled_count: 20, emergency_count: 2 });
  const [ordersForBooking, setOrdersForBooking] = useState<any[]>([]);
  const [showBooking, setShowBooking] = useState(false);

  const loadModalities = useCallback(async () => {
    try { const data = await apiFetch(`/radiology/scheduling/modalities?date=${selectedDate}`); setModalities(data); } catch {}
  }, [selectedDate]);

  const loadSlots = useCallback(async () => {
    if (!selectedModality) return;
    try {
      const params = new URLSearchParams({ modality_id: selectedModality.id, date: selectedDate });
      if (poolFilter !== "all") params.set("pool", poolFilter);
      const data = await apiFetch(`/radiology/slots?${params}`);
      setSlots(data);
      const avail = await apiFetch(`/radiology/slots/availability?modality_id=${selectedModality.id}&date=${selectedDate}`);
      setAvailability(avail);
    } catch {}
  }, [selectedModality, selectedDate, poolFilter]);

  useEffect(() => { loadModalities(); }, [loadModalities]);
  useEffect(() => { loadSlots(); }, [loadSlots]);

  const generateSlots = async () => {
    if (!selectedModality) return;
    setGenerating(true);
    try {
      await apiFetch("/radiology/slots/generate", {
        method: "POST", body: JSON.stringify({ ...genForm, modality_id: selectedModality.id, date: selectedDate })
      });
      loadSlots(); loadModalities();
    } catch {}
    setGenerating(false);
  };

  const loadOrdersForBooking = async () => {
    try {
      const data = await apiFetch("/radiology/orders?status=slot_booking");
      setOrdersForBooking(data.orders || []);
      setShowBooking(true);
    } catch {}
  };

  const bookSlot = async (slotId: number, orderId: number, patientId: number) => {
    try {
      await apiFetch(`/radiology/slots/${slotId}/book`, {
        method: "POST", body: JSON.stringify({ order_id: orderId, patient_id: patientId })
      });
      loadSlots(); loadModalities(); setShowBooking(false);
    } catch {}
  };

  const blockSlot = async (slotId: number, block: boolean) => {
    try {
      await apiFetch(`/radiology/slots/${slotId}/block`, {
        method: "PATCH", body: JSON.stringify({ block, reason: block ? "Maintenance" : null })
      });
      loadSlots();
    } catch {}
  };

  const POOL_COLORS: Record<string,string> = {
    walkin: "bg-orange-100 border-orange-300 text-orange-800",
    scheduled: "bg-blue-100 border-blue-300 text-blue-800",
    emergency: "bg-red-100 border-red-300 text-red-800",
    flexible: "bg-gray-100 border-gray-300 text-gray-700"
  };
  const SLOT_STATUS_COLORS: Record<string,string> = {
    available: "border-green-400 bg-green-50",
    booked: "border-purple-400 bg-purple-50",
    blocked: "border-gray-400 bg-gray-200",
    completed: "border-teal-400 bg-teal-50",
    no_show: "border-red-400 bg-red-50"
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <Input type="date" className="w-44" value={selectedDate} onChange={e => setSelectedDate(e.target.value)} />
        <Button variant="outline" size="sm" onClick={() => { loadModalities(); loadSlots(); }}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        <Card className="lg:col-span-1">
          <CardHeader className="pb-2"><CardTitle className="text-sm">Modalities</CardTitle></CardHeader>
          <CardContent className="space-y-1 p-2">
            {modalities.map((m: any) => (
              <div key={m.id} className={`p-2 rounded cursor-pointer text-sm border ${selectedModality?.id === m.id ? "bg-blue-50 border-blue-300" : "hover:bg-gray-50 border-transparent"}`} onClick={() => setSelectedModality(m)}>
                <div className="font-medium">{m.modality_name || m.name}</div>
                <div className="text-xs text-gray-500 flex gap-2">
                  <span className="text-green-600">{m.available_slots || 0} avail</span>
                  <span>{m.total_slots || 0} total</span>
                </div>
                {parseInt(m.total_slots) > 0 && (
                  <div className="flex gap-1 mt-1 text-xs">
                    <Badge className="bg-orange-100 text-orange-700 text-[10px]">W:{m.walkin_available || 0}</Badge>
                    <Badge className="bg-blue-100 text-blue-700 text-[10px]">S:{m.scheduled_available || 0}</Badge>
                    <Badge className="bg-red-100 text-red-700 text-[10px]">E:{m.emergency_available || 0}</Badge>
                  </div>
                )}
              </div>
            ))}
            {modalities.length === 0 && <p className="text-xs text-gray-400 p-2">No active modalities</p>}
          </CardContent>
        </Card>

        <div className="lg:col-span-3 space-y-4">
          {selectedModality ? (
            <>
              <Card>
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-base">{selectedModality.modality_name || selectedModality.name} - {selectedDate}</CardTitle>
                    <div className="flex gap-2">
                      <Select value={poolFilter} onValueChange={setPoolFilter}>
                        <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All Pools</SelectItem>
                          <SelectItem value="walkin">Walk-in</SelectItem>
                          <SelectItem value="scheduled">Scheduled</SelectItem>
                          <SelectItem value="emergency">Emergency</SelectItem>
                          <SelectItem value="flexible">Flexible</SelectItem>
                        </SelectContent>
                      </Select>
                      <Button size="sm" variant="outline" onClick={loadOrdersForBooking}>Book Slot</Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  {availability.length > 0 && (
                    <div className="flex gap-3 mb-3 text-xs">
                      {availability.map((a: any) => (
                        <div key={a.slot_pool} className={`px-2 py-1 rounded ${POOL_COLORS[a.slot_pool] || ""}`}>
                          {a.slot_pool}: {a.available}/{a.total} available
                        </div>
                      ))}
                    </div>
                  )}
                  {slots.length > 0 ? (
                    <div className="grid grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
                      {slots.map((s: any) => (
                        <div key={s.id} className={`p-2 rounded border text-center text-xs cursor-pointer ${SLOT_STATUS_COLORS[s.status] || ""}`}>
                          <div className="font-mono font-medium">{s.slot_start_time?.slice(0, 5)}</div>
                          <Badge className={`text-[9px] mt-1 ${POOL_COLORS[s.slot_pool] || ""}`}>{s.slot_pool}</Badge>
                          {s.status === "booked" && <div className="text-[10px] mt-1 truncate">{s.patient_first} {s.patient_last}</div>}
                          {s.status === "available" && (
                            <Button size="sm" variant="ghost" className="text-[10px] h-5 mt-1 text-red-500" onClick={() => blockSlot(s.id, true)}>Block</Button>
                          )}
                          {s.status === "blocked" && (
                            <Button size="sm" variant="ghost" className="text-[10px] h-5 mt-1 text-green-600" onClick={() => blockSlot(s.id, false)}>Unblock</Button>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-center py-8 space-y-3">
                      <p className="text-sm text-gray-500">No slots generated for this date</p>
                      <Separator />
                      <h4 className="text-sm font-medium">Generate Slots</h4>
                      <div className="grid grid-cols-3 gap-3 max-w-md mx-auto text-left">
                        <div><Label className="text-xs">Start Time</Label><Input type="time" value={genForm.start_time} onChange={e => setGenForm(f => ({ ...f, start_time: e.target.value }))} /></div>
                        <div><Label className="text-xs">End Time</Label><Input type="time" value={genForm.end_time} onChange={e => setGenForm(f => ({ ...f, end_time: e.target.value }))} /></div>
                        <div><Label className="text-xs">Duration (min)</Label><Input type="number" value={genForm.slot_duration_mins} onChange={e => setGenForm(f => ({ ...f, slot_duration_mins: parseInt(e.target.value) || 15 }))} /></div>
                        <div><Label className="text-xs">Walk-in Slots</Label><Input type="number" value={genForm.walkin_count} onChange={e => setGenForm(f => ({ ...f, walkin_count: parseInt(e.target.value) || 0 }))} /></div>
                        <div><Label className="text-xs">Scheduled Slots</Label><Input type="number" value={genForm.scheduled_count} onChange={e => setGenForm(f => ({ ...f, scheduled_count: parseInt(e.target.value) || 0 }))} /></div>
                        <div><Label className="text-xs">Emergency Slots</Label><Input type="number" value={genForm.emergency_count} onChange={e => setGenForm(f => ({ ...f, emergency_count: parseInt(e.target.value) || 0 }))} /></div>
                      </div>
                      <Button onClick={generateSlots} disabled={generating}>{generating ? "Generating..." : "Generate Slots"}</Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          ) : (
            <Card className="p-8 text-center text-gray-400">
              <Calendar className="w-12 h-12 mx-auto mb-3 opacity-50" />
              <p>Select a modality to view and manage slots</p>
            </Card>
          )}
        </div>
      </div>

      {showBooking && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center" onClick={() => setShowBooking(false)}>
          <Card className="w-[500px] max-h-[80vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">Book Slot - Orders Awaiting Scheduling</CardTitle>
                <Button variant="ghost" size="sm" onClick={() => setShowBooking(false)}><XCircle className="w-4 h-4" /></Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {ordersForBooking.length === 0 && <p className="text-sm text-gray-400">No orders awaiting slot booking</p>}
              {ordersForBooking.map((o: any) => (
                <div key={o.id} className="p-3 border rounded-md flex justify-between items-center">
                  <div>
                    <p className="text-sm font-medium">{o.first_name} {o.last_name}</p>
                    <p className="text-xs text-gray-500">{o.order_number} | {o.inv_name || o.investigation_name}</p>
                    <Badge className={`text-xs mt-1 ${SOURCE_COLORS[o.source] || ""}`}>{SOURCE_LABELS[o.source] || o.source}</Badge>
                  </div>
                  <Select onValueChange={slotId => bookSlot(parseInt(slotId), o.id, o.patient_id)}>
                    <SelectTrigger className="w-36"><SelectValue placeholder="Pick slot" /></SelectTrigger>
                    <SelectContent>
                      {slots.filter(s => s.status === "available").map(s => (
                        <SelectItem key={s.id} value={String(s.id)}>{s.slot_start_time?.slice(0, 5)} ({s.slot_pool})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

function AppointmentList() {
  const [appointments, setAppointments] = useState<any[]>([]);
  const [filters, setFilters] = useState({ date: new Date().toISOString().split("T")[0], status: "all", modality_id: "" });
  const [modalities, setModalities] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch("/radiology/scheduling/modalities").then(setModalities).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (filters.date) params.set("date", filters.date);
      if (filters.status !== "all") params.set("status", filters.status);
      if (filters.modality_id) params.set("modality_id", filters.modality_id);
      const data = await apiFetch(`/radiology/appointments?${params}`);
      setAppointments(data);
    } catch {}
    setLoading(false);
  }, [filters]);

  useEffect(() => { load(); }, [load]);

  const checkin = async (id: number) => {
    try { await apiFetch(`/radiology/appointments/${id}/checkin`, { method: "POST" }); load(); } catch {}
  };

  const cancel = async (id: number) => {
    try { await apiFetch(`/radiology/appointments/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason: "Cancelled by staff" }) }); load(); } catch {}
  };

  const APPT_STATUS_COLORS: Record<string,string> = {
    scheduled: "bg-indigo-100 text-indigo-800", checked_in: "bg-green-100 text-green-800",
    in_progress: "bg-teal-100 text-teal-800", completed: "bg-gray-100 text-gray-700",
    cancelled: "bg-red-100 text-red-800", no_show: "bg-orange-100 text-orange-800",
    rescheduled: "bg-yellow-100 text-yellow-800"
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <CardTitle className="text-lg">Appointments</CardTitle>
            <div className="flex items-center gap-2">
              <Input type="date" className="w-40" value={filters.date} onChange={e => setFilters(f => ({ ...f, date: e.target.value }))} />
              <Select value={filters.status} onValueChange={v => setFilters(f => ({ ...f, status: v }))}>
                <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Statuses</SelectItem>
                  <SelectItem value="scheduled">Scheduled</SelectItem>
                  <SelectItem value="checked_in">Checked In</SelectItem>
                  <SelectItem value="in_progress">In Progress</SelectItem>
                  <SelectItem value="completed">Completed</SelectItem>
                  <SelectItem value="cancelled">Cancelled</SelectItem>
                  <SelectItem value="no_show">No Show</SelectItem>
                </SelectContent>
              </Select>
              <Select value={filters.modality_id || "all_mod"} onValueChange={v => setFilters(f => ({ ...f, modality_id: v === "all_mod" ? "" : v }))}>
                <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all_mod">All Modalities</SelectItem>
                  {modalities.map((m: any) => <SelectItem key={m.id} value={String(m.id)}>{m.modality_name || m.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-4 h-4" /></Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? <p className="text-sm text-gray-400 py-4">Loading...</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b bg-gray-50">
                  <th className="text-left p-2 font-medium">Appt #</th>
                  <th className="text-left p-2 font-medium">Time</th>
                  <th className="text-left p-2 font-medium">Patient</th>
                  <th className="text-left p-2 font-medium">Investigation</th>
                  <th className="text-left p-2 font-medium">Modality</th>
                  <th className="text-left p-2 font-medium">Source</th>
                  <th className="text-left p-2 font-medium">Urgency</th>
                  <th className="text-left p-2 font-medium">Status</th>
                  <th className="text-left p-2 font-medium">Actions</th>
                </tr></thead>
                <tbody>
                  {appointments.map((a: any) => (
                    <tr key={a.id} className="border-b hover:bg-gray-50">
                      <td className="p-2 font-mono text-xs">{a.appointment_number}</td>
                      <td className="p-2 font-mono text-xs">{a.appointment_time?.slice(0, 5)}</td>
                      <td className="p-2">
                        <div className="font-medium">{a.first_name} {a.last_name}</div>
                        <div className="text-xs text-gray-500">{a.mrn}</div>
                      </td>
                      <td className="p-2 text-xs">{a.investigation_name || "-"}</td>
                      <td className="p-2 text-xs">{a.modality_name || "-"}</td>
                      <td className="p-2"><Badge className={`text-xs ${SOURCE_COLORS[a.source] || "bg-gray-100"}`}>{SOURCE_LABELS[a.source] || a.source}</Badge></td>
                      <td className="p-2"><Badge className={`text-xs ${URGENCY_COLORS[a.urgency] || ""}`}>{a.urgency || "-"}</Badge></td>
                      <td className="p-2"><Badge className={`text-xs ${APPT_STATUS_COLORS[a.status] || ""}`}>{a.status}</Badge></td>
                      <td className="p-2">
                        <div className="flex gap-1">
                          {a.status === "scheduled" && (
                            <>
                              <Button size="sm" variant="outline" className="text-xs h-7 text-green-700" onClick={() => checkin(a.id)}>Check In</Button>
                              <Button size="sm" variant="ghost" className="text-xs h-7 text-red-600" onClick={() => cancel(a.id)}>Cancel</Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {appointments.length === 0 && <tr><td colSpan={9} className="text-center py-8 text-gray-400">No appointments found</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════
// STAGE 5: Check-in & Safety Screening
// ═══════════════════════════════════════════════════════════════

function CheckinSafety() {
  const [queue, setQueue] = useState<any[]>([]);
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split("T")[0]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [activeCheckin, setActiveCheckin] = useState<any>(null);
  const [checkinData, setCheckinData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ date: selectedDate });
      if (statusFilter !== "all") params.set("status", statusFilter);
      const data = await apiFetch(`/radiology/checkin/queue?${params}`);
      setQueue(data);
    } catch {}
    setLoading(false);
  }, [selectedDate, statusFilter]);

  useEffect(() => { loadQueue(); }, [loadQueue]);

  const initCheckin = async (item: any) => {
    try {
      const data = await apiFetch("/radiology/checkin/initialize", {
        method: "POST", body: JSON.stringify({ order_id: item.order_id, appointment_id: item.appointment_id })
      });
      setActiveCheckin(item);
      const detail = await apiFetch(`/radiology/checkin/${data.id}`);
      setCheckinData(detail);
    } catch {}
  };

  const updateField = async (field: string, value: any) => {
    if (!checkinData) return;
    setSaving(true);
    try {
      const updated = await apiFetch(`/radiology/checkin/${checkinData.id}`, {
        method: "PATCH", body: JSON.stringify({ [field]: value })
      });
      setCheckinData((prev: any) => ({ ...prev, ...updated }));
    } catch {}
    setSaving(false);
  };

  const completeCheckin = async () => {
    if (!checkinData) return;
    setSaving(true);
    try {
      await apiFetch(`/radiology/checkin/${checkinData.id}/complete`, { method: "POST" });
      setActiveCheckin(null); setCheckinData(null); loadQueue();
    } catch (err: any) {
      alert(err.message || "Cannot complete: checklist items missing");
    }
    setSaving(false);
  };

  const isWalkin = (source: string) => (source || "").startsWith("walkin_");

  if (activeCheckin && checkinData) {
    const c = checkinData;
    const walkin = isWalkin(c.source);
    const completedItems = [
      c.identity_verified,
      c.payment_verified || c.order_payment_status === "paid" || c.order_payment_status === "ipd_running_bill" || c.order_payment_status === "corporate_credit",
      !walkin || c.prescription_verified || c.source !== "walkin_external",
      c.radiologist_approval_verified,
      !c.pregnancy_screening_required || c.pregnancy_screening_done,
      !c.mri_safety_required || c.mri_safety_done,
      !c.contrast_consent_required || c.contrast_consent_done,
    ].filter(Boolean).length;
    const totalItems = 7;

    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => { setActiveCheckin(null); setCheckinData(null); }}>
            <ArrowLeft className="w-4 h-4 mr-1" />Back to Queue
          </Button>
          <h3 className="text-lg font-semibold">Patient Check-in</h3>
          {saving && <span className="text-xs text-gray-400">Saving...</span>}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Patient Info Panel */}
          <Card className="lg:col-span-1">
            <CardHeader className="pb-2"><CardTitle className="text-sm">Patient Information</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="text-center pb-3 border-b">
                <p className="text-lg font-bold">{c.first_name} {c.last_name}</p>
                <p className="text-gray-500">{c.mrn}</p>
                <div className="flex justify-center gap-2 mt-2">
                  <Badge className={SOURCE_COLORS[c.source] || "bg-gray-100"}>{SOURCE_LABELS[c.source] || c.source}</Badge>
                  <Badge className={URGENCY_COLORS[c.urgency] || ""}>{c.urgency}</Badge>
                </div>
              </div>
              {walkin && c.walkin_number && (
                <div className="bg-orange-50 p-3 rounded-md text-center border border-orange-200">
                  <p className="text-xs text-orange-600 font-medium">Walk-in Number</p>
                  <p className="text-xl font-bold font-mono text-orange-800">{c.walkin_number}</p>
                </div>
              )}
              <div className="space-y-2">
                <div className="flex justify-between"><span className="text-gray-500">Phone</span><span>{c.phone}</span></div>
                <div className="flex justify-between"><span className="text-gray-500">Gender</span><span>{c.gender}</span></div>
                <div className="flex justify-between"><span className="text-gray-500">DOB</span><span>{c.date_of_birth ? new Date(c.date_of_birth).toLocaleDateString() : "-"}</span></div>
                <div className="flex justify-between"><span className="text-gray-500">Order #</span><span className="font-mono text-xs">{c.order_number}</span></div>
                <div className="flex justify-between"><span className="text-gray-500">Accession #</span><span className="font-mono text-xs">{c.accession_number}</span></div>
                <div className="flex justify-between"><span className="text-gray-500">Investigation</span><span>{c.investigation_name}</span></div>
                <div className="flex justify-between"><span className="text-gray-500">Modality</span><span>{c.modality}</span></div>
                {c.clinical_indication && <div><p className="text-gray-500">Clinical Indication</p><p className="text-xs mt-1">{c.clinical_indication}</p></div>}
                {c.special_instructions && <div><p className="text-gray-500">Special Instructions</p><p className="text-xs mt-1 text-amber-700">{c.special_instructions}</p></div>}
                {c.known_allergies && <div className="bg-red-50 p-2 rounded"><p className="text-xs text-red-700 font-medium">Allergies: {c.known_allergies}</p></div>}
              </div>
              <Separator />
              <div className="text-center">
                <p className="text-xs text-gray-500">Checklist Progress</p>
                <div className="w-full bg-gray-200 rounded-full h-2 mt-1">
                  <div className="bg-green-500 h-2 rounded-full transition-all" style={{ width: `${(completedItems / totalItems) * 100}%` }} />
                </div>
                <p className="text-xs text-gray-500 mt-1">{completedItems} / {totalItems} completed</p>
              </div>
            </CardContent>
          </Card>

          {/* Checklist Panel */}
          <div className="lg:col-span-2 space-y-3">
            {/* 1. Identity Verification */}
            <Card className={c.identity_verified ? "border-green-300 bg-green-50/30" : ""}>
              <CardContent className="pt-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {c.identity_verified ? <CheckCircle className="w-5 h-5 text-green-600" /> : <div className="w-5 h-5 rounded-full border-2 border-gray-300" />}
                    <div>
                      <p className="font-medium text-sm">Identity Verification</p>
                      <p className="text-xs text-gray-500">{walkin ? "Verify name + mobile + walk-in number" : "Verify name + wristband/OP number"}</p>
                    </div>
                  </div>
                  {!c.identity_verified && (
                    <div className="flex items-center gap-2">
                      <Select onValueChange={v => updateField("identity_method", v)}>
                        <SelectTrigger className="w-36 h-8"><SelectValue placeholder="Method" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="wristband">Wristband</SelectItem>
                          <SelectItem value="id_card">ID Card</SelectItem>
                          <SelectItem value="verbal">Verbal</SelectItem>
                          <SelectItem value="walkin_number">Walk-in #</SelectItem>
                        </SelectContent>
                      </Select>
                      <Button size="sm" className="h-8" onClick={() => updateField("identity_verified", true)}>Verify</Button>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* 2. Payment Verification */}
            <Card className={c.payment_verified || c.order_payment_status === "paid" || c.order_payment_status === "ipd_running_bill" || c.order_payment_status === "corporate_credit" ? "border-green-300 bg-green-50/30" : ""}>
              <CardContent className="pt-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {c.payment_verified || c.order_payment_status === "paid" || c.order_payment_status === "ipd_running_bill" || c.order_payment_status === "corporate_credit"
                      ? <CheckCircle className="w-5 h-5 text-green-600" />
                      : <div className="w-5 h-5 rounded-full border-2 border-gray-300" />}
                    <div>
                      <p className="font-medium text-sm">Payment Verification</p>
                      <p className="text-xs text-gray-500">
                        {c.order_payment_status === "paid" ? "Payment confirmed" :
                         c.order_payment_status === "ipd_running_bill" ? "IPD running bill - auto-cleared" :
                         c.order_payment_status === "corporate_credit" ? "Corporate credit - auto-cleared" :
                         walkin ? "Verify payment at radiology reception counter" : "Check billing gate payment"}
                      </p>
                    </div>
                  </div>
                  {c.order_payment_status !== "paid" && c.order_payment_status !== "ipd_running_bill" && c.order_payment_status !== "corporate_credit" && !c.payment_verified && (
                    <Button size="sm" className="h-8" onClick={() => updateField("payment_verified", true)}>Confirm Payment</Button>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* 3. Prescription Verification (walk-in external) */}
            {walkin && c.source === "walkin_external" && (
              <Card className={c.prescription_verified ? "border-green-300 bg-green-50/30" : ""}>
                <CardContent className="pt-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      {c.prescription_verified ? <CheckCircle className="w-5 h-5 text-green-600" /> : <div className="w-5 h-5 rounded-full border-2 border-gray-300" />}
                      <div>
                        <p className="font-medium text-sm">Prescription Verification</p>
                        <p className="text-xs text-gray-500">Confirm investigations match prescription</p>
                        {c.external_doctor_name && <p className="text-xs text-gray-400">Ref: Dr. {c.external_doctor_name}</p>}
                      </div>
                    </div>
                    {!c.prescription_verified && (
                      <div className="flex items-center gap-2">
                        <Button size="sm" variant="outline" className="h-8" onClick={() => { updateField("prescription_verified", true); updateField("prescription_matches_order", true); }}>Matches</Button>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* 4. Radiologist Approval (self-referral) */}
            {c.radiologist_approval_required && (
              <Card className={c.radiologist_approval_verified ? "border-green-300 bg-green-50/30" : "border-amber-300 bg-amber-50/30"}>
                <CardContent className="pt-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      {c.radiologist_approval_verified ? <CheckCircle className="w-5 h-5 text-green-600" /> : <AlertTriangle className="w-5 h-5 text-amber-600" />}
                      <div>
                        <p className="font-medium text-sm">Radiologist Approval</p>
                        <p className="text-xs text-gray-500">{c.radiologist_approval_verified ? "Approval confirmed" : "Self-referral requires radiologist approval"}</p>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* 5. Pregnancy Screening */}
            {c.pregnancy_screening_required && (
              <Card className={c.pregnancy_screening_done ? "border-green-300 bg-green-50/30" : ""}>
                <CardContent className="pt-4 space-y-3">
                  <div className="flex items-center gap-2">
                    {c.pregnancy_screening_done ? <CheckCircle className="w-5 h-5 text-green-600" /> : <div className="w-5 h-5 rounded-full border-2 border-gray-300" />}
                    <div>
                      <p className="font-medium text-sm">Pregnancy Screening</p>
                      <p className="text-xs text-gray-500">Required for ionising radiation (female, age 12-55)</p>
                    </div>
                  </div>
                  {!c.pregnancy_screening_done && (
                    <div className="ml-7 space-y-2">
                      <div className="flex gap-3">
                        <Select onValueChange={v => updateField("pregnancy_status", v)}>
                          <SelectTrigger className="w-44 h-8"><SelectValue placeholder="Pregnancy Status" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="not_pregnant">Not Pregnant</SelectItem>
                            <SelectItem value="pregnant">Pregnant</SelectItem>
                            <SelectItem value="unsure">Unsure</SelectItem>
                            <SelectItem value="not_applicable">N/A (Post-menopause)</SelectItem>
                          </SelectContent>
                        </Select>
                        <Input type="date" className="w-40 h-8" placeholder="LMP Date" onChange={e => updateField("lmp_date", e.target.value)} />
                      </div>
                      <Button size="sm" className="h-8" onClick={() => updateField("pregnancy_screening_done", true)}>Complete Screening</Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {/* 6. MRI Safety */}
            {c.mri_safety_required && (
              <Card className={c.mri_safety_done ? "border-green-300 bg-green-50/30" : ""}>
                <CardContent className="pt-4 space-y-3">
                  <div className="flex items-center gap-2">
                    {c.mri_safety_done ? <CheckCircle className="w-5 h-5 text-green-600" /> : <div className="w-5 h-5 rounded-full border-2 border-gray-300" />}
                    <div>
                      <p className="font-medium text-sm">MRI Safety Form</p>
                      <p className="text-xs text-gray-500">Required for all MRI investigations</p>
                    </div>
                  </div>
                  {!c.mri_safety_done && (
                    <div className="ml-7 space-y-2">
                      <Textarea placeholder="Implant details (pacemaker, cochlear, surgical hardware, etc.)" rows={2} onChange={e => updateField("mri_implant_details", e.target.value)} />
                      <div className="flex items-center gap-2">
                        <Switch checked={c.mri_safety_cleared || false} onCheckedChange={v => updateField("mri_safety_cleared", v)} />
                        <Label className="text-xs">MRI Safe - No contraindicated implants</Label>
                      </div>
                      <Button size="sm" className="h-8" onClick={() => updateField("mri_safety_done", true)}>Complete MRI Safety</Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {/* 7. Contrast Consent */}
            {c.contrast_consent_required && (
              <Card className={c.contrast_consent_done ? "border-green-300 bg-green-50/30" : ""}>
                <CardContent className="pt-4 space-y-3">
                  <div className="flex items-center gap-2">
                    {c.contrast_consent_done ? <CheckCircle className="w-5 h-5 text-green-600" /> : <div className="w-5 h-5 rounded-full border-2 border-gray-300" />}
                    <div>
                      <p className="font-medium text-sm">Contrast Consent & Creatinine Check</p>
                      <p className="text-xs text-gray-500">Required for contrast-enhanced studies</p>
                    </div>
                  </div>
                  {!c.contrast_consent_done && (
                    <div className="ml-7 space-y-2">
                      <div className="grid grid-cols-3 gap-2">
                        <div><Label className="text-xs">Creatinine (mg/dL)</Label><Input type="number" step="0.01" className="h-8" onChange={e => updateField("creatinine_value", parseFloat(e.target.value))} /></div>
                        <div><Label className="text-xs">Creatinine Date</Label><Input type="date" className="h-8" onChange={e => updateField("creatinine_date", e.target.value)} /></div>
                        <div><Label className="text-xs">eGFR (mL/min)</Label><Input type="number" step="0.1" className="h-8" onChange={e => updateField("egfr_value", parseFloat(e.target.value))} /></div>
                      </div>
                      <div><Label className="text-xs">Allergy History</Label><Input className="h-8" placeholder="Any known contrast allergies?" onChange={e => updateField("allergy_history", e.target.value)} /></div>
                      <div className="flex items-center gap-2">
                        <Switch checked={c.contrast_consent_signed || false} onCheckedChange={v => updateField("contrast_consent_signed", v)} />
                        <Label className="text-xs">Patient consent obtained and signed</Label>
                      </div>
                      <Button size="sm" className="h-8" onClick={() => updateField("contrast_consent_done", true)}>Complete Consent</Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {/* Notes */}
            <Card>
              <CardContent className="pt-4">
                <Label className="text-xs">Check-in Notes</Label>
                <Textarea rows={2} defaultValue={c.notes || ""} onBlur={e => updateField("notes", e.target.value)} placeholder="Additional notes..." />
              </CardContent>
            </Card>

            {/* Complete Check-in Button */}
            <Button className="w-full" size="lg" disabled={saving || completedItems < totalItems} onClick={completeCheckin}>
              <CheckCircle className="w-5 h-5 mr-2" />
              {completedItems >= totalItems ? "Complete Check-in" : `${totalItems - completedItems} items remaining`}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <CardTitle className="text-lg">Check-in Queue</CardTitle>
            <div className="flex items-center gap-2">
              <Input type="date" className="w-40" value={selectedDate} onChange={e => setSelectedDate(e.target.value)} />
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                  <SelectItem value="checked_in">Checked In</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" onClick={loadQueue}><RefreshCw className="w-4 h-4" /></Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? <p className="text-sm text-gray-400 py-4">Loading...</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b bg-gray-50">
                  <th className="text-left p-2 font-medium">Time</th>
                  <th className="text-left p-2 font-medium">Patient</th>
                  <th className="text-left p-2 font-medium">Order #</th>
                  <th className="text-left p-2 font-medium">Investigation</th>
                  <th className="text-left p-2 font-medium">Source</th>
                  <th className="text-left p-2 font-medium">Payment</th>
                  <th className="text-left p-2 font-medium">Check-in Status</th>
                  <th className="text-left p-2 font-medium">Actions</th>
                </tr></thead>
                <tbody>
                  {queue.map((item: any) => (
                    <tr key={item.appointment_id} className="border-b hover:bg-gray-50">
                      <td className="p-2 font-mono text-xs">{item.appointment_time?.slice(0, 5)}</td>
                      <td className="p-2">
                        <div className="font-medium">{item.first_name} {item.last_name}</div>
                        <div className="text-xs text-gray-500">{item.mrn} | {item.phone}</div>
                        {item.walkin_number && <div className="text-xs text-orange-600 font-mono">{item.walkin_number}</div>}
                      </td>
                      <td className="p-2 font-mono text-xs">{item.order_number}</td>
                      <td className="p-2 text-xs">{item.investigation_name}</td>
                      <td className="p-2"><Badge className={`text-xs ${SOURCE_COLORS[item.source] || "bg-gray-100"}`}>{SOURCE_LABELS[item.source] || item.source}</Badge></td>
                      <td className="p-2"><Badge variant={item.payment_status === "paid" ? "default" : "outline"} className="text-xs">{item.payment_status}</Badge></td>
                      <td className="p-2">
                        {item.checkin_status === "completed" ? (
                          <Badge className="bg-green-100 text-green-800 text-xs">Checked In</Badge>
                        ) : item.checkin_status === "in_progress" ? (
                          <Badge className="bg-amber-100 text-amber-800 text-xs">In Progress</Badge>
                        ) : (
                          <Badge variant="outline" className="text-xs">Pending</Badge>
                        )}
                      </td>
                      <td className="p-2">
                        {item.checkin_status !== "completed" && (
                          <Button size="sm" variant="outline" className="text-xs h-7" onClick={() => initCheckin(item)}>
                            {item.checkin_status === "in_progress" ? "Continue" : "Start Check-in"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {queue.length === 0 && <tr><td colSpan={8} className="text-center py-8 text-gray-400">No appointments for check-in</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ==================== STAGE 6: IMAGE ACQUISITION ====================
function ImageAcquisition() {
  const [worklist, setWorklist] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [selectedAcq, setSelectedAcq] = useState<any>(null);
  const [doseForm, setDoseForm] = useState<any>({});
  const [contrastForm, setContrastForm] = useState<any>({});
  const [qualityForm, setQualityForm] = useState<any>({});
  const [saving, setSaving] = useState(false);

  const loadWorklist = useCallback(async () => {
    setLoading(true);
    try {
      let url = "/radiology/acquisition/worklist?";
      if (statusFilter) url += `status=${statusFilter}&`;
      const data = await apiFetch(url);
      setWorklist(data);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [statusFilter]);

  useEffect(() => { loadWorklist(); }, [loadWorklist]);

  const loadCheckedInOrders = async () => {
    try {
      const data = await apiFetch("/radiology/orders?status=checked_in");
      return data.orders || data;
    } catch { return []; }
  };

  const startAcquisition = async (orderId: number) => {
    try {
      const acq = await apiFetch("/radiology/acquisition/start", { method: "POST", body: JSON.stringify({ order_id: orderId }) });
      await loadWorklist();
      setSelectedAcq(acq);
    } catch (e: any) { alert(e.message); }
  };

  const openAcquisition = async (id: number) => {
    try {
      const acq = await apiFetch(`/radiology/acquisition/${id}`);
      setSelectedAcq(acq);
      setDoseForm({ kvp: acq.kvp || "", ma: acq.ma || "", exposure_time_ms: acq.exposure_time_ms || "", ctdi_vol: acq.ctdi_vol || "", dlp: acq.dlp || "", dap: acq.dap || "", effective_dose_msv: acq.effective_dose_msv || "", fluoroscopy_time_sec: acq.fluoroscopy_time_sec || "" });
      setContrastForm({ contrast_given: acq.contrast_given || false, contrast_agent: acq.contrast_agent || "", contrast_volume_ml: acq.contrast_volume_ml || "", contrast_route: acq.contrast_route || "", contrast_batch_number: acq.contrast_batch_number || "", contrast_reaction: acq.contrast_reaction || "none_sel", contrast_reaction_details: acq.contrast_reaction_details || "" });
      setQualityForm({ number_of_images: acq.number_of_images || "", series_count: acq.series_count || "", image_quality: acq.image_quality || "none_sel", quality_notes: acq.quality_notes || "", laterality: acq.laterality || "", patient_position: acq.patient_position || "", special_notes: acq.special_notes || "" });
    } catch (e: any) { alert(e.message); }
  };

  const saveAcquisitionData = async () => {
    if (!selectedAcq) return;
    setSaving(true);
    try {
      const payload: any = {};
      for (const [k, v] of Object.entries(doseForm)) { if (v !== "" && v !== null) payload[k] = Number(v); }
      if (contrastForm.contrast_given) {
        payload.contrast_given = true;
        if (contrastForm.contrast_agent) payload.contrast_agent = contrastForm.contrast_agent;
        if (contrastForm.contrast_volume_ml) payload.contrast_volume_ml = Number(contrastForm.contrast_volume_ml);
        if (contrastForm.contrast_route) payload.contrast_route = contrastForm.contrast_route;
        if (contrastForm.contrast_batch_number) payload.contrast_batch_number = contrastForm.contrast_batch_number;
        if (contrastForm.contrast_reaction && contrastForm.contrast_reaction !== "none_sel") payload.contrast_reaction = contrastForm.contrast_reaction;
        if (contrastForm.contrast_reaction_details) payload.contrast_reaction_details = contrastForm.contrast_reaction_details;
      } else { payload.contrast_given = false; }
      if (qualityForm.number_of_images) payload.number_of_images = Number(qualityForm.number_of_images);
      if (qualityForm.series_count) payload.series_count = Number(qualityForm.series_count);
      if (qualityForm.image_quality && qualityForm.image_quality !== "none_sel") payload.image_quality = qualityForm.image_quality;
      if (qualityForm.quality_notes) payload.quality_notes = qualityForm.quality_notes;
      if (qualityForm.laterality) payload.laterality = qualityForm.laterality;
      if (qualityForm.patient_position) payload.patient_position = qualityForm.patient_position;
      if (qualityForm.special_notes) payload.special_notes = qualityForm.special_notes;

      const updated = await apiFetch(`/radiology/acquisition/${selectedAcq.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      setSelectedAcq({ ...selectedAcq, ...updated });
    } catch (e: any) { alert(e.message); }
    setSaving(false);
  };

  const completeAcquisition = async () => {
    if (!selectedAcq) return;
    if (!confirm("Complete image acquisition? This will move the study to the reporting worklist.")) return;
    try {
      await apiFetch(`/radiology/acquisition/${selectedAcq.id}/complete`, { method: "POST" });
      setSelectedAcq(null);
      await loadWorklist();
    } catch (e: any) { alert(e.message); }
  };

  const [pendingOrders, setPendingOrders] = useState<any[]>([]);
  const [showPending, setShowPending] = useState(false);

  const loadPendingOrders = async () => {
    const orders = await loadCheckedInOrders();
    setPendingOrders(orders);
    setShowPending(true);
  };

  if (selectedAcq) {
    const a = selectedAcq;
    const isCT = a.modality === "CT" || a.modality === "PET_CT";
    const isXray = a.modality === "X-ray" || a.modality === "portable_X-ray";
    const isFluoro = a.modality === "fluoroscopy" || a.modality === "C_arm";
    const showDose = isCT || isXray || isFluoro;

    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={() => { setSelectedAcq(null); loadWorklist(); }}><ArrowLeft className="w-4 h-4 mr-1" />Back to Worklist</Button>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Patient & Order</CardTitle></CardHeader>
            <CardContent className="text-sm space-y-2">
              <p className="font-semibold text-base">{a.first_name} {a.last_name}</p>
              <div className="flex justify-between"><span className="text-gray-500">MRN</span><span>{a.mrn}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Order</span><span className="font-mono text-xs">{a.order_number}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Accession</span><span className="font-mono text-xs">{a.accession_number}</span></div>
              <Separator />
              <div className="flex justify-between"><span className="text-gray-500">Investigation</span><span>{a.investigation_name}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Modality</span><Badge variant="outline">{a.modality || a.order_modality}</Badge></div>
              {a.urgency === "stat" && <Badge className="bg-red-600 text-white">STAT</Badge>}
              {a.contrast_required && <Badge className="bg-amber-100 text-amber-800 border-amber-300">Contrast Required</Badge>}
              {a.allergies && <div className="bg-red-50 p-2 rounded text-xs text-red-700">Allergies: {a.allergies}</div>}
              {a.special_instructions && <div className="bg-amber-50 p-2 rounded text-xs text-amber-700">{a.special_instructions}</div>}
              <Separator />
              <div className="flex justify-between"><span className="text-gray-500">Status</span><Badge className={a.status === "completed" ? "bg-green-100 text-green-800" : a.status === "in_progress" ? "bg-blue-100 text-blue-800" : "bg-gray-100"}>{a.status}</Badge></div>
              {a.technologist_name && <div className="flex justify-between"><span className="text-gray-500">Technologist</span><span>{a.technologist_name}</span></div>}
            </CardContent>
          </Card>

          <div className="lg:col-span-2 space-y-4">
            {showDose && (
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Radiation Dose Recording</CardTitle></CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {isCT && (<>
                      <div><Label className="text-xs">CTDIvol (mGy)</Label><Input type="number" value={doseForm.ctdi_vol} onChange={e => setDoseForm({...doseForm, ctdi_vol: e.target.value})} /></div>
                      <div><Label className="text-xs">DLP (mGy.cm)</Label><Input type="number" value={doseForm.dlp} onChange={e => setDoseForm({...doseForm, dlp: e.target.value})} /></div>
                    </>)}
                    {isXray && (<>
                      <div><Label className="text-xs">kVp</Label><Input type="number" value={doseForm.kvp} onChange={e => setDoseForm({...doseForm, kvp: e.target.value})} /></div>
                      <div><Label className="text-xs">mA</Label><Input type="number" value={doseForm.ma} onChange={e => setDoseForm({...doseForm, ma: e.target.value})} /></div>
                      <div><Label className="text-xs">Exposure (ms)</Label><Input type="number" value={doseForm.exposure_time_ms} onChange={e => setDoseForm({...doseForm, exposure_time_ms: e.target.value})} /></div>
                      <div><Label className="text-xs">DAP</Label><Input type="number" value={doseForm.dap} onChange={e => setDoseForm({...doseForm, dap: e.target.value})} /></div>
                    </>)}
                    {isFluoro && (
                      <div><Label className="text-xs">Fluoroscopy Time (s)</Label><Input type="number" value={doseForm.fluoroscopy_time_sec} onChange={e => setDoseForm({...doseForm, fluoroscopy_time_sec: e.target.value})} /></div>
                    )}
                    <div><Label className="text-xs">Effective Dose (mSv)</Label><Input type="number" value={doseForm.effective_dose_msv} onChange={e => setDoseForm({...doseForm, effective_dose_msv: e.target.value})} /></div>
                  </div>
                </CardContent>
              </Card>
            )}

            {a.contrast_required && (
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Contrast Administration</CardTitle></CardHeader>
                <CardContent>
                  <div className="flex items-center gap-2 mb-3">
                    <Switch checked={contrastForm.contrast_given} onCheckedChange={v => setContrastForm({...contrastForm, contrast_given: v})} />
                    <Label>Contrast Administered</Label>
                  </div>
                  {contrastForm.contrast_given && (
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                      <div><Label className="text-xs">Agent</Label><Input value={contrastForm.contrast_agent} onChange={e => setContrastForm({...contrastForm, contrast_agent: e.target.value})} /></div>
                      <div><Label className="text-xs">Volume (ml)</Label><Input type="number" value={contrastForm.contrast_volume_ml} onChange={e => setContrastForm({...contrastForm, contrast_volume_ml: e.target.value})} /></div>
                      <div><Label className="text-xs">Route</Label>
                        <Select value={contrastForm.contrast_route || "none_sel"} onValueChange={v => setContrastForm({...contrastForm, contrast_route: v === "none_sel" ? "" : v})}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none_sel">Select route</SelectItem>
                            <SelectItem value="IV">IV</SelectItem>
                            <SelectItem value="oral">Oral</SelectItem>
                            <SelectItem value="rectal">Rectal</SelectItem>
                            <SelectItem value="intra-articular">Intra-articular</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div><Label className="text-xs">Batch Number</Label><Input value={contrastForm.contrast_batch_number} onChange={e => setContrastForm({...contrastForm, contrast_batch_number: e.target.value})} /></div>
                      <div><Label className="text-xs">Reaction</Label>
                        <Select value={contrastForm.contrast_reaction || "none_sel"} onValueChange={v => setContrastForm({...contrastForm, contrast_reaction: v})}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none_sel">No reaction</SelectItem>
                            <SelectItem value="mild">Mild</SelectItem>
                            <SelectItem value="moderate">Moderate</SelectItem>
                            <SelectItem value="severe">Severe</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      {contrastForm.contrast_reaction && contrastForm.contrast_reaction !== "none_sel" && (
                        <div className="col-span-full"><Label className="text-xs">Reaction Details</Label><Textarea value={contrastForm.contrast_reaction_details} onChange={e => setContrastForm({...contrastForm, contrast_reaction_details: e.target.value})} rows={2} /></div>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Image Quality & Details</CardTitle></CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div><Label className="text-xs">Number of Images</Label><Input type="number" value={qualityForm.number_of_images} onChange={e => setQualityForm({...qualityForm, number_of_images: e.target.value})} /></div>
                  <div><Label className="text-xs">Series Count</Label><Input type="number" value={qualityForm.series_count} onChange={e => setQualityForm({...qualityForm, series_count: e.target.value})} /></div>
                  <div><Label className="text-xs">Image Quality</Label>
                    <Select value={qualityForm.image_quality || "none_sel"} onValueChange={v => setQualityForm({...qualityForm, image_quality: v})}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none_sel">Select quality</SelectItem>
                        <SelectItem value="optimal">Optimal</SelectItem>
                        <SelectItem value="acceptable">Acceptable</SelectItem>
                        <SelectItem value="suboptimal">Suboptimal</SelectItem>
                        <SelectItem value="repeat_needed">Repeat Needed</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div><Label className="text-xs">Laterality</Label>
                    <Select value={qualityForm.laterality || "none_sel"} onValueChange={v => setQualityForm({...qualityForm, laterality: v === "none_sel" ? "" : v})}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none_sel">N/A</SelectItem>
                        <SelectItem value="left">Left</SelectItem>
                        <SelectItem value="right">Right</SelectItem>
                        <SelectItem value="bilateral">Bilateral</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div><Label className="text-xs">Patient Position</Label><Input value={qualityForm.patient_position} onChange={e => setQualityForm({...qualityForm, patient_position: e.target.value})} placeholder="e.g. Supine" /></div>
                  <div className="col-span-full"><Label className="text-xs">Quality Notes</Label><Textarea value={qualityForm.quality_notes} onChange={e => setQualityForm({...qualityForm, quality_notes: e.target.value})} rows={2} /></div>
                  <div className="col-span-full"><Label className="text-xs">Special Notes</Label><Textarea value={qualityForm.special_notes} onChange={e => setQualityForm({...qualityForm, special_notes: e.target.value})} rows={2} /></div>
                </div>
              </CardContent>
            </Card>

            <div className="flex gap-2 justify-end">
              <Button onClick={saveAcquisitionData} disabled={saving || a.status === "completed"}>
                <Save className="w-4 h-4 mr-1" />{saving ? "Saving..." : "Save"}
              </Button>
              {a.status === "in_progress" && (
                <Button onClick={completeAcquisition} className="bg-green-600 hover:bg-green-700">
                  <CheckCircle className="w-4 h-4 mr-1" />Complete Acquisition
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Technologist Worklist</h2>
        <div className="flex gap-2">
          <Select value={statusFilter || "none_sel"} onValueChange={v => setStatusFilter(v === "none_sel" ? "" : v)}>
            <SelectTrigger className="w-[140px]"><SelectValue placeholder="All Status" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none_sel">All Status</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="in_progress">In Progress</SelectItem>
              <SelectItem value="completed">Completed</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={loadPendingOrders}><Plus className="w-4 h-4 mr-1" />Start New</Button>
          <Button variant="outline" size="sm" onClick={loadWorklist}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
        </div>
      </div>

      {showPending && pendingOrders.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Checked-in Orders Ready for Acquisition</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-2">
              {pendingOrders.map((o: any) => (
                <div key={o.id} className="flex items-center justify-between p-2 border rounded text-sm">
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs">{o.order_number}</span>
                    <span>{o.first_name ? `${o.first_name} ${o.last_name}` : `Patient #${o.patient_id}`}</span>
                    <Badge variant="outline">{o.modality}</Badge>
                    <span className="text-gray-500">{o.investigation_name}</span>
                  </div>
                  <Button size="sm" onClick={() => { startAcquisition(o.id); setShowPending(false); }}>
                    <Camera className="w-3.5 h-3.5 mr-1" />Start
                  </Button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
      {showPending && pendingOrders.length === 0 && (
        <Card><CardContent className="py-6 text-center text-sm text-gray-500">No checked-in orders pending acquisition.</CardContent></Card>
      )}

      <Card>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead><tr className="border-b bg-gray-50">
              <th className="p-3 text-left font-medium">Started</th>
              <th className="p-3 text-left font-medium">Patient</th>
              <th className="p-3 text-left font-medium">Order #</th>
              <th className="p-3 text-left font-medium">Investigation</th>
              <th className="p-3 text-left font-medium">Modality</th>
              <th className="p-3 text-left font-medium">Technologist</th>
              <th className="p-3 text-left font-medium">Status</th>
              <th className="p-3 text-left font-medium">Actions</th>
            </tr></thead>
            <tbody>
              {loading && <tr><td colSpan={8} className="p-6 text-center text-gray-500">Loading...</td></tr>}
              {!loading && worklist.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-gray-500">No acquisitions found.</td></tr>}
              {worklist.map((a: any) => (
                <tr key={a.id} className="border-b hover:bg-gray-50">
                  <td className="p-3 text-xs">{a.started_at ? new Date(a.started_at).toLocaleString() : "-"}</td>
                  <td className="p-3 font-medium">{a.first_name} {a.last_name}<br/><span className="text-xs text-gray-500">{a.mrn}</span></td>
                  <td className="p-3 font-mono text-xs">{a.order_number}</td>
                  <td className="p-3">{a.investigation_name}</td>
                  <td className="p-3"><Badge variant="outline">{a.modality}</Badge></td>
                  <td className="p-3 text-xs">{a.technologist_name}</td>
                  <td className="p-3"><Badge className={a.status === "completed" ? "bg-green-100 text-green-800" : a.status === "in_progress" ? "bg-blue-100 text-blue-800" : "bg-gray-100"}>{a.status}</Badge></td>
                  <td className="p-3">
                    <Button size="sm" variant="outline" onClick={() => openAcquisition(a.id)}>
                      {a.status === "in_progress" ? <><Edit className="w-3.5 h-3.5 mr-1" />Continue</> : <><Eye className="w-3.5 h-3.5 mr-1" />View</>}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

// ==================== STAGE 7: RADIOLOGIST REPORTING ====================
function RadiologistReporting() {
  const [worklist, setWorklist] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [urgencyFilter, setUrgencyFilter] = useState("");
  const [selectedReport, setSelectedReport] = useState<any>(null);
  const [reportForm, setReportForm] = useState<any>({});
  const [saving, setSaving] = useState(false);
  const [showCriticalModal, setShowCriticalModal] = useState(false);
  const [showAmendModal, setShowAmendModal] = useState(false);
  const [amendForm, setAmendForm] = useState<any>({});
  const [criticalForm, setCriticalForm] = useState<any>({ notification_type: "patient_call", outcome: "none_sel" });
  const [templates, setTemplates] = useState<any[]>([]);

  const loadWorklist = useCallback(async () => {
    setLoading(true);
    try {
      let url = "/radiology/reporting/worklist?";
      if (statusFilter) url += `status=${statusFilter}&`;
      if (urgencyFilter) url += `urgency=${urgencyFilter}&`;
      const data = await apiFetch(url);
      setWorklist(data);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [statusFilter, urgencyFilter]);

  useEffect(() => { loadWorklist(); }, [loadWorklist]);

  useEffect(() => {
    apiFetch("/radiology/report-templates").then(setTemplates).catch(() => {});
  }, []);

  const loadPendingAcquisitions = async () => {
    try {
      const data = await apiFetch("/radiology/orders?status=images_acquired");
      return data.orders || data;
    } catch { return []; }
  };

  const startReporting = async (orderId: number) => {
    try {
      const report = await apiFetch("/radiology/reporting/start", { method: "POST", body: JSON.stringify({ order_id: orderId }) });
      openReport(report.id);
    } catch (e: any) { alert(e.message); }
  };

  const openReport = async (id: number) => {
    try {
      const report = await apiFetch(`/radiology/reports/${id}`);
      setSelectedReport(report);
      setReportForm({
        technique: report.technique || "",
        comparison: report.comparison || "",
        findings: report.findings || "",
        impression: report.impression || "",
        recommendations: report.recommendations || "",
        is_critical: report.is_critical || false,
        critical_finding_description: report.critical_finding_description || "",
        is_abnormal: report.is_abnormal || false,
      });
    } catch (e: any) { alert(e.message); }
  };

  const saveReport = async (newStatus?: string) => {
    if (!selectedReport) return;
    setSaving(true);
    try {
      const payload: any = { ...reportForm };
      if (newStatus) payload.status = newStatus;
      const updated = await apiFetch(`/radiology/reports/${selectedReport.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      setSelectedReport({ ...selectedReport, ...updated });
    } catch (e: any) { alert(e.message); }
    setSaving(false);
  };

  const finalizeReport = async () => {
    if (!selectedReport) return;
    if (!reportForm.findings || !reportForm.impression) { alert("Findings and impression are required."); return; }
    if (!confirm("Finalize this report? It will become immutable. Any future changes will require an amendment.")) return;
    try {
      await saveReport();
      const result = await apiFetch(`/radiology/reports/${selectedReport.id}/finalize`, { method: "POST" });
      setSelectedReport({ ...selectedReport, ...result });
      await loadWorklist();
    } catch (e: any) { alert(e.message); }
  };

  const submitCriticalNotification = async () => {
    if (!selectedReport || criticalForm.outcome === "none_sel") return;
    try {
      await apiFetch("/radiology/critical-notifications", {
        method: "POST",
        body: JSON.stringify({
          report_id: selectedReport.id,
          order_id: selectedReport.order_id,
          patient_id: selectedReport.patient_id,
          ...criticalForm,
          outcome: criticalForm.outcome === "none_sel" ? null : criticalForm.outcome,
        }),
      });
      const updated = await apiFetch(`/radiology/reports/${selectedReport.id}`);
      setSelectedReport(updated);
      setCriticalForm({ notification_type: "patient_call", outcome: "none_sel", target_name: "", target_phone: "", notes: "" });
    } catch (e: any) { alert(e.message); }
  };

  const submitAmendment = async () => {
    if (!selectedReport || !amendForm.reason) { alert("Reason is required."); return; }
    try {
      const result = await apiFetch(`/radiology/reports/${selectedReport.id}/amend`, {
        method: "POST",
        body: JSON.stringify(amendForm),
      });
      setSelectedReport({ ...selectedReport, ...result });
      setShowAmendModal(false);
      setAmendForm({});
      await loadWorklist();
    } catch (e: any) { alert(e.message); }
  };

  const [pendingOrders, setPendingOrders] = useState<any[]>([]);
  const [showPending, setShowPending] = useState(false);

  const handleLoadPending = async () => {
    const orders = await loadPendingAcquisitions();
    setPendingOrders(orders);
    setShowPending(true);
  };

  const applyTemplate = (t: any) => {
    const data = t.sections || t.template_sections;
    if (data) {
      try {
        const body = typeof data === "string" ? JSON.parse(data) : data;
        if (Array.isArray(body)) {
          const findingsSection = body.find((s: any) => s.title?.toLowerCase().includes("finding"));
          const impressionSection = body.find((s: any) => s.title?.toLowerCase().includes("impression"));
          setReportForm((prev: any) => ({
            ...prev,
            findings: findingsSection?.content || prev.findings,
            impression: impressionSection?.content || prev.impression,
          }));
        } else {
          setReportForm((prev: any) => ({
            ...prev,
            technique: body.technique || prev.technique,
            findings: body.findings || prev.findings,
            impression: body.impression || prev.impression,
            recommendations: body.recommendations || prev.recommendations,
          }));
        }
      } catch { /* ignore parse errors */ }
    }
  };

  if (selectedReport) {
    const r = selectedReport;
    const isFinal = r.status === "final" || r.status === "amended" || r.status === "addendum";
    const isWalkin = r.source === "walkin_self" || r.source === "walkin_referral" || r.source === "walkin_corporate" || r.source === "walkin_insurance";

    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={() => { setSelectedReport(null); loadWorklist(); }}><ArrowLeft className="w-4 h-4 mr-1" />Back to Worklist</Button>

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Patient & Study</CardTitle></CardHeader>
            <CardContent className="text-sm space-y-2">
              <p className="font-semibold text-base">{r.first_name} {r.last_name}</p>
              {isWalkin && <Badge className="bg-purple-100 text-purple-800">Walk-in</Badge>}
              {r.walkin_number && <span className="text-xs text-gray-500 ml-1">{r.walkin_number}</span>}
              <div className="flex justify-between"><span className="text-gray-500">MRN</span><span>{r.mrn}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Gender</span><span>{r.gender}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">DOB</span><span>{r.date_of_birth ? new Date(r.date_of_birth).toLocaleDateString() : "N/A"}</span></div>
              <Separator />
              <div className="flex justify-between"><span className="text-gray-500">Order</span><span className="font-mono text-xs">{r.order_number}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Accession</span><span className="font-mono text-xs">{r.accession_number}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Investigation</span><span>{r.investigation_name}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Modality</span><Badge variant="outline">{r.order_modality}</Badge></div>
              <div className="flex justify-between"><span className="text-gray-500">Urgency</span><Badge className={r.urgency === "stat" ? "bg-red-100 text-red-800" : r.urgency === "urgent" ? "bg-amber-100 text-amber-800" : "bg-gray-100"}>{r.urgency}</Badge></div>
              {r.clinical_indication && <div><p className="text-gray-500 text-xs">Clinical Indication</p><p className="text-xs mt-1">{r.clinical_indication}</p></div>}
              {r.referring_doctor_id && <div className="flex justify-between"><span className="text-gray-500">Ref. Doctor ID</span><span className="text-xs">#{r.referring_doctor_id}</span></div>}
              {r.external_doctor_name && <div className="flex justify-between"><span className="text-gray-500">Ext. Doctor</span><span className="text-xs">{r.external_doctor_name}</span></div>}
              {r.allergies && <div className="bg-red-50 p-2 rounded text-xs text-red-700">Allergies: {r.allergies}</div>}
              <Separator />
              <div className="flex justify-between"><span className="text-gray-500">Images</span><span>{r.number_of_images || 0}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Quality</span><span>{r.image_quality || "N/A"}</span></div>
              {r.effective_dose_msv && <div className="flex justify-between"><span className="text-gray-500">Dose</span><span>{r.effective_dose_msv} mSv</span></div>}
              <Separator />
              <div className="flex justify-between"><span className="text-gray-500">Status</span>
                <Badge className={r.status === "final" ? "bg-green-100 text-green-800" : r.status === "amended" ? "bg-amber-100 text-amber-800" : r.status === "draft" ? "bg-blue-100 text-blue-800" : "bg-gray-100"}>{r.status} v{r.version}</Badge>
              </div>
              {r.radiologist_name && <div className="flex justify-between"><span className="text-gray-500">Radiologist</span><span className="text-xs">{r.radiologist_name}</span></div>}
              {r.finalized_at && <div className="flex justify-between"><span className="text-gray-500">Finalized</span><span className="text-xs">{new Date(r.finalized_at).toLocaleString()}</span></div>}
              {r.tat_minutes != null && <div className="flex justify-between"><span className="text-gray-500">TAT</span><span>{r.tat_minutes} min</span></div>}
            </CardContent>
          </Card>

          <div className="lg:col-span-3 space-y-4">
            {!isFinal && templates.length > 0 && (
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Apply Template</CardTitle></CardHeader>
                <CardContent>
                  <div className="flex flex-wrap gap-2">
                    {templates.filter((t: any) => t.is_active).map((t: any) => (
                      <Button key={t.id} variant="outline" size="sm" onClick={() => applyTemplate(t)}>{t.template_name}</Button>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Report</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <div><Label className="text-xs font-medium">Technique</Label>
                  <Textarea value={reportForm.technique} onChange={e => setReportForm({...reportForm, technique: e.target.value})} rows={2} disabled={isFinal} placeholder="Describe imaging technique..." /></div>
                <div><Label className="text-xs font-medium">Comparison</Label>
                  <Input value={reportForm.comparison} onChange={e => setReportForm({...reportForm, comparison: e.target.value})} disabled={isFinal} placeholder="Prior studies for comparison..." /></div>
                <div><Label className="text-xs font-medium">Findings</Label>
                  <Textarea value={reportForm.findings} onChange={e => setReportForm({...reportForm, findings: e.target.value})} rows={8} disabled={isFinal} placeholder="Detailed findings..." className="font-mono text-sm" /></div>
                <div><Label className="text-xs font-medium">Impression</Label>
                  <Textarea value={reportForm.impression} onChange={e => setReportForm({...reportForm, impression: e.target.value})} rows={4} disabled={isFinal} placeholder="Summary impression..." className="font-mono text-sm" /></div>
                <div><Label className="text-xs font-medium">Recommendations</Label>
                  <Textarea value={reportForm.recommendations} onChange={e => setReportForm({...reportForm, recommendations: e.target.value})} rows={2} disabled={isFinal} placeholder="Follow-up recommendations..." /></div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Classification</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center gap-4">
                  <div className="flex items-center gap-2">
                    <Switch checked={reportForm.is_abnormal} onCheckedChange={v => setReportForm({...reportForm, is_abnormal: v})} disabled={isFinal} />
                    <Label>Abnormal</Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Switch checked={reportForm.is_critical} onCheckedChange={v => setReportForm({...reportForm, is_critical: v})} disabled={isFinal} />
                    <Label className="text-red-700 font-semibold">Critical Finding</Label>
                  </div>
                </div>
                {reportForm.is_critical && (
                  <div>
                    <Label className="text-xs">Critical Finding Description</Label>
                    <Textarea value={reportForm.critical_finding_description} onChange={e => setReportForm({...reportForm, critical_finding_description: e.target.value})} rows={2} disabled={isFinal} placeholder="Describe the critical finding..." />
                  </div>
                )}
              </CardContent>
            </Card>

            {reportForm.is_critical && (
              <Card className="border-red-200 bg-red-50">
                <CardHeader className="pb-2"><CardTitle className="text-sm text-red-800">Critical Finding Notifications</CardTitle></CardHeader>
                <CardContent className="space-y-3">
                  {r.critical_notification_completed && <Badge className="bg-green-100 text-green-800">Notifications Completed</Badge>}
                  {!r.critical_notification_completed && !isFinal && <p className="text-xs text-red-700">Critical finding notifications must be completed before finalization.</p>}

                  {(r.critical_notifications || []).length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs font-medium">Notification Log:</p>
                      {(r.critical_notifications || []).map((n: any) => (
                        <div key={n.id} className="bg-white p-2 rounded border text-xs">
                          <div className="flex justify-between">
                            <Badge variant="outline">{n.notification_type}</Badge>
                            <Badge className={n.outcome === "acknowledged" ? "bg-green-100 text-green-800" : n.outcome === "no_answer" ? "bg-red-100 text-red-800" : "bg-gray-100"}>{n.outcome}</Badge>
                          </div>
                          <p className="mt-1">To: {n.target_name} {n.target_phone && `(${n.target_phone})`}</p>
                          <p className="text-gray-500">Attempt #{n.attempt_number} at {new Date(n.attempted_at).toLocaleString()}</p>
                          {n.notes && <p className="text-gray-600 mt-1">{n.notes}</p>}
                        </div>
                      ))}
                    </div>
                  )}

                  {!isFinal && (
                    <div className="border-t pt-3 space-y-2">
                      <p className="text-xs font-medium">Log New Notification:</p>
                      <div className="grid grid-cols-2 gap-2">
                        <div><Label className="text-xs">Type</Label>
                          <Select value={criticalForm.notification_type} onValueChange={v => setCriticalForm({...criticalForm, notification_type: v})}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="patient_call">Patient Call</SelectItem>
                              <SelectItem value="doctor_call">Doctor Call</SelectItem>
                              <SelectItem value="escalation_incharge">Escalation (In-charge)</SelectItem>
                              <SelectItem value="escalation_head">Escalation (Dept Head)</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div><Label className="text-xs">Outcome</Label>
                          <Select value={criticalForm.outcome || "none_sel"} onValueChange={v => setCriticalForm({...criticalForm, outcome: v})}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none_sel">Select outcome</SelectItem>
                              <SelectItem value="acknowledged">Acknowledged</SelectItem>
                              <SelectItem value="no_answer">No Answer</SelectItem>
                              <SelectItem value="voicemail">Voicemail</SelectItem>
                              <SelectItem value="callback_requested">Callback Requested</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div><Label className="text-xs">Name</Label>
                          <Input value={criticalForm.target_name || ""} onChange={e => setCriticalForm({...criticalForm, target_name: e.target.value})} placeholder={criticalForm.notification_type === "patient_call" ? (r.first_name + " " + r.last_name) : (r.external_doctor_name || "")} /></div>
                        <div><Label className="text-xs">Phone</Label>
                          <Input value={criticalForm.target_phone || ""} onChange={e => setCriticalForm({...criticalForm, target_phone: e.target.value})} placeholder={r.phone || ""} /></div>
                      </div>
                      <div><Label className="text-xs">Notes</Label><Textarea value={criticalForm.notes || ""} onChange={e => setCriticalForm({...criticalForm, notes: e.target.value})} rows={2} /></div>
                      <Button size="sm" onClick={submitCriticalNotification} disabled={criticalForm.outcome === "none_sel"}>
                        <PhoneCall className="w-3.5 h-3.5 mr-1" />Log Notification
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {r.amendments && r.amendments.length > 0 && (
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Amendment History</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                  {r.amendments.map((am: any) => (
                    <div key={am.id} className="border rounded p-3 text-sm">
                      <div className="flex justify-between mb-1">
                        <Badge variant="outline">Amendment #{am.amendment_number}</Badge>
                        <span className="text-xs text-gray-500">{new Date(am.finalized_at || am.created_at).toLocaleString()} by {am.amended_by_name}</span>
                      </div>
                      <p className="text-xs"><strong>Reason:</strong> {am.reason}</p>
                      {am.new_findings !== am.previous_findings && <p className="text-xs mt-1"><strong>Updated Findings:</strong> {am.new_findings}</p>}
                      {am.new_impression !== am.previous_impression && <p className="text-xs mt-1"><strong>Updated Impression:</strong> {am.new_impression}</p>}
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}

            <div className="flex gap-2 justify-end">
              {!isFinal && (
                <>
                  <Button variant="outline" onClick={() => saveReport("draft")} disabled={saving}>
                    <Save className="w-4 h-4 mr-1" />{saving ? "Saving..." : "Save Draft"}
                  </Button>
                  <Button onClick={finalizeReport} className="bg-green-600 hover:bg-green-700" disabled={saving || (reportForm.is_critical && !r.critical_notification_completed)}>
                    <Lock className="w-4 h-4 mr-1" />Finalize Report
                  </Button>
                </>
              )}
              {isFinal && (
                <Button variant="outline" onClick={() => {
                  setAmendForm({ reason: "", new_findings: reportForm.findings, new_impression: reportForm.impression, new_recommendations: reportForm.recommendations });
                  setShowAmendModal(true);
                }}><Edit className="w-4 h-4 mr-1" />Create Amendment</Button>
              )}
            </div>

            {showAmendModal && (
              <Card className="border-amber-200 bg-amber-50">
                <CardHeader className="pb-2"><CardTitle className="text-sm">Create Amendment</CardTitle></CardHeader>
                <CardContent className="space-y-3">
                  <div><Label className="text-xs font-medium">Reason for Amendment *</Label>
                    <Textarea value={amendForm.reason || ""} onChange={e => setAmendForm({...amendForm, reason: e.target.value})} rows={2} /></div>
                  <div><Label className="text-xs font-medium">Updated Findings</Label>
                    <Textarea value={amendForm.new_findings || ""} onChange={e => setAmendForm({...amendForm, new_findings: e.target.value})} rows={4} className="font-mono text-sm" /></div>
                  <div><Label className="text-xs font-medium">Updated Impression</Label>
                    <Textarea value={amendForm.new_impression || ""} onChange={e => setAmendForm({...amendForm, new_impression: e.target.value})} rows={3} className="font-mono text-sm" /></div>
                  <div><Label className="text-xs font-medium">Updated Recommendations</Label>
                    <Textarea value={amendForm.new_recommendations || ""} onChange={e => setAmendForm({...amendForm, new_recommendations: e.target.value})} rows={2} /></div>
                  <div className="flex gap-2 justify-end">
                    <Button variant="outline" onClick={() => setShowAmendModal(false)}>Cancel</Button>
                    <Button onClick={submitAmendment} disabled={!amendForm.reason}><Save className="w-4 h-4 mr-1" />Submit Amendment</Button>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Radiologist Reporting Worklist</h2>
        <div className="flex gap-2">
          <Select value={statusFilter || "none_sel"} onValueChange={v => setStatusFilter(v === "none_sel" ? "" : v)}>
            <SelectTrigger className="w-[130px]"><SelectValue placeholder="All Status" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none_sel">All Status</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="in_progress">In Progress</SelectItem>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="final">Finalized</SelectItem>
              <SelectItem value="amended">Amended</SelectItem>
            </SelectContent>
          </Select>
          <Select value={urgencyFilter || "none_sel"} onValueChange={v => setUrgencyFilter(v === "none_sel" ? "" : v)}>
            <SelectTrigger className="w-[130px]"><SelectValue placeholder="All Urgency" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none_sel">All Urgency</SelectItem>
              <SelectItem value="stat">STAT</SelectItem>
              <SelectItem value="urgent">Urgent</SelectItem>
              <SelectItem value="routine">Routine</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={handleLoadPending}><Plus className="w-4 h-4 mr-1" />Start New</Button>
          <Button variant="outline" size="sm" onClick={loadWorklist}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
        </div>
      </div>

      {showPending && pendingOrders.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Studies Ready for Reporting</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-2">
              {pendingOrders.map((o: any) => (
                <div key={o.id} className="flex items-center justify-between p-2 border rounded text-sm">
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs">{o.order_number}</span>
                    <span>{o.first_name ? `${o.first_name} ${o.last_name}` : `Patient #${o.patient_id}`}</span>
                    <Badge variant="outline">{o.modality}</Badge>
                    <span className="text-gray-500">{o.investigation_name}</span>
                    {o.urgency === "stat" && <Badge className="bg-red-100 text-red-800">STAT</Badge>}
                  </div>
                  <Button size="sm" onClick={() => { startReporting(o.id); setShowPending(false); }}>
                    <Pen className="w-3.5 h-3.5 mr-1" />Report
                  </Button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
      {showPending && pendingOrders.length === 0 && (
        <Card><CardContent className="py-6 text-center text-sm text-gray-500">No studies ready for reporting.</CardContent></Card>
      )}

      <Card>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead><tr className="border-b bg-gray-50">
              <th className="p-3 text-left font-medium">Started</th>
              <th className="p-3 text-left font-medium">Patient</th>
              <th className="p-3 text-left font-medium">Order</th>
              <th className="p-3 text-left font-medium">Investigation</th>
              <th className="p-3 text-left font-medium">Urgency</th>
              <th className="p-3 text-left font-medium">Radiologist</th>
              <th className="p-3 text-left font-medium">Status</th>
              <th className="p-3 text-left font-medium">TAT</th>
              <th className="p-3 text-left font-medium">Actions</th>
            </tr></thead>
            <tbody>
              {loading && <tr><td colSpan={9} className="p-6 text-center text-gray-500">Loading...</td></tr>}
              {!loading && worklist.length === 0 && <tr><td colSpan={9} className="p-6 text-center text-gray-500">No reports found.</td></tr>}
              {worklist.map((r: any) => (
                <tr key={r.id} className={`border-b hover:bg-gray-50 ${r.is_critical ? "bg-red-50" : ""}`}>
                  <td className="p-3 text-xs">{r.started_at ? new Date(r.started_at).toLocaleString() : "-"}</td>
                  <td className="p-3 font-medium">{r.first_name} {r.last_name}<br/><span className="text-xs text-gray-500">{r.mrn}</span></td>
                  <td className="p-3 font-mono text-xs">{r.order_number}</td>
                  <td className="p-3">{r.investigation_name}</td>
                  <td className="p-3"><Badge className={r.urgency === "stat" ? "bg-red-100 text-red-800" : r.urgency === "urgent" ? "bg-amber-100 text-amber-800" : "bg-gray-100"}>{r.urgency}</Badge></td>
                  <td className="p-3 text-xs">{r.radiologist_name}</td>
                  <td className="p-3">
                    <Badge className={r.status === "final" ? "bg-green-100 text-green-800" : r.status === "amended" ? "bg-amber-100 text-amber-800" : r.status === "draft" ? "bg-blue-100 text-blue-800" : r.status === "in_progress" ? "bg-cyan-100 text-cyan-800" : "bg-gray-100"}>
                      {r.status}{r.is_critical ? " [CRITICAL]" : ""}
                    </Badge>
                  </td>
                  <td className="p-3 text-xs">{r.tat_minutes != null ? `${r.tat_minutes}m` : "-"}</td>
                  <td className="p-3">
                    <Button size="sm" variant="outline" onClick={() => openReport(r.id)}>
                      {r.status === "final" || r.status === "amended" ? <><Eye className="w-3.5 h-3.5 mr-1" />View</> : <><Pen className="w-3.5 h-3.5 mr-1" />Edit</>}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

// ==================== STAGE 8: REPORT DELIVERY ====================
function ReportDelivery() {
  const [deliveries, setDeliveries] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedDel, setSelectedDel] = useState<any>(null);
  const [counterForm, setCounterForm] = useState<any>({ collected_by_name: "", collected_by_relation: "", collector_id_verified: false });
  const [finalizedReports, setFinalizedReports] = useState<any[]>([]);
  const [showFinalized, setShowFinalized] = useState(false);

  const loadDeliveries = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch("/radiology/deliveries");
      setDeliveries(data);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, []);

  useEffect(() => { loadDeliveries(); }, [loadDeliveries]);

  const loadFinalizedReports = async () => {
    try {
      const data = await apiFetch("/radiology/reporting/worklist?status=final");
      const amended = await apiFetch("/radiology/reporting/worklist?status=amended");
      setFinalizedReports([...data, ...amended]);
      setShowFinalized(true);
    } catch { setFinalizedReports([]); setShowFinalized(true); }
  };

  const initializeDelivery = async (reportId: number) => {
    try {
      const del = await apiFetch("/radiology/deliveries/initialize", { method: "POST", body: JSON.stringify({ report_id: reportId }) });
      await loadDeliveries();
      openDelivery(del.id);
      setShowFinalized(false);
    } catch (e: any) { alert(e.message); }
  };

  const openDelivery = async (id: number) => {
    try {
      const del = await apiFetch(`/radiology/deliveries/${id}`);
      setSelectedDel(del);
    } catch (e: any) { alert(e.message); }
  };

  const sendChannel = async (channel: string) => {
    if (!selectedDel) return;
    try {
      const result = await apiFetch(`/radiology/deliveries/${selectedDel.id}/send`, { method: "POST", body: JSON.stringify({ channel }) });
      setSelectedDel({ ...selectedDel, ...result });
    } catch (e: any) { alert(e.message); }
  };

  const printReport = async (isDuplicate: boolean) => {
    if (!selectedDel) return;
    try {
      const result = await apiFetch(`/radiology/deliveries/${selectedDel.id}/print`, { method: "POST", body: JSON.stringify({ is_duplicate: isDuplicate }) });
      setSelectedDel({ ...selectedDel, ...result });
    } catch (e: any) { alert(e.message); }
  };

  const burnCD = async () => {
    if (!selectedDel) return;
    try {
      const result = await apiFetch(`/radiology/deliveries/${selectedDel.id}/burn-cd`, { method: "POST" });
      setSelectedDel({ ...selectedDel, ...result });
    } catch (e: any) { alert(e.message); }
  };

  const counterCollect = async () => {
    if (!selectedDel) return;
    try {
      const result = await apiFetch(`/radiology/deliveries/${selectedDel.id}/counter-collect`, { method: "POST", body: JSON.stringify(counterForm) });
      setSelectedDel({ ...selectedDel, ...result });
      setCounterForm({ collected_by_name: "", collected_by_relation: "", collector_id_verified: false });
    } catch (e: any) { alert(e.message); }
  };

  if (selectedDel) {
    const d = selectedDel;
    const channels = [
      { key: "whatsapp", label: "WhatsApp", sent: d.patient_whatsapp_sent, sentAt: d.patient_whatsapp_sent_at, icon: Send, req: d.phone },
      { key: "sms", label: "SMS", sent: d.patient_sms_sent, sentAt: d.patient_sms_sent_at, icon: Send, req: d.phone },
      { key: "email", label: "Email", sent: d.patient_email_sent, sentAt: d.patient_email_sent_at, icon: Send, req: d.email },
      { key: "portal", label: "Portal Link", sent: d.patient_portal_link_sent, sentAt: null, icon: Send, req: true },
    ];
    const doctorChannels = [
      { key: "doctor_email", label: "Doctor Email", sent: d.doctor_email_sent, sentAt: d.doctor_email_sent_at, icon: Send },
      { key: "doctor_whatsapp", label: "Doctor WhatsApp", sent: d.doctor_whatsapp_sent, sentAt: d.doctor_whatsapp_sent_at, icon: Send },
    ];

    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={() => { setSelectedDel(null); loadDeliveries(); }}><ArrowLeft className="w-4 h-4 mr-1" />Back to Deliveries</Button>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Patient & Report</CardTitle></CardHeader>
            <CardContent className="text-sm space-y-2">
              <p className="font-semibold text-base">{d.first_name} {d.last_name}</p>
              <div className="flex justify-between"><span className="text-gray-500">MRN</span><span>{d.mrn}</span></div>
              {d.walkin_number && <div className="flex justify-between"><span className="text-gray-500">Walk-in #</span><Badge className="bg-purple-100 text-purple-800">{d.walkin_number}</Badge></div>}
              <div className="flex justify-between"><span className="text-gray-500">Phone</span><span>{d.phone || "N/A"}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Email</span><span className="text-xs">{d.email || "N/A"}</span></div>
              <Separator />
              <div className="flex justify-between"><span className="text-gray-500">Order</span><span className="font-mono text-xs">{d.order_number}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Investigation</span><span>{d.investigation_name}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Report Status</span><Badge className="bg-green-100 text-green-800">{d.report_status}</Badge></div>
              {d.is_critical && <Badge className="bg-red-600 text-white">CRITICAL FINDING</Badge>}
              {d.external_doctor_name && <div className="flex justify-between"><span className="text-gray-500">Ext. Doctor</span><span className="text-xs">{d.external_doctor_name}</span></div>}
              <Separator />
              {d.portal_link_url && <div><p className="text-gray-500 text-xs">Portal Link</p><p className="text-xs font-mono break-all mt-1">{d.portal_link_url}</p><p className="text-xs text-gray-400">Views: {d.portal_views} | Expires: {d.portal_link_expires_at ? new Date(d.portal_link_expires_at).toLocaleDateString() : "N/A"}</p></div>}
            </CardContent>
          </Card>

          <div className="lg:col-span-2 space-y-4">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Patient Delivery Channels</CardTitle></CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 gap-3">
                  {channels.map(ch => (
                    <div key={ch.key} className={`p-3 border rounded ${ch.sent ? "bg-green-50 border-green-200" : "bg-gray-50"}`}>
                      <div className="flex justify-between items-center mb-2">
                        <span className="text-sm font-medium">{ch.label}</span>
                        {ch.sent ? <CheckCircle className="w-4 h-4 text-green-600" /> : <Clock className="w-4 h-4 text-gray-400" />}
                      </div>
                      {ch.sent && ch.sentAt && <p className="text-xs text-gray-500">Sent: {new Date(ch.sentAt).toLocaleString()}</p>}
                      {!ch.sent && <Button size="sm" variant="outline" onClick={() => sendChannel(ch.key)} disabled={!ch.req}><Send className="w-3.5 h-3.5 mr-1" />Send</Button>}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            {d.external_doctor_name && (
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Doctor Delivery</CardTitle></CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 gap-3">
                    {doctorChannels.map(ch => (
                      <div key={ch.key} className={`p-3 border rounded ${ch.sent ? "bg-green-50 border-green-200" : "bg-gray-50"}`}>
                        <div className="flex justify-between items-center mb-2">
                          <span className="text-sm font-medium">{ch.label}</span>
                          {ch.sent ? <CheckCircle className="w-4 h-4 text-green-600" /> : <Clock className="w-4 h-4 text-gray-400" />}
                        </div>
                        {ch.sent && ch.sentAt && <p className="text-xs text-gray-500">Sent: {new Date(ch.sentAt).toLocaleString()}</p>}
                        {!ch.sent && <Button size="sm" variant="outline" onClick={() => sendChannel(ch.key)}><Send className="w-3.5 h-3.5 mr-1" />Send</Button>}
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Print Report</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                  <p className="text-xs text-gray-500">Printed: {d.print_count || 0} times</p>
                  {d.report_printed && d.printed_at && <p className="text-xs text-gray-500">Last: {new Date(d.printed_at).toLocaleString()}</p>}
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => printReport(false)}><Printer className="w-3.5 h-3.5 mr-1" />{d.print_count > 0 ? "Reprint" : "Print"}</Button>
                    {d.print_count > 0 && <Button size="sm" variant="outline" onClick={() => printReport(true)}>Duplicate</Button>}
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">CD/DVD</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                  {d.cd_burned ? (
                    <div className="flex items-center gap-2 text-green-600"><CheckCircle className="w-4 h-4" /><span className="text-sm">Burned at {new Date(d.cd_burned_at).toLocaleString()}</span></div>
                  ) : (
                    <Button size="sm" onClick={burnCD}><Disc className="w-3.5 h-3.5 mr-1" />Burn CD</Button>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Counter Collection</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                  {d.counter_collected ? (
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-green-600"><CheckCircle className="w-4 h-4" /><span className="text-sm">Collected</span></div>
                      <p className="text-xs text-gray-500">At: {new Date(d.counter_collected_at).toLocaleString()}</p>
                      {d.collected_by_name && <p className="text-xs">By: {d.collected_by_name} ({d.collected_by_relation || "self"})</p>}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div><Label className="text-xs">Collector Name</Label><Input value={counterForm.collected_by_name} onChange={e => setCounterForm({...counterForm, collected_by_name: e.target.value})} placeholder="Leave empty for self" className="h-8" /></div>
                      {counterForm.collected_by_name && (
                        <>
                          <div><Label className="text-xs">Relation</Label><Input value={counterForm.collected_by_relation} onChange={e => setCounterForm({...counterForm, collected_by_relation: e.target.value})} className="h-8" /></div>
                          <div className="flex items-center gap-2"><Switch checked={counterForm.collector_id_verified} onCheckedChange={v => setCounterForm({...counterForm, collector_id_verified: v})} /><Label className="text-xs">ID Verified</Label></div>
                        </>
                      )}
                      <Button size="sm" onClick={counterCollect}><Package className="w-3.5 h-3.5 mr-1" />Hand Over</Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            {d.access_logs && d.access_logs.length > 0 && (
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Access Log</CardTitle></CardHeader>
                <CardContent>
                  <div className="space-y-1">
                    {d.access_logs.map((log: any) => (
                      <div key={log.id} className="flex items-center justify-between text-xs p-2 border-b">
                        <Badge variant="outline">{log.access_type}</Badge>
                        <span className="text-gray-500">{new Date(log.accessed_at).toLocaleString()}</span>
                        <span>{log.notes}</span>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {d.findings && (
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Report Preview</CardTitle></CardHeader>
                <CardContent className="text-sm space-y-2">
                  <div><p className="text-xs font-medium text-gray-500">Findings</p><p className="text-xs mt-1">{d.findings}</p></div>
                  <div><p className="text-xs font-medium text-gray-500">Impression</p><p className="text-xs mt-1 font-medium">{d.impression}</p></div>
                  {d.recommendations && <div><p className="text-xs font-medium text-gray-500">Recommendations</p><p className="text-xs mt-1">{d.recommendations}</p></div>}
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Report Delivery</h2>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={loadFinalizedReports}><Plus className="w-4 h-4 mr-1" />Initialize Delivery</Button>
          <Button variant="outline" size="sm" onClick={loadDeliveries}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
        </div>
      </div>

      {showFinalized && finalizedReports.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Finalized Reports Ready for Delivery</CardTitle></CardHeader>
          <CardContent>
            <div className="space-y-2">
              {finalizedReports.map((r: any) => (
                <div key={r.id} className="flex items-center justify-between p-2 border rounded text-sm">
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs">{r.order_number}</span>
                    <span>{r.first_name} {r.last_name}</span>
                    <Badge variant="outline">{r.investigation_name}</Badge>
                    <Badge className={r.status === "final" ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"}>{r.status}</Badge>
                  </div>
                  <Button size="sm" onClick={() => initializeDelivery(r.id)}><Send className="w-3.5 h-3.5 mr-1" />Setup Delivery</Button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
      {showFinalized && finalizedReports.length === 0 && (
        <Card><CardContent className="py-6 text-center text-sm text-gray-500">No finalized reports pending delivery setup.</CardContent></Card>
      )}

      <Card>
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead><tr className="border-b bg-gray-50">
              <th className="p-3 text-left font-medium">Created</th>
              <th className="p-3 text-left font-medium">Patient</th>
              <th className="p-3 text-left font-medium">Order</th>
              <th className="p-3 text-left font-medium">Investigation</th>
              <th className="p-3 text-left font-medium">Source</th>
              <th className="p-3 text-left font-medium">Channels</th>
              <th className="p-3 text-left font-medium">Collection</th>
              <th className="p-3 text-left font-medium">Actions</th>
            </tr></thead>
            <tbody>
              {loading && <tr><td colSpan={8} className="p-6 text-center text-gray-500">Loading...</td></tr>}
              {!loading && deliveries.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-gray-500">No deliveries found.</td></tr>}
              {deliveries.map((d: any) => {
                const channelCount = [d.patient_whatsapp_sent, d.patient_sms_sent, d.patient_email_sent, d.patient_portal_link_sent].filter(Boolean).length;
                return (
                  <tr key={d.id} className="border-b hover:bg-gray-50">
                    <td className="p-3 text-xs">{new Date(d.created_at).toLocaleString()}</td>
                    <td className="p-3 font-medium">{d.first_name} {d.last_name}<br/><span className="text-xs text-gray-500">{d.mrn}</span></td>
                    <td className="p-3 font-mono text-xs">{d.order_number}</td>
                    <td className="p-3">{d.investigation_name}</td>
                    <td className="p-3"><Badge variant="outline">{d.source}</Badge></td>
                    <td className="p-3"><Badge className={channelCount > 0 ? "bg-green-100 text-green-800" : "bg-gray-100"}>{channelCount}/4 sent</Badge></td>
                    <td className="p-3">
                      {d.counter_collected ? <Badge className="bg-green-100 text-green-800">Collected</Badge> :
                       d.report_printed ? <Badge className="bg-blue-100 text-blue-800">Printed</Badge> :
                       <Badge className="bg-gray-100">Pending</Badge>}
                    </td>
                    <td className="p-3"><Button size="sm" variant="outline" onClick={() => openDelivery(d.id)}><Eye className="w-3.5 h-3.5 mr-1" />Manage</Button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

// ==================== STAGE 9: IPD WORKFLOWS ====================
function IPDWorkflows() {
  const [activeSubTab, setActiveSubTab] = useState("portable");
  const [portableRequests, setPortableRequests] = useState<any[]>([]);
  const [standingOrders, setStandingOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [showCreatePortable, setShowCreatePortable] = useState(false);
  const [showCreateStanding, setShowCreateStanding] = useState(false);
  const [portableForm, setPortableForm] = useState<any>({ ward: "", bed_number: "", room_number: "", request_priority: "routine", special_instructions: "" });
  const [standingForm, setStandingForm] = useState<any>({ patient_id: "", ward: "", bed_number: "", investigation_name: "", modality: "none_sel", frequency: "none_sel", clinical_indication: "", start_date: new Date().toISOString().split("T")[0], end_date: "" });
  const [selectedRequest, setSelectedRequest] = useState<any>(null);
  const [patientSearch, setPatientSearch] = useState("");
  const [patientResults, setPatientResults] = useState<any[]>([]);
  const [orderSearch, setOrderSearch] = useState<any[]>([]);

  const loadPortable = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch("/radiology/portable/requests");
      setPortableRequests(data);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, []);

  const loadStanding = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch("/radiology/icu/standing-orders?active_only=true");
      setStandingOrders(data);
    } catch (e) { console.error(e); }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (activeSubTab === "portable") loadPortable();
    else loadStanding();
  }, [activeSubTab, loadPortable, loadStanding]);

  const searchPatients = async (q: string) => {
    setPatientSearch(q);
    if (q.length < 2) { setPatientResults([]); return; }
    try {
      const data = await apiFetch(`/patients?search=${encodeURIComponent(q)}`);
      setPatientResults(Array.isArray(data) ? data : data.patients || []);
    } catch { setPatientResults([]); }
  };

  const searchIPDOrders = async (patientId: number) => {
    try {
      const data = await apiFetch(`/radiology/orders?patient_id=${patientId}&source=ipd`);
      setOrderSearch(data.orders || data || []);
    } catch { setOrderSearch([]); }
  };

  const createPortableRequest = async (orderId: number) => {
    try {
      await apiFetch("/radiology/portable/requests", { method: "POST", body: JSON.stringify({ order_id: orderId, ...portableForm }) });
      setShowCreatePortable(false);
      setPortableForm({ ward: "", bed_number: "", room_number: "", request_priority: "routine", special_instructions: "" });
      await loadPortable();
    } catch (e: any) { alert(e.message); }
  };

  const updatePortableStatus = async (id: number, status: string, extra?: any) => {
    try {
      await apiFetch(`/radiology/portable/requests/${id}`, { method: "PATCH", body: JSON.stringify({ status, ...extra }) });
      await loadPortable();
      if (selectedRequest?.id === id) {
        const updated = await apiFetch(`/radiology/portable/requests`);
        const found = updated.find((r: any) => r.id === id);
        if (found) setSelectedRequest(found);
      }
    } catch (e: any) { alert(e.message); }
  };

  const createStandingOrder = async () => {
    if (!standingForm.patient_id || !standingForm.investigation_name || standingForm.frequency === "none_sel") {
      alert("Patient, investigation, and frequency are required."); return;
    }
    try {
      await apiFetch("/radiology/icu/standing-orders", { method: "POST", body: JSON.stringify({ ...standingForm, frequency: standingForm.frequency === "none_sel" ? undefined : standingForm.frequency, modality: standingForm.modality === "none_sel" ? undefined : standingForm.modality }) });
      setShowCreateStanding(false);
      setStandingForm({ patient_id: "", ward: "", bed_number: "", investigation_name: "", modality: "none_sel", frequency: "none_sel", clinical_indication: "", start_date: new Date().toISOString().split("T")[0], end_date: "" });
      await loadStanding();
    } catch (e: any) { alert(e.message); }
  };

  const executeStandingOrder = async (id: number) => {
    try {
      await apiFetch(`/radiology/icu/standing-orders/${id}/execute`, { method: "POST" });
      await loadStanding();
    } catch (e: any) { alert(e.message); }
  };

  const deactivateStandingOrder = async (id: number) => {
    try {
      await apiFetch(`/radiology/icu/standing-orders/${id}`, { method: "PATCH", body: JSON.stringify({ is_active: false }) });
      await loadStanding();
    } catch (e: any) { alert(e.message); }
  };

  const statusSteps = ["requested", "assigned", "in_transit", "at_bedside", "imaging", "completed"];
  const statusColors: Record<string, string> = { requested: "bg-gray-100", assigned: "bg-blue-100 text-blue-800", in_transit: "bg-amber-100 text-amber-800", at_bedside: "bg-purple-100 text-purple-800", imaging: "bg-cyan-100 text-cyan-800", completed: "bg-green-100 text-green-800", cancelled: "bg-red-100 text-red-800" };

  if (selectedRequest) {
    const r = selectedRequest;
    const currentIdx = statusSteps.indexOf(r.status);
    const nextStatus = currentIdx < statusSteps.length - 1 ? statusSteps[currentIdx + 1] : null;

    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={() => { setSelectedRequest(null); loadPortable(); }}><ArrowLeft className="w-4 h-4 mr-1" />Back</Button>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Request Details</CardTitle></CardHeader>
            <CardContent className="text-sm space-y-2">
              <p className="font-semibold text-base">{r.first_name} {r.last_name}</p>
              <div className="flex justify-between"><span className="text-gray-500">MRN</span><span>{r.mrn}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Ward</span><span>{r.ward}</span></div>
              {r.bed_number && <div className="flex justify-between"><span className="text-gray-500">Bed</span><span>{r.bed_number}</span></div>}
              {r.room_number && <div className="flex justify-between"><span className="text-gray-500">Room</span><span>{r.room_number}</span></div>}
              <Separator />
              <div className="flex justify-between"><span className="text-gray-500">Order</span><span className="font-mono text-xs">{r.order_number}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Investigation</span><span>{r.investigation_name || r.order_investigation}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Modality</span><Badge variant="outline">{r.modality || r.order_modality}</Badge></div>
              <div className="flex justify-between"><span className="text-gray-500">Priority</span><Badge className={r.request_priority === "stat" ? "bg-red-100 text-red-800" : r.request_priority === "urgent" ? "bg-amber-100 text-amber-800" : "bg-gray-100"}>{r.request_priority}</Badge></div>
              {r.clinical_indication && <div><p className="text-gray-500 text-xs">Indication</p><p className="text-xs mt-1">{r.clinical_indication}</p></div>}
              {r.special_instructions && <div><p className="text-gray-500 text-xs">Instructions</p><p className="text-xs mt-1 text-amber-700">{r.special_instructions}</p></div>}
              <Separator />
              <div className="flex justify-between"><span className="text-gray-500">Requested By</span><span className="text-xs">{r.requested_by_name}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Requested At</span><span className="text-xs">{new Date(r.requested_at).toLocaleString()}</span></div>
              {r.assigned_technologist_name && <div className="flex justify-between"><span className="text-gray-500">Technologist</span><span className="text-xs">{r.assigned_technologist_name}</span></div>}
              {r.portable_equipment && <div className="flex justify-between"><span className="text-gray-500">Equipment</span><span className="text-xs">{r.portable_equipment}</span></div>}
            </CardContent>
          </Card>

          <div className="lg:col-span-2 space-y-4">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Transport Tracking</CardTitle></CardHeader>
              <CardContent>
                <div className="flex items-center gap-1 mb-4">
                  {statusSteps.map((s, i) => (
                    <div key={s} className="flex items-center">
                      <div className={`px-2 py-1 rounded text-xs ${i <= currentIdx ? "bg-green-100 text-green-800 font-medium" : "bg-gray-100 text-gray-500"}`}>{s.replace("_", " ")}</div>
                      {i < statusSteps.length - 1 && <ChevronRight className="w-3 h-3 text-gray-300 mx-1" />}
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
                  {r.requested_at && <div><span className="text-gray-500">Requested</span><br/>{new Date(r.requested_at).toLocaleString()}</div>}
                  {r.assigned_at && <div><span className="text-gray-500">Assigned</span><br/>{new Date(r.assigned_at).toLocaleString()}</div>}
                  {r.departed_at && <div><span className="text-gray-500">Departed</span><br/>{new Date(r.departed_at).toLocaleString()}</div>}
                  {r.arrived_at && <div><span className="text-gray-500">Arrived</span><br/>{new Date(r.arrived_at).toLocaleString()}</div>}
                  {r.imaging_started_at && <div><span className="text-gray-500">Imaging</span><br/>{new Date(r.imaging_started_at).toLocaleString()}</div>}
                  {r.completed_at && <div><span className="text-gray-500">Completed</span><br/>{new Date(r.completed_at).toLocaleString()}</div>}
                </div>
              </CardContent>
            </Card>

            {nextStatus && r.status !== "completed" && r.status !== "cancelled" && (
              <div className="flex gap-2">
                <Button onClick={() => updatePortableStatus(r.id, nextStatus)} className="bg-blue-600 hover:bg-blue-700">
                  <Truck className="w-4 h-4 mr-1" />Move to: {nextStatus.replace("_", " ")}
                </Button>
                {r.status !== "imaging" && (
                  <Button variant="outline" className="text-red-600" onClick={() => updatePortableStatus(r.id, "cancelled")}>
                    <XCircle className="w-4 h-4 mr-1" />Cancel
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">IPD Workflows</h2>
      </div>

      <Tabs value={activeSubTab} onValueChange={setActiveSubTab}>
        <TabsList>
          <TabsTrigger value="portable" className="text-xs"><Truck className="w-3.5 h-3.5 mr-1" />Portable Studies</TabsTrigger>
          <TabsTrigger value="standing" className="text-xs"><Repeat className="w-3.5 h-3.5 mr-1" />ICU Standing Orders</TabsTrigger>
        </TabsList>

        <TabsContent value="portable" className="space-y-4">
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setShowCreatePortable(!showCreatePortable)}><Plus className="w-4 h-4 mr-1" />New Request</Button>
            <Button variant="outline" size="sm" onClick={loadPortable}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
          </div>

          {showCreatePortable && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">New Portable Study Request</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div><Label className="text-xs">Ward *</Label><Input value={portableForm.ward} onChange={e => setPortableForm({...portableForm, ward: e.target.value})} placeholder="e.g. ICU-1, MICU" /></div>
                  <div><Label className="text-xs">Bed #</Label><Input value={portableForm.bed_number} onChange={e => setPortableForm({...portableForm, bed_number: e.target.value})} /></div>
                  <div><Label className="text-xs">Room #</Label><Input value={portableForm.room_number} onChange={e => setPortableForm({...portableForm, room_number: e.target.value})} /></div>
                  <div><Label className="text-xs">Priority</Label>
                    <Select value={portableForm.request_priority} onValueChange={v => setPortableForm({...portableForm, request_priority: v})}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="routine">Routine</SelectItem>
                        <SelectItem value="urgent">Urgent</SelectItem>
                        <SelectItem value="stat">STAT</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div><Label className="text-xs">Special Instructions</Label><Textarea value={portableForm.special_instructions} onChange={e => setPortableForm({...portableForm, special_instructions: e.target.value})} rows={2} /></div>
                <div>
                  <Label className="text-xs">Search IPD Orders</Label>
                  <Input value={patientSearch} onChange={e => searchPatients(e.target.value)} placeholder="Search patient by name or MRN..." />
                  {patientResults.length > 0 && (
                    <div className="border rounded mt-1 max-h-32 overflow-y-auto">
                      {patientResults.map((p: any) => (
                        <div key={p.id} className="p-2 hover:bg-gray-50 cursor-pointer text-sm" onClick={() => { searchIPDOrders(p.id); setPatientSearch(`${p.first_name || p.firstName} ${p.last_name || p.lastName}`); setPatientResults([]); }}>
                          {p.first_name || p.firstName} {p.last_name || p.lastName} ({p.mrn})
                        </div>
                      ))}
                    </div>
                  )}
                  {orderSearch.length > 0 && (
                    <div className="border rounded mt-2 space-y-1 p-2">
                      <p className="text-xs font-medium text-gray-500">Select Order:</p>
                      {orderSearch.map((o: any) => (
                        <div key={o.id} className="flex items-center justify-between p-2 border rounded text-xs">
                          <span>{o.order_number} - {o.investigation_name} ({o.modality})</span>
                          <Button size="sm" onClick={() => { createPortableRequest(o.id); setOrderSearch([]); }}>Request</Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardContent className="p-0">
              <table className="w-full text-sm">
                <thead><tr className="border-b bg-gray-50">
                  <th className="p-3 text-left font-medium">Requested</th>
                  <th className="p-3 text-left font-medium">Patient</th>
                  <th className="p-3 text-left font-medium">Ward/Bed</th>
                  <th className="p-3 text-left font-medium">Investigation</th>
                  <th className="p-3 text-left font-medium">Priority</th>
                  <th className="p-3 text-left font-medium">Technologist</th>
                  <th className="p-3 text-left font-medium">Status</th>
                  <th className="p-3 text-left font-medium">Actions</th>
                </tr></thead>
                <tbody>
                  {loading && <tr><td colSpan={8} className="p-6 text-center text-gray-500">Loading...</td></tr>}
                  {!loading && portableRequests.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-gray-500">No portable study requests.</td></tr>}
                  {portableRequests.map((r: any) => (
                    <tr key={r.id} className={`border-b hover:bg-gray-50 ${r.request_priority === "stat" ? "bg-red-50" : ""}`}>
                      <td className="p-3 text-xs">{new Date(r.requested_at).toLocaleString()}</td>
                      <td className="p-3 font-medium">{r.first_name} {r.last_name}<br/><span className="text-xs text-gray-500">{r.mrn}</span></td>
                      <td className="p-3 text-xs">{r.ward}{r.bed_number ? ` / Bed ${r.bed_number}` : ""}</td>
                      <td className="p-3">{r.investigation_name || r.order_investigation}</td>
                      <td className="p-3"><Badge className={r.request_priority === "stat" ? "bg-red-100 text-red-800" : r.request_priority === "urgent" ? "bg-amber-100 text-amber-800" : "bg-gray-100"}>{r.request_priority}</Badge></td>
                      <td className="p-3 text-xs">{r.assigned_technologist_name || "-"}</td>
                      <td className="p-3"><Badge className={statusColors[r.status] || "bg-gray-100"}>{r.status.replace("_", " ")}</Badge></td>
                      <td className="p-3">
                        <Button size="sm" variant="outline" onClick={() => setSelectedRequest(r)}>
                          {r.status === "completed" || r.status === "cancelled" ? <><Eye className="w-3.5 h-3.5 mr-1" />View</> : <><Truck className="w-3.5 h-3.5 mr-1" />Track</>}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="standing" className="space-y-4">
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setShowCreateStanding(!showCreateStanding)}><Plus className="w-4 h-4 mr-1" />New Standing Order</Button>
            <Button variant="outline" size="sm" onClick={loadStanding}><RefreshCw className="w-4 h-4 mr-1" />Refresh</Button>
          </div>

          {showCreateStanding && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">New ICU Standing Order</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <div>
                  <Label className="text-xs">Search Patient *</Label>
                  <Input value={patientSearch} onChange={e => searchPatients(e.target.value)} placeholder="Search by name or MRN..." />
                  {patientResults.length > 0 && (
                    <div className="border rounded mt-1 max-h-32 overflow-y-auto">
                      {patientResults.map((p: any) => (
                        <div key={p.id} className="p-2 hover:bg-gray-50 cursor-pointer text-sm" onClick={() => { setStandingForm({...standingForm, patient_id: p.id}); setPatientSearch(`${p.first_name || p.firstName} ${p.last_name || p.lastName}`); setPatientResults([]); }}>
                          {p.first_name || p.firstName} {p.last_name || p.lastName} ({p.mrn})
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div><Label className="text-xs">Ward</Label><Input value={standingForm.ward} onChange={e => setStandingForm({...standingForm, ward: e.target.value})} placeholder="e.g. ICU-1" /></div>
                  <div><Label className="text-xs">Bed #</Label><Input value={standingForm.bed_number} onChange={e => setStandingForm({...standingForm, bed_number: e.target.value})} /></div>
                  <div><Label className="text-xs">Investigation *</Label><Input value={standingForm.investigation_name} onChange={e => setStandingForm({...standingForm, investigation_name: e.target.value})} placeholder="e.g. Chest X-ray" /></div>
                  <div><Label className="text-xs">Modality</Label>
                    <Select value={standingForm.modality} onValueChange={v => setStandingForm({...standingForm, modality: v})}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none_sel">Select</SelectItem>
                        {MODALITY_TYPES.map(m => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div><Label className="text-xs">Frequency *</Label>
                    <Select value={standingForm.frequency} onValueChange={v => setStandingForm({...standingForm, frequency: v})}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none_sel">Select frequency</SelectItem>
                        <SelectItem value="daily">Daily</SelectItem>
                        <SelectItem value="alternate_day">Alternate Day</SelectItem>
                        <SelectItem value="weekly">Weekly</SelectItem>
                        <SelectItem value="twice_daily">Twice Daily</SelectItem>
                        <SelectItem value="custom">Custom</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div><Label className="text-xs">Start Date *</Label><Input type="date" value={standingForm.start_date} onChange={e => setStandingForm({...standingForm, start_date: e.target.value})} /></div>
                  <div><Label className="text-xs">End Date</Label><Input type="date" value={standingForm.end_date} onChange={e => setStandingForm({...standingForm, end_date: e.target.value})} /></div>
                </div>
                <div><Label className="text-xs">Clinical Indication</Label><Textarea value={standingForm.clinical_indication} onChange={e => setStandingForm({...standingForm, clinical_indication: e.target.value})} rows={2} /></div>
                <Button onClick={createStandingOrder}><Save className="w-4 h-4 mr-1" />Create Standing Order</Button>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardContent className="p-0">
              <table className="w-full text-sm">
                <thead><tr className="border-b bg-gray-50">
                  <th className="p-3 text-left font-medium">Patient</th>
                  <th className="p-3 text-left font-medium">Ward/Bed</th>
                  <th className="p-3 text-left font-medium">Investigation</th>
                  <th className="p-3 text-left font-medium">Frequency</th>
                  <th className="p-3 text-left font-medium">Executed</th>
                  <th className="p-3 text-left font-medium">Next Due</th>
                  <th className="p-3 text-left font-medium">Status</th>
                  <th className="p-3 text-left font-medium">Actions</th>
                </tr></thead>
                <tbody>
                  {loading && <tr><td colSpan={8} className="p-6 text-center text-gray-500">Loading...</td></tr>}
                  {!loading && standingOrders.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-gray-500">No active standing orders.</td></tr>}
                  {standingOrders.map((so: any) => {
                    const isDue = so.next_due_at && new Date(so.next_due_at) <= new Date();
                    return (
                      <tr key={so.id} className={`border-b hover:bg-gray-50 ${isDue ? "bg-amber-50" : ""}`}>
                        <td className="p-3 font-medium">{so.first_name} {so.last_name}<br/><span className="text-xs text-gray-500">{so.mrn}</span></td>
                        <td className="p-3 text-xs">{so.ward}{so.bed_number ? ` / ${so.bed_number}` : ""}</td>
                        <td className="p-3">{so.investigation_name}</td>
                        <td className="p-3"><Badge variant="outline">{so.frequency.replace("_", " ")}</Badge></td>
                        <td className="p-3 text-center">{so.total_executed}<br/>{so.last_executed_at && <span className="text-xs text-gray-500">{new Date(so.last_executed_at).toLocaleDateString()}</span>}</td>
                        <td className="p-3 text-xs">{so.next_due_at ? new Date(so.next_due_at).toLocaleString() : "N/A"}{isDue && <Badge className="bg-amber-100 text-amber-800 ml-1">DUE</Badge>}</td>
                        <td className="p-3"><Badge className={so.is_active ? "bg-green-100 text-green-800" : "bg-gray-100"}>{so.is_active ? "Active" : "Inactive"}</Badge></td>
                        <td className="p-3">
                          <div className="flex gap-1">
                            {so.is_active && <Button size="sm" variant="outline" onClick={() => executeStandingOrder(so.id)} title="Execute now"><PlayCircle className="w-3.5 h-3.5" /></Button>}
                            {so.is_active && <Button size="sm" variant="outline" className="text-red-600" onClick={() => deactivateStandingOrder(so.id)} title="Deactivate"><XCircle className="w-3.5 h-3.5" /></Button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ==================== STAGE 10: BILLING GATE ====================
function RadiologyBilling() {
  const [activeSubTab, setActiveSubTab] = useState("gate");
  const [gateOrderId, setGateOrderId] = useState("");
  const [gateResult, setGateResult] = useState<any>(null);
  const [paymentForm, setPaymentForm] = useState<any>({ order_id: "", patient_id: "", amount: "", payment_mode: "none_sel", payment_reference: "" });
  const [corpForm, setCorpForm] = useState<any>({ order_id: "", patient_id: "", corporate_account_id: "", employee_id: "", amount: "" });
  const [tpaForm, setTpaForm] = useState<any>({ order_id: "", patient_id: "", tpa_id: "", auth_number: "", amount: "" });
  const [paymentResult, setPaymentResult] = useState<any>(null);

  const checkGate = async () => {
    if (!gateOrderId) return;
    try {
      const data = await apiFetch(`/radiology/billing/gate/check/${gateOrderId}`);
      setGateResult(data);
    } catch (e: any) { alert(e.message); }
  };

  const collectPayment = async () => {
    if (!paymentForm.order_id || !paymentForm.amount || paymentForm.payment_mode === "none_sel") {
      alert("Order ID, amount, and payment mode required."); return;
    }
    try {
      const data = await apiFetch("/radiology/billing/walkin/collect-payment", { method: "POST", body: JSON.stringify(paymentForm) });
      setPaymentResult(data);
    } catch (e: any) { alert(e.message); }
  };

  const postCorporate = async () => {
    if (!corpForm.order_id || !corpForm.amount) { alert("Order ID and amount required."); return; }
    try {
      const data = await apiFetch("/radiology/billing/corporate/post-charge", { method: "POST", body: JSON.stringify(corpForm) });
      setPaymentResult(data);
    } catch (e: any) { alert(e.message); }
  };

  const createTpaClaim = async () => {
    if (!tpaForm.order_id || !tpaForm.tpa_id) { alert("Order ID and TPA ID required."); return; }
    try {
      const data = await apiFetch("/radiology/tpa/walkin/claim/create", { method: "POST", body: JSON.stringify(tpaForm) });
      setPaymentResult(data);
    } catch (e: any) { alert(e.message); }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Radiology Billing</h2>
      <Tabs value={activeSubTab} onValueChange={setActiveSubTab}>
        <TabsList>
          <TabsTrigger value="gate" className="text-xs"><ShieldCheck className="w-3.5 h-3.5 mr-1" />Billing Gate</TabsTrigger>
          <TabsTrigger value="walkin-pay" className="text-xs"><CreditCard className="w-3.5 h-3.5 mr-1" />Walk-in Payment</TabsTrigger>
          <TabsTrigger value="corporate" className="text-xs"><Building className="w-3.5 h-3.5 mr-1" />Corporate</TabsTrigger>
          <TabsTrigger value="tpa" className="text-xs"><Receipt className="w-3.5 h-3.5 mr-1" />TPA Claim</TabsTrigger>
        </TabsList>

        <TabsContent value="gate" className="space-y-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Check Billing Gate</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-gray-500">Verify payment status before proceeding with radiology order.</p>
              <div className="flex gap-2 items-end">
                <div><Label className="text-xs">Order ID</Label><Input value={gateOrderId} onChange={e => setGateOrderId(e.target.value)} placeholder="Enter order ID" className="w-48" /></div>
                <Button onClick={checkGate}><ShieldCheck className="w-4 h-4 mr-1" />Check</Button>
              </div>
              {gateResult && (
                <div className={`p-4 border rounded ${gateResult.access_granted ? "bg-green-50 border-green-200" : "bg-red-50 border-red-200"}`}>
                  <div className="flex items-center gap-2 mb-2">
                    {gateResult.access_granted ? <CheckCircle className="w-5 h-5 text-green-600" /> : <XCircle className="w-5 h-5 text-red-600" />}
                    <span className="font-medium">{gateResult.access_granted ? "Access Granted" : "Access Denied"}</span>
                  </div>
                  <p className="text-sm text-gray-600">{gateResult.reason}</p>
                  <Badge variant="outline" className="mt-2">Source: {gateResult.source}</Badge>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="walkin-pay" className="space-y-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Collect Walk-in Payment</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div><Label className="text-xs">Order ID *</Label><Input value={paymentForm.order_id} onChange={e => setPaymentForm({...paymentForm, order_id: e.target.value})} /></div>
                <div><Label className="text-xs">Patient ID *</Label><Input value={paymentForm.patient_id} onChange={e => setPaymentForm({...paymentForm, patient_id: e.target.value})} /></div>
                <div><Label className="text-xs">Amount (INR) *</Label><Input type="number" value={paymentForm.amount} onChange={e => setPaymentForm({...paymentForm, amount: e.target.value})} /></div>
                <div><Label className="text-xs">Payment Mode *</Label>
                  <Select value={paymentForm.payment_mode} onValueChange={v => setPaymentForm({...paymentForm, payment_mode: v})}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none_sel">Select</SelectItem>
                      <SelectItem value="cash">Cash</SelectItem>
                      <SelectItem value="upi">UPI</SelectItem>
                      <SelectItem value="card">Card</SelectItem>
                      <SelectItem value="online">Online</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div><Label className="text-xs">Payment Reference</Label><Input value={paymentForm.payment_reference} onChange={e => setPaymentForm({...paymentForm, payment_reference: e.target.value})} placeholder="Transaction ID / Reference" /></div>
              <Button onClick={collectPayment}><DollarSign className="w-4 h-4 mr-1" />Collect Payment</Button>
            </CardContent>
          </Card>
          {paymentResult && (
            <Card><CardContent className="pt-4">
              <div className="flex items-center gap-2 text-green-600 mb-2"><CheckCircle className="w-5 h-5" /><span className="font-medium">Payment Recorded</span></div>
              <div className="grid grid-cols-3 gap-4 text-sm">
                <div><span className="text-gray-500">Receipt</span><p className="font-mono">{paymentResult.receipt_number}</p></div>
                <div><span className="text-gray-500">Amount</span><p>INR {paymentResult.amount}</p></div>
                <div><span className="text-gray-500">Status</span><Badge className="bg-green-100 text-green-800">{paymentResult.payment_status}</Badge></div>
              </div>
            </CardContent></Card>
          )}
        </TabsContent>

        <TabsContent value="corporate" className="space-y-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Post Corporate Charge</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div><Label className="text-xs">Order ID *</Label><Input value={corpForm.order_id} onChange={e => setCorpForm({...corpForm, order_id: e.target.value})} /></div>
                <div><Label className="text-xs">Patient ID *</Label><Input value={corpForm.patient_id} onChange={e => setCorpForm({...corpForm, patient_id: e.target.value})} /></div>
                <div><Label className="text-xs">Corporate Account ID *</Label><Input value={corpForm.corporate_account_id} onChange={e => setCorpForm({...corpForm, corporate_account_id: e.target.value})} /></div>
                <div><Label className="text-xs">Employee ID</Label><Input value={corpForm.employee_id} onChange={e => setCorpForm({...corpForm, employee_id: e.target.value})} /></div>
              </div>
              <div><Label className="text-xs">Amount (INR) *</Label><Input type="number" value={corpForm.amount} onChange={e => setCorpForm({...corpForm, amount: e.target.value})} className="w-48" /></div>
              <Button onClick={postCorporate}><Building className="w-4 h-4 mr-1" />Post Charge</Button>
            </CardContent>
          </Card>
          {paymentResult && paymentResult.payment_mode === "corporate" && (
            <Card><CardContent className="pt-4">
              <div className="flex items-center gap-2 text-green-600 mb-2"><CheckCircle className="w-5 h-5" /><span className="font-medium">Corporate Charge Posted</span></div>
              <p className="text-sm">Receipt: <span className="font-mono">{paymentResult.receipt_number}</span></p>
            </CardContent></Card>
          )}
        </TabsContent>

        <TabsContent value="tpa" className="space-y-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Create TPA Walk-in Claim</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div><Label className="text-xs">Order ID *</Label><Input value={tpaForm.order_id} onChange={e => setTpaForm({...tpaForm, order_id: e.target.value})} /></div>
                <div><Label className="text-xs">Patient ID *</Label><Input value={tpaForm.patient_id} onChange={e => setTpaForm({...tpaForm, patient_id: e.target.value})} /></div>
                <div><Label className="text-xs">TPA ID *</Label><Input value={tpaForm.tpa_id} onChange={e => setTpaForm({...tpaForm, tpa_id: e.target.value})} /></div>
                <div><Label className="text-xs">Auth Number</Label><Input value={tpaForm.auth_number} onChange={e => setTpaForm({...tpaForm, auth_number: e.target.value})} /></div>
              </div>
              <div><Label className="text-xs">Amount (INR)</Label><Input type="number" value={tpaForm.amount} onChange={e => setTpaForm({...tpaForm, amount: e.target.value})} className="w-48" /></div>
              <Button onClick={createTpaClaim}><Receipt className="w-4 h-4 mr-1" />Create Claim</Button>
            </CardContent>
          </Card>
          {paymentResult && paymentResult.payment_mode === "tpa" && (
            <Card><CardContent className="pt-4">
              <div className="flex items-center gap-2 text-blue-600 mb-2"><Clock className="w-5 h-5" /><span className="font-medium">TPA Claim Created (Pending TPA Approval)</span></div>
              <p className="text-sm">Receipt: <span className="font-mono">{paymentResult.receipt_number}</span></p>
              <p className="text-sm">Auth: {paymentResult.tpa_auth_number || "N/A"}</p>
            </CardContent></Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ==================== STAGE 10: ANALYTICS & REPORTS ====================
function RadiologyAnalytics() {
  const [activeReport, setActiveReport] = useState("kpis");
  const [kpis, setKpis] = useState<any>(null);
  const [reportData, setReportData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [dateFilter, setDateFilter] = useState(new Date().toISOString().split("T")[0]);
  const [startDate, setStartDate] = useState(() => { const d = new Date(); d.setMonth(d.getMonth() - 1); return d.toISOString().split("T")[0]; });
  const [endDate, setEndDate] = useState(new Date().toISOString().split("T")[0]);

  const loadKpis = useCallback(async () => {
    try {
      const data = await apiFetch("/radiology/dashboard/walkin-kpis");
      setKpis(data);
    } catch { setKpis(null); }
  }, []);

  useEffect(() => { loadKpis(); }, [loadKpis]);

  const loadReport = async (report: string) => {
    setLoading(true);
    setReportData(null);
    try {
      let url = "";
      switch (report) {
        case "daily-register": url = `/radiology/reports/daily-register?date=${dateFilter}`; break;
        case "walkin-daily": url = `/radiology/reports/walkin-daily-register?date=${dateFilter}`; break;
        case "walkin-revenue": url = `/radiology/reports/walkin-revenue?start_date=${startDate}&end_date=${endDate}`; break;
        case "referrer": url = `/radiology/reports/referrer-analytics?start_date=${startDate}&end_date=${endDate}`; break;
        case "corporate": url = `/radiology/reports/corporate-checkup?start_date=${startDate}&end_date=${endDate}`; break;
        case "delivery-status": url = `/radiology/reports/walkin-delivery-status?date=${dateFilter}`; break;
        case "self-referral": url = `/radiology/reports/self-referral-audit?start_date=${startDate}&end_date=${endDate}`; break;
        case "modality": url = `/radiology/reports/modality-utilization?start_date=${startDate}&end_date=${endDate}`; break;
      }
      const data = await apiFetch(url);
      setReportData(data);
    } catch (e: any) { alert(e.message); }
    setLoading(false);
  };

  useEffect(() => {
    if (activeReport !== "kpis") loadReport(activeReport);
  }, [activeReport]);

  const reportOptions = [
    { key: "kpis", label: "Walk-in KPIs", icon: TrendingUp },
    { key: "daily-register", label: "Daily Investigation Register", icon: ClipboardList },
    { key: "walkin-daily", label: "Walk-in Daily Register", icon: List },
    { key: "walkin-revenue", label: "Walk-in Revenue Report", icon: DollarSign },
    { key: "referrer", label: "Referrer Analytics", icon: Users },
    { key: "corporate", label: "Corporate Health Checkup", icon: Building },
    { key: "delivery-status", label: "Delivery Status Report", icon: Send },
    { key: "self-referral", label: "Self-Referral Audit", icon: FileText },
    { key: "modality", label: "Modality Utilization", icon: BarChart3 },
  ];

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Reports & Analytics</h2>

      {kpis && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{kpis.today_registrations}</p><p className="text-xs text-gray-500 mt-1">Walk-in Today</p></CardContent></Card>
          <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">INR {Number(kpis.today_revenue || 0).toLocaleString()}</p><p className="text-xs text-gray-500 mt-1">Walk-in Revenue</p></CardContent></Card>
          <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold text-green-600">{kpis.delivered_today}</p><p className="text-xs text-gray-500 mt-1">Reports Delivered</p></CardContent></Card>
          <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold text-amber-600">{kpis.pending_delivery_today}</p><p className="text-xs text-gray-500 mt-1">Pending Delivery</p></CardContent></Card>
          <Card><CardContent className="pt-4 text-center"><p className="text-sm font-medium">{kpis.top_referrer_today?.referring_doctor_name || "-"}</p><p className="text-xs text-gray-500 mt-1">Top Referrer ({kpis.top_referrer_today?.count || 0})</p></CardContent></Card>
        </div>
      )}

      <div className="flex gap-4">
        <div className="w-56 space-y-1">
          {reportOptions.map(opt => (
            <button key={opt.key} onClick={() => setActiveReport(opt.key)} className={`w-full flex items-center gap-2 px-3 py-2 text-xs rounded text-left ${activeReport === opt.key ? "bg-gray-900 text-white" : "hover:bg-gray-100"}`}>
              <opt.icon className="w-3.5 h-3.5" />{opt.label}
            </button>
          ))}
        </div>

        <div className="flex-1 space-y-4">
          <div className="flex gap-3 items-end">
            {["daily-register", "walkin-daily", "delivery-status"].includes(activeReport) ? (
              <div><Label className="text-xs">Date</Label><Input type="date" value={dateFilter} onChange={e => setDateFilter(e.target.value)} className="w-40" /></div>
            ) : activeReport !== "kpis" ? (
              <>
                <div><Label className="text-xs">Start Date</Label><Input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="w-40" /></div>
                <div><Label className="text-xs">End Date</Label><Input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="w-40" /></div>
              </>
            ) : null}
            {activeReport !== "kpis" && <Button size="sm" onClick={() => loadReport(activeReport)}><RefreshCw className="w-3.5 h-3.5 mr-1" />Load</Button>}
          </div>

          {loading && <p className="text-sm text-gray-500">Loading report...</p>}

          {!loading && activeReport === "daily-register" && reportData && (
            <div className="space-y-3">
              {reportData.summary && (
                <div className="grid grid-cols-3 md:grid-cols-6 gap-2">
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold">{reportData.summary.total_orders}</p><p className="text-xs text-gray-500">Total</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold">{reportData.summary.opd_count}</p><p className="text-xs text-gray-500">OPD</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold">{reportData.summary.ipd_count}</p><p className="text-xs text-gray-500">IPD</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold">{reportData.summary.walkin_count}</p><p className="text-xs text-gray-500">Walk-in</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-red-600">{reportData.summary.emergency_count}</p><p className="text-xs text-gray-500">Emergency</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-green-600">{reportData.summary.completed_count}</p><p className="text-xs text-gray-500">Completed</p></CardContent></Card>
                </div>
              )}
              <Card><CardContent className="p-0">
                <table className="w-full text-xs">
                  <thead><tr className="border-b bg-gray-50">
                    <th className="p-2 text-left">Order</th><th className="p-2 text-left">Patient</th><th className="p-2 text-left">Investigation</th><th className="p-2 text-left">Modality</th><th className="p-2 text-left">Source</th><th className="p-2 text-left">Status</th><th className="p-2 text-left">Report</th>
                  </tr></thead>
                  <tbody>
                    {(reportData.orders || []).map((o: any, i: number) => (
                      <tr key={i} className="border-b">
                        <td className="p-2 font-mono">{o.order_number}</td>
                        <td className="p-2">{o.first_name} {o.last_name}<br/><span className="text-gray-400">{o.mrn}</span></td>
                        <td className="p-2">{o.investigation_name}</td>
                        <td className="p-2"><Badge variant="outline" className="text-xs">{o.modality}</Badge></td>
                        <td className="p-2"><Badge variant="outline">{o.source}</Badge></td>
                        <td className="p-2"><Badge className="bg-gray-100">{o.status}</Badge></td>
                        <td className="p-2">{o.report_status ? <Badge className={o.is_critical ? "bg-red-100 text-red-800" : "bg-green-100 text-green-800"}>{o.report_status}</Badge> : "-"}</td>
                      </tr>
                    ))}
                    {(!reportData.orders || reportData.orders.length === 0) && <tr><td colSpan={7} className="p-4 text-center text-gray-500">No orders for this date.</td></tr>}
                  </tbody>
                </table>
              </CardContent></Card>
            </div>
          )}

          {!loading && activeReport === "walkin-revenue" && reportData && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm">Revenue by Registration Type</CardTitle></CardHeader>
                  <CardContent>
                    {reportData.by_registration_type?.length > 0 ? (
                      <div className="space-y-2">{reportData.by_registration_type.map((r: any, i: number) => (
                        <div key={i} className="flex justify-between items-center p-2 border-b">
                          <span className="text-sm">{r.registration_type}</span>
                          <div className="text-right"><p className="font-medium">INR {Number(r.total_revenue).toLocaleString()}</p><p className="text-xs text-gray-500">{r.count} orders</p></div>
                        </div>
                      ))}</div>
                    ) : <p className="text-sm text-gray-500">No data for period.</p>}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm">Revenue by Payment Mode</CardTitle></CardHeader>
                  <CardContent>
                    {reportData.by_payment_mode?.length > 0 ? (
                      <div className="space-y-2">{reportData.by_payment_mode.map((r: any, i: number) => (
                        <div key={i} className="flex justify-between items-center p-2 border-b">
                          <Badge variant="outline">{r.payment_mode}</Badge>
                          <div className="text-right"><p className="font-medium">INR {Number(r.total).toLocaleString()}</p><p className="text-xs text-gray-500">{r.count} transactions</p></div>
                        </div>
                      ))}</div>
                    ) : <p className="text-sm text-gray-500">No data for period.</p>}
                  </CardContent>
                </Card>
              </div>
            </div>
          )}

          {!loading && activeReport === "referrer" && reportData && (
            <div className="space-y-3">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Top Referring Doctors</CardTitle></CardHeader>
                <CardContent className="p-0">
                  <table className="w-full text-xs">
                    <thead><tr className="border-b bg-gray-50"><th className="p-2 text-left">Doctor</th><th className="p-2 text-left">Clinic</th><th className="p-2 text-left">Referrals</th><th className="p-2 text-left">Revenue</th></tr></thead>
                    <tbody>
                      {(reportData.top_referrers || []).map((r: any, i: number) => (
                        <tr key={i} className="border-b"><td className="p-2 font-medium">{r.referring_doctor_name}</td><td className="p-2">{r.referring_clinic_name || "-"}</td><td className="p-2">{r.referral_count}</td><td className="p-2">INR {Number(r.total_revenue).toLocaleString()}</td></tr>
                      ))}
                      {(!reportData.top_referrers || reportData.top_referrers.length === 0) && <tr><td colSpan={4} className="p-4 text-center text-gray-500">No referrer data.</td></tr>}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
              {reportData.new_referrers_this_month?.length > 0 && (
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm">New Referrers This Month</CardTitle></CardHeader>
                  <CardContent><div className="flex flex-wrap gap-2">{reportData.new_referrers_this_month.map((r: any, i: number) => (
                    <Badge key={i} variant="outline">{r.referring_doctor_name} - {r.referring_clinic_name || "Independent"}</Badge>
                  ))}</div></CardContent>
                </Card>
              )}
            </div>
          )}

          {!loading && activeReport === "delivery-status" && reportData && (
            <div className="space-y-3">
              {reportData.summary && (
                <div className="grid grid-cols-4 gap-2">
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold">{reportData.summary.total}</p><p className="text-xs text-gray-500">Total</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-green-600">{reportData.summary.delivered}</p><p className="text-xs text-gray-500">Delivered</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-amber-600">{reportData.summary.pending}</p><p className="text-xs text-gray-500">Pending</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold">{reportData.summary.total_portal_views || 0}</p><p className="text-xs text-gray-500">Portal Views</p></CardContent></Card>
                </div>
              )}
              <Card><CardContent className="p-0">
                <table className="w-full text-xs">
                  <thead><tr className="border-b bg-gray-50"><th className="p-2 text-left">Patient</th><th className="p-2 text-left">Order</th><th className="p-2 text-left">WA</th><th className="p-2 text-left">SMS</th><th className="p-2 text-left">Email</th><th className="p-2 text-left">Portal</th><th className="p-2 text-left">Print</th><th className="p-2 text-left">CD</th><th className="p-2 text-left">Counter</th></tr></thead>
                  <tbody>
                    {(reportData.deliveries || []).map((d: any) => (
                      <tr key={d.id} className="border-b">
                        <td className="p-2">{d.first_name} {d.last_name}</td>
                        <td className="p-2 font-mono">{d.order_number}</td>
                        <td className="p-2">{d.patient_whatsapp_sent ? <CheckCircle className="w-3.5 h-3.5 text-green-600" /> : <XCircle className="w-3.5 h-3.5 text-gray-300" />}</td>
                        <td className="p-2">{d.patient_sms_sent ? <CheckCircle className="w-3.5 h-3.5 text-green-600" /> : <XCircle className="w-3.5 h-3.5 text-gray-300" />}</td>
                        <td className="p-2">{d.patient_email_sent ? <CheckCircle className="w-3.5 h-3.5 text-green-600" /> : <XCircle className="w-3.5 h-3.5 text-gray-300" />}</td>
                        <td className="p-2">{d.patient_portal_link_sent ? <CheckCircle className="w-3.5 h-3.5 text-green-600" /> : <XCircle className="w-3.5 h-3.5 text-gray-300" />}</td>
                        <td className="p-2">{d.report_printed ? <CheckCircle className="w-3.5 h-3.5 text-green-600" /> : <XCircle className="w-3.5 h-3.5 text-gray-300" />}</td>
                        <td className="p-2">{d.cd_burned ? <CheckCircle className="w-3.5 h-3.5 text-green-600" /> : <XCircle className="w-3.5 h-3.5 text-gray-300" />}</td>
                        <td className="p-2">{d.counter_collected ? <CheckCircle className="w-3.5 h-3.5 text-green-600" /> : <XCircle className="w-3.5 h-3.5 text-gray-300" />}</td>
                      </tr>
                    ))}
                    {(!reportData.deliveries || reportData.deliveries.length === 0) && <tr><td colSpan={9} className="p-4 text-center text-gray-500">No deliveries for this date.</td></tr>}
                  </tbody>
                </table>
              </CardContent></Card>
            </div>
          )}

          {!loading && activeReport === "self-referral" && reportData && (
            <div className="space-y-3">
              {reportData.summary && (
                <div className="grid grid-cols-4 gap-2">
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold">{reportData.summary.total}</p><p className="text-xs text-gray-500">Total</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-green-600">{reportData.summary.approved}</p><p className="text-xs text-gray-500">Approved</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-red-600">{reportData.summary.declined}</p><p className="text-xs text-gray-500">Declined</p></CardContent></Card>
                  <Card><CardContent className="pt-3 text-center"><p className="text-lg font-bold text-amber-600">{reportData.summary.pending}</p><p className="text-xs text-gray-500">Pending</p></CardContent></Card>
                </div>
              )}
              <Card><CardContent className="p-0">
                <table className="w-full text-xs">
                  <thead><tr className="border-b bg-gray-50"><th className="p-2 text-left">Walk-in #</th><th className="p-2 text-left">Patient</th><th className="p-2 text-left">Investigation</th><th className="p-2 text-left">Reason</th><th className="p-2 text-left">Approval</th></tr></thead>
                  <tbody>
                    {(reportData.records || []).map((r: any, i: number) => (
                      <tr key={i} className="border-b"><td className="p-2 font-mono">{r.walkin_number}</td><td className="p-2">{r.first_name} {r.last_name}</td><td className="p-2">{r.investigation_name}</td><td className="p-2">{r.self_referral_reason}</td><td className="p-2"><Badge className={r.radiologist_approval_status === "approved" ? "bg-green-100 text-green-800" : r.radiologist_approval_status === "declined" ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800"}>{r.radiologist_approval_status || "pending"}</Badge></td></tr>
                    ))}
                    {(!reportData.records || reportData.records.length === 0) && <tr><td colSpan={5} className="p-4 text-center text-gray-500">No self-referral records.</td></tr>}
                  </tbody>
                </table>
              </CardContent></Card>
            </div>
          )}

          {!loading && activeReport === "modality" && reportData && (
            <div className="space-y-3">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm">Orders by Source & Modality</CardTitle></CardHeader>
                <CardContent className="p-0">
                  <table className="w-full text-xs">
                    <thead><tr className="border-b bg-gray-50"><th className="p-2 text-left">Modality</th><th className="p-2 text-left">Source</th><th className="p-2 text-left">Orders</th><th className="p-2 text-left">Completed</th><th className="p-2 text-left">Cancelled</th></tr></thead>
                    <tbody>
                      {(reportData.by_source_and_modality || []).map((r: any, i: number) => (
                        <tr key={i} className="border-b"><td className="p-2"><Badge variant="outline">{r.modality}</Badge></td><td className="p-2">{r.source}</td><td className="p-2 font-medium">{r.order_count}</td><td className="p-2 text-green-600">{r.completed}</td><td className="p-2 text-red-600">{r.cancelled}</td></tr>
                      ))}
                      {(!reportData.by_source_and_modality || reportData.by_source_and_modality.length === 0) && <tr><td colSpan={5} className="p-4 text-center text-gray-500">No utilization data.</td></tr>}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
              {reportData.slot_utilization?.length > 0 && (
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm">Slot Utilization</CardTitle></CardHeader>
                  <CardContent className="p-0">
                    <table className="w-full text-xs">
                      <thead><tr className="border-b bg-gray-50"><th className="p-2 text-left">Modality</th><th className="p-2 text-left">Pool</th><th className="p-2 text-left">Total</th><th className="p-2 text-left">Booked</th><th className="p-2 text-left">Available</th></tr></thead>
                      <tbody>{reportData.slot_utilization.map((s: any, i: number) => (
                        <tr key={i} className="border-b"><td className="p-2">{s.modality}</td><td className="p-2">{s.slot_pool}</td><td className="p-2">{s.total_slots}</td><td className="p-2">{s.booked}</td><td className="p-2">{s.available}</td></tr>
                      ))}</tbody>
                    </table>
                  </CardContent>
                </Card>
              )}
            </div>
          )}

          {!loading && (activeReport === "walkin-daily" || activeReport === "corporate") && reportData && (
            <Card><CardContent className="pt-4">
              <pre className="text-xs overflow-auto max-h-96">{JSON.stringify(reportData, null, 2)}</pre>
            </CardContent></Card>
          )}
        </div>
      </div>
    </div>
  );
}

export default function Radiology() {
  const [activeTab, setActiveTab] = useState("order-queue");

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
            <TabsTrigger value="order-queue" className="text-xs"><LayoutList className="w-3.5 h-3.5 mr-1" />Order Queue</TabsTrigger>
            <TabsTrigger value="create-order" className="text-xs"><PlusCircle className="w-3.5 h-3.5 mr-1" />Create Order</TabsTrigger>
            <TabsTrigger value="scheduling" className="text-xs"><CalendarClock className="w-3.5 h-3.5 mr-1" />Scheduling</TabsTrigger>
            <TabsTrigger value="appointments" className="text-xs"><CalendarCheck className="w-3.5 h-3.5 mr-1" />Appointments</TabsTrigger>
            <TabsTrigger value="checkin" className="text-xs"><ClipboardCheck className="w-3.5 h-3.5 mr-1" />Check-in</TabsTrigger>
            <TabsTrigger value="acquisition" className="text-xs"><Camera className="w-3.5 h-3.5 mr-1" />Acquisition</TabsTrigger>
            <TabsTrigger value="reporting" className="text-xs"><Pen className="w-3.5 h-3.5 mr-1" />Reporting</TabsTrigger>
            <TabsTrigger value="delivery" className="text-xs"><Send className="w-3.5 h-3.5 mr-1" />Delivery</TabsTrigger>
            <TabsTrigger value="ipd-workflows" className="text-xs"><BedDouble className="w-3.5 h-3.5 mr-1" />IPD Workflows</TabsTrigger>
            <TabsTrigger value="billing" className="text-xs"><CreditCard className="w-3.5 h-3.5 mr-1" />Billing</TabsTrigger>
            <TabsTrigger value="analytics" className="text-xs"><BarChart3 className="w-3.5 h-3.5 mr-1" />Analytics</TabsTrigger>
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

        <TabsContent value="order-queue"><OrderDashboard /></TabsContent>
        <TabsContent value="create-order"><CreateOrder /></TabsContent>
        <TabsContent value="scheduling"><SlotScheduling /></TabsContent>
        <TabsContent value="appointments"><AppointmentList /></TabsContent>
        <TabsContent value="checkin"><CheckinSafety /></TabsContent>
        <TabsContent value="acquisition"><ImageAcquisition /></TabsContent>
        <TabsContent value="reporting"><RadiologistReporting /></TabsContent>
        <TabsContent value="delivery"><ReportDelivery /></TabsContent>
        <TabsContent value="ipd-workflows"><IPDWorkflows /></TabsContent>
        <TabsContent value="billing"><RadiologyBilling /></TabsContent>
        <TabsContent value="analytics"><RadiologyAnalytics /></TabsContent>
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
