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
import { Tags, Plus, Trash2, Pencil, Check, X } from "lucide-react";
import { Link } from "wouter";

const API = import.meta.env.VITE_API_URL || "/api";

interface Mapping {
  id: number;
  org_id: number;
  phrase: string;
  category: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

interface ListResponse {
  rows: Mapping[];
  builtinCategories: readonly string[];
}

function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  return authFetch(`${API}${url}`, init).then(async (r) => {
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${r.status})`);
    }
    return r.json();
  });
}

export default function CancellationMappings() {
  const { toast } = useToast();
  const qc = useQueryClient();

  const listQuery = useQuery<ListResponse>({
    queryKey: ["cancellation-mappings"],
    queryFn: () => jsonFetch<ListResponse>("/public-api/cancellation-mappings"),
  });

  const [phrase, setPhrase] = useState("");
  const [category, setCategory] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [editPhrase, setEditPhrase] = useState("");
  const [editCategory, setEditCategory] = useState("");

  const [previewReason, setPreviewReason] = useState("");
  const [previewResult, setPreviewResult] = useState<
    | { source: "mapping"; matchedPhrase: string; category: string }
    | { source: "builtin"; category: string }
    | null
  >(null);
  const preview = useMutation({
    mutationFn: (reason: string) =>
      jsonFetch<
        | { source: "mapping"; matchedPhrase: string; category: string }
        | { source: "builtin"; category: string }
      >("/public-api/cancellation-mappings/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      }),
    onSuccess: (r) => setPreviewResult(r),
    onError: (e: Error) => {
      setPreviewResult(null);
      toast({
        title: "Could not preview",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  const create = useMutation({
    mutationFn: () =>
      jsonFetch<Mapping>("/public-api/cancellation-mappings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phrase, category }),
      }),
    onSuccess: () => {
      toast({ title: "Mapping added" });
      setPhrase("");
      setCategory("");
      qc.invalidateQueries({ queryKey: ["cancellation-mappings"] });
    },
    onError: (e: Error) =>
      toast({ title: "Could not add", description: e.message, variant: "destructive" }),
  });

  const update = useMutation({
    mutationFn: (vars: { id: number; phrase: string; category: string }) =>
      jsonFetch<Mapping>(`/public-api/cancellation-mappings/${vars.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phrase: vars.phrase, category: vars.category }),
      }),
    onSuccess: () => {
      toast({ title: "Mapping updated" });
      setEditId(null);
      qc.invalidateQueries({ queryKey: ["cancellation-mappings"] });
    },
    onError: (e: Error) =>
      toast({ title: "Could not update", description: e.message, variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: (id: number) =>
      jsonFetch<{ ok: true }>(`/public-api/cancellation-mappings/${id}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      toast({ title: "Mapping removed" });
      qc.invalidateQueries({ queryKey: ["cancellation-mappings"] });
    },
    onError: (e: Error) =>
      toast({ title: "Could not remove", description: e.message, variant: "destructive" }),
  });

  const rows = listQuery.data?.rows ?? [];
  const builtins = listQuery.data?.builtinCategories ?? [];

  return (
    <div className="p-8 max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <Tags className="h-6 w-6" /> Cancellation phrase mappings
        </h1>
        <p className="text-muted-foreground">
          Map operator phrases used in bill cancellation reasons to friendlier
          categories. The category is sent on the{" "}
          <code>billing.cancelled</code> webhook payload as{" "}
          <code>cancellationCategory</code>. Changes take effect on the next
          cancellation — no deploy needed.
        </p>
        <p className="text-xs text-muted-foreground mt-2">
          See also:{" "}
          <Link href="/admin/webhooks" className="underline">
            Webhook subscriptions
          </Link>
          .
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Built-in categories</CardTitle>
          <CardDescription>
            These are always available as a fallback when no phrase mapping
            matches. Custom categories you invent below are also accepted.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-1">
            {builtins.map((c) => (
              <Badge key={c} variant="secondary" className="text-xs">
                {c}
              </Badge>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Add mapping</CardTitle>
          <CardDescription>
            Phrase is matched as a case-insensitive substring of the cancel
            reason. Longer phrases win over shorter ones. Category must be
            lowercase letters, digits, <code>_</code> or <code>-</code> (e.g.{" "}
            <code>re_billed</code>, <code>wrong_dept</code>).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Operator phrase</Label>
              <Input
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
                placeholder='e.g. "re-billed" or "PT walked out"'
                data-testid="input-mapping-phrase"
              />
            </div>
            <div className="space-y-2">
              <Label>Category</Label>
              <Input
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="e.g. re_billed"
                data-testid="input-mapping-category"
              />
            </div>
          </div>
          <Button
            onClick={() => create.mutate()}
            disabled={create.isPending || !phrase.trim() || !category.trim()}
            data-testid="button-add-mapping"
          >
            <Plus className="h-4 w-4 mr-1" />
            {create.isPending ? "Adding…" : "Add mapping"}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Test a reason</CardTitle>
          <CardDescription>
            Paste a real cancel reason to see which mapping (or built-in
            fallback) would win. Uses the exact same matching as the live
            <code> billing.cancelled</code> webhook.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label>Cancel reason</Label>
            <Input
              value={previewReason}
              onChange={(e) => setPreviewReason(e.target.value)}
              placeholder='e.g. "Patient walked out before billing"'
              data-testid="input-preview-reason"
              onKeyDown={(e) => {
                if (e.key === "Enter" && previewReason.trim()) {
                  preview.mutate(previewReason);
                }
              }}
            />
          </div>
          <Button
            onClick={() => preview.mutate(previewReason)}
            disabled={preview.isPending || !previewReason.trim()}
            data-testid="button-preview-mapping"
          >
            {preview.isPending ? "Checking…" : "Preview category"}
          </Button>
          {previewResult && (
            <div
              className="rounded-md border p-3 text-sm space-y-1"
              data-testid="preview-result"
            >
              {previewResult.source === "mapping" ? (
                <>
                  <div>
                    Matched mapping phrase{" "}
                    <span className="font-mono text-xs bg-muted px-1 py-0.5 rounded">
                      {previewResult.matchedPhrase}
                    </span>
                  </div>
                  <div>
                    Webhook would send category{" "}
                    <Badge variant="default" data-testid="preview-category">
                      {previewResult.category}
                    </Badge>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    No mapping matched — would fall back to the built-in
                    keyword categoriser.
                  </div>
                  <div>
                    Webhook would send category{" "}
                    <Badge variant="secondary" data-testid="preview-category">
                      {previewResult.category}
                    </Badge>
                  </div>
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Active mappings</CardTitle>
          <CardDescription>
            {listQuery.isLoading
              ? "Loading…"
              : `${rows.length} mapping${rows.length === 1 ? "" : "s"}.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {rows.length === 0 && !listQuery.isLoading ? (
            <p className="text-sm text-muted-foreground text-center py-8">
              No mappings yet. Cancel reasons fall back to the built-in
              keyword matcher.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">Phrase</th>
                    <th className="text-left font-medium px-4 py-2">Category</th>
                    <th className="text-right font-medium px-4 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => {
                    const editing = editId === m.id;
                    return (
                      <tr
                        key={m.id}
                        className="border-t"
                        data-testid={`row-mapping-${m.id}`}
                      >
                        <td className="px-4 py-2">
                          {editing ? (
                            <Input
                              value={editPhrase}
                              onChange={(e) => setEditPhrase(e.target.value)}
                              data-testid={`input-edit-phrase-${m.id}`}
                            />
                          ) : (
                            <span className="font-mono text-xs">{m.phrase}</span>
                          )}
                        </td>
                        <td className="px-4 py-2">
                          {editing ? (
                            <Input
                              value={editCategory}
                              onChange={(e) => setEditCategory(e.target.value)}
                              data-testid={`input-edit-category-${m.id}`}
                            />
                          ) : (
                            <Badge variant="outline" className="text-xs">
                              {m.category}
                            </Badge>
                          )}
                        </td>
                        <td className="px-4 py-2 text-right whitespace-nowrap">
                          {editing ? (
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  update.mutate({
                                    id: m.id,
                                    phrase: editPhrase,
                                    category: editCategory,
                                  })
                                }
                                disabled={update.isPending}
                                data-testid={`button-save-mapping-${m.id}`}
                              >
                                <Check className="h-4 w-4" />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setEditId(null)}
                                data-testid={`button-cancel-mapping-${m.id}`}
                              >
                                <X className="h-4 w-4" />
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setEditId(m.id);
                                  setEditPhrase(m.phrase);
                                  setEditCategory(m.category);
                                }}
                                data-testid={`button-edit-mapping-${m.id}`}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  if (
                                    window.confirm(
                                      `Remove mapping "${m.phrase}" → ${m.category}?`,
                                    )
                                  ) {
                                    remove.mutate(m.id);
                                  }
                                }}
                                disabled={remove.isPending}
                                data-testid={`button-delete-mapping-${m.id}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
