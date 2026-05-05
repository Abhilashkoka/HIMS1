/**
 * ExerciseCard — Task #1009.
 *
 * Reusable card that renders a single exercise. Two variants:
 *   • `library` — used inside the Exercise Library page and the HEP
 *     Builder catalog. Shows category/region/difficulty chips and a
 *     primary "Add" or row-action button.
 *   • `prescribed` — used inside the HEP Builder selected list and
 *     the Patient HEP Portal. Shows the prescribed sets/reps/holds
 *     and (in patient mode) a "Mark done" affordance.
 *
 * The card intentionally accepts a thin shape so it can be reused by
 * the patient portal where we only have read-only HEP exercise rows.
 */
import type {
  DraggableAttributes,
  DraggableSyntheticListeners,
} from "@dnd-kit/core";
import type { PhysioExerciseLibrary, PhysioHepExercise } from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Plus, Pencil, Trash2, GripVertical, Play, CheckCircle2, Circle, Video,
} from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Drag-handle props passed by a parent `useSortable` hook. We accept
 * partial here because the props are spread onto a button — when
 * `reorderable` is false (e.g. patient portal) the parent doesn't pass
 * anything and the handle is hidden.
 */
export interface DragHandleProps {
  listeners?: DraggableSyntheticListeners;
  attributes?: DraggableAttributes;
}

/**
 * Renders a clickable video link when `videoUrl` is present, rendered
 * as a small button so therapists/patients can preview the
 * demonstration in a new tab. Stops the click from propagating so it
 * doesn't trigger card-level handlers (drag, edit, etc).
 */
function VideoButton({ url, testId }: { url: string; testId: string }) {
  return (
    <Button
      asChild
      variant="outline"
      size="sm"
      className="h-7 px-2"
      data-testid={testId}
      onClick={(e) => e.stopPropagation()}
    >
      <a href={url} target="_blank" rel="noopener noreferrer" aria-label="Watch demonstration video">
        <Video className="h-3.5 w-3.5 mr-1" /> Watch
      </a>
    </Button>
  );
}

interface LibraryProps {
  variant: "library";
  exercise: PhysioExerciseLibrary;
  onAdd?: (ex: PhysioExerciseLibrary) => void;
  onEdit?: (ex: PhysioExerciseLibrary) => void;
  onDelete?: (ex: PhysioExerciseLibrary) => void;
  testId?: string;
}

interface PrescribedProps {
  variant: "prescribed";
  exercise: PhysioHepExercise;
  /** Show drag handle + up/down buttons (HEP builder). */
  reorderable?: boolean;
  /**
   * Optional drag handle props passed by a parent `useSortable` hook.
   * When provided, the GripVertical handle becomes draggable; the
   * up/down arrows still appear as a keyboard-accessible fallback.
   */
  dragHandleProps?: DragHandleProps;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onRemove?: () => void;
  onEdit?: () => void;
  /** Patient-mode toggle. */
  done?: boolean;
  onToggleDone?: (next: boolean) => void;
  testId?: string;
}

export type ExerciseCardProps = LibraryProps | PrescribedProps;

export function ExerciseCard(props: ExerciseCardProps) {
  if (props.variant === "library") return <LibraryCard {...props} />;
  return <PrescribedCard {...props} />;
}

function LibraryCard({ exercise, onAdd, onEdit, onDelete, testId }: LibraryProps) {
  const tid = testId ?? `exercise-card-${exercise.id}`;
  return (
    <div
      className="rounded-md border bg-card p-3 text-sm flex flex-col gap-2 hover:border-primary/40 transition-colors"
      data-testid={tid}
    >
      <div className="flex items-start gap-3">
        <Thumbnail
          src={exercise.imageUrl ?? undefined}
          videoUrl={exercise.videoUrl ?? undefined}
          alt={exercise.exerciseName}
        />
        <div className="min-w-0 flex-1">
          <div className="font-medium truncate" title={exercise.exerciseName}>
            {exercise.exerciseName}
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {exercise.bodyRegion && (
              <Badge variant="secondary" className="capitalize">{exercise.bodyRegion}</Badge>
            )}
            {exercise.exerciseType && (
              <Badge variant="outline" className="capitalize">{exercise.exerciseType}</Badge>
            )}
            {exercise.difficultyLevel && (
              <Badge
                variant="outline"
                className={cn(
                  "capitalize",
                  exercise.difficultyLevel === "beginner" && "text-emerald-700 border-emerald-300",
                  exercise.difficultyLevel === "intermediate" && "text-amber-700 border-amber-300",
                  exercise.difficultyLevel === "advanced" && "text-rose-700 border-rose-300",
                )}
              >
                {exercise.difficultyLevel}
              </Badge>
            )}
            {exercise.equipment && (
              <Badge variant="outline">{exercise.equipment}</Badge>
            )}
          </div>
          {exercise.instructions && (
            <p className="text-xs text-muted-foreground mt-1.5 line-clamp-2">
              {exercise.instructions}
            </p>
          )}
        </div>
      </div>
      <div className="flex items-center justify-end gap-1">
        {exercise.videoUrl && (
          <VideoButton url={exercise.videoUrl} testId={`${tid}-video`} />
        )}
        {onEdit && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onEdit(exercise)}
            data-testid={`${tid}-edit`}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        )}
        {onDelete && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onDelete(exercise)}
            data-testid={`${tid}-delete`}
          >
            <Trash2 className="h-3.5 w-3.5 text-rose-600" />
          </Button>
        )}
        {onAdd && (
          <Button size="sm" onClick={() => onAdd(exercise)} data-testid={`${tid}-add`}>
            <Plus className="h-3.5 w-3.5 mr-1" /> Add
          </Button>
        )}
      </div>
    </div>
  );
}

