import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import {
  useCachedImageSrc,
  __cachedImageSrcInternals,
} from "../useCachedImageSrc";

describe("useCachedImageSrc", () => {
  beforeEach(() => {
    __cachedImageSrcInternals.clear();
  });
  afterEach(() => {
    __cachedImageSrcInternals.clear();
  });

  it("returns null for null/empty input", () => {
    const { result: nullResult } = renderHook(() => useCachedImageSrc(null));
    expect(nullResult.current).toBeNull();

    const { result: blankResult } = renderHook(() =>
      useCachedImageSrc("   "),
    );
    expect(blankResult.current).toBeNull();
  });

  it("returns the trimmed URL and warms the cache on mount", () => {
    const url = "https://example.com/photo-a.jpg";
    const { result } = renderHook(() => useCachedImageSrc(`  ${url}  `));

    expect(result.current).toBe(url);
    expect(__cachedImageSrcInternals.has(url)).toBe(true);
  });

  it("reuses the same cache entry across remounts of the same URL", () => {
    const url = "https://example.com/photo-b.jpg";

    const first = renderHook(() => useCachedImageSrc(url));
    expect(__cachedImageSrcInternals.has(url)).toBe(true);
    const sizeAfterFirst = __cachedImageSrcInternals.size();
    first.unmount();

    renderHook(() => useCachedImageSrc(url));
    expect(__cachedImageSrcInternals.size()).toBe(sizeAfterFirst);
    expect(__cachedImageSrcInternals.has(url)).toBe(true);
  });

  it("treats different URLs as separate cache entries", () => {
    const a = "https://example.com/photo-a.jpg";
    const b = "https://example.com/photo-b.jpg";

    renderHook(() => useCachedImageSrc(a));
    renderHook(() => useCachedImageSrc(b));

    expect(__cachedImageSrcInternals.has(a)).toBe(true);
    expect(__cachedImageSrcInternals.has(b)).toBe(true);
    expect(__cachedImageSrcInternals.size()).toBe(2);
  });

  it("evicts the oldest entry when exceeding the LRU cap", () => {
    const cap = __cachedImageSrcInternals.maxEntries;

    for (let i = 0; i < cap; i++) {
      const { unmount } = renderHook(() =>
        useCachedImageSrc(`https://example.com/p-${i}.jpg`),
      );
      unmount();
    }

    expect(__cachedImageSrcInternals.size()).toBe(cap);
    expect(__cachedImageSrcInternals.has("https://example.com/p-0.jpg")).toBe(
      true,
    );

    renderHook(() =>
      useCachedImageSrc("https://example.com/p-overflow.jpg"),
    );

    expect(__cachedImageSrcInternals.size()).toBe(cap);
    expect(__cachedImageSrcInternals.has("https://example.com/p-0.jpg")).toBe(
      false,
    );
    expect(
      __cachedImageSrcInternals.has("https://example.com/p-overflow.jpg"),
    ).toBe(true);
  });

  it("touching an existing entry promotes it to most-recently-used", () => {
    const cap = __cachedImageSrcInternals.maxEntries;

    for (let i = 0; i < cap; i++) {
      renderHook(() => useCachedImageSrc(`https://example.com/q-${i}.jpg`));
    }

    // Re-access q-0 so it becomes most recently used.
    renderHook(() => useCachedImageSrc("https://example.com/q-0.jpg"));

    // Adding a fresh URL should now evict q-1, not q-0.
    renderHook(() => useCachedImageSrc("https://example.com/q-fresh.jpg"));

    expect(__cachedImageSrcInternals.has("https://example.com/q-0.jpg")).toBe(
      true,
    );
    expect(__cachedImageSrcInternals.has("https://example.com/q-1.jpg")).toBe(
      false,
    );
  });
});
