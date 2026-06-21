import { useState, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export interface ConflictDiffField {
  key: string;
  label: string;
  mine: string;
  theirs: string;
}

export type ConflictMergeChoice = "mine" | "theirs";

export interface ConflictDiffDialogProps {
  open: boolean;
  testIdPrefix: string;
  title: ReactNode;
  description: ReactNode;
  fields: ConflictDiffField[];
  mergeChoices: Record<string, ConflictMergeChoice>;
  onMergeChoicesChange: (next: Record<string, ConflictMergeChoice>) => void;
  noDiffMessage: ReactNode;
  mergeHintMessage?: ReactNode;
  showBulkReset?: boolean;
  // Optional destructive banner rendered just under the dialog header
  // (above the diff grid). Used by the Default-view collision flow
  // (Task #1066) to warn an admin when their save keeps re-colliding
  // with other tabs. Left undefined for the common single-collision
  // case so the dialog stays uncluttered.
  banner?: ReactNode;
  onKeepMine: () => void;
  onUseTheirs: () => void;
  onSaveMerged: () => void;
}

const DEFAULT_MERGE_HINT =
  "Pick a side per row, then click Save merged to commit just those fields. Save merged uses the other tab's fresh save token, so neither edit is lost silently.";

export function ConflictDiffDialog({
  open,
  testIdPrefix,
  title,
  description,
  fields,
  mergeChoices,
  onMergeChoicesChange,
  noDiffMessage,
  mergeHintMessage = DEFAULT_MERGE_HINT,
  showBulkReset = false,
  banner,
  onKeepMine,
  onUseTheirs,
  onSaveMerged,
}: ConflictDiffDialogProps) {
  const anyDiff = fields.some((f) => f.mine !== f.theirs);
  const [announcement, setAnnouncement] = useState("");
  const announceChoice = (label: string, next: ConflictMergeChoice) => {
    setAnnouncement(
      next === "theirs"
        ? `${label}: now using the other tab's value.`
        : `${label}: now using your edit.`,
    );
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) return;
      }}
    >
      <DialogContent
        data-testid={`dialog-${testIdPrefix}`}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {banner && (
          <div
            role="alert"
            data-testid={`${testIdPrefix}-banner`}
            className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {banner}
          </div>
        )}
        <div
          aria-live="polite"
          role="status"
          className="sr-only"
          data-testid={`${testIdPrefix}-toggle-status`}
        >
          {announcement}
        </div>
        <div
          className="rounded-md border border-input"
          data-testid={`${testIdPrefix}-diff`}
        >
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-px bg-muted text-xs font-medium">
            <div className="bg-background px-3 py-2">Field</div>
            <div className="bg-background px-3 py-2">Your edit</div>
            <div className="bg-background px-3 py-2">Other tab</div>
          </div>
          {fields.map((f) => {
            const differs = f.mine !== f.theirs;
            const choice =
              mergeChoices[f.key] === "theirs" ? "theirs" : "mine";
            const setChoice = (next: ConflictMergeChoice) => {
              onMergeChoicesChange({ ...mergeChoices, [f.key]: next });
              announceChoice(f.label, next);
            };
            return (
              <div
                key={f.key}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-px bg-muted text-sm border-t border-input"
                data-testid={`${testIdPrefix}-row-${f.key}`}
                data-differs={differs ? "true" : "false"}
                data-merge-choice={differs ? choice : undefined}
              >
                <div className="bg-background px-3 py-2 font-medium text-muted-foreground">
                  {f.label}
                </div>
                <button
                  type="button"
                  disabled={!differs}
                  onClick={() => setChoice("mine")}
                  aria-pressed={differs ? choice === "mine" : undefined}
                  className={
                    differs
                      ? choice === "mine"
                        ? "bg-amber-100 dark:bg-amber-900/60 px-3 py-2 break-all text-left ring-2 ring-inset ring-amber-500 cursor-pointer"
                        : "bg-amber-50/40 dark:bg-amber-950/20 px-3 py-2 break-all text-left text-muted-foreground hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                      : "bg-background px-3 py-2 text-muted-foreground break-all text-left cursor-default"
                  }
                  title={
                    differs
                      ? choice === "mine"
                        ? "Using your edit for this field. Click the other side to switch."
                        : "Click to use your edit for this field."
                      : "Both sides have the same value for this field."
                  }
                  data-testid={`${testIdPrefix}-mine-${f.key}`}
                  data-selected={
                    differs ? (choice === "mine" ? "true" : "false") : undefined
                  }
                >
                  {f.mine}
                </button>
                <button
                  type="button"
                  disabled={!differs}
                  onClick={() => setChoice("theirs")}
                  aria-pressed={differs ? choice === "theirs" : undefined}
                  className={
                    differs
                      ? choice === "theirs"
                        ? "bg-amber-100 dark:bg-amber-900/60 px-3 py-2 break-all text-left ring-2 ring-inset ring-amber-500 cursor-pointer"
                        : "bg-amber-50/40 dark:bg-amber-950/20 px-3 py-2 break-all text-left text-muted-foreground hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                      : "bg-background px-3 py-2 text-muted-foreground break-all text-left cursor-default"
                  }
                  title={
                    differs
                      ? choice === "theirs"
                        ? "Using the other tab's value for this field. Click your edit to switch back."
                        : "Click to use the other tab's value for this field."
                      : "Both sides have the same value for this field."
                  }
                  data-testid={`${testIdPrefix}-theirs-${f.key}`}
                  data-selected={
                    differs
                      ? choice === "theirs"
                        ? "true"
                        : "false"
                      : undefined
                  }
                >
                  {f.theirs}
                </button>
              </div>
            );
          })}
          {!anyDiff && (
            <div
              className="border-t border-input bg-background px-3 py-2 text-xs text-muted-foreground"
              data-testid={`${testIdPrefix}-no-diff`}
            >
              {noDiffMessage}
            </div>
          )}
          {anyDiff && showBulkReset && (
            <div
              className="border-t border-input bg-background px-3 py-2 flex flex-wrap items-center gap-2"
              data-testid={`${testIdPrefix}-bulk-reset`}
            >
              <span className="text-xs text-muted-foreground mr-auto">
                Reset every differing row to one side:
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const next: Record<string, ConflictMergeChoice> = {};
                  for (const f of fields) {
                    if (f.mine !== f.theirs) next[f.key] = "mine";
                  }
                  onMergeChoicesChange(next);
                  setAnnouncement(
                    "All differing rows now using your edit.",
                  );
                }}
                data-testid={`button-${testIdPrefix}-reset-mine`}
                title="Set every differing row back to your edit. Rows where both sides agree are left untouched."
              >
                Reset all to mine
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const next: Record<string, ConflictMergeChoice> = {};
                  for (const f of fields) {
                    if (f.mine !== f.theirs) next[f.key] = "theirs";
                  }
                  onMergeChoicesChange(next);
                  setAnnouncement(
                    "All differing rows now using the other tab's value.",
                  );
                }}
                data-testid={`button-${testIdPrefix}-reset-theirs`}
                title="Set every differing row to the other tab's value. Rows where both sides agree are left untouched."
              >
                Reset all to theirs
              </Button>
            </div>
          )}
          {anyDiff && (
            <div
              className="border-t border-input bg-background px-3 py-2 text-xs text-muted-foreground"
              data-testid={`${testIdPrefix}-merge-hint`}
            >
              {mergeHintMessage}
            </div>
          )}
          {anyDiff && (() => {
            // Task #398 — live tally of which side each differing
            // row will commit to. The per-row toggles and bulk-reset
            // buttons are easy to miss on a many-row diff; this
            // single line right above Save merged catches "I forgot
            // to flip that one" before it lands in the DB. Only
            // differing rows are counted (identical rows have no
            // choice and are ignored by the commit path either way).
            // Mirrors the same `=== "theirs" ? "theirs" : "mine"`
            // resolution the row buttons use, so the numbers can
            // never disagree with the row indicators. Lives in the
            // shared dialog so both the saved-view and Default-view
            // collision flows pick it up automatically.
            const differingKeys = fields
              .filter((f) => f.mine !== f.theirs)
              .map((f) => f.key);
            const theirsCount = differingKeys.filter(
              (k) => mergeChoices[k] === "theirs",
            ).length;
            const mineCount = differingKeys.length - theirsCount;
            const fieldWord = (n: number) => (n === 1 ? "field" : "fields");
            return (
              <div
                className="border-t border-input bg-background px-3 py-2 text-xs font-medium"
                data-testid={`${testIdPrefix}-merge-summary`}
                data-mine-count={mineCount}
                data-theirs-count={theirsCount}
              >
                Saving {mineCount} {fieldWord(mineCount)} from your edit
                and {theirsCount} from the other tab.
              </div>
            );
          })()}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            variant="outline"
            onClick={onUseTheirs}
            data-testid={`button-${testIdPrefix}-use-theirs`}
          >
            Use theirs
          </Button>
          <Button
            variant="outline"
            onClick={onSaveMerged}
            data-testid={`button-${testIdPrefix}-save-merged`}
            title="Save a merged result using whichever side you picked per row."
          >
            Save merged
          </Button>
          <Button
            onClick={onKeepMine}
            data-testid={`button-${testIdPrefix}-keep-mine`}
          >
            Keep mine
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
