import { useEffect, useState } from "react";
import {
  listVisitSymptomPhotos,
  type SymptomPhoto,
} from "@/lib/symptom-photos-api";
import { SymptomPhotoAiCard } from "./SymptomPhotoAiCard";

/**
 * Read-only summary of the symptom photos the doctor has marked "Include in
 * SOAP". Rendered inside the SOAP note so the captured images + AI findings sit
 * alongside the clinical narrative. Mounts when the SOAP tab opens (re-fetching
 * fresh include state); capture/toggle lives in the Symptom Photos tab.
 */
export function IncludedSymptomPhotos({ visitId }: { visitId: number }) {
  const [photos, setPhotos] = useState<SymptomPhoto[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await listVisitSymptomPhotos(visitId);
        if (active) setPhotos(data.photos.filter((p) => p.includedInSoap));
      } catch {
        if (active) setPhotos([]);
      } finally {
        if (active) setLoaded(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [visitId]);

  if (!loaded || photos.length === 0) return null;

  return (
    <div className="rounded-lg border border-purple-100 bg-purple-50/30 p-3">
      <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-purple-700">
        Symptom Photos ({photos.length})
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {photos.map((photo) => (
          <div key={photo.id} className="overflow-hidden rounded border bg-white">
            {photo.url ? (
              <a href={photo.url} target="_blank" rel="noreferrer" className="block">
                <img
                  src={photo.url}
                  alt={photo.caption || photo.bodySite || "Symptom photo"}
                  className="h-40 w-full bg-gray-100 object-cover"
                  loading="lazy"
                />
              </a>
            ) : (
              <div className="flex h-40 w-full items-center justify-center bg-gray-100 text-xs text-gray-400">
                Image unavailable
              </div>
            )}
            <div className="space-y-2 p-2.5">
              {(photo.bodySite || photo.caption) && (
                <div>
                  {photo.bodySite && (
                    <div className="text-sm font-medium text-gray-800">{photo.bodySite}</div>
                  )}
                  {photo.caption && (
                    <div className="text-xs text-gray-500">{photo.caption}</div>
                  )}
                </div>
              )}
              <SymptomPhotoAiCard photo={photo} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
