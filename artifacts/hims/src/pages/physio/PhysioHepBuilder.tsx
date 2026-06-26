/**
 * PhysioHepBuilder — Task #1009.
 *
 * Two-column composer for a Home Exercise Programme (HEP).
 *  • Left  — searchable Exercise Library catalog. Click "Add" to push
 *            into the working list with default sets/reps from the
 *            library row.
 *  • Right — selected exercises with true drag-and-drop ordering
 *            (pointer + keyboard via @dnd-kit/sortable), inline dosage
 *            editor, therapist notes, plus an HEP header (name,
 *            frequency, validity, instructions). Up/down arrow buttons
 *            remain as a keyboard fallback for screen-reader users.
 *  • Top   — AI suggestions card that calls the existing
 *            `physioApi.ai("suggestHepExercises")` endpoint with the
 *            episode context and renders quick-add chips.
 *
 * The page powers two routes:
 *   /physio/episodes/:episodeId/hep/new       — create
 *   /physio/episodes/:episodeId/hep/:hepId    — edit existing draft
 *
 * Saving uses the existing `createHep` (which also accepts an
 * `exercises` array) or `updateHep` for edits. After save, the
 * therapist can mark sent — which mints a portal token shown inline
 * with copy-to-clipboard so it can be sent over WhatsApp/SMS by the
 * existing communication channels (delivery itself is out of scope).
 */
import { useEffect, useMemo, useState } from "react";
import { useParams, useLocation } from "wouter";
import {
  ArrowLeft, Save, Send, Sparkles, Search, ClipboardCopy, Activity, FileText,
} from "lucide-react";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  arrayMove,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  describePhysioSaveError,
  physioApi,
  type PhysioExerciseLibrary,
  type PhysioHep,
  type PhysioHepExercise,
  type PhysioHepComplianceLog,
  type HepDeliveryLogEntry,
} from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { ExerciseCard, type DragHandleProps } from "./components/ExerciseCard";
import { HepComplianceBar } from "./components/HepComplianceBar";

interface DraftExercise {
  /** Local UI id; stable across reorders. */
  uid: string;
  exerciseLibraryId: number | null;
  exerciseName: string;
  description?: string | null;
  sets: number | null;
  reps: number | null;
  holdSeconds: number | null;
  frequencyPerDay: number | null;
  restBetweenSets: number | null;
  bodyPosition: string | null;
  equipmentNeeded: string | null;
  imageUrl: string | null;
  videoUrl: string | null;
  therapistNotes: string | null;
  painLimit: number | null;
}

let _uid = 0;
const nextUid = () => `dx-${Date.now()}-${++_uid}`;

function fromLibrary(ex: PhysioExerciseLibrary): DraftExercise {
  return {
    uid: nextUid(),
    exerciseLibraryId: ex.id,
    exerciseName: ex.exerciseName,
    description: ex.instructions ?? null,
    sets: 3,
    reps: 10,
    holdSeconds: null,
    frequencyPerDay: 1,
    restBetweenSets: 30,
    bodyPosition: ex.startingPosition ?? null,
    equipmentNeeded: ex.equipment ?? null,
    imageUrl: ex.imageUrl ?? null,
    videoUrl: ex.videoUrl ?? null,
    therapistNotes: null,
    painLimit: null,
  };
}

function fromHepExercise(e: PhysioHepExercise): DraftExercise {
  return {
    uid: nextUid(),
    exerciseLibraryId: e.exerciseLibraryId,
    exerciseName: e.exerciseName,
    description: e.description,
    sets: e.sets,
    reps: e.reps,
    holdSeconds: e.holdSeconds,
    frequencyPerDay: e.frequencyPerDay,
    restBetweenSets: e.restBetweenSets,
    bodyPosition: e.bodyPosition,
    equipmentNeeded: e.equipmentNeeded,
    imageUrl: e.imageUrl,
    videoUrl: e.videoUrl,
    therapistNotes: e.therapistNotes,
    painLimit: e.painLimit,
  };
}

function toHepExercise(d: DraftExercise, displayOrder: number): PhysioHepExercise {
  // Used only for ExerciseCard rendering (variant="prescribed"); the
  // server-side payload is built separately from the same draft.
  return {
    id: -displayOrder, // negative dummy id to avoid collisions
    hepId: 0,
    exerciseLibraryId: d.exerciseLibraryId,
    exerciseName: d.exerciseName,
    description: d.description ?? null,
    sets: d.sets,
    reps: d.reps,
    holdSeconds: d.holdSeconds,
    frequencyPerDay: d.frequencyPerDay,
    restBetweenSets: d.restBetweenSets,
    bodyPosition: d.bodyPosition,
    equipmentNeeded: d.equipmentNeeded,
    imageUrl: d.imageUrl,
    videoUrl: d.videoUrl,
    therapistNotes: d.therapistNotes,
    painLimit: d.painLimit,
    displayOrder,
    createdAt: new Date().toISOString(),
  };
}

