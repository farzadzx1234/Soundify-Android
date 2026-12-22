import { expect, it, vi } from "vitest";

it("bounds concurrent cold cover reads and releases slots after failures", async () => {
  const entries = Array.from({ length: 10 }, (_, i) => ({
    url: "https://example.org/" + i + ".jpg", sizeBytes: 4,
  }));
  let active = 0;
  let peak = 0;
  const match = vi.fn(async (url: string) => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    if (url === entries[0].url) throw new Error("cache unavailable");
    return new Response(new Blob(["test"], { type: "image/jpeg" }));
  });
  vi.stubGlobal("window", {
    caches: { open: async () => ({ match }) },
    localStorage: { getItem: () => JSON.stringify(entries) },
  });
  try {
    const { getCachedCoverUrl } = await import("@/lib/coverCacheManager");
    const results = await Promise.all([...entries, entries[1]].map(e => getCachedCoverUrl(e.url)));
    expect(peak).toBe(3);
    expect(match).toHaveBeenCalledTimes(10);
    expect(results[0]).toBeNull();
    expect(results.slice(1).every(Boolean)).toBe(true);
    for (const result of results) if (result) URL.revokeObjectURL(result);
  } finally {
    vi.unstubAllGlobals();
  }
});
