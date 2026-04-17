import { authFetch } from "@/lib/authFetch";
const QUEUE_KEY = "hims-offline-queue";

export interface QueuedRequest {
  id: string;
  url: string;
  method: string;
  body: any;
  timestamp: number;
  type: string;
}

export function getQueue(): QueuedRequest[] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
  } catch {
    return [];
  }
}

export function addToQueue(req: Omit<QueuedRequest, "id" | "timestamp">): void {
  const queue = getQueue();
  queue.push({ ...req, id: crypto.randomUUID(), timestamp: Date.now() });
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

export function removeFromQueue(id: string): void {
  const queue = getQueue().filter((r) => r.id !== id);
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

export function clearQueue(): void {
  localStorage.setItem(QUEUE_KEY, "[]");
}

export async function syncQueue(token: string): Promise<{ synced: number; failed: number }> {
  const queue = getQueue();
  let synced = 0;
  let failed = 0;
  for (const req of queue) {
    try {
      const res = await authFetch(req.url, {
        method: req.method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(req.body),
      });
      if (res.ok) {
        removeFromQueue(req.id);
        synced++;
      } else {
        failed++;
      }
    } catch {
      failed++;
    }
  }
  return { synced, failed };
}

export function isOnline(): boolean {
  return navigator.onLine;
}
