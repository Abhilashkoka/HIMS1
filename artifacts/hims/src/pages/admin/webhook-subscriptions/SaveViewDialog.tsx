import React, { memo, useCallback } from "react";
import { AlertTriangle, RotateCw, Users } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SubSort, SharedViewPresenceEditor } from "./types";
import { PRESENCE_IDLE_AFTER_MS } from "./useSavedViewPresence";

export interface SaveViewDialogSavedView {
  name: string;
  scope?: "user" | "org";
}

export interface SaveViewDialogStalePeer {
  actorName: string | null;
  eventId: number;
}

export interface SaveViewDialogProps {
  open: boolean;
  onClose: () => void;
  saveViewName: string;
  setSaveViewName: (v: string) => void;
  saveViewError: string | null;
  setSaveViewError: (v: string | null) => void;
  saveViewShared: boolean;
  setSaveViewShared: (v: boolean) => void;
  savedViews: ReadonlyArray<SaveViewDialogSavedView>;
  subSort: SubSort;
  minMb: string;
  minRows: string;
  isOrgAdmin: boolean;
  staleSavePeer: SaveViewDialogStalePeer | null;
  // Subscribes the dialog to the 30s presence clock so elapsed-time
  // copy refreshes alongside the chip tooltip.
  presenceClockTick: number;
  // The full presence map is passed explicitly so React.memo's
  // shallow compare picks up presence changes (poll/SSE replaces the
  // Map reference each update). Without this, the stable
  // `otherEditorsFor` callback below would mask presence updates from
  // the memoized dialog and the "currently editing" banner would not
  // re-render when peers join or leave.
  sharedViewPresence: ReadonlyMap<string, SharedViewPresenceEditor[]>;
  // Refs are stable; reading `.current` inside render is fine here because
  // the parent forces a re-render on every relevant tick via
  // presenceClockTick / saveViewName / staleSavePeer.
  dialogOpenedAtRef: React.MutableRefObject<number | null>;
  lastActivityRef: React.MutableRefObject<number>;
  // Stable callbacks (parent wraps in useCallback or via a ref shim).
  otherEditorsFor: (viewName: string) => SharedViewPresenceEditor[];
  formatEditingFor: (firstSeenAt: string | undefined) => string | null;
  isEditorIdle: (e: SharedViewPresenceEditor) => boolean;
  commitSavedView: () => void;
  reloadLatestForSaveDialog: () => Promise<void> | void;
}

