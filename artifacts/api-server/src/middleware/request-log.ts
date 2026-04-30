// In-memory tracker of recent 5xx responses on this API replica.
// Per-process: each replica keeps its own bounded ring buffer.
import type { NextFunction, Request, Response } from "express";

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const DEFAULT_BUFFER_CAP = 5_000;
const DEFAULT_ALERT_THRESHOLD = 5;

interface TrackerState {
  buffer: number[];
  cap: number;
  startedAtMs: number;
  // Sticky once the buffer has had to drop a sample, so the UI can
  // keep flagging "lower bound" even after the buffer drains.
  capacityReached: boolean;
}

function createState(cap: number = DEFAULT_BUFFER_CAP): TrackerState {
  return { buffer: [], cap, startedAtMs: Date.now(), capacityReached: false };
}

let state: TrackerState = createState();

export function recordServerError(nowMs: number = Date.now()): void {
  if (!Number.isFinite(nowMs)) return;
  if (state.buffer.length >= state.cap) {
    state.buffer.shift();
    state.capacityReached = true;
  }
  state.buffer.push(nowMs);
}

export function __resetRecentErrorsTrackerForTests(cap?: number): void {
  state = createState(cap);
}

function readAlertThresholdFromEnv(): number {
  const raw = process.env["API_RECENT_ERRORS_ALERT_THRESHOLD"];
  if (typeof raw !== "string") return DEFAULT_ALERT_THRESHOLD;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_ALERT_THRESHOLD;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_ALERT_THRESHOLD;
  return Math.floor(n);
}

function readReplicaIdFromEnv(): string | null {
  const raw = process.env["API_REPLICA_ID"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.length > 64 ? trimmed.slice(0, 64) : trimmed;
}

export interface RecentErrorCounts {
  last5mCount: number;
  last15mCount: number;
  windowShortMs: number;
  windowLongMs: number;
  alertThreshold: number;
  observedSinceMs: number;
  capacityReached: boolean;
  replicaId: string | null;
}

export function getRecentErrorCounts(nowMs: number = Date.now()): RecentErrorCounts {
  const longCutoff = nowMs - FIFTEEN_MINUTES_MS;
  while (state.buffer.length > 0 && state.buffer[0]! < longCutoff) {
    state.buffer.shift();
  }

  const shortCutoff = nowMs - FIVE_MINUTES_MS;
  let last5mCount = 0;
  for (let i = state.buffer.length - 1; i >= 0; i--) {
    if (state.buffer[i]! >= shortCutoff) last5mCount++;
    else break;
  }

  return {
    last5mCount,
    last15mCount: state.buffer.length,
    windowShortMs: FIVE_MINUTES_MS,
    windowLongMs: FIFTEEN_MINUTES_MS,
    alertThreshold: readAlertThresholdFromEnv(),
    observedSinceMs: Math.max(0, nowMs - state.startedAtMs),
    capacityReached: state.capacityReached,
    replicaId: readReplicaIdFromEnv(),
  };
}

export function recordResponseOutcomes() {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.on("finish", () => {
      const code = res.statusCode;
      if (typeof code === "number" && code >= 500 && code < 600) {
        recordServerError();
      }
    });
    next();
  };
}
