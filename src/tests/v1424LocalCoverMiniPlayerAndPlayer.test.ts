import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.4.24 local cover parity across Library, MiniPlayer, and NowPlaying", () => {
  it("guards against file:// cover URLs in PlayerContext and strips huge data:image covers from localStorage", () => {
    const ctx = read("src/context/PlayerContext.tsx");
    expect(ctx).toContain('!rawLocalCoverUri.startsWith("file://")');
    expect(ctx).toContain('track.coverUrl && track.coverUrl.startsWith("data:image/")');
    expect(ctx).toContain("coverUri:");
  });

  it("caches local covers by both trackId and audioUri with LRU refresh and in-flight deduplication", () => {
    const exp = read("src/lib/mediaExport.ts");
    expect(exp).toContain("const MAX_LOCAL_COVER_DATA_URLS = 400;");
    expect(exp).toContain("const localCoverInFlight = new Map<string, Promise<string | null>>();");
    expect(exp).toContain("export function getCachedLocalDeviceCoverDataUrl(trackId?: string, audioUri?: string, coverUri?: string)");
    expect(exp).toContain("setLocalCoverCacheEntry(`uri:${opts.audioUri}`, dataUrl);");
    expect(exp).toContain("setLocalCoverCacheEntry(`cover:${opts.coverUri}`, dataUrl);");
  });

  it("passes audioUri/coverUri in OptimizedTrackImage and rejects raw file:// img srcs", () => {
    const img = read("src/components/OptimizedTrackImage.tsx");
    expect(img).toContain('src.startsWith("content://") || src.startsWith("file://")');
    expect(img).toContain("getCachedLocalDeviceCoverDataUrl(trackId, audioUri,");
    expect(img).toContain("coverUri: contentCoverUri,");
    expect(img).toContain("const decodedFallback = trackId ? lastDecodedCoverByTrackId.get(trackId) : undefined;");
    expect(img).toContain('httpTarget.startsWith("content://") || httpTarget.startsWith("file://")');
  });

  it("guards cold-start hydration against spurious unplayable stream errors", () => {
    const ctx = read("src/context/PlayerContext.tsx");
    expect(ctx).toContain("!localSessionStartedRef.current ||");
    expect(ctx).toContain("nativeMountHydratingRef.current");
    expect(ctx).toContain("!isPlayingRef.current ||");
  });

  it("adds ParcelFileDescriptor and albumArtUri ContentResolver fallbacks in MediaStorePlugin", () => {
    const java = read("android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java");
    expect(java).toContain('final String coverUri = call.getString("coverUri", "");');
    expect(java).toContain("openFileDescriptor(Uri.parse(audioUri)");
    expect(java).toContain("openInputStream(Uri.parse(coverUri))");
  });
});