function SaveViewDialogImpl(props: SaveViewDialogProps) {
  const {
    open,
    onClose,
    saveViewName,
    setSaveViewName,
    saveViewError,
    setSaveViewError,
    saveViewShared,
    setSaveViewShared,
    savedViews,
    subSort,
    minMb,
    minRows,
    isOrgAdmin,
    staleSavePeer,
    presenceClockTick,
    sharedViewPresence,
    dialogOpenedAtRef,
    lastActivityRef,
    otherEditorsFor,
    formatEditingFor,
    isEditorIdle,
    commitSavedView,
    reloadLatestForSaveDialog,
  } = props;

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) onClose();
    },
    [onClose],
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent data-testid="dialog-save-subs-view">
        <DialogHeader>
          <DialogTitle>Save filter view</DialogTitle>
          <DialogDescription>
            Give this combination of sort + thresholds a friendly name.
            It will appear as a quick-pick chip above the filter row, and
            the copy-link button will use the name (e.g. <code>?view={saveViewName.trim() || "Heavy webhooks"}</code>) so the shared link reads cleanly.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="input-saved-view-name">View name</Label>
          <Input
            id="input-saved-view-name"
            value={saveViewName}
            onChange={(e) => { setSaveViewName(e.target.value); setSaveViewError(null); }}
            placeholder="Heavy webhooks > 50MB"
            maxLength={60}
            data-testid="input-saved-view-name"
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); commitSavedView(); }
            }}
          />
          <div className="text-xs text-muted-foreground">
            Captures sort: <strong>{subSort ?? "default"}</strong>
            {minMb.trim() && <>; storage &gt; <strong>{minMb.trim()} MB</strong></>}
            {minRows.trim() && <>; rows &gt; <strong>{minRows.trim()}</strong></>}.
          </div>
          {saveViewError && (
            <p className="text-sm text-destructive" data-testid="text-saved-view-error">
              {saveViewError}
            </p>
          )}
          {savedViews.some((v) =>
            v.name === saveViewName.trim()
            && (v.scope ?? "user") === (saveViewShared && isOrgAdmin ? "org" : "user"),
          ) && saveViewName.trim() !== "" && (
            <p className="text-xs text-amber-600 dark:text-amber-400" data-testid="text-saved-view-overwrite">
              A view named "{saveViewName.trim()}" already exists. Saving will update it.
            </p>
          )}
          {(() => {
            // Task #324: when another admin in the org currently has
            // this same shared view's Save dialog open, surface that
            // here so the editor can wait or coordinate before hitting
            // Save instead of silently overwriting their teammate's
            // change. Only meaningful when the toggle is on (this is
            // a shared save) and a name is entered.
            if (!saveViewShared || !isOrgAdmin) return null;
            const trimmed = saveViewName.trim();
            if (!trimmed) return null;
            // Touching `sharedViewPresence` here makes the dependency on
            // presence data explicit for both readers and React.memo —
            // even though `otherEditorsFor` is the actual lookup path
            // (it closes over the latest map via a parent ref shim).
            void sharedViewPresence;
            const others = otherEditorsFor(trimmed);
            if (others.length === 0) return null;
            // Task #400: each name carries a "(~3m)" elapsed-editing
            // suffix. `presenceClockTick` is touched here so the
            // formatted copy refreshes on the 30s tick alongside the
            // chip tooltip — without it React would only re-render the
            // dialog when its own props change.
            void presenceClockTick;
            const names = others
              .map((e) => e.actorName?.trim() || "Another admin")
              .join(", ");
            const namesWithDuration = others
              .map((e) => {
                const who = e.actorName?.trim() || "Another admin";
                const elapsed = formatEditingFor(e.firstSeenAt);
                const idle = isEditorIdle(e);
                if (!elapsed) return who;
                return idle ? `${who} (${elapsed}, idle)` : `${who} (${elapsed})`;
              })
              .join(", ");
            const anyActive = others.some((e) => !isEditorIdle(e));
            return (
              <p
                className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
                role="status"
                data-testid="text-saved-view-presence"
                data-editor-count={others.length}
                data-editor-any-active={anyActive ? "1" : "0"}
                data-editor-names={names}
              >
                <span
                  className="mt-1 inline-block h-2 w-2 flex-shrink-0 rounded-full bg-amber-500 animate-pulse"
                  aria-hidden="true"
                />
                <span>
                  {others.length === 1
                    ? `${namesWithDuration} is currently editing this shared view. Save now and you may overwrite their change.`
                    : `${namesWithDuration} are currently editing this shared view. Save now and you may overwrite their changes.`}
                </span>
              </p>
            );
          })()}
          {(() => {
            // Task #449 — gentle in-dialog self-nudge.
            if (!saveViewShared || !isOrgAdmin) return null;
            const openedAt = dialogOpenedAtRef.current;
            if (openedAt == null) return null;
            void presenceClockTick;
            const now = Date.now();
            const elapsedMs = Math.max(0, now - openedAt);
            if (elapsedMs < 60_000) return null;
            const elapsed = formatEditingFor(new Date(openedAt).toISOString());
            if (!elapsed) return null;
            const idle = now - lastActivityRef.current > PRESENCE_IDLE_AFTER_MS;
            return (
              <p
                className="text-xs text-muted-foreground"
                role="status"
                aria-live="polite"
                data-testid="text-saved-view-self-nudge"
                data-self-idle={idle ? "1" : "0"}
                data-elapsed={elapsed}
              >
                {idle
                  ? `Others now see you as idle — close or save soon (you've had this open for ${elapsed}).`
                  : `You've been editing this view for ${elapsed} — others can see you here.`}
              </p>
            );
          })()}
          {/*
            Task #350 — proactive "teammate just saved" warning.
          */}
          {staleSavePeer && open && saveViewShared && isOrgAdmin && (
            <div
              data-testid="block-saved-view-stale-warning"
              className="mt-2 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
              role="alert"
            >
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
              <div className="flex-1 min-w-0">
                <div className="font-medium">A teammate just saved this view</div>
                <div className="mt-0.5">
                  <span data-testid="text-saved-view-stale-actor">
                    {staleSavePeer.actorName?.trim() || "Another admin"}
                  </span>
                  {" "}updated "{saveViewName.trim()}" while you were editing.
                  Saving now will replace their changes — reload to see the latest first.
                </div>
                <div className="mt-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void reloadLatestForSaveDialog();
                    }}
                    data-testid="button-saved-view-reload-latest"
                  >
                    <RotateCw className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                    Reload latest
                  </Button>
                </div>
              </div>
            </div>
          )}
          {isOrgAdmin && (
            <label
              className="flex items-start gap-2 mt-2 rounded-md border border-input p-2 cursor-pointer"
              data-testid="label-saved-view-share"
            >
              <input
                type="checkbox"
                checked={saveViewShared}
                onChange={(e) => setSaveViewShared(e.target.checked)}
                className="mt-0.5"
                data-testid="checkbox-saved-view-share"
              />
              <span className="text-xs">
                <span className="inline-flex items-center gap-1 font-medium">
                  <Users className="h-3.5 w-3.5" /> Share with my org
                </span>
                <span className="block text-muted-foreground">
                  Every admin in your org will see this chip. Other org admins
                  can edit or remove it; everyone else will see it as read-only
                  until you publish updates.
                </span>
              </span>
            </label>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} data-testid="button-saved-view-cancel">
            Cancel
          </Button>
          <Button onClick={commitSavedView} data-testid="button-saved-view-confirm">
            Save view
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export const SaveViewDialog = memo(SaveViewDialogImpl);
SaveViewDialog.displayName = "SaveViewDialog";
