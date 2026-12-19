import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  isSlowCoverCdn,
  optimizeCoverUrlForDisplay,
  unwrapProxiedExternalCoverUrl,
} from "@/lib/coverUrlOptimizer";
import {
  cacheCoverImage,
  clearCoverCache,
  getCachedCoverUrl,
  getCachedCoverUrlSync,
  scheduleDeferredCoverPrefetch,
} from "@/lib/coverCacheManager";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.2.49 Fast Cover Art Loading & Zero Duplicate Fetch", () => {
  beforeEach(async () => {
    await clearCoverCache();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await clearCoverCache();
  });

  it("unwraps legacy /api/stream/external-cover proxy URLs while preserving fallback", () => {
    const inner = "https://i.ytimg.com/vi/46BCczO_cq4/hq720.jpg";
    const proxied = `https://soundify.mashhad-ix.ir/api/stream/external-cover?url=${encodeURIComponent(inner)}&id=ext-yt-1`;
    expect(unwrapProxiedExternalCoverUrl(proxied)).toEqual({
      directUrl: inner,
      proxyFallbackUrl: proxied,
    });
    expect(unwrapProxiedExternalCoverUrl("https://i.scdn.co/image/ab67616d00001e02abc")).toEqual({
      directUrl: "https://i.scdn.co/image/ab67616d00001e02abc",
      proxyFallbackUrl: "",
    });
  });

  it("right-sizes CDN URLs per display slot and preserves hero/local/blob URLs", () => {
    const dz1000 = "https://cdn-images.dzcdn.net/images/cover/5c8b9fe62c67cb0257ea76bcdf4ee06f/1000x1000-000000-80-0-0.jpg";
    expect(optimizeCoverUrlForDisplay(dz1000, "thumb")).toContain("/250x250-000000-80-0-0.jpg");
    expect(optimizeCoverUrlForDisplay(dz1000, "card")).toContain("/500x500-000000-80-0-0.jpg");
    expect(optimizeCoverUrlForDisplay(dz1000, "hero")).toBe(dz1000);

    const sc500 = "https://i1.sndcdn.com/artworks-0X76MgXaYEDB6BdF-nTjExw-t500x500.jpg";
    expect(optimizeCoverUrlForDisplay(sc500, "thumb")).toContain("-t200x200.jpg");
    expect(optimizeCoverUrlForDisplay(sc500, "card")).toContain("-t300x300.jpg");

    const mz600 = "https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/02/1d/30/17UM1IM17026.rgb.jpg/600x600bb.jpg";
    expect(optimizeCoverUrlForDisplay(mz600, "thumb")).toContain("/200x200bb.jpg");
    expect(optimizeCoverUrlForDisplay(mz600, "card")).toContain("/300x300bb.jpg");

    const sp640 = "https://i.scdn.co/image/ab67616d0000b2731aef3addac839f60b4dd6343";
    expect(optimizeCoverUrlForDisplay(sp640, "thumb")).toContain("ab67616d00001e021aef3addac839f60b4dd6343");
    expect(optimizeCoverUrlForDisplay(sp640, "card")).toContain("ab67616d00001e021aef3addac839f60b4dd6343");

    const ytMax = "https://i.ytimg.com/vi/46BCczO_cq4/hq720.jpg?sqp=-oaymwEK";
    expect(optimizeCoverUrlForDisplay(ytMax, "thumb")).toContain("/mqdefault.jpg");
    expect(optimizeCoverUrlForDisplay(ytMax, "card")).toContain("/mqdefault.jpg");

    const gg = "https://lh3.googleusercontent.com/abc=w544-h544-l90-rj";
    expect(optimizeCoverUrlForDisplay(gg, "thumb")).toContain("=w226-h226");
    expect(optimizeCoverUrlForDisplay(gg, "card")).toContain("=w360-h360");

    expect(optimizeCoverUrlForDisplay("blob:https://localhost/123", "thumb")).toBe("blob:https://localhost/123");
    expect(optimizeCoverUrlForDisplay("data:image/png;base64,abc", "thumb")).toBe("data:image/png;base64,abc");
    expect(optimizeCoverUrlForDisplay("/covers/track-02.jpg", "thumb")).toBe("/covers/track-02.jpg");

    expect(isSlowCoverCdn(mz600)).toBe(true);
    expect(isSlowCoverCdn("/api/stream/external-cover?url=x")).toBe(true);
    expect(isSlowCoverCdn(dz1000)).toBe(false);
  });

  it("short-circuits CacheStorage on misses, exposes sync cache hits, and defers prefetch", async () => {
    const origWindow = (globalThis as unknown as { window?: unknown }).window;
    const lsStore = new Map<string, string>();
    const openSpy = vi.fn(async () => ({
      match: vi.fn(async () => undefined),
      put: vi.fn(async () => undefined),
      delete: vi.fn(async () => true),
    }));
    const mockWin = {
      caches: { open: openSpy, delete: vi.fn(async () => true) },
      localStorage: {
        getItem: (k: string) => lsStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          lsStore.set(k, v);
        },
        removeItem: (k: string) => {
          lsStore.delete(k);
        },
      },
    };
    Object.defineProperty(globalThis, "window", {
      value: mockWin,
      configurable: true,
      writable: true,
    });

    try {
      expect(getCachedCoverUrlSync("https://example.com/miss.jpg")).toBeNull();
      expect(await getCachedCoverUrl("https://example.com/miss.jpg")).toBeNull();
      expect(openSpy).not.toHaveBeenCalled();

      const hitUrl = "https://example.com/hit.jpg";
      await cacheCoverImage(hitUrl, new Blob(["img"], { type: "image/jpeg" }));
      expect(getCachedCoverUrlSync(hitUrl)).not.toBeNull();
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as unknown as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, "window", {
          value: origWindow,
          configurable: true,
          writable: true,
        });
      }
    }

    vi.useFakeTimers();
    const fetcher = vi.fn(async () => true);
    scheduleDeferredCoverPrefetch("https://example.com/defer-1.jpg", fetcher);
    scheduleDeferredCoverPrefetch("https://example.com/defer-1.jpg", fetcher);
    expect(fetcher).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2300);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("https://example.com/defer-1.jpg");
  });

  it("enforces fast cover contracts across UI components and native Android plugins", () => {
    const optImg = read("src/components/OptimizedTrackImage.tsx");
    expect(optImg).toContain("optimizeCoverUrlForDisplay");
    expect(optImg).toContain("unwrapProxiedExternalCoverUrl");
    expect(optImg).toContain("getCachedCoverUrlSync");
    expect(optImg).toContain("scheduleDeferredCoverPrefetch(currentSrc, prefetchCover)");
    expect(optImg).toContain("isCoverCached(httpTarget)");

    const mosaic = read("src/components/PlaylistMosaic.tsx");
    expect(mosaic).toContain("optimizeCoverUrlForDisplay");
    expect(mosaic).toContain("getCachedCoverUrlSync");
    expect(mosaic).toContain("isCoverCached(cleanRaw)");
    expect(mosaic).toContain("fetchPriority=");

    const artist = read("src/liquidglass/LiquidGlassArtistSheet.tsx");
    expect(artist).toContain("visibleTrackLimit");
    expect(artist).toContain("priority={index < 12}");
    expect(artist).toContain('size="thumb"');
    expect(artist).toContain("motionReady");
    expect(artist).toContain("isSlowCoverCdn");

    const modal = read("src/components/ConnectedPlaylistDetailModal.tsx");
    expect(modal).toContain("enrichSpotifyTrackCoversNative");
    expect(modal).toContain("priority={idx < 12}");
    expect(modal).toContain('size="thumb"');

    const hub = read("src/components/ConnectedPlatformsHub.tsx");
    expect(hub).toContain("lazy={idx >= 6}");

    const vTable = read("src/components/VirtualizedTrackTable.tsx");
    expect(vTable).toContain('size="thumb"');
    expect(vTable).toContain("priority");

    const plClient = read("src/app/playlist/[id]/PlaylistClient.tsx");
    expect(plClient).toContain("concurrency: 1, maxItems: 24");
    expect(plClient).toContain("2500");

    const connJava = read("android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java");
    expect(connJava).toContain("SPOTIFY_TRACK_COVER_CACHE");
    expect(connJava).toContain("spotifyWebApiCooldownUntilMs");
    expect(connJava).toContain("public void enrichSpotifyTrackCovers(");
    expect(connJava).toContain("final int syncLimit = 14;");

    const motionJava = read("android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java");
    expect(motionJava).toContain('trCover = tr.optString("artworkUrl100", "").trim().replaceAll("\\\\d+x\\\\d+bb", "300x300bb");');
    expect(motionJava).toContain('String cover = item.optString("cover_big", "");');
  });
});
