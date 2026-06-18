/**
 * Pre-consultation symptom photos — frontend API client.
 *
 * Thin wrappers around `authFetch` for the OPD symptom-photo endpoints. The AI
 * findings JSON shape mirrors the AI service's `/ai/multimodal` contract.
 */
import { authFetch } from "./authFetch";

const API = import.meta.env.VITE_API_URL || "";

export type SymptomPhotoSource = "opd_nurse" | "vc_patient";
export type SymptomPhotoAiStatus =
  | "pending"
  | "analyzing"
  | "done"
  | "error"
  | "unavailable";

export interface SymptomPhotoCondition {
  condition: string;
  confidence?: "low" | "moderate" | "high";
  reasoning?: string;
}

export interface SymptomPhotoFinding {
  image_index?: number;
  observation?: string;
  possible_conditions?: SymptomPhotoCondition[];
  red_flags?: string[];
}

export interface SymptomPhotoAiResult {
  findings?: SymptomPhotoFinding[];
  overall_impression?: string;
  recommended_next_steps?: string[];
  urgent_review_needed?: boolean;
  disclaimer?: string;
  /** Free-text fallback when the model did not return structured JSON. */
  text?: string;
  [key: string]: unknown;
}

export interface SymptomPhoto {
  id: number;
  source: SymptomPhotoSource;
  visitId: number | null;
  vcConsultationId: number | null;
  patientId: number | null;
  bodySite: string | null;
  caption: string | null;
  includedInSoap: boolean;
  aiStatus: SymptomPhotoAiStatus;
  aiFindings: SymptomPhotoAiResult | null;
  aiModel: string | null;
  aiError: string | null;
  aiAnalyzedAt: string | null;
  uploadedBy: number | null;
  createdAt: string;
  url: string | null;
}

export interface ListSymptomPhotosResponse {
  photos: SymptomPhoto[];
  storageConfigured: boolean;
}

async function asJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error) detail = body.error;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export async function listVisitSymptomPhotos(
  visitId: number,
): Promise<ListSymptomPhotosResponse> {
  const res = await authFetch(`${API}/api/opd/visits/${visitId}/symptom-photos`);
  return asJson<ListSymptomPhotosResponse>(res);
}

export interface UploadSymptomPhotoArgs {
  imageBase64: string;
  contentType: string;
  bodySite?: string;
  caption?: string;
}

export async function uploadVisitSymptomPhoto(
  visitId: number,
  args: UploadSymptomPhotoArgs,
): Promise<SymptomPhoto> {
  const res = await authFetch(
    `${API}/api/opd/visits/${visitId}/symptom-photos`,
    { method: "POST", body: JSON.stringify(args) },
  );
  return asJson<SymptomPhoto>(res);
}

export async function setSymptomPhotoIncluded(
  photoId: number,
  included: boolean,
): Promise<SymptomPhoto> {
  const res = await authFetch(
    `${API}/api/opd/symptom-photos/${photoId}/include`,
    { method: "PATCH", body: JSON.stringify({ included }) },
  );
  return asJson<SymptomPhoto>(res);
}

export async function reanalyzeSymptomPhoto(
  photoId: number,
): Promise<SymptomPhoto> {
  const res = await authFetch(
    `${API}/api/opd/symptom-photos/${photoId}/reanalyze`,
    { method: "POST" },
  );
  return asJson<SymptomPhoto>(res);
}

export async function deleteSymptomPhoto(photoId: number): Promise<void> {
  const res = await authFetch(
    `${API}/api/opd/symptom-photos/${photoId}`,
    { method: "DELETE" },
  );
  await asJson<{ ok: boolean }>(res);
}

/** Read a File/Blob as a bare base64 string (no data: prefix). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}
