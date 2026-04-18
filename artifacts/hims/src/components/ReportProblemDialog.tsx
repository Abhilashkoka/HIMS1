import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { authFetch } from "@/lib/authFetch";
import { CheckCircle2, AlertCircle } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

type Props = { open: boolean; onOpenChange: (v: boolean) => void };

export function ReportProblemDialog({ open, onOpenChange }: Props) {
  const [form, setForm] = useState({
    maintenanceType: "breakdown",
    location: "",
    description: "",
    reportedBy: "",
    reporterContact: "",
    assetTag: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const reset = () => {
    setForm({ maintenanceType: "breakdown", location: "", description: "", reportedBy: "", reporterContact: "", assetTag: "" });
    setResult(null);
  };

  const missing: string[] = [];
  if (!form.location.trim()) missing.push("Location");
  if (!form.description.trim()) missing.push("Description");
  if (!form.reportedBy.trim()) missing.push("Your name");

  const submit = async () => {
    if (missing.length) return;
    setSubmitting(true);
    setResult(null);
    try {
      let assetId: number | null = null;
      if (form.assetTag.trim()) {
        const lookup = await authFetch(`${API}/inventory/assets?search=${encodeURIComponent(form.assetTag.trim())}&limit=1`);
        if (lookup.ok) {
          const data = await lookup.json();
          const list = Array.isArray(data) ? data : (data.assets || data.data || []);
          if (list[0]?.id) assetId = list[0].id;
        }
      }
      const r = await authFetch(`${API}/inventory/asset-maintenance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assetId,
          maintenanceType: form.maintenanceType,
          description: `${form.description}${form.assetTag && !assetId ? `\n\n[Asset tag entered: ${form.assetTag} — not matched]` : ""}`,
          location: form.location,
          reportedBy: form.reportedBy,
          reporterContact: form.reporterContact || undefined,
        }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        setResult({ ok: false, msg: body?.error || `Submission failed (HTTP ${r.status})` });
      } else {
        setResult({ ok: true, msg: `Ticket #${body?.ticket?.id ?? ""} created. The maintenance team has been notified.` });
        setTimeout(() => { onOpenChange(false); reset(); }, 1800);
      }
    } catch (e: any) {
      setResult({ ok: false, msg: e?.message || "Network error" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) reset(); }}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Report a Problem</DialogTitle>
          <DialogDescription>
            Tell us what's broken or needs attention. The maintenance team will be notified immediately.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Type of issue *</Label>
              <Select value={form.maintenanceType} onValueChange={(v) => setForm({ ...form, maintenanceType: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="breakdown">Breakdown / Not working</SelectItem>
                  <SelectItem value="preventive">Routine maintenance</SelectItem>
                  <SelectItem value="calibration">Calibration / Inaccurate</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Location *</Label>
              <Input
                placeholder="e.g. Ward 3B, Room 12"
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
              />
            </div>
          </div>

          <div>
            <Label>What's the problem? *</Label>
            <Textarea
              placeholder="Describe what's wrong. Include any error codes, smells, leaks, sounds, etc."
              rows={4}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>

          <div>
            <Label>Equipment tag / serial (optional)</Label>
            <Input
              placeholder="If known — leave blank for general facility issues"
              value={form.assetTag}
              onChange={(e) => setForm({ ...form, assetTag: e.target.value })}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Your name *</Label>
              <Input
                placeholder="Reporter name"
                value={form.reportedBy}
                onChange={(e) => setForm({ ...form, reportedBy: e.target.value })}
              />
            </div>
            <div>
              <Label>Contact (extension / phone)</Label>
              <Input
                placeholder="So we can call back"
                value={form.reporterContact}
                onChange={(e) => setForm({ ...form, reporterContact: e.target.value })}
              />
            </div>
          </div>

          {result && (
            <div className={`flex items-start gap-2 text-sm p-3 rounded-md ${result.ok ? "bg-green-50 text-green-800 border border-green-200" : "bg-red-50 text-red-800 border border-red-200"}`}>
              {result.ok ? <CheckCircle2 className="h-4 w-4 mt-0.5 flex-shrink-0" /> : <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />}
              <span>{result.msg}</span>
            </div>
          )}
        </div>

        <DialogFooter className="flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          {missing.length > 0 ? (
            <span className="text-xs text-amber-700">Missing: {missing.join(", ")}</span>
          ) : <span />}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>Cancel</Button>
            <Button onClick={submit} disabled={submitting || missing.length > 0}>
              {submitting ? "Submitting…" : "Submit Request"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
