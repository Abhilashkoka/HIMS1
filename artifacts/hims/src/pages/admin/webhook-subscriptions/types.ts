export type SubSort =
  | null
  | "bytes_desc" | "bytes_asc"
  | "rows_desc" | "rows_asc"
  | "url_asc" | "url_desc"
  | "branch_asc" | "branch_desc"
  | "events_asc" | "events_desc";

export interface SharedViewEventSnapshotDTO {
  subSort: SubSort;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
}

export interface SharedViewEventDTO {
  id: number;
  actorUserId: number;
  actorName: string | null;
  viewName: string;
  action: "updated" | "deleted" | "hidden_by";
  createdAt: string;
  snapshot?: SharedViewEventSnapshotDTO | null;
  snapshotIsBackfilled?: boolean;
  snapshotInferredFromHistory?: boolean;
  targetUserId?: number | null;
}

export type SharedViewPresenceEditor = {
  userId: number;
  actorName: string | null;
  avatarUrl?: string | null;
  firstSeenAt?: string;
  lastSeenAt?: string;
  lastActivityAt?: string;
};