function PrescribedCard({
  exercise,
  reorderable,
  dragHandleProps,
  onMoveUp,
  onMoveDown,
  onRemove,
  onEdit,
  done,
  onToggleDone,
  testId,
}: PrescribedProps) {
  const tid = testId ?? `hep-exercise-${exercise.id}`;
  const dosage = formatDosage(exercise);
  return (
    <div
      className={cn(
        "rounded-md border bg-card p-3 text-sm flex gap-3",
        done && "bg-emerald-50/60 border-emerald-200",
      )}
      data-testid={tid}
    >
      {reorderable && (
        <button
          type="button"
          className="flex flex-col items-center justify-center text-muted-foreground cursor-grab active:cursor-grabbing touch-none px-1 -ml-1 hover:text-foreground"
          aria-label="Drag to reorder"
          data-testid={`${tid}-drag-handle`}
          {...(dragHandleProps?.attributes ?? {})}
          {...(dragHandleProps?.listeners ?? {})}
        >
          <GripVertical className="h-4 w-4" />
        </button>
      )}
      <Thumbnail
        src={exercise.imageUrl ?? undefined}
        videoUrl={exercise.videoUrl ?? undefined}
        alt={exercise.exerciseName}
      />
      <div className="min-w-0 flex-1">
        <div className="font-medium truncate" title={exercise.exerciseName}>
          {exercise.exerciseName}
        </div>
        {dosage && (
          <div className="text-xs text-muted-foreground mt-0.5" data-testid={`${tid}-dosage`}>
            {dosage}
          </div>
        )}
        {exercise.bodyPosition && (
          <div className="text-xs text-muted-foreground mt-0.5">Position: {exercise.bodyPosition}</div>
        )}
        {exercise.therapistNotes && (
          <p className="text-xs text-muted-foreground mt-1 line-clamp-2 italic">
            “{exercise.therapistNotes}”
          </p>
        )}
        {exercise.painLimit != null && (
          <div className="text-xs text-rose-700 mt-1">Stop if pain &gt; {exercise.painLimit}/10</div>
        )}
      </div>
      <div className="flex flex-col items-end gap-1">
        {reorderable && (onMoveUp || onMoveDown) && (
          <div className="flex flex-col gap-0.5" aria-hidden={false}>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0"
              onClick={onMoveUp}
              disabled={!onMoveUp}
              data-testid={`${tid}-up`}
              aria-label="Move up (keyboard fallback)"
            >
              ↑
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0"
              onClick={onMoveDown}
              disabled={!onMoveDown}
              data-testid={`${tid}-down`}
              aria-label="Move down (keyboard fallback)"
            >
              ↓
            </Button>
          </div>
        )}
        {exercise.videoUrl && (
          <VideoButton url={exercise.videoUrl} testId={`${tid}-video`} />
        )}
        {onEdit && (
          <Button variant="ghost" size="sm" onClick={onEdit} data-testid={`${tid}-edit`}>
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        )}
        {onRemove && (
          <Button variant="ghost" size="sm" onClick={onRemove} data-testid={`${tid}-remove`}>
            <Trash2 className="h-3.5 w-3.5 text-rose-600" />
          </Button>
        )}
        {onToggleDone && (
          <Button
            size="sm"
            variant={done ? "default" : "outline"}
            onClick={() => onToggleDone(!done)}
            data-testid={`${tid}-toggle-done`}
          >
            {done ? (
              <>
                <CheckCircle2 className="h-4 w-4 mr-1" /> Done
              </>
            ) : (
              <>
                <Circle className="h-4 w-4 mr-1" /> Mark done
              </>
            )}
          </Button>
        )}
      </div>
    </div>
  );
}

function Thumbnail({
  src,
  videoUrl,
  alt,
}: {
  src?: string;
  videoUrl?: string;
  alt: string;
}) {
  if (src) {
    return (
      <img
        src={src}
        alt={alt}
        className="h-16 w-16 rounded object-cover bg-slate-100 flex-shrink-0"
        loading="lazy"
      />
    );
  }
  return (
    <div className="h-16 w-16 rounded bg-slate-100 flex items-center justify-center flex-shrink-0">
      {videoUrl ? (
        <Play className="h-5 w-5 text-slate-500" />
      ) : (
        <span className="text-xs text-slate-500">no img</span>
      )}
    </div>
  );
}

function formatDosage(ex: PhysioHepExercise): string | null {
  const parts: string[] = [];
  if (ex.sets) parts.push(`${ex.sets} set${ex.sets === 1 ? "" : "s"}`);
  if (ex.reps) parts.push(`${ex.reps} rep${ex.reps === 1 ? "" : "s"}`);
  if (ex.holdSeconds) parts.push(`hold ${ex.holdSeconds}s`);
  if (ex.frequencyPerDay) parts.push(`${ex.frequencyPerDay}× per day`);
  return parts.length ? parts.join(" • ") : null;
}
