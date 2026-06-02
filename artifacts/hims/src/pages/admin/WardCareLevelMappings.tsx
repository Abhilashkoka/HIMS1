import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { useToast } from "@/hooks/use-toast";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Stethoscope,
  Plus,
  Trash2,
  Pencil,
  Check,
  X,
  Inbox,
  ArrowLeft,
} from "lucide-react";
import { Link } from "wouter";

const API = import.meta.env.VITE_API_URL || "/api";

interface Mapping {
  id: number;
  org_id: number;
  pattern: string;
  care_level: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

interface ListResponse {
  rows: Mapping[];
  builtinCareLevels: readonly string[];
}

type PreviewResult =
  | { source: "mapping"; matchedPattern: string; careLevel: string }
  | { source: "builtin"; careLevel: string | null };

// Custom care levels (admin-invented slugs) are allowed alongside the
// built-ins. We surface the built-ins as a dropdown plus a "custom" escape
// hatch so most admins pick from the controlled vocabulary partners already
// understand, while still being able to define their own tier when needed.
const CUSTOM = "__custom__";

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(`${API}${path}`, init);
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const msg =
      (body as { error?: string } | null)?.error ||
      `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return body as T;
}

export default function WardCareLevelMappings() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [pattern, setPattern] = useState("");
  const [careLevelChoice, setCareLevelChoice] = useState("");
  const [customCareLevel, setCustomCareLevel] = useState("");

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editPattern, setEditPattern] = useState("");
  const [editCareLevel, setEditCareLevel] = useState("");

  const [previewWard, setPreviewWard] = useState("");
  const [preview, setPreview] = useState<PreviewResult | null>(null);

  const listQuery = useQuery({
    queryKey: ["ward-care-level-mappings"],
    queryFn: () =>
      jsonFetch<ListResponse>("/public-api/ward-care-level-mappings"),
  });

  const builtinCareLevels = listQuery.data?.builtinCareLevels ?? [];
  const rows = listQuery.data?.rows ?? [];

  const resolvedNewCareLevel =
    careLevelChoice === CUSTOM
      ? customCareLevel.trim().toLowerCase()
      : careLevelChoice;

  const createMut = useMutation({
    mutationFn: () =>
      jsonFetch<Mapping>("/public-api/ward-care-level-mappings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pattern: pattern.trim(),
          careLevel: resolvedNewCareLevel,
        }),
      }),
    onSuccess: () => {
      toast({ title: "Mapping added" });
      setPattern("");
      setCareLevelChoice("");
      setCustomCareLevel("");
      qc.invalidateQueries({ queryKey: ["ward-care-level-mappings"] });
    },
    onError: (e: Error) => {
      toast({ title: "Could not add mapping", description: e.message, variant: "destructive" });
    },
  });

  const updateMut = useMutation({
    mutationFn: (vars: { id: number; pattern: string; careLevel: string }) =>
      jsonFetch<Mapping>(`/public-api/ward-care-level-mappings/${vars.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pattern: vars.pattern.trim(),
          careLevel: vars.careLevel.trim().toLowerCase(),
        }),
      }),
    onSuccess: () => {
      toast({ title: "Mapping updated" });
      setEditingId(null);
      qc.invalidateQueries({ queryKey: ["ward-care-level-mappings"] });
    },
    onError: (e: Error) => {
      toast({ title: "Could not update mapping", description: e.message, variant: "destructive" });
    },
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) =>
      jsonFetch<{ ok: true }>(`/public-api/ward-care-level-mappings/${id}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      toast({ title: "Mapping deleted" });
      qc.invalidateQueries({ queryKey: ["ward-care-level-mappings"] });
    },
    onError: (e: Error) => {
      toast({ title: "Could not delete mapping", description: e.message, variant: "destructive" });
    },
  });

  const previewMut = useMutation({
    mutationFn: (wardName: string) =>
      jsonFetch<PreviewResult>("/public-api/ward-care-level-mappings/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wardName }),
      }),
    onSuccess: (result) => setPreview(result),
    onError: (e: Error) => {
      setPreview(null);
      toast({ title: "Preview failed", description: e.message, variant: "destructive" });
    },
  });

  const canCreate =
    pattern.trim().length > 0 && resolvedNewCareLevel.length > 0 && !createMut.isPending;

  function startEdit(m: Mapping) {
    setEditingId(m.id);
    setEditPattern(m.pattern);
    setEditCareLevel(m.care_level);
  }

  return (
    <div className="container mx-auto py-6 space-y-6 max-w-4xl" data-testid="ward-care-level-mappings-page">
      <div className="flex items-center gap-2">
        <Link href="/admin/webhooks">
          <Button variant="ghost" size="sm" data-testid="link-back-webhooks">
            <ArrowLeft className="h-4 w-4 mr-1" /> Webhooks
          </Button>
        </Link>
      </div>

      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <Stethoscope className="h-6 w-6" /> Ward → Care-level mappings
        </h1>
        <p className="text-muted-foreground mt-1">
          The <code>oldCareLevel</code> / <code>newCareLevel</code> fields on the{" "}
          <code>admission.transferred</code> webhook are derived from each bed's
          ward name. The built-in matcher only recognises{" "}
          {builtinCareLevels.map((l) => (
            <Badge key={l} variant="secondary" className="mx-0.5">
              {l}
            </Badge>
          ))}
          . If your wards use other names (e.g. "Critical Care", "Step-Down
          Unit"), map them here so transfers classify correctly. Changes take
          effect on the next transfer — no deploy needed.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Plus className="h-4 w-4" /> Add a mapping
          </CardTitle>
          <CardDescription>
            A ward name that contains the pattern (case-insensitive) maps to the
            chosen care level. When more than one pattern matches, the longest
            wins.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="pattern">Ward name contains</Label>
              <Input
                id="pattern"
                placeholder="e.g. Critical Care"
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                data-testid="input-pattern"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="care-level">Care level</Label>
              <Select value={careLevelChoice} onValueChange={setCareLevelChoice}>
                <SelectTrigger id="care-level" data-testid="select-care-level">
                  <SelectValue placeholder="Choose a care level" />
                </SelectTrigger>
                <SelectContent>
                  {builtinCareLevels.map((l) => (
                    <SelectItem key={l} value={l} data-testid={`option-care-level-${l}`}>
                      {l}
                    </SelectItem>
                  ))}
                  <SelectItem value={CUSTOM} data-testid="option-care-level-custom">
                    Custom…
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {careLevelChoice === CUSTOM ? (
            <div className="space-y-1.5">
              <Label htmlFor="custom-care-level">Custom care-level slug</Label>
              <Input
                id="custom-care-level"
                placeholder="e.g. step_down"
                value={customCareLevel}
                onChange={(e) => setCustomCareLevel(e.target.value)}
                data-testid="input-custom-care-level"
              />
              <p className="text-xs text-muted-foreground">
                Lowercase letters, digits, <code>_</code> or <code>-</code> (max
                64 chars). Partners should treat unknown values as{" "}
                <code>general</code>.
              </p>
            </div>
          ) : null}
          <Button
            onClick={() => createMut.mutate()}
            disabled={!canCreate}
            data-testid="button-add-mapping"
          >
            <Plus className="h-4 w-4 mr-1" /> Add mapping
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Test a ward name</CardTitle>
          <CardDescription>
            Run the exact lookup a transfer would use and see which mapping (or
            the built-in matcher) wins.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <Input
              placeholder="e.g. Critical Care Unit"
              value={previewWard}
              onChange={(e) => setPreviewWard(e.target.value)}
              data-testid="input-preview-ward"
            />
            <Button
              variant="outline"
              onClick={() => previewMut.mutate(previewWard.trim())}
              disabled={previewWard.trim().length === 0 || previewMut.isPending}
              data-testid="button-preview"
            >
              Test
            </Button>
          </div>
          {preview ? (
            <div className="text-sm" data-testid="preview-result">
              {preview.source === "mapping" ? (
                <span>
                  Matched your mapping{" "}
                  <Badge variant="outline">{preview.matchedPattern}</Badge> →{" "}
                  <Badge>{preview.careLevel}</Badge>
                </span>
              ) : (
                <span>
                  No mapping matched. Built-in matcher →{" "}
                  <Badge variant="secondary">
                    {preview.careLevel ?? "null (bed-less)"}
                  </Badge>
                </span>
              )}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Active mappings</CardTitle>
          <CardDescription>
            {rows.length} mapping{rows.length === 1 ? "" : "s"}. These are
            consulted before the built-in keyword matcher.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {listQuery.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground" data-testid="empty-mappings">
              <Inbox className="h-8 w-8 mb-2" />
              <p className="text-sm">
                No custom mappings yet. Transfers use the built-in matcher until
                you add one.
              </p>
            </div>
          ) : (
            <div className="divide-y">
              {rows.map((m) => (
                <div
                  key={m.id}
                  className="flex items-center gap-3 py-2.5"
                  data-testid={`mapping-row-${m.id}`}
                >
                  {editingId === m.id ? (
                    <>
                      <Input
                        value={editPattern}
                        onChange={(e) => setEditPattern(e.target.value)}
                        className="flex-1"
                        data-testid={`input-edit-pattern-${m.id}`}
                      />
                      <Input
                        value={editCareLevel}
                        onChange={(e) => setEditCareLevel(e.target.value)}
                        className="w-40"
                        data-testid={`input-edit-care-level-${m.id}`}
                      />
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() =>
                          updateMut.mutate({
                            id: m.id,
                            pattern: editPattern,
                            careLevel: editCareLevel,
                          })
                        }
                        disabled={updateMut.isPending}
                        data-testid={`button-save-${m.id}`}
                      >
                        <Check className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => setEditingId(null)}
                        data-testid={`button-cancel-edit-${m.id}`}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="flex-1 font-medium" data-testid={`text-pattern-${m.id}`}>
                        {m.pattern}
                      </span>
                      <Badge variant="secondary" data-testid={`text-care-level-${m.id}`}>
                        {m.care_level}
                      </Badge>
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => startEdit(m)}
                        data-testid={`button-edit-${m.id}`}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => deleteMut.mutate(m.id)}
                        disabled={deleteMut.isPending}
                        data-testid={`button-delete-${m.id}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