interface AiSuggestion {
  exerciseName: string;
  bodyRegion?: string;
  exerciseType?: string;
  rationale?: string;
  sets?: number;
  reps?: number;
  holdSeconds?: number;
  frequencyPerDay?: number;
}

export default function PhysioHepBuilder() {
  const params = useParams<{ episodeId: string; hepId?: string }>();
  const episodeId = Number(params.episodeId);
  const hepIdParam = params.hepId ? Number(params.hepId) : null;
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [hep, setHep] = useState<PhysioHep | null>(null);
  const [hepName, setHepName] = useState("");
  const [overallFrequency, setOverallFrequency] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [specialInstructions, setSpecialInstructions] = useState("");

  const [drafts, setDrafts] = useState<DraftExercise[]>([]);
  const [library, setLibrary] = useState<PhysioExerciseLibrary[]>([]);
  const [libQ, setLibQ] = useState("");
  const [libRegion, setLibRegion] = useState<string>("all");
  const [libLoading, setLibLoading] = useState(true);
  const [recentLogs, setRecentLogs] = useState<PhysioHepComplianceLog[]>([]);
  const [deliveries, setDeliveries] = useState<HepDeliveryLogEntry[]>([]);

  const [aiBusy, setAiBusy] = useState(false);
  const [aiSuggestions, setAiSuggestions] = useState<AiSuggestion[]>([]);
  const [aiNote, setAiNote] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);

  // ── Initial load ──────────────────────────────────────────────
  useEffect(() => {
    (async () => {
      try {
        if (hepIdParam) {
          const existing = await physioApi.getHep(hepIdParam);
          setHep(existing);
          setHepName(existing.hepName ?? "");
          setOverallFrequency(existing.overallFrequency ?? "");
          setValidUntil(existing.validUntil ?? "");
          setSpecialInstructions(existing.specialInstructions ?? "");
          setDrafts(existing.exercises.map(fromHepExercise));
          try {
            const c = await physioApi.listHepCompliance(existing.id);
            setRecentLogs(c.logs);
          } catch {
            /* ignore */
          }
          void reloadDeliveries(existing.id);
        }
      } catch (e) {
        toast({ title: "Could not load HEP", description: (e as Error).message, variant: "destructive" });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hepIdParam]);

  // ── Library fetch ─────────────────────────────────────────────
  const reloadLibrary = async () => {
    setLibLoading(true);
    try {
      const r = await physioApi.listLibraryExercises({
        q: libQ || undefined,
        bodyRegion: libRegion !== "all" ? libRegion : undefined,
      });
      setLibrary(r.exercises);
    } catch (e) {
      toast({ title: "Library unavailable", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLibLoading(false);
    }
  };
  useEffect(() => { void reloadLibrary(); /* eslint-disable-next-line */ }, []);

  const previewExercises = useMemo(
    () => drafts.map((d, i) => toHepExercise(d, i + 1)),
    [drafts],
  );

  // ── Actions ───────────────────────────────────────────────────
  const addFromLibrary = (ex: PhysioExerciseLibrary) => {
    setDrafts((prev) => [...prev, fromLibrary(ex)]);
  };

  const addCustom = () => {
    setDrafts((prev) => [
      ...prev,
      {
        uid: nextUid(),
        exerciseLibraryId: null,
        exerciseName: "Custom exercise",
        description: null,
        sets: 3,
        reps: 10,
        holdSeconds: null,
        frequencyPerDay: 1,
        restBetweenSets: 30,
        bodyPosition: null,
        equipmentNeeded: null,
        imageUrl: null,
        videoUrl: null,
        therapistNotes: null,
        painLimit: null,
      },
    ]);
  };

  const move = (uid: string, dir: -1 | 1) => {
    setDrafts((prev) => {
      const idx = prev.findIndex((d) => d.uid === uid);
      if (idx < 0) return prev;
      const swap = idx + dir;
      if (swap < 0 || swap >= prev.length) return prev;
      const next = prev.slice();
      [next[idx], next[swap]] = [next[swap], next[idx]];
      return next;
    });
  };

  /**
   * Reorder a draft from one index to another. Used by the @dnd-kit
   * pointer/keyboard drag handlers; up/down arrows still use `move()`.
   */
  const reorderTo = (fromIndex: number, toIndex: number) => {
    setDrafts((prev) => {
      if (
        fromIndex < 0 || toIndex < 0 ||
        fromIndex >= prev.length || toIndex >= prev.length ||
        fromIndex === toIndex
      ) {
        return prev;
      }
      return arrayMove(prev, fromIndex, toIndex);
    });
  };

  const remove = (uid: string) => setDrafts((prev) => prev.filter((d) => d.uid !== uid));

  const patch = (uid: string, partial: Partial<DraftExercise>) =>
    setDrafts((prev) => prev.map((d) => (d.uid === uid ? { ...d, ...partial } : d)));

  const requestAi = async () => {
    setAiBusy(true);
    setAiNote(null);
    try {
      const r = await physioApi.ai<{ suggestions: AiSuggestion[]; rationale?: string }>(
        "suggestHepExercises",
        { episodeId, currentExercises: drafts.map((d) => d.exerciseName) },
      );
      const s = r?.data?.suggestions;
      setAiSuggestions(Array.isArray(s) ? s : []);
      setAiNote(r?.data?.rationale ?? null);
    } catch (e) {
      toast({ title: "AI suggestions unavailable", description: (e as Error).message, variant: "destructive" });
    } finally {
      setAiBusy(false);
    }
  };

  const acceptAiSuggestion = (s: AiSuggestion) => {
    setDrafts((prev) => [
      ...prev,
      {
        uid: nextUid(),
        exerciseLibraryId: null,
        exerciseName: s.exerciseName,
        description: s.rationale ?? null,
        sets: s.sets ?? 3,
        reps: s.reps ?? 10,
        holdSeconds: s.holdSeconds ?? null,
        frequencyPerDay: s.frequencyPerDay ?? 1,
        restBetweenSets: 30,
        bodyPosition: null,
        equipmentNeeded: null,
        imageUrl: null,
        videoUrl: null,
        therapistNotes: s.rationale ?? null,
        painLimit: null,
      },
    ]);
  };

  const buildPayload = (): Record<string, unknown> => ({
    episodeId,
    hepName: hepName.trim() || `HEP — Episode ${episodeId}`,
    overallFrequency: overallFrequency || null,
    validUntil: validUntil || null,
    specialInstructions: specialInstructions || null,
    exercises: drafts.map((d, i) => ({
      exerciseLibraryId: d.exerciseLibraryId,
      exerciseName: d.exerciseName,
      description: d.description ?? null,
      sets: d.sets,
      reps: d.reps,
      holdSeconds: d.holdSeconds,
      frequencyPerDay: d.frequencyPerDay,
      restBetweenSets: d.restBetweenSets,
      bodyPosition: d.bodyPosition,
      equipmentNeeded: d.equipmentNeeded,
      imageUrl: d.imageUrl,
      videoUrl: d.videoUrl,
      therapistNotes: d.therapistNotes,
      painLimit: d.painLimit,
      displayOrder: i + 1,
    })),
  });

  // Task #1108 — refresh the dispatch audit trail for the loaded HEP.
  // Best-effort: the history is a confirmation aid, so a fetch failure
  // never blocks the builder (we just leave the previous list shown).
  const reloadDeliveries = async (id: number) => {
    try {
      const r = await physioApi.listHepDeliveries(id);
      setDeliveries(r.deliveries);
    } catch {
      /* ignore */
    }
  };

  // A draft can be edited in place (no version bump) only while it is
  // an existing, active HEP that hasn't been sent to the patient yet.
  // Brand-new HEPs and already-sent ones always go through the create
  // endpoint, which mints a fresh version.
  const canEditInPlace = Boolean(hep && hep.hepStatus === "active" && !hep.sentToPatient);

  // ── Save draft (in-place PUT, no version bump) ────────────────
  const save = async (): Promise<PhysioHep | null> => {
    if (drafts.length === 0) {
      toast({ title: "Add at least one exercise", variant: "destructive" });
      return null;
    }
    // Falls back to creating a new version when there is nothing to
    // edit in place (new HEP, superseded, or already sent).
    if (!hep || !canEditInPlace) {
      return publish("Save failed");
    }
    setSaving(true);
    try {
      // The PUT /hep/:id schema is strict and only accepts header
      // fields + the optional `exercises` array — `episodeId` is a
      // create-only field, so strip it or the request 400s.
      const { episodeId: _omit, ...payload } = buildPayload();
      void _omit;
      // In-place edit: replaces the header + exercise list on the
      // same row, keeping the version number unchanged.
      const result = await physioApi.updateHep(hep.id, payload);
      setHep((prev) => (prev ? { ...prev, ...result } : result));
      toast({ title: `Draft saved (v${result.hepVersion} unchanged)` });
      return result;
    } catch (e) {
      toast({ title: "Save failed", description: describePhysioSaveError(e), variant: "destructive" });
      return null;
    } finally {
      setSaving(false);
    }
  };

  // ── Publish new version (POST, supersedes the active version) ──
  const publish = async (failTitle = "Publish failed"): Promise<PhysioHep | null> => {
    if (drafts.length === 0) {
      toast({ title: "Add at least one exercise", variant: "destructive" });
      return null;
    }
    setSaving(true);
    try {
      const payload = buildPayload();
      // The create endpoint atomically supersedes the previous active
      // version, so this produces a fresh row with a bumped
      // `hepVersion`. We then redirect to the new id so subsequent
      // "Send" actions target the latest one.
      const result = await physioApi.createHep(payload);
      setHep(result);
      toast({
        title: hep ? `Published HEP v${result.hepVersion}` : "HEP created",
      });
      setLocation(`/physio/episodes/${episodeId}/hep/${result.id}`, { replace: true });
      return result;
    } catch (e) {
      toast({ title: failTitle, description: describePhysioSaveError(e), variant: "destructive" });
      return null;
    } finally {
      setSaving(false);
    }
  };

  const send = async (mode: "send" | "resend" = "send") => {
    let target = hep;
    // For a resend the row is already persisted and sent; just re-fire
    // the link. Otherwise persist the current drafts first: an unsent,
    // active HEP edits in place (no version bump); anything else mints
    // a new version via the create endpoint.
    if (mode !== "resend") {
      if (!target) {
        target = await publish();
      } else if (canEditInPlace) {
        target = await save();
      }
      if (!target) return;
    }
    if (!target) return;
    setSending(true);
    try {
      const updated = await physioApi.sendHep(target.id);
      setHep(updated);
      // Reflect the new dispatch attempt(s) in the history immediately.
      void reloadDeliveries(target.id);
      const sentChannel = updated.delivery?.sentChannel ?? null;
      if (sentChannel) {
        toast({
          title:
            mode === "resend"
              ? `Patient link resent over ${sentChannel === "whatsapp" ? "WhatsApp" : "SMS"}`
              : `Patient link sent over ${sentChannel === "whatsapp" ? "WhatsApp" : "SMS"}`,
        });
      } else {
        // Provider/consent prevented a real send. Still surface the
        // chip below so the therapist can hand-deliver.
        const attempts = updated.delivery?.attempts ?? [];
        const phoneIssue = attempts.find(
          (a) => a.skipped === "no_phone" || a.skipped === "invalid_phone",
        );
        if (phoneIssue) {
          // The patient's phone is missing or doesn't look like a real
          // number, so we never reached the provider. Point the therapist
          // straight at the fix instead of a cryptic provider error.
          toast({
            title: "Patient phone missing — update the patient record",
            description:
              phoneIssue.skipped === "invalid_phone"
                ? "This patient's phone number doesn't look valid. Fix it on the patient record, then resend the link."
                : "There's no phone number on file for this patient. Add one to the patient record, then resend the link.",
            variant: "destructive",
          });
        } else {
          const reasons = attempts
            .map((a) => a.error)
            .filter((s): s is string => Boolean(s));
          toast({
            title: "HEP marked sent — couldn't auto-deliver the link",
            description: reasons[0] ?? "Share the link from the chip below with the patient.",
            variant: "destructive",
          });
        }
      }
    } catch (e) {
      toast({ title: "Send failed", description: describePhysioSaveError(e), variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto" data-testid="page-physio-hep-builder">
      <PhysioSubNav />
      <div className="flex items-center gap-2 mb-4">
        <Button variant="ghost" size="sm" onClick={() => setLocation(`/physio/episodes/${episodeId}`)}>
          <ArrowLeft className="h-4 w-4 mr-1" /> Back to episode
        </Button>
        <Activity className="h-5 w-5 text-emerald-600" />
        <h1 className="text-xl font-semibold">
          {hep ? `HEP v${hep.hepVersion}` : "New HEP"}
        </h1>
        {hep && (
          <Badge variant="outline" className="capitalize">{hep.hepStatus}</Badge>
        )}
      </div>

      {hep && recentLogs.length > 0 && (
        <div className="rounded-md border bg-card p-3 mb-4">
          <HepComplianceBar logs={recentLogs} days={7} testId="hep-builder-compliance" />
        </div>
      )}

      <div className="rounded-md border bg-card p-4 mb-4 grid gap-3 sm:grid-cols-4">
        <div className="sm:col-span-2">
          <Label>HEP name</Label>
          <Input
            value={hepName}
            onChange={(e) => setHepName(e.target.value)}
            placeholder="Post-op week 1 — knee"
            data-testid="input-hep-name"
          />
        </div>
        <div>
          <Label>Overall frequency</Label>
          <Input
            value={overallFrequency}
            onChange={(e) => setOverallFrequency(e.target.value)}
            placeholder="2x daily"
            data-testid="input-hep-frequency"
          />
        </div>
        <div>
          <Label>Valid until</Label>
          <Input
            type="date"
            value={validUntil}
            onChange={(e) => setValidUntil(e.target.value)}
            data-testid="input-hep-valid-until"
          />
        </div>
        <div className="sm:col-span-4">
          <Label>Special instructions</Label>
          <Textarea
            rows={2}
            value={specialInstructions}
            onChange={(e) => setSpecialInstructions(e.target.value)}
            placeholder="Stop if sharp pain. Apply ice 10 minutes after."
            data-testid="input-hep-instructions"
          />
        </div>
      </div>

      <div className="rounded-md border bg-card p-4 mb-4">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-violet-600" />
            <h2 className="text-sm font-medium">AI suggestions</h2>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void requestAi()}
            disabled={aiBusy}
            data-testid="button-hep-ai-suggest"
          >
            {aiBusy ? "Thinking…" : "Suggest exercises"}
          </Button>
        </div>
        {aiNote && <p className="text-xs text-muted-foreground mb-2">{aiNote}</p>}
        {aiSuggestions.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Click <em>Suggest</em> to ask the AI for exercises that complement this episode.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2" data-testid="hep-ai-suggestions">
            {aiSuggestions.map((s, i) => (
              <Button
                key={`${s.exerciseName}-${i}`}
                size="sm"
                variant="outline"
                onClick={() => acceptAiSuggestion(s)}
                data-testid={`hep-ai-suggestion-${i}`}
                title={s.rationale}
              >
                + {s.exerciseName}
              </Button>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Library catalog */}
        <div className="rounded-md border bg-card p-3">
          <div className="flex items-center gap-2 mb-2">
            <Search className="h-4 w-4 text-muted-foreground" />
            <Input
              value={libQ}
              onChange={(e) => setLibQ(e.target.value)}
              placeholder="Search exercise library…"
              onKeyDown={(e) => {
                if (e.key === "Enter") void reloadLibrary();
              }}
              data-testid="input-hep-library-search"
            />
            <Button size="sm" variant="outline" onClick={() => void reloadLibrary()}>
              Search
            </Button>
          </div>
          <div className="flex flex-wrap gap-1 mb-2">
            {(["all", "neck", "shoulder", "lumbar", "hip", "knee", "ankle_foot", "core"] as const).map((r) => (
              <Button
                key={r}
                size="sm"
                variant={libRegion === r ? "default" : "outline"}
                onClick={() => {
                  setLibRegion(r);
                  setTimeout(() => void reloadLibrary(), 0);
                }}
                className="capitalize text-xs h-7"
                data-testid={`hep-lib-chip-${r}`}
              >
                {r === "all" ? "All" : r.replace(/_/g, " ")}
              </Button>
            ))}
          </div>
          <div className="space-y-2 max-h-[600px] overflow-y-auto pr-1" data-testid="hep-library-list">
            {libLoading ? (
              <div className="text-sm text-muted-foreground">Loading…</div>
            ) : library.length === 0 ? (
              <div className="text-sm text-muted-foreground">No matches.</div>
            ) : (
              library.map((ex) => (
                <ExerciseCard
                  key={ex.id}
                  variant="library"
                  exercise={ex}
                  onAdd={addFromLibrary}
                  testId={`hep-lib-card-${ex.id}`}
                />
              ))
            )}
          </div>
        </div>

        {/* Selected list */}
        <div className="rounded-md border bg-card p-3">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-medium">
              Selected exercises ({drafts.length})
            </h2>
            <Button size="sm" variant="outline" onClick={addCustom} data-testid="button-hep-add-custom">
              + Custom
            </Button>
          </div>
          {drafts.length === 0 ? (
            <div className="text-sm text-muted-foreground rounded-md border border-dashed p-6 text-center">
              Pick exercises from the library or click <em>Custom</em> to add ad-hoc.
            </div>
          ) : (
            <SortableDraftList
              drafts={drafts}
              previewExercises={previewExercises}
              onReorder={(from, to) => reorderTo(from, to)}
              onMoveUp={(uid) => move(uid, -1)}
              onMoveDown={(uid) => move(uid, 1)}
              onRemove={(uid) => remove(uid)}
              onPatch={(uid, p) => patch(uid, p)}
            />
          )}
        </div>
      </div>

      {hep && <HepDeliveryHistory deliveries={deliveries} />}

      <div className="sticky bottom-0 mt-4 -mx-6 px-6 py-3 bg-background/95 backdrop-blur border-t flex items-center justify-end gap-2">
        {hep && (
          <PortalLinkChip hepId={hep.id} />
        )}
        <PdfPreviewButton
          hepName={hepName}
          overallFrequency={overallFrequency}
          validUntil={validUntil}
          specialInstructions={specialInstructions}
          drafts={drafts}
        />
        <Button
          variant="outline"
          onClick={() => void save()}
          disabled={saving}
          data-testid="button-hep-save"
          title={
            canEditInPlace
              ? "Save your edits on this version without bumping the version number"
              : "Saves as a brand-new version (v1 for a new HEP, or a fresh version once this one has been sent)"
          }
        >
          <Save className="h-4 w-4 mr-1" /> {saving ? "Saving…" : "Save draft"}
        </Button>
        {canEditInPlace && (
          <Button
            variant="outline"
            onClick={() => void publish()}
            disabled={saving}
            data-testid="button-hep-publish"
            title="Supersede this version and create a new one — use this for substantive changes you want tracked in the version history"
          >
            <Save className="h-4 w-4 mr-1" /> Publish new version
          </Button>
        )}
        <Button
          onClick={() => void send("send")}
          disabled={sending || saving}
          data-testid="button-hep-send"
        >
          <Send className="h-4 w-4 mr-1" /> {sending ? "Sending…" : "Save & send to patient"}
        </Button>
        {hep?.sentToPatient && (
          <Button
            variant="outline"
            onClick={() => void send("resend")}
            disabled={sending || saving}
            data-testid="button-hep-resend"
            title="Re-send the patient portal link over WhatsApp/SMS"
          >
            <Send className="h-4 w-4 mr-1" /> {sending ? "Resending…" : "Resend link"}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Sortable wrapper around the selected drafts. Wraps the list in a
 * DndContext + SortableContext and renders a SortableDraftRow per
 * item. Pointer + keyboard sensors mean the list is reorderable by
 * mouse/touch drag AND by Tab + arrow keys, so it's accessible too.
 */
function SortableDraftList({
  drafts,
  previewExercises,
  onReorder,
  onMoveUp,
  onMoveDown,
  onRemove,
  onPatch,
}: {
  drafts: DraftExercise[];
  previewExercises: PhysioHepExercise[];
  onReorder: (fromIndex: number, toIndex: number) => void;
  onMoveUp: (uid: string) => void;
  onMoveDown: (uid: string) => void;
  onRemove: (uid: string) => void;
  onPatch: (uid: string, p: Partial<DraftExercise>) => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = drafts.map((d) => d.uid);
  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    onReorder(from, to);
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <div className="space-y-3" data-testid="hep-selected-list">
          {drafts.map((d, idx) => (
            <SortableDraftRow
              key={d.uid}
              draft={d}
              preview={previewExercises[idx]}
              isFirst={idx === 0}
              isLast={idx === drafts.length - 1}
              onMoveUp={() => onMoveUp(d.uid)}
              onMoveDown={() => onMoveDown(d.uid)}
              onRemove={() => onRemove(d.uid)}
              onPatch={(p) => onPatch(d.uid, p)}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}

function SortableDraftRow(props: {
  draft: DraftExercise;
  preview: PhysioHepExercise;
  isFirst: boolean;
  isLast: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
  onPatch: (p: Partial<DraftExercise>) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: props.draft.uid });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
    zIndex: isDragging ? 10 : undefined,
  };
  return (
    <div ref={setNodeRef} style={style}>
      <DraftRow
        draft={props.draft}
        preview={props.preview}
        onMoveUp={props.isFirst ? undefined : props.onMoveUp}
        onMoveDown={props.isLast ? undefined : props.onMoveDown}
        onRemove={props.onRemove}
        onPatch={props.onPatch}
        dragHandleProps={{ listeners, attributes }}
      />
    </div>
  );
}

function DraftRow({
  draft,
  preview,
  onMoveUp,
  onMoveDown,
  onRemove,
  onPatch,
  dragHandleProps,
}: {
  draft: DraftExercise;
  preview: PhysioHepExercise;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onRemove: () => void;
  onPatch: (p: Partial<DraftExercise>) => void;
  dragHandleProps?: DragHandleProps;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="space-y-2">
      <ExerciseCard
        variant="prescribed"
        exercise={preview}
        reorderable
        dragHandleProps={dragHandleProps}
        onMoveUp={onMoveUp}
        onMoveDown={onMoveDown}
        onRemove={onRemove}
        onEdit={() => setExpanded((v) => !v)}
        testId={`hep-draft-${draft.uid}`}
      />
      {expanded && (
        <div className="rounded-md border bg-muted/30 p-3 grid gap-2 sm:grid-cols-3 text-xs">
          <div>
            <Label className="text-xs">Name</Label>
            <Input
              value={draft.exerciseName}
              onChange={(e) => onPatch({ exerciseName: e.target.value })}
              data-testid={`draft-${draft.uid}-name`}
            />
          </div>
          <div>
            <Label className="text-xs">Sets</Label>
            <Input
              type="number"
              min={0}
              value={draft.sets ?? ""}
              onChange={(e) => onPatch({ sets: e.target.value === "" ? null : Number(e.target.value) })}
              data-testid={`draft-${draft.uid}-sets`}
            />
          </div>
          <div>
            <Label className="text-xs">Reps</Label>
            <Input
              type="number"
              min={0}
              value={draft.reps ?? ""}
              onChange={(e) => onPatch({ reps: e.target.value === "" ? null : Number(e.target.value) })}
              data-testid={`draft-${draft.uid}-reps`}
            />
          </div>
          <div>
            <Label className="text-xs">Hold (sec)</Label>
            <Input
              type="number"
              min={0}
              value={draft.holdSeconds ?? ""}
              onChange={(e) => onPatch({ holdSeconds: e.target.value === "" ? null : Number(e.target.value) })}
              data-testid={`draft-${draft.uid}-hold`}
            />
          </div>
          <div>
            <Label className="text-xs">Frequency / day</Label>
            <Input
              type="number"
              min={0}
              value={draft.frequencyPerDay ?? ""}
              onChange={(e) => onPatch({ frequencyPerDay: e.target.value === "" ? null : Number(e.target.value) })}
              data-testid={`draft-${draft.uid}-freq`}
            />
          </div>
          <div>
            <Label className="text-xs">Pain limit (0–10)</Label>
            <Input
              type="number"
              min={0}
              max={10}
              value={draft.painLimit ?? ""}
              onChange={(e) => onPatch({ painLimit: e.target.value === "" ? null : Number(e.target.value) })}
              data-testid={`draft-${draft.uid}-painlimit`}
            />
          </div>
          <div className="sm:col-span-3">
            <Label className="text-xs">Therapist notes</Label>
            <Textarea
              rows={2}
              value={draft.therapistNotes ?? ""}
              onChange={(e) => onPatch({ therapistNotes: e.target.value || null })}
              data-testid={`draft-${draft.uid}-notes`}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Builds the patient-portal URL for the given HEP id and exposes a
 * one-click copy button. The token format mirrors the server-side
 * helper in `physio-public.ts`: `<hepId>.<hex32>` where the hex is
 * `HMAC_SHA256(SESSION_SECRET, "physio-hep:" + hepId)`. The therapist
 * does NOT see the token derivation here — it's fetched from the
 * server's send response when available, otherwise the link is
 * derived client-side via a tiny meta endpoint.
 *
 * For the UI this is fine because we never store the token in
 * localStorage; the therapist copies the URL and pastes it into the
 * existing WhatsApp/SMS workflow.
 */
function PortalLinkChip({ hepId }: { hepId: number }) {
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  const fetchToken = async () => {
    setBusy(true);
    try {
      // Re-uses the staff `getHep` to fetch the HEP, then queries
      // the public endpoint metadata. The portal token is derived
      // server-side via the public meta route below — we mint it here
      // by asking the server to compute it via a tiny POST that piggy-
      // backs on the existing send action's idempotent response. If
      // not supported, we fall back to constructing the URL with a
      // placeholder that the staff can replace.
      const res = await fetch(
        `${(import.meta.env.BASE_URL ?? "/").replace(/\/+$/, "")}/api/physio/hep/${hepId}/portal-link`,
        { credentials: "include" },
      );
      if (res.ok) {
        const data = (await res.json()) as { token: string };
        setToken(data.token);
      } else {
        toast({
          title: "Portal link unavailable",
          description: "The patient link couldn't be generated. Try again after saving the HEP.",
          variant: "destructive",
        });
      }
    } catch (e) {
      toast({ title: "Portal link error", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  if (!token) {
    return (
      <Button
        variant="outline"
        size="sm"
        onClick={() => void fetchToken()}
        disabled={busy}
        data-testid="button-hep-portal-link"
      >
        <ClipboardCopy className="h-3.5 w-3.5 mr-1" /> {busy ? "…" : "Get patient link"}
      </Button>
    );
  }
  // The server returns the canonical `<hepId>.<hex32>` token verbatim;
  // we plug it straight into the public route. Do NOT prepend the id
  // again here — that would produce `<id>.<id>.<hex>` and the parser
  // would reject the link as INVALID_HEP_TOKEN.
  const base = (typeof window !== "undefined" ? window.location.origin : "");
  const path = `${(import.meta.env.BASE_URL ?? "/").replace(/\/+$/, "")}/physio/portal/hep/${token}`;
  const url = `${base}${path}`;
  return (
    <div className="flex items-center gap-2" data-testid="hep-portal-link">
      <Input value={url} readOnly className="h-8 text-xs w-[26rem]" data-testid="hep-portal-link-input" />
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          void navigator.clipboard?.writeText(url);
          toast({ title: "Patient link copied" });
        }}
        data-testid="hep-portal-link-copy"
      >
        <ClipboardCopy className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

/**
 * HepDeliveryHistory — Task #1108.
 *
 * Lists every persisted dispatch attempt for this HEP's patient link
 * (one row per channel per send/resend), newest first. Lets a
 * therapist confirm at a glance which channel last delivered and how
 * many resends have already happened — the answer to "the patient
 * says they never got the link".
 *
 * `delivered` is the source of truth for the per-row outcome; for a
 * row that didn't deliver we surface the recorded reason
 * (errorMessage, falling back to the stored message) so the therapist
 * can see *why* (e.g. "patient has not consented to WhatsApp").
 */
function channelLabel(c: string | null): string {
  if (c === "whatsapp") return "WhatsApp";
  if (c === "sms") return "SMS";
  return c ?? "—";
}

function HepDeliveryHistory({ deliveries }: { deliveries: HepDeliveryLogEntry[] }) {
  if (deliveries.length === 0) return null;
  const lastDelivered = deliveries.find((d) => d.delivered) ?? null;
  return (
    <div className="rounded-md border bg-card p-4 mt-4" data-testid="hep-delivery-history">
      <div className="flex items-center justify-between gap-2 mb-1">
        <h2 className="text-sm font-medium">Delivery history</h2>
        <span className="text-xs text-muted-foreground" data-testid="hep-delivery-summary">
          {lastDelivered
            ? `Last delivered over ${channelLabel(lastDelivered.channel)}`
            : "Not yet delivered"}
        </span>
      </div>
      <p className="text-xs text-muted-foreground mb-3">
        Every attempt to send this patient their HEP link, newest first.
      </p>
      <ul className="space-y-2">
        {deliveries.map((d) => {
          const when = d.sentAt ?? d.createdAt;
          const reason = !d.delivered ? d.errorMessage ?? d.message : null;
          return (
            <li
              key={d.id}
              className="flex items-start justify-between gap-3 text-xs border-b pb-2 last:border-b-0 last:pb-0"
              data-testid={`hep-delivery-row-${d.id}`}
            >
              <div className="flex items-center gap-2 shrink-0">
                <Badge variant={d.delivered ? "default" : "destructive"}>
                  {d.delivered ? "Delivered" : "Failed"}
                </Badge>
                <span className="font-medium">{channelLabel(d.channel)}</span>
              </div>
              <div className="text-right text-muted-foreground min-w-0">
                <div data-testid={`hep-delivery-date-${d.id}`}>
                  {when ? new Date(when).toLocaleString() : "—"}
                </div>
                {reason && (
                  <div className="text-rose-700 mt-0.5 break-words" data-testid={`hep-delivery-reason-${d.id}`}>
                    {reason}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * PdfPreviewButton — opens a modal that previews the patient handout
 * for the current draft. The actual PDF rendering pipeline (jsPDF /
 * server-side @react-pdf) is out of scope for the UI task; this gives
 * therapists an accurate preview of what the patient will receive
 * (the same data, in print-friendly layout) and a clear "Generate PDF"
 * button that's disabled with an explanatory tooltip.
 */
function PdfPreviewButton({
  hepName,
  overallFrequency,
  validUntil,
  specialInstructions,
  drafts,
}: {
  hepName: string;
  overallFrequency: string;
  validUntil: string;
  specialInstructions: string;
  drafts: DraftExercise[];
}) {
  const [open, setOpen] = useState(false);
  const disabled = drafts.length === 0;
  return (
    <>
      <Button
        variant="outline"
        onClick={() => setOpen(true)}
        disabled={disabled}
        data-testid="button-hep-pdf-preview"
        title={disabled ? "Add at least one exercise to preview" : "Preview patient handout"}
      >
        <FileText className="h-4 w-4 mr-1" /> Preview PDF
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto" data-testid="dialog-hep-pdf-preview">
          <DialogHeader>
            <DialogTitle>Patient handout preview</DialogTitle>
            <DialogDescription>
              This is what the patient will see in their printed/PDF
              handout. PDF generation will be wired up in a follow-up.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md border bg-white p-6 text-sm space-y-4 print:shadow-none">
            <div>
              <div className="text-lg font-semibold">{hepName || "Untitled HEP"}</div>
              <div className="text-xs text-muted-foreground mt-1 space-x-2">
                {overallFrequency && <span>Frequency: {overallFrequency}</span>}
                {validUntil && <span>• Valid until: {validUntil}</span>}
              </div>
            </div>
            {specialInstructions && (
              <div>
                <div className="text-xs font-medium uppercase text-muted-foreground">Instructions</div>
                <p className="mt-1 whitespace-pre-wrap">{specialInstructions}</p>
              </div>
            )}
            <div>
              <div className="text-xs font-medium uppercase text-muted-foreground mb-2">
                Exercises ({drafts.length})
              </div>
              <ol className="space-y-3 list-decimal pl-5">
                {drafts.map((d) => (
                  <li key={d.uid} data-testid={`pdf-preview-row-${d.uid}`}>
                    <div className="font-medium">{d.exerciseName}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {[
                        d.sets ? `${d.sets} set${d.sets === 1 ? "" : "s"}` : null,
                        d.reps ? `${d.reps} rep${d.reps === 1 ? "" : "s"}` : null,
                        d.holdSeconds ? `hold ${d.holdSeconds}s` : null,
                        d.frequencyPerDay ? `${d.frequencyPerDay}× per day` : null,
                      ].filter(Boolean).join(" • ") || "Dosage not set"}
                    </div>
                    {d.bodyPosition && (
                      <div className="text-xs text-muted-foreground">Position: {d.bodyPosition}</div>
                    )}
                    {d.therapistNotes && (
                      <div className="text-xs italic mt-1">“{d.therapistNotes}”</div>
                    )}
                    {d.painLimit != null && (
                      <div className="text-xs text-rose-700 mt-1">
                        Stop if pain &gt; {d.painLimit}/10
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} data-testid="button-pdf-preview-close">
              Close
            </Button>
            <Button
              disabled
              title="PDF generation arrives in a follow-up"
              data-testid="button-pdf-preview-generate"
            >
              Generate PDF (coming soon)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
