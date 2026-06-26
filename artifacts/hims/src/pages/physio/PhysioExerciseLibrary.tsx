/**
 * PhysioExerciseLibrary — Task #1009.
 *
 * Org-wide catalog of exercises that therapists pull from when
 * building HEPs. Filter chips by body region + exercise type, free
 * text search by name, and inline create/edit/soft-delete via a
 * dialog that matches the underlying `physio_exercise_library` row
 * shape. Image and video URLs are first-class so the patient portal
 * can render thumbnails and play loops without extra hops.
 */
import { useEffect, useMemo, useState } from "react";
import { Plus, Search, Library } from "lucide-react";
import {
  describePhysioSaveError,
  physioApi,
  type PhysioExerciseLibrary,
  type ExerciseType,
  type ExerciseDifficulty,
} from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { ExerciseCard } from "./components/ExerciseCard";

const BODY_REGIONS = [
  "neck", "shoulder", "elbow", "wrist_hand",
  "thoracic", "lumbar", "hip", "knee", "ankle_foot",
  "core", "general", "other",
] as const;
const EXERCISE_TYPES: ExerciseType[] = [
  "strengthening", "mobility", "stretch", "balance",
  "aerobic", "proprioception", "functional", "other",
];
const DIFFICULTIES: ExerciseDifficulty[] = ["beginner", "intermediate", "advanced"];

interface FormState {
  exerciseName: string;
  bodyRegion: string;
  exerciseType: ExerciseType | "";
  difficultyLevel: ExerciseDifficulty | "";
  equipment: string;
  startingPosition: string;
  instructions: string;
  commonErrors: string;
  precautions: string;
  imageUrl: string;
  videoUrl: string;
}

const EMPTY_FORM: FormState = {
  exerciseName: "",
  bodyRegion: "",
  exerciseType: "",
  difficultyLevel: "",
  equipment: "",
  startingPosition: "",
  instructions: "",
  commonErrors: "",
  precautions: "",
  imageUrl: "",
  videoUrl: "",
};

