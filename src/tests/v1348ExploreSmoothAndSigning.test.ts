import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { getAllCachedConnectedTracksAsync, clearConnectedAccountCache } from "../lib/connectedAccounts";
import { buildWeeklyCrossPlatformMixes, createEmptyProfile } from "../lib/listeningPersonalization";
import type { Track } from "../lib/types";

function makeTrack(idx: number): Track {
  return {
    id: `ext-sp-${idx}`,
    title: `Track ${idx}`,
    titleFa: `آهنگ ${idx}`,
    artistId: `artist-${idx % 25}`,
    artistName: `Artist ${idx % 25}`,
    artistNameFa: `خواننده ${idx % 25}`,
    artistAvatarColor: "#10b981",
    album: `Album ${idx % 40}`,
    albumFa: `آلبوم ${idx % 40}`,
    genre: "Pop",
    mood: "Chill",
    durationSec: 195,
    coverUrl: `https://i.scdn.co/image/ab67616d00001e02${String(idx).padStart(16, "0")}`,
    audioUrl: "",
    waveform: [],
    accentColor: "#10b981",
    hasLyrics: false,
    lyricsSource: "",
    likesCount: 0,
    repostsCount: 0,
    playsCount: 10,
    likedByMe: false,
    repostedByMe: false,
    createdAt: "2026-01-01T00:00:00Z",
    source: "spotify",
  };
}

describe("v1.3.48 Explore playlist-loading smoothness and signing readiness", () => {
  it("exports chunked getAllCachedConnectedTracksAsync and caches results", async () => {
    clearConnectedAccountCache("spotify");
    const first = await getAllCachedConnectedTracksAsync(4);
    const second = await getAllCachedConnectedTracksAsync(4);
    expect(Array.isArray(first.tracks)).toBe(true);
    expect(Array.isArray(first.sources)).toBe(true);
    expect(second).toBe(first);
  });

  it("caps external track sampling deterministically in buildWeeklyCrossPlatformMixes", () => {
    const bigExternal = Array.from({ length: 650 }, (_, i) => makeTrack(i));
    const start = performance.now();
    const mixes = buildWeeklyCrossPlatformMixes({
      catalogTracks: bigExternal.slice(0, 10),
      downloadedTracks: [],
      likedTracks: [],
      externalTracks: bigExternal,
      externalSources: ["spotify"],
      lang: "fa",
      profileOverride: createEmptyProfile(),
      weekKey: "2026-W52",
      forceRefresh: true,
    });
    const elapsedMs = performance.now() - start;
    expect(mixes.length).toBeGreaterThan(0);
    expect(mixes.length).toBeLessThanOrEqual(4);
    expect(elapsedMs).toBeLessThan(250);
  });

  it("uses chunked loading, warm-cache skip, belowFoldReady, startTransition, and zero animate-pulse in Explore", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "src/app/explore/page.tsx"), "utf8");
    expect(src).toContain("getAllCachedConnectedTracksAsync");
    expect(src).toContain("hasWarmWeeklyCacheRef");
    expect(src).toContain("belowFoldReady");
    expect(src).toContain("areCatalogListsEquivalent");
    expect(src).toContain("React.startTransition");
    expect(src).not.toContain("animate-pulse");
  });

  it("memoizes PlaylistMosaic and skips eager async CacheStorage reads for online lazy tiles", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "src/components/PlaylistMosaic.tsx"), "utf8");
    expect(src).toContain("const MosaicTile = React.memo(function MosaicTile");
    expect(src).toContain("export const PlaylistMosaic = React.memo(function PlaylistMosaic");
    expect(src).toContain("skipEagerCacheRead");
  });
});
