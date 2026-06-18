import { useCallback, useEffect, useRef, useState } from "react";
import {
  listVisitSymptomPhotos,
  uploadVisitSymptomPhoto,
  setSymptomPhotoIncluded,
  reanalyzeSymptomPhoto,
  deleteSymptomPhoto,
  fileToBase64,
  type SymptomPhoto,
} from "@/lib/symptom-photos-api";
import { SymptomPhotoAiCard } from "./SymptomPhotoAiCard";

/**
 * OPD pre-consultation symptom photos panel.
 *
 * A nurse captures photos on a clinic mobile device before the doctor sees the
 * patient; each is auto-analysed by the vision AI on upload. The doctor toggles
 * "Include in SOAP" per photo to surface it (and its findings) inside the note.
 *
 * Photos whose AI status is still `analyzing`/`pending` are polled until they
 * settle so the findings appear without a manual refresh.
 */

const ANALYZING = new Set(["pending", "analyzing"]);
// Base64 inflates payload ~33%, so an 8MB raw image becomes ~11MB JSON —
// safely under the route-level 12MB body parser on the server.
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_MB_LABEL = "8MB";

export function SymptomPhotosPanel({
  visitId,
  canEdit,
}: {
  visitId: number;
  canEdit: boolean;
}) {
  const [photos, setPhotos] = useState<SymptomPhoto[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [storageConfigured, setStorageConfigured] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bodySite, setBodySite] = useState("");
  const [caption, setCaption] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await listVisitSymptomPhotos(visitId);
      setPhotos(data.photos);
      setStorageConfigured(data.storageConfigured);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load photos");
    } finally {
      setLoading(false);
    }
  }, [visitId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while any photo is still being analysed.
  useEffect(() => {
    const pending = photos.some((p) => ANALYZING.has(p.aiStatus));
    if (!pending) return;
    pollRef.current = setTimeout(() => {
      void load();
    }, 4000);
    return () => {
      if (pollRef.current) clearTimeout(pollRef.current);
    };
  }, [photos, load]);

  const handleFiles = useCallback(
    async (files: FileList | null) => {
      if (!files || files.length === 0) return;
      setUploading(true);
      setError(null);
      try {
        for (const file of Array.from(files)) {
          if (!file.type.startsWith("image/")) {
            setError(`Skipped non-image file: ${file.name}`);
            continue;
          }
          if (file.size > MAX_BYTES) {
            setError(`"${file.name}" is too large (max ${MAX_MB_LABEL})`);
            continue;
          }
          const imageBase64 = await fileToBase64(file);
          await uploadVisitSymptomPhoto(visitId, {
            imageBase64,
            contentType: file.type,
            bodySite: bodySite.trim() || undefined,
            caption: caption.trim() || undefined,
          });
        }
        setBodySite("");
        setCaption("");
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Upload failed");
      } finally {
        setUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    },
    [visitId, bodySite, caption, load],
  );

  const onToggleInclude = useCallback(async (photo: SymptomPhoto) => {
    const next = !photo.includedInSoap;
    setPhotos((prev) =>
      prev.map((p) => (p.id === photo.id ? { ...p, includedInSoap: next } : p)),
    );
    try {
      await setSymptomPhotoIncluded(photo.id, next);
    } catch {
      setPhotos((prev) =>
        prev.map((p) =>
          p.id === photo.id ? { ...p, includedInSoap: !next } : p,
        ),
      );
    }
  }, []);

  const onReanalyze = useCallback(async (photo: SymptomPhoto) => {
    setPhotos((prev) =>
      prev.map((p) => (p.id === photo.id ? { ...p, aiStatus: "analyzing" } : p)),
    );
    try {
      const updated = await reanalyzeSymptomPhoto(photo.id);
      setPhotos((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Re-analysis failed");
      await load();
    }
  }, [load]);

  const onDelete = useCallback(async (photo: SymptomPhoto) => {
    if (!window.confirm("Delete this symptom photo? This cannot be undone.")) return;
    const prev = photos;
    setPhotos((p) => p.filter((x) => x.id !== photo.id));
    try {
      await deleteSymptomPhoto(photo.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
      setPhotos(prev);
    }
  }, [photos]);

  return (
    <div className="space-y-4">
      {!storageConfigured && (
        <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Object storage is not configured — symptom photo uploads are disabled.
        </div>
      )}
      {error && (
        <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      {canEdit && storageConfigured && (
        <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 p-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">
                Body site (optional)
              </label>
              <input
                type="text"
                value={bodySite}
                onChange={(e) => setBodySite(e.target.value)}
                placeholder="e.g. Left forearm"
                className="w-full rounded border px-2 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">
                Caption (optional)
              </label>
              <input
                type="text"
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                placeholder="e.g. Rash spreading since 2 days"
                className="w-full rounded border px-2 py-1.5 text-sm"
              />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              multiple
              className="hidden"
              onChange={(e) => handleFiles(e.target.files)}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                <circle cx="12" cy="13" r="4" />
              </svg>
              {uploading ? "Uploading…" : "Capture / Upload Photo"}
            </button>
            <span className="self-center text-xs text-gray-500">
              Opens the camera on mobile. AI analyses each photo automatically.
            </span>
          </div>
        </div>
      )}

      {loading ? (
        <div className="text-sm text-gray-400">Loading photos…</div>
      ) : photos.length === 0 ? (
        <div className="rounded border border-gray-100 bg-white px-3 py-6 text-center text-sm text-gray-400">
          No symptom photos captured for this visit yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {photos.map((photo) => (
            <div key={photo.id} className="overflow-hidden rounded-lg border bg-white">
              {photo.url ? (
                <a href={photo.url} target="_blank" rel="noreferrer" className="block">
                  <img
                    src={photo.url}
                    alt={photo.caption || photo.bodySite || "Symptom photo"}
                    className="h-48 w-full bg-gray-100 object-cover"
                    loading="lazy"
                  />
                </a>
              ) : (
                <div className="flex h-48 w-full items-center justify-center bg-gray-100 text-sm text-gray-400">
                  Image unavailable
                </div>
              )}
              <div className="space-y-2 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    {photo.bodySite && (
                      <div className="text-sm font-medium text-gray-800">{photo.bodySite}</div>
                    )}
                    {photo.caption && (
                      <div className="text-xs text-gray-500">{photo.caption}</div>
                    )}
                    <div className="mt-0.5 text-[11px] text-gray-400">
                      {new Date(photo.createdAt).toLocaleString()}
                      {photo.source === "vc_patient" ? " · patient-uploaded" : " · clinic"}
                    </div>
                  </div>
                  <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs font-medium text-gray-700">
                    <input
                      type="checkbox"
                      checked={photo.includedInSoap}
                      disabled={!canEdit}
                      onChange={() => onToggleInclude(photo)}
                      className="h-4 w-4"
                    />
                    In SOAP
                  </label>
                </div>

                <SymptomPhotoAiCard photo={photo} />

                {canEdit && (
                  <div className="flex gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => onReanalyze(photo)}
                      disabled={ANALYZING.has(photo.aiStatus)}
                      className="text-xs font-medium text-purple-700 hover:underline disabled:opacity-40"
                    >
                      Re-analyse
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(photo)}
                      className="text-xs font-medium text-red-600 hover:underline"
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
