import { useEffect, useState } from "react";

// Task #927: keep profile photos warm in memory so the chip-row in
// WebhookSubscriptions paints instantly on revisits instead of flashing
// empty while the `<img>` decodes.
//
// We deliberately use an `Image()` warmer (not `fetch` + blob URLs):
// it goes through the same browser image pipeline as `<img src>`, so
// it works regardless of CORS or auth-cookie posture on the photo
// host. Holding a reference to the loaded Image keeps its decoded
// pixels alive, so a sibling `<img>` mounted later with the same src
// paints from memory with no network round-trip.
//
// Cache key is the URL itself, so changing `hr_employees.photo`
// transparently invalidates the old entry.

const MAX_ENTRIES = 100;

type Entry = {
  img: HTMLImageElement;
  loaded: boolean;
};

// Insertion-ordered Map gives trivial LRU eviction.
const cache = new Map<string, Entry>();

function touch(url: string, entry: Entry): void {
  cache.delete(url);
  cache.set(url, entry);
  while (cache.size > MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

function warm(url: string): Entry {
  const existing = cache.get(url);
  if (existing) {
    touch(url, existing);
    return existing;
  }
  const img = new Image();
  img.referrerPolicy = "no-referrer";
  img.decoding = "async";
  img.src = url;
  const entry: Entry = { img, loaded: img.complete && img.naturalWidth > 0 };
  if (!entry.loaded) {
    img.addEventListener(
      "load",
      () => {
        const cached = cache.get(url);
        if (cached) cached.loaded = true;
      },
      { once: true },
    );
    img.addEventListener(
      "error",
      () => {
        // Drop failed entries so we don't hand back broken URLs as
        // "warm". The `<img>` in the consumer still tries the URL
        // directly and shows whatever the browser would normally show.
        cache.delete(url);
      },
      { once: true },
    );
  }
  touch(url, entry);
  return entry;
}

/**
 * Returns the URL to use for an `<img src>` and warms an in-memory
 * cache so subsequent mounts of the same URL paint instantly.
 *
 * Returns `null` for null/empty input. Always returns the original URL
 * for non-empty input — the cache works by keeping the decoded image
 * alive in memory rather than rewriting the src.
 */
export function useCachedImageSrc(url: string | null | undefined): string | null {
  const trimmed = url?.trim() ? url.trim() : null;
  const [, force] = useState(0);

  useEffect(() => {
    if (!trimmed) return;
    const entry = warm(trimmed);
    if (entry.loaded) return;
    let cancelled = false;
    const onLoad = () => {
      if (!cancelled) force((n) => n + 1);
    };
    entry.img.addEventListener("load", onLoad, { once: true });
    return () => {
      cancelled = true;
      entry.img.removeEventListener("load", onLoad);
    };
  }, [trimmed]);

  return trimmed;
}

// Test-only helpers.
export const __cachedImageSrcInternals = {
  clear(): void {
    cache.clear();
  },
  size(): number {
    return cache.size;
  },
  has(url: string): boolean {
    return cache.has(url);
  },
  isLoaded(url: string): boolean {
    return cache.get(url)?.loaded ?? false;
  },
  maxEntries: MAX_ENTRIES,
};
