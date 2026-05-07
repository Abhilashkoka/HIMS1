import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { ClipboardList, Plus, AlertTriangle, CheckCircle, ArrowLeft, Link, FileCheck, Activity, X, Printer, Bell, Monitor, Thermometer } from 'lucide-react';

import { XAxis, YAxis, Tooltip, ResponsiveContainer, LineChart, Line, CartesianGrid, ReferenceLine } from 'recharts';
import { API, useFetch, StatCard } from '../_shared';
function ColdChainTab() {
  const qc = useQueryClient();
  const [view, setView] = useState<"dashboard" | "zones" | "addZone" | "logs" | "logEntry" | "alerts" | "mappings" | "trend" | "compliance">("dashboard");
  const [trendZoneId, setTrendZoneId] = useState("");
  const [trendDays, setTrendDays] = useState("7");
  const [logZoneId, setLogZoneId] = useState("all");
  const [logDateFrom, setLogDateFrom] = useState("");
  const [logDateTo, setLogDateTo] = useState("");
  const [logBreachOnly, setLogBreachOnly] = useState(false);
  const [complianceZoneId, setComplianceZoneId] = useState("");
  const [complianceDate, setComplianceDate] = useState(new Date().toISOString().split("T")[0]);
  const [complianceData, setComplianceData] = useState<any>(null);
  const [impactZoneId, setImpactZoneId] = useState<number | null>(null);
  const [impactData, setImpactData] = useState<any>(null);
  const [zoneForm, setZoneForm] = useState({ zoneName: "", zoneType: "ambient", minTempCelsius: "", maxTempCelsius: "", minHumidityPercent: "", maxHumidityPercent: "", locationDescription: "" });
  const [entryForm, setEntryForm] = useState({ zoneId: "", temperatureCelsius: "", humidityPercent: "" });
  const [mappingForm, setMappingForm] = useState({ itemId: "", requiredZoneType: "ambient", specialInstructions: "" });
  const [resolveId, setResolveId] = useState<number | null>(null);
  const [resolveAction, setResolveAction] = useState("");

  const { data: stats } = useFetch<any>(["cc-stats"], "/inventory/cold-chain/zones/stats");
  const { data: zones, refetch: refetchZones } = useFetch<any[]>(["cc-zones"], "/inventory/cold-chain/zones");
  const { data: alerts, refetch: refetchAlerts } = useFetch<any[]>(["cc-alerts"], "/inventory/cold-chain/alerts?openOnly=false");
  const openAlerts = (alerts || []).filter((a: any) => !a.resolved_at);
  const { data: mappings, refetch: refetchMappings } = useFetch<any[]>(["cc-mappings"], "/inventory/cold-chain/item-mappings");
  const { data: items } = useFetch<any[]>(["items-list"], "/inventory/items?limit=999");
  const logParams = `${logZoneId !== "all" ? `zoneId=${logZoneId}&` : ""}${logDateFrom ? `dateFrom=${logDateFrom}&` : ""}${logDateTo ? `dateTo=${logDateTo}&` : ""}${logBreachOnly ? "breachOnly=true" : ""}`;
  const { data: tempLogs, refetch: refetchLogs } = useFetch<any[]>(["cc-logs", logZoneId, logDateFrom, logDateTo, String(logBreachOnly)], `/inventory/cold-chain/temperature-logs?${logParams}`);
  const { data: trendData } = useFetch<any[]>(["cc-trend", trendZoneId, trendDays], trendZoneId ? `/inventory/cold-chain/trend/${trendZoneId}?days=${trendDays}` : "");

  const zoneTypeLabel: Record<string, string> = { ambient: "Ambient", refrigerated: "Refrigerated", frozen: "Frozen", controlled_room_temp: "Controlled Room Temp" };
  const zoneTypeColor: Record<string, string> = { ambient: "bg-green-100 text-green-700", refrigerated: "bg-blue-100 text-blue-700", frozen: "bg-indigo-100 text-indigo-700", controlled_room_temp: "bg-amber-100 text-amber-700" };
  const alertTypeLabel: Record<string, string> = { temp_high: "Temp High", temp_low: "Temp Low", humidity_high: "Humidity High", humidity_low: "Humidity Low", sensor_offline: "Sensor Offline" };

  const getZoneStatus = (z: any) => {
    if (!z.latest_reading) return { color: "bg-gray-100 text-gray-500 border-gray-300", label: "No Data", icon: "gray" };
    const r = z.latest_reading;
    const temp = parseFloat(r.temperature_celsius);
    const min = parseFloat(z.min_temp_celsius);
    const max = parseFloat(z.max_temp_celsius);
    if (r.is_breach || (!isNaN(min) && temp < min) || (!isNaN(max) && temp > max)) {
      return { color: "bg-red-50 border-red-400", label: "BREACH", icon: "red" };
    }
    if (!isNaN(min) && !isNaN(max)) {
      const range = max - min;
      if (temp <= min + range * 0.15 || temp >= max - range * 0.15) return { color: "bg-amber-50 border-amber-400", label: "Warning", icon: "yellow" };
    }
    return { color: "bg-green-50 border-green-400", label: "Normal", icon: "green" };
  };

  const createZone = async () => {
    const r = await authFetch(`${API}/inventory/cold-chain/zones`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...zoneForm,
        minTempCelsius: zoneForm.minTempCelsius ? parseFloat(zoneForm.minTempCelsius) : null,
        maxTempCelsius: zoneForm.maxTempCelsius ? parseFloat(zoneForm.maxTempCelsius) : null,
        minHumidityPercent: zoneForm.minHumidityPercent ? parseFloat(zoneForm.minHumidityPercent) : null,
        maxHumidityPercent: zoneForm.maxHumidityPercent ? parseFloat(zoneForm.maxHumidityPercent) : null,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    refetchZones(); qc.invalidateQueries({ queryKey: ["cc-stats"] });
    setView("zones"); setZoneForm({ zoneName: "", zoneType: "ambient", minTempCelsius: "", maxTempCelsius: "", minHumidityPercent: "", maxHumidityPercent: "", locationDescription: "" });
  };

  const submitTempLog = async () => {
    if (!entryForm.zoneId || !entryForm.temperatureCelsius) return;
    const r = await authFetch(`${API}/inventory/cold-chain/temperature-logs`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        zoneId: parseInt(entryForm.zoneId),
        temperatureCelsius: parseFloat(entryForm.temperatureCelsius),
        humidityPercent: entryForm.humidityPercent ? parseFloat(entryForm.humidityPercent) : null,
      }),
    });
    if (!r.ok) { alert("Error logging temperature"); return; }
    const d = await r.json();
    if (d.isBreach) {
      alert(`BREACH DETECTED! Temperature is outside acceptable range. Alert(s) created: ${d.alerts.join(", ")}`);
    } else {
      alert("Temperature logged successfully");
    }
    refetchLogs(); refetchZones(); refetchAlerts(); qc.invalidateQueries({ queryKey: ["cc-stats"] });
    setView("logs");
    setEntryForm({ zoneId: "", temperatureCelsius: "", humidityPercent: "" });
  };

  const addMapping = async () => {
    if (!mappingForm.itemId) return;
    const r = await authFetch(`${API}/inventory/cold-chain/item-mappings`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId: parseInt(mappingForm.itemId), requiredZoneType: mappingForm.requiredZoneType, specialInstructions: mappingForm.specialInstructions || undefined }),
    });
    if (!r.ok) { alert("Error"); return; }
    refetchMappings(); qc.invalidateQueries({ queryKey: ["cc-stats"] });
    setMappingForm({ itemId: "", requiredZoneType: "ambient", specialInstructions: "" });
  };

  const removeMapping = async (itemId: number) => {
    if (!confirm("Remove storage zone mapping for this item?")) return;
    await authFetch(`${API}/inventory/cold-chain/item-mappings/${itemId}`, { method: "DELETE" });
    refetchMappings(); qc.invalidateQueries({ queryKey: ["cc-stats"] });
  };

  const resolveAlert = async () => {
    if (!resolveId || !resolveAction) return;
    const r = await authFetch(`${API}/inventory/cold-chain/alerts/${resolveId}/resolve`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actionTaken: resolveAction }),
    });
    if (!r.ok) { alert("Error"); return; }
    refetchAlerts(); qc.invalidateQueries({ queryKey: ["cc-stats"] });
    setResolveId(null); setResolveAction("");
  };

  const fetchCompliance = async () => {
    if (!complianceZoneId) { alert("Select a zone"); return; }
    const r = await authFetch(`${API}/inventory/cold-chain/compliance-log?zoneId=${complianceZoneId}&date=${complianceDate}`);
    if (!r.ok) { alert("Error"); return; }
    setComplianceData(await r.json());
  };

  const fetchBreachImpact = async (zoneId: number) => {
    setImpactZoneId(zoneId);
    const r = await authFetch(`${API}/inventory/cold-chain/breach-impact/${zoneId}`);
    if (!r.ok) { alert("Error"); return; }
    setImpactData(await r.json());
  };

  const printCompliance = async () => {
    if (!complianceData) return;
    const { jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF();
    doc.setFontSize(14);
    doc.text("DAILY TEMPERATURE RECORD", 105, 12, { align: "center" });
    doc.setFontSize(9);
    doc.text("(For CDSCO / NABH Compliance)", 105, 18, { align: "center" });
    const zn = complianceData.zone;
    doc.setFontSize(8);
    doc.text(`Zone: ${zn.zone_name} (${zoneTypeLabel[zn.zone_type]})  |  Date: ${complianceData.date}`, 10, 26);
    doc.text(`Acceptable Range: ${zn.min_temp_celsius}°C – ${zn.max_temp_celsius}°C  |  Location: ${zn.location_description || "N/A"}`, 10, 31);
    doc.line(10, 33, 200, 33);

    const rows = (complianceData.logs || []).map((l: any, i: number) => [
      i + 1,
      new Date(l.logged_at).toLocaleTimeString(),
      `${l.temperature_celsius}°C`,
      l.humidity_percent != null ? `${l.humidity_percent}%` : "--",
      l.logged_by === "sensor" ? `Sensor (${l.device_id || ""})` : "Manual",
      l.is_breach ? "YES" : "No",
      l.breach_acknowledged_by || "",
    ]);

    autoTable(doc, {
      startY: 36,
      head: [["#", "Time", "Temp (°C)", "Humidity (%)", "Source", "Breach?", "Acknowledged By"]],
      body: rows,
      theme: "grid",
      styles: { fontSize: 8 },
      headStyles: { fillColor: [0, 0, 0] },
    });

    doc.setFontSize(7);
    const finalY = (doc as any).lastAutoTable.finalY || 100;
    doc.text("Pharmacist Signature: _______________     Store Keeper: _______________     Date: _______________", 10, finalY + 15);
    doc.save(`Temperature_Record_${zn.zone_name.replace(/\s/g, "_")}_${complianceData.date}.pdf`);
  };

  if (view === "addZone") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("zones")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Add Storage Zone</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-2xl">
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Zone Name *</Label><Input className="h-8 text-xs" value={zoneForm.zoneName} onChange={e => setZoneForm(f => ({ ...f, zoneName: e.target.value }))} /></div>
            <div>
              <Label className="text-xs">Zone Type *</Label>
              <Select value={zoneForm.zoneType} onValueChange={v => setZoneForm(f => ({ ...f, zoneType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ambient">Ambient (15–30°C)</SelectItem>
                  <SelectItem value="refrigerated">Refrigerated (2–8°C)</SelectItem>
                  <SelectItem value="frozen">Frozen (-30 to -18°C)</SelectItem>
                  <SelectItem value="controlled_room_temp">Controlled Room Temp (20–25°C)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Min Temp (°C)</Label><Input type="number" step="0.1" className="h-8 text-xs" value={zoneForm.minTempCelsius} onChange={e => setZoneForm(f => ({ ...f, minTempCelsius: e.target.value }))} /></div>
            <div><Label className="text-xs">Max Temp (°C)</Label><Input type="number" step="0.1" className="h-8 text-xs" value={zoneForm.maxTempCelsius} onChange={e => setZoneForm(f => ({ ...f, maxTempCelsius: e.target.value }))} /></div>
            <div><Label className="text-xs">Min Humidity (%)</Label><Input type="number" step="0.1" className="h-8 text-xs" value={zoneForm.minHumidityPercent} onChange={e => setZoneForm(f => ({ ...f, minHumidityPercent: e.target.value }))} /></div>
            <div><Label className="text-xs">Max Humidity (%)</Label><Input type="number" step="0.1" className="h-8 text-xs" value={zoneForm.maxHumidityPercent} onChange={e => setZoneForm(f => ({ ...f, maxHumidityPercent: e.target.value }))} /></div>
          </div>
          <div><Label className="text-xs">Location Description</Label><Input className="h-8 text-xs" value={zoneForm.locationDescription} onChange={e => setZoneForm(f => ({ ...f, locationDescription: e.target.value }))} /></div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("zones")}>Cancel</Button>
            <Button size="sm" onClick={createZone} disabled={!zoneForm.zoneName}>Create Zone</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "logEntry") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("logs")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Log Temperature Reading</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-lg">
          <div>
            <Label className="text-xs">Storage Zone *</Label>
            <Select value={entryForm.zoneId} onValueChange={v => setEntryForm(f => ({ ...f, zoneId: v }))}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select zone" /></SelectTrigger>
              <SelectContent>
                {(zones || []).map((z: any) => (
                  <SelectItem key={z.id} value={String(z.id)}>{z.zone_name} ({zoneTypeLabel[z.zone_type]})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Temperature (°C) *</Label><Input type="number" step="0.1" className="h-8 text-xs" value={entryForm.temperatureCelsius} onChange={e => setEntryForm(f => ({ ...f, temperatureCelsius: e.target.value }))} placeholder="e.g. 4.5" /></div>
            <div><Label className="text-xs">Humidity (%)</Label><Input type="number" step="0.1" className="h-8 text-xs" value={entryForm.humidityPercent} onChange={e => setEntryForm(f => ({ ...f, humidityPercent: e.target.value }))} placeholder="e.g. 55" /></div>
          </div>
          {entryForm.zoneId && (() => {
            const sel = (zones || []).find((z: any) => z.id === parseInt(entryForm.zoneId));
            if (!sel) return null;
            return (
              <div className="text-xs bg-gray-50 rounded p-2">
                Acceptable range: <span className="font-medium">{sel.min_temp_celsius}°C – {sel.max_temp_celsius}°C</span>
                {sel.min_humidity_percent != null && <> | Humidity: <span className="font-medium">{sel.min_humidity_percent}% – {sel.max_humidity_percent}%</span></>}
              </div>
            );
          })()}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("logs")}>Cancel</Button>
            <Button size="sm" onClick={submitTempLog} disabled={!entryForm.zoneId || !entryForm.temperatureCelsius}>Log Reading</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "zones") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Storage Zones</h2>
          </div>
          <Button size="sm" onClick={() => setView("addZone")}><Plus className="h-3.5 w-3.5 mr-1" />Add Zone</Button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {(zones || []).map((z: any) => {
            const status = getZoneStatus(z);
            const r = z.latest_reading;
            return (
              <div key={z.id} className={`border-2 rounded-lg p-4 ${status.color}`}>
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <h3 className="text-sm font-semibold">{z.zone_name}</h3>
                    <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium mt-0.5 ${zoneTypeColor[z.zone_type]}`}>{zoneTypeLabel[z.zone_type]}</span>
                  </div>
                  <div className="text-right">
                    {r ? (
                      <>
                        <span className={`text-2xl font-bold ${status.icon === "red" ? "text-red-600" : status.icon === "yellow" ? "text-amber-600" : "text-green-700"}`}>
                          {parseFloat(r.temperature_celsius).toFixed(1)}°C
                        </span>
                        {r.humidity_percent != null && <div className="text-xs text-muted-foreground">{parseFloat(r.humidity_percent).toFixed(0)}% RH</div>}
                      </>
                    ) : <span className="text-xs text-muted-foreground">No readings</span>}
                  </div>
                </div>
                <div className="text-xs text-muted-foreground space-y-0.5">
                  <div>Range: {z.min_temp_celsius}°C – {z.max_temp_celsius}°C</div>
                  {z.location_description && <div>{z.location_description}</div>}
                  {r && <div>Last: {new Date(r.logged_at).toLocaleString()}</div>}
                </div>
                <div className="flex gap-2 mt-2">
                  {parseInt(z.open_alerts) > 0 && (
                    <span className="text-[10px] bg-red-200 text-red-800 px-1.5 py-0.5 rounded font-medium">{z.open_alerts} alert(s)</span>
                  )}
                  <span className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded">{z.mapped_items_count} items</span>
                </div>
                <div className="flex gap-1 mt-2">
                  <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => { setTrendZoneId(String(z.id)); setView("trend"); }}>Trend</Button>
                  {status.icon === "red" && <Button size="sm" variant="outline" className="h-6 text-[10px] text-red-600 border-red-300" onClick={() => fetchBreachImpact(z.id)}>Impact</Button>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (view === "logs") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Temperature Logs</h2>
          </div>
          <Button size="sm" onClick={() => setView("logEntry")}><Plus className="h-3.5 w-3.5 mr-1" />Log Reading</Button>
        </div>
        <div className="flex gap-3 items-end flex-wrap">
          <div className="w-44">
            <Label className="text-xs">Zone</Label>
            <Select value={logZoneId} onValueChange={setLogZoneId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Zones</SelectItem>
                {(zones || []).map((z: any) => <SelectItem key={z.id} value={String(z.id)}>{z.zone_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 text-xs w-36" value={logDateFrom} onChange={e => setLogDateFrom(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 text-xs w-36" value={logDateTo} onChange={e => setLogDateTo(e.target.value)} /></div>
          <label className="flex items-center gap-1 text-xs cursor-pointer">
            <input type="checkbox" checked={logBreachOnly} onChange={e => setLogBreachOnly(e.target.checked)} />
            Breaches only
          </label>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-gray-900 text-white sticky top-0">
                <tr>
                  <th className="text-left px-2 py-2 font-medium">Time</th>
                  <th className="text-left px-2 py-2 font-medium">Zone</th>
                  <th className="text-center px-2 py-2 font-medium">Type</th>
                  <th className="text-right px-2 py-2 font-medium">Temp (°C)</th>
                  <th className="text-right px-2 py-2 font-medium">Humidity (%)</th>
                  <th className="text-center px-2 py-2 font-medium">Source</th>
                  <th className="text-center px-2 py-2 font-medium">Range</th>
                  <th className="text-center px-2 py-2 font-medium">Breach</th>
                  <th className="text-left px-2 py-2 font-medium">Acknowledged</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(tempLogs || []).map((l: any) => (
                  <tr key={l.id} className={`hover:bg-gray-50 ${l.is_breach ? "bg-red-50" : ""}`}>
                    <td className="px-2 py-1.5 whitespace-nowrap">{new Date(l.logged_at).toLocaleString()}</td>
                    <td className="px-2 py-1.5">{l.zone_name}</td>
                    <td className="px-2 py-1.5 text-center"><span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${zoneTypeColor[l.zone_type]}`}>{zoneTypeLabel[l.zone_type]}</span></td>
                    <td className={`px-2 py-1.5 text-right font-medium ${l.is_breach ? "text-red-600" : ""}`}>{parseFloat(l.temperature_celsius).toFixed(1)}</td>
                    <td className="px-2 py-1.5 text-right">{l.humidity_percent != null ? parseFloat(l.humidity_percent).toFixed(0) : "--"}</td>
                    <td className="px-2 py-1.5 text-center text-[10px]">{l.logged_by === "sensor" ? `Sensor${l.device_id ? ` (${l.device_id})` : ""}` : "Manual"}</td>
                    <td className="px-2 py-1.5 text-center text-[10px] text-muted-foreground">{l.min_temp_celsius}–{l.max_temp_celsius}°C</td>
                    <td className="px-2 py-1.5 text-center">{l.is_breach ? <AlertTriangle className="h-3.5 w-3.5 text-red-500 mx-auto" /> : <CheckCircle className="h-3.5 w-3.5 text-green-500 mx-auto" />}</td>
                    <td className="px-2 py-1.5 text-[10px]">{l.breach_acknowledged_by ? `${l.breach_acknowledged_by} @ ${new Date(l.breach_acknowledged_at).toLocaleString()}` : (l.is_breach ? <span className="text-red-600 font-medium">Pending</span> : "")}</td>
                  </tr>
                ))}
                {(tempLogs || []).length === 0 && <tr><td colSpan={9} className="px-3 py-8 text-center text-muted-foreground">No temperature logs found</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (view === "alerts") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Cold Chain Alerts</h2>
        </div>
        <div className="space-y-2">
          {(alerts || []).map((a: any) => (
            <div key={a.id} className={`border rounded-lg p-3 ${a.resolved_at ? "bg-gray-50" : "bg-red-50 border-red-300"}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <AlertTriangle className={`h-4 w-4 ${a.resolved_at ? "text-gray-400" : "text-red-500"}`} />
                  <span className="text-sm font-semibold">{alertTypeLabel[a.alert_type] || a.alert_type}</span>
                  <span className="text-xs text-muted-foreground">-- {a.zone_name}</span>
                  {a.temperature_logged != null && <span className="text-xs font-medium text-red-600">{a.temperature_logged}°C</span>}
                  {a.humidity_logged != null && <span className="text-xs text-muted-foreground">({a.humidity_logged}% RH)</span>}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">{new Date(a.triggered_at).toLocaleString()}</span>
                  {a.resolved_at ? (
                    <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded">Resolved</span>
                  ) : (
                    <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => setResolveId(a.id)}>Resolve</Button>
                  )}
                </div>
              </div>
              {a.resolved_at && a.action_taken && <div className="mt-1 text-xs text-muted-foreground">Action: {a.action_taken}</div>}
              {a.affected_items && Array.isArray(a.affected_items) && a.affected_items.length > 0 && (
                <div className="mt-1 text-xs text-red-700">Affected items: {a.affected_items.map((i: any) => i.name).join(", ")}</div>
              )}
            </div>
          ))}
          {(alerts || []).length === 0 && <div className="text-center py-8 text-muted-foreground text-sm">No alerts</div>}
        </div>

        {resolveId && (
          <Dialog open={true} onOpenChange={() => setResolveId(null)}>
            <DialogContent>
              <DialogHeader><DialogTitle>Resolve Alert</DialogTitle></DialogHeader>
              <div className="space-y-3">
                <div><Label className="text-xs">Action Taken *</Label><Textarea className="text-xs" rows={3} value={resolveAction} onChange={e => setResolveAction(e.target.value)} placeholder="Describe the corrective action taken..." /></div>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="outline" onClick={() => setResolveId(null)}>Cancel</Button>
                  <Button size="sm" onClick={resolveAlert} disabled={!resolveAction}>Resolve</Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        )}
      </div>
    );
  }

  if (view === "mappings") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Item Storage Zone Mappings</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 max-w-2xl">
          <h3 className="text-xs font-semibold mb-2">Map Item to Required Storage Zone</h3>
          <div className="flex gap-2 items-end">
            <div className="flex-1">
              <Label className="text-xs">Item</Label>
              <Select value={mappingForm.itemId} onValueChange={v => setMappingForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select item" /></SelectTrigger>
                <SelectContent>
                  {(Array.isArray(items) ? items : (items as any)?.items || []).map((i: any) => (
                    <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.item_code})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-44">
              <Label className="text-xs">Required Zone Type</Label>
              <Select value={mappingForm.requiredZoneType} onValueChange={v => setMappingForm(f => ({ ...f, requiredZoneType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ambient">Ambient</SelectItem>
                  <SelectItem value="refrigerated">Refrigerated</SelectItem>
                  <SelectItem value="frozen">Frozen</SelectItem>
                  <SelectItem value="controlled_room_temp">Controlled Room Temp</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button size="sm" onClick={addMapping} disabled={!mappingForm.itemId}><Plus className="h-3.5 w-3.5" /></Button>
          </div>
          <div className="mt-2">
            <Label className="text-xs">Special Instructions</Label>
            <Input className="h-8 text-xs" value={mappingForm.specialInstructions} onChange={e => setMappingForm(f => ({ ...f, specialInstructions: e.target.value }))} placeholder="e.g. Do not freeze" />
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium">Code</th>
                <th className="text-center px-3 py-2 font-medium">Required Zone</th>
                <th className="text-left px-3 py-2 font-medium">Special Instructions</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(mappings || []).map((m: any) => (
                <tr key={m.id} className="hover:bg-gray-50">
                  <td className="px-3 py-2">{m.item_name}</td>
                  <td className="px-3 py-2 font-mono text-[10px]">{m.item_code}</td>
                  <td className="px-3 py-2 text-center"><span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${zoneTypeColor[m.required_zone_type]}`}>{zoneTypeLabel[m.required_zone_type]}</span></td>
                  <td className="px-3 py-2 text-[10px] text-muted-foreground">{m.special_instructions || "--"}</td>
                  <td className="px-3 py-2"><Button size="sm" variant="ghost" className="h-6 text-[10px] text-red-600" onClick={() => removeMapping(m.item_id)}><X className="h-3 w-3" /></Button></td>
                </tr>
              ))}
              {(mappings || []).length === 0 && <tr><td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">No item mappings configured</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "trend") {
    const selectedZone = (zones || []).find((z: any) => z.id === parseInt(trendZoneId));
    const chartData = (trendData || []).map((d: any) => ({
      time: new Date(d.logged_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
      temp: parseFloat(d.temperature_celsius),
      humidity: d.humidity_percent != null ? parseFloat(d.humidity_percent) : null,
      min: parseFloat(d.min_temp_celsius),
      max: parseFloat(d.max_temp_celsius),
    }));

    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("zones")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Temperature Trend{selectedZone ? `: ${selectedZone.zone_name}` : ""}</h2>
        </div>
        <div className="flex gap-3 items-end">
          <div className="w-48">
            <Label className="text-xs">Zone</Label>
            <Select value={trendZoneId} onValueChange={setTrendZoneId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select zone" /></SelectTrigger>
              <SelectContent>
                {(zones || []).map((z: any) => <SelectItem key={z.id} value={String(z.id)}>{z.zone_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="w-24">
            <Label className="text-xs">Period</Label>
            <Select value={trendDays} onValueChange={setTrendDays}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="7">7 days</SelectItem>
                <SelectItem value="30">30 days</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {chartData.length > 0 ? (
          <div className="border rounded-lg p-4">
            <ResponsiveContainer width="100%" height={320}>
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="time" tick={{ fontSize: 10 }} angle={-30} textAnchor="end" height={60} />
                <YAxis tick={{ fontSize: 10 }} domain={["auto", "auto"]} />
                <Tooltip contentStyle={{ fontSize: 11 }} />
                <Line type="monotone" dataKey="temp" stroke="#2563eb" strokeWidth={2} name="Temperature (°C)" dot={{ r: 2 }} />
                {selectedZone && <ReferenceLine y={parseFloat(selectedZone.min_temp_celsius)} stroke="#ef4444" strokeDasharray="5 5" label={{ value: `Min ${selectedZone.min_temp_celsius}°C`, fontSize: 10, fill: "#ef4444" }} />}
                {selectedZone && <ReferenceLine y={parseFloat(selectedZone.max_temp_celsius)} stroke="#ef4444" strokeDasharray="5 5" label={{ value: `Max ${selectedZone.max_temp_celsius}°C`, fontSize: 10, fill: "#ef4444" }} />}
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="text-center py-8 text-muted-foreground text-sm">No data for selected period</div>
        )}
      </div>
    );
  }

  if (view === "compliance") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Daily Temperature Compliance Log</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 flex gap-3 items-end">
          <div className="w-48">
            <Label className="text-xs">Zone *</Label>
            <Select value={complianceZoneId} onValueChange={setComplianceZoneId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select zone" /></SelectTrigger>
              <SelectContent>
                {(zones || []).map((z: any) => <SelectItem key={z.id} value={String(z.id)}>{z.zone_name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">Date</Label><Input type="date" className="h-8 text-xs w-36" value={complianceDate} onChange={e => setComplianceDate(e.target.value)} /></div>
          <Button size="sm" onClick={fetchCompliance}>Generate</Button>
          {complianceData && <Button size="sm" variant="outline" onClick={printCompliance}><Printer className="h-3.5 w-3.5 mr-1" />Print PDF</Button>}
        </div>
        {complianceData && (
          <div className="space-y-2">
            <div className="text-xs text-muted-foreground">
              {complianceData.zone.zone_name} | {zoneTypeLabel[complianceData.zone.zone_type]} |
              Range: {complianceData.zone.min_temp_celsius}°C – {complianceData.zone.max_temp_celsius}°C |
              {complianceData.logs.length} reading(s)
            </div>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">#</th>
                    <th className="text-left px-3 py-2 font-medium">Time</th>
                    <th className="text-right px-3 py-2 font-medium">Temp (°C)</th>
                    <th className="text-right px-3 py-2 font-medium">Humidity (%)</th>
                    <th className="text-center px-3 py-2 font-medium">Source</th>
                    <th className="text-center px-3 py-2 font-medium">Breach</th>
                    <th className="text-left px-3 py-2 font-medium">Acknowledged</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(complianceData.logs || []).map((l: any, i: number) => (
                    <tr key={l.id} className={l.is_breach ? "bg-red-50" : ""}>
                      <td className="px-3 py-2">{i + 1}</td>
                      <td className="px-3 py-2">{new Date(l.logged_at).toLocaleTimeString()}</td>
                      <td className={`px-3 py-2 text-right font-medium ${l.is_breach ? "text-red-600" : ""}`}>{parseFloat(l.temperature_celsius).toFixed(1)}</td>
                      <td className="px-3 py-2 text-right">{l.humidity_percent != null ? parseFloat(l.humidity_percent).toFixed(0) : "--"}</td>
                      <td className="px-3 py-2 text-center">{l.logged_by}</td>
                      <td className="px-3 py-2 text-center">{l.is_breach ? <AlertTriangle className="h-3.5 w-3.5 text-red-500 mx-auto" /> : <CheckCircle className="h-3.5 w-3.5 text-green-500 mx-auto" />}</td>
                      <td className="px-3 py-2 text-[10px]">{l.breach_acknowledged_by || ""}</td>
                    </tr>
                  ))}
                  {(complianceData.logs || []).length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">No readings for this date</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Cold Chain & Storage Condition Tracking</h2>
          <p className="text-xs text-muted-foreground">Monitor storage zones, temperature compliance, and cold chain integrity</p>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-3 gap-3">
          <StatCard label="Storage Zones" value={stats.total_zones} icon={<Thermometer className="h-4 w-4 text-blue-500" />} />
          <StatCard label="Breaches (24h)" value={stats.breaches_24h} icon={<AlertTriangle className="h-4 w-4 text-red-500" />} variant={parseInt(stats.breaches_24h) > 0 ? "danger" : ""} />
          <StatCard label="Readings Today" value={stats.readings_today} icon={<Activity className="h-4 w-4 text-green-500" />} />
        </div>
      )}

      {openAlerts.length > 0 && (
        <div className="border border-red-300 rounded-lg p-3 bg-red-50">
          <div className="flex items-center gap-2 mb-2">
            <AlertTriangle className="h-4 w-4 text-red-600" />
            <span className="text-xs font-semibold text-red-800">Active Cold Chain Alerts ({openAlerts.length})</span>
          </div>
          <div className="space-y-1">
            {openAlerts.slice(0, 5).map((a: any) => (
              <div key={a.id} className="flex items-center justify-between text-xs bg-white rounded px-2 py-1">
                <span>{alertTypeLabel[a.alert_type]} -- {a.zone_name} {a.temperature_logged != null ? `(${a.temperature_logged}°C)` : ""}</span>
                <span className="text-red-600 font-medium">{new Date(a.triggered_at).toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
        <button onClick={() => setView("zones")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <Thermometer className="h-5 w-5 text-blue-500" />
            <span className="text-sm font-semibold">Storage Zones</span>
          </div>
          <p className="text-xs text-muted-foreground">View all zones with current temperature status (Green/Yellow/Red)</p>
          <div className="mt-2"><span className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded">{stats?.total_zones || 0} Zones</span></div>
        </button>

        <button onClick={() => setView("logs")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <ClipboardList className="h-5 w-5 text-green-600" />
            <span className="text-sm font-semibold">Temperature Logs</span>
          </div>
          <p className="text-xs text-muted-foreground">View and log temperature readings (4x daily manual monitoring)</p>
          <div className="mt-2"><span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded">{stats?.readings_today || 0} today</span></div>
        </button>

        <button onClick={() => setView("alerts")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <Bell className="h-5 w-5 text-red-500" />
            <span className="text-sm font-semibold">Breach Alerts</span>
          </div>
          <p className="text-xs text-muted-foreground">Alert timeline with acknowledgement and resolution tracking</p>
          <div className="mt-2"><span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">{stats?.open_alerts || 0} open</span></div>
        </button>

        <button onClick={() => setView("mappings")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <Link className="h-5 w-5 text-violet-500" />
            <span className="text-sm font-semibold">Item Zone Mappings</span>
          </div>
          <p className="text-xs text-muted-foreground">Map items to required storage zone types for GRN validation</p>
          <div className="mt-2"><span className="text-[10px] bg-violet-100 text-violet-700 px-1.5 py-0.5 rounded">{stats?.mapped_items || 0} items</span></div>
        </button>

        <button onClick={() => setView("compliance")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <FileCheck className="h-5 w-5 text-amber-600" />
            <span className="text-sm font-semibold">Compliance Log</span>
          </div>
          <p className="text-xs text-muted-foreground">Print daily temperature record for CDSCO/NABH audit</p>
        </button>
      </div>

      {impactData && impactZoneId && (
        <Dialog open={true} onOpenChange={() => { setImpactData(null); setImpactZoneId(null); }}>
          <DialogContent className="max-w-2xl">
            <DialogHeader><DialogTitle>Breach Impact Assessment -- {impactData.zone.zone_name}</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="text-xs text-muted-foreground">
                Zone type: {zoneTypeLabel[impactData.zone.zone_type]} | Range: {impactData.zone.min_temp_celsius}°C – {impactData.zone.max_temp_celsius}°C
              </div>
              {impactData.recentBreaches.length > 0 && (
                <div className="border rounded p-2 bg-red-50">
                  <h4 className="text-xs font-semibold text-red-700 mb-1">Recent Breaches</h4>
                  {impactData.recentBreaches.map((b: any) => (
                    <div key={b.id} className="text-xs">{new Date(b.logged_at).toLocaleString()} -- {b.temperature_celsius}°C</div>
                  ))}
                </div>
              )}
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="text-left px-2 py-2 font-medium">Item</th>
                      <th className="text-left px-2 py-2 font-medium">Batch</th>
                      <th className="text-right px-2 py-2 font-medium">Qty</th>
                      <th className="text-left px-2 py-2 font-medium">Expiry</th>
                      <th className="text-left px-2 py-2 font-medium">Recommended Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {(impactData.affectedBatches || []).map((b: any, i: number) => (
                      <tr key={i}>
                        <td className="px-2 py-1.5">{b.item_name}</td>
                        <td className="px-2 py-1.5 font-mono text-[10px]">{b.batch_no || "--"}</td>
                        <td className="px-2 py-1.5 text-right">{b.current_qty || "--"}</td>
                        <td className="px-2 py-1.5">{b.expiry_date ? new Date(b.expiry_date).toLocaleDateString() : "--"}</td>
                        <td className="px-2 py-1.5">
                          <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${
                            b.recommended_action === "quarantine" ? "bg-amber-100 text-amber-700" : "bg-blue-100 text-blue-700"
                          }`}>{b.recommended_action === "quarantine" ? "Quarantine" : "Continue w/ Documentation"}</span>
                        </td>
                      </tr>
                    ))}
                    {(impactData.affectedBatches || []).length === 0 && <tr><td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">No affected batches found</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}



export default ColdChainTab;