export default function PhysioExerciseLibrary() {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioExerciseLibrary[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [region, setRegion] = useState<string>("all");
  const [type, setType] = useState<string>("all");
  const [difficulty, setDifficulty] = useState<string>("all");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<PhysioExerciseLibrary | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.listLibraryExercises({
        q: q || undefined,
        bodyRegion: region !== "all" ? region : undefined,
      });
      setRows(r.exercises);
    } catch (e) {
      toast({ title: "Could not load library", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, []);

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      if (type !== "all" && r.exerciseType !== type) return false;
      if (difficulty !== "all" && r.difficultyLevel !== difficulty) return false;
      return true;
    });
  }, [rows, type, difficulty]);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setOpen(true);
  };

  const openEdit = (ex: PhysioExerciseLibrary) => {
    setEditing(ex);
    setForm({
      exerciseName: ex.exerciseName,
      bodyRegion: ex.bodyRegion ?? "",
      exerciseType: (ex.exerciseType ?? "") as ExerciseType | "",
      difficultyLevel: (ex.difficultyLevel ?? "") as ExerciseDifficulty | "",
      equipment: ex.equipment ?? "",
      startingPosition: ex.startingPosition ?? "",
      instructions: ex.instructions ?? "",
      commonErrors: ex.commonErrors ?? "",
      precautions: ex.precautions ?? "",
      imageUrl: ex.imageUrl ?? "",
      videoUrl: ex.videoUrl ?? "",
    });
    setOpen(true);
  };

  const save = async () => {
    if (!form.exerciseName.trim()) {
      toast({ title: "Name required", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        exerciseName: form.exerciseName.trim(),
        bodyRegion: form.bodyRegion || null,
        exerciseType: form.exerciseType || null,
        difficultyLevel: form.difficultyLevel || null,
        equipment: form.equipment || null,
        startingPosition: form.startingPosition || null,
        instructions: form.instructions || null,
        commonErrors: form.commonErrors || null,
        precautions: form.precautions || null,
        imageUrl: form.imageUrl || null,
        videoUrl: form.videoUrl || null,
      };
      if (editing) {
        await physioApi.updateLibraryExercise(editing.id, body);
        toast({ title: "Exercise updated" });
      } else {
        await physioApi.createLibraryExercise(body);
        toast({ title: "Exercise created" });
      }
      setOpen(false);
      await reload();
    } catch (e) {
      toast({ title: "Save failed", description: describePhysioSaveError(e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (ex: PhysioExerciseLibrary) => {
    if (!window.confirm(`Remove "${ex.exerciseName}" from the library?`)) return;
    try {
      await physioApi.deleteLibraryExercise(ex.id);
      toast({ title: "Exercise removed" });
      await reload();
    } catch (e) {
      toast({ title: "Delete failed", description: describePhysioSaveError(e), variant: "destructive" });
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto" data-testid="page-physio-library">
      <PhysioSubNav />
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Library className="h-5 w-5 text-emerald-600" />
          <h1 className="text-xl font-semibold">Exercise Library</h1>
          <span className="text-sm text-muted-foreground">
            {filtered.length} of {rows.length}
          </span>
        </div>
        <Button onClick={openCreate} data-testid="button-physio-library-new">
          <Plus className="h-4 w-4 mr-1" /> New exercise
        </Button>
      </div>

      <div className="rounded-md border bg-card p-3 mb-4 grid gap-3 md:grid-cols-4">
        <div className="md:col-span-2">
          <Label className="text-xs">Search</Label>
          <div className="relative">
            <Search className="h-4 w-4 absolute left-2 top-2.5 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Squat, hamstring stretch, …"
              className="pl-8"
              data-testid="input-physio-library-q"
              onKeyDown={(e) => {
                if (e.key === "Enter") void reload();
              }}
            />
          </div>
        </div>
        <div>
          <Label className="text-xs">Body region</Label>
          <Select
            value={region}
            onValueChange={(v) => {
              setRegion(v);
              // refetch on region change because backend filters by it
              setTimeout(() => void reload(), 0);
            }}
          >
            <SelectTrigger data-testid="select-physio-library-region">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All regions</SelectItem>
              {BODY_REGIONS.map((r) => (
                <SelectItem key={r} value={r} className="capitalize">
                  {r.replace(/_/g, " ")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs">Type</Label>
          <Select value={type} onValueChange={setType}>
            <SelectTrigger data-testid="select-physio-library-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              {EXERCISE_TYPES.map((t) => (
                <SelectItem key={t} value={t} className="capitalize">{t}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="md:col-span-4 flex items-center gap-2">
          <Label className="text-xs">Difficulty</Label>
          <div className="flex gap-1" role="group">
            {(["all", ...DIFFICULTIES] as const).map((d) => (
              <Button
                key={d}
                size="sm"
                variant={difficulty === d ? "default" : "outline"}
                onClick={() => setDifficulty(d)}
                className="capitalize"
                data-testid={`chip-difficulty-${d}`}
              >
                {d === "all" ? "All" : d}
              </Button>
            ))}
          </div>
          <div className="flex-1" />
          <Button variant="outline" size="sm" onClick={() => void reload()} data-testid="button-physio-library-search">
            Apply
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : filtered.length === 0 ? (
        <div className="text-sm text-muted-foreground rounded-md border bg-card p-6 text-center">
          No exercises match. Try clearing filters or add a new exercise.
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((ex) => (
            <ExerciseCard
              key={ex.id}
              variant="library"
              exercise={ex}
              onEdit={openEdit}
              onDelete={remove}
              testId={`exercise-card-${ex.id}`}
            />
          ))}
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl" data-testid="dialog-physio-library-form">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit exercise" : "New exercise"}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label>Exercise name *</Label>
              <Input
                value={form.exerciseName}
                onChange={(e) => setForm({ ...form, exerciseName: e.target.value })}
                data-testid="input-library-name"
              />
            </div>
            <div>
              <Label>Body region</Label>
              <Select value={form.bodyRegion || "_none"} onValueChange={(v) => setForm({ ...form, bodyRegion: v === "_none" ? "" : v })}>
                <SelectTrigger data-testid="select-library-region"><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">—</SelectItem>
                  {BODY_REGIONS.map((r) => (
                    <SelectItem key={r} value={r} className="capitalize">
                      {r.replace(/_/g, " ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Type</Label>
              <Select value={form.exerciseType || "_none"} onValueChange={(v) => setForm({ ...form, exerciseType: v === "_none" ? "" : (v as ExerciseType) })}>
                <SelectTrigger data-testid="select-library-form-type"><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">—</SelectItem>
                  {EXERCISE_TYPES.map((t) => (
                    <SelectItem key={t} value={t} className="capitalize">{t}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Difficulty</Label>
              <Select value={form.difficultyLevel || "_none"} onValueChange={(v) => setForm({ ...form, difficultyLevel: v === "_none" ? "" : (v as ExerciseDifficulty) })}>
                <SelectTrigger data-testid="select-library-form-diff"><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">—</SelectItem>
                  {DIFFICULTIES.map((d) => (
                    <SelectItem key={d} value={d} className="capitalize">{d}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Equipment</Label>
              <Input
                value={form.equipment}
                onChange={(e) => setForm({ ...form, equipment: e.target.value })}
                placeholder="theraband, dumbbell, none"
                data-testid="input-library-equipment"
              />
            </div>
            <div>
              <Label>Image URL</Label>
              <Input
                value={form.imageUrl}
                onChange={(e) => setForm({ ...form, imageUrl: e.target.value })}
                placeholder="https://…"
                data-testid="input-library-image"
              />
            </div>
            <div>
              <Label>Video URL</Label>
              <Input
                value={form.videoUrl}
                onChange={(e) => setForm({ ...form, videoUrl: e.target.value })}
                placeholder="https://youtu.be/…"
                data-testid="input-library-video"
              />
            </div>
            <div className="sm:col-span-2">
              <Label>Starting position</Label>
              <Input
                value={form.startingPosition}
                onChange={(e) => setForm({ ...form, startingPosition: e.target.value })}
                data-testid="input-library-position"
              />
            </div>
            <div className="sm:col-span-2">
              <Label>Instructions</Label>
              <Textarea
                rows={3}
                value={form.instructions}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                data-testid="input-library-instructions"
              />
            </div>
            <div className="sm:col-span-2">
              <Label>Common errors</Label>
              <Textarea
                rows={2}
                value={form.commonErrors}
                onChange={(e) => setForm({ ...form, commonErrors: e.target.value })}
                data-testid="input-library-errors"
              />
            </div>
            <div className="sm:col-span-2">
              <Label>Precautions</Label>
              <Textarea
                rows={2}
                value={form.precautions}
                onChange={(e) => setForm({ ...form, precautions: e.target.value })}
                data-testid="input-library-precautions"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void save()} disabled={saving} data-testid="button-library-save">
              {saving ? "Saving…" : editing ? "Save changes" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
