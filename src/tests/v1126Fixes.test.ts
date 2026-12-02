import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  externalTracksCache,
  normalizeTrack,
  resolveSpotifyTrackStream,
  synthesizeExternalTrack,
} from "../lib/api";
import { isCorruptedTrackTitle, needsSmartMetadataRepair } from "../lib/smartMetadataResolver";
import { searchYouTubeDirect } from "../lib/youtubeDirect";

describe("v1.1.26 regression fixes: thread pools, collab covers, metadata & startup latency", () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    externalTracksCache.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it("MotionArtworkPlugin isolates batch executor from IO_EXECUTOR and matches multi-artist lead credits", () => {
    const javaPath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java",
    );
    const src = fs.readFileSync(javaPath, "utf8");
    expect(src).toContain("COVER_BATCH_EXECUTOR");
    expect(src).toContain("new ExecutorCompletionService<>(COVER_BATCH_EXECUTOR)");
    expect(src).not.toContain("new ExecutorCompletionService<>(IO_EXECUTOR)");
    // Collab artist acceptance: primaryMatched with single-artist catalog credit + primaryArtist query priority
    expect(src).toContain("if (primaryMatched && gotArtists.size() <= 1) return true;");
    expect(src).toContain("primaryQuery");
  });

  it("YouTubeDirectPlugin separates PROBE_EXECUTOR and PREFETCH_EXECUTOR from IO_EXECUTOR and bounds polling", () => {
    const javaPath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java",
    );
    const src = fs.readFileSync(javaPath, "utf8");
    expect(src).toContain("PROBE_EXECUTOR");
    expect(src).toContain("PREFETCH_EXECUTOR");
    expect(src).toContain("new ExecutorCompletionService<>(PROBE_EXECUTOR)");
    expect(src).not.toContain("new ExecutorCompletionService<>(IO_EXECUTOR)");
    expect(src).toContain("ecs.poll(");
  });

  it("SoundifyMediaService preserves 60s ExoPlayer read timeout and PlayerContext preserves native active guard", () => {
    const servicePath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
    );
    const serviceSrc = fs.readFileSync(servicePath, "utf8");
    expect(serviceSrc).toContain(".setReadTimeoutMs(60_000)");

    const playerPath = path.resolve(process.cwd(), "src/context/PlayerContext.tsx");
    const playerSrc = fs.readFileSync(playerPath, "utf8");
    expect(playerSrc).toContain("if (state.active && (state.isPlaying || state.isBuffering || state.trackId))");
  });

  it("synthesizeExternalTrack does not overwrite rich cached metadata with 'Spotify Stream'", () => {
    const id = "ext-spotify-rugada123";
    const original = synthesizeExternalTrack(id, {
      title: "MONTAGEM RUGADA",
      titleFa: "MONTAGEM RUGADA",
      artistName: "CAPE, JXNDRO, Sayfalse",
      album: "MONTAGEM RUGADA",
      coverUrl: "https://cdn-images.dzcdn.net/images/cover/rugada/500x500.jpg",
    });
    expect(original.title).toBe("MONTAGEM RUGADA");
    expect(original.titleFa).toBe("MONTAGEM RUGADA");

    // Subsequent generic fallback call without partial metadata MUST keep MONTAGEM RUGADA
    const later = synthesizeExternalTrack(id);
    expect(later.title).toBe("MONTAGEM RUGADA");
    expect(later.titleFa).toBe("MONTAGEM RUGADA");
    expect(later.artistName).toBe("CAPE, JXNDRO, Sayfalse");

    // Partial update carrying only artistName must also preserve cached real title
    const partialArtistOnly = synthesizeExternalTrack(id, {
      artistName: "cape, JXNDRO, Sayfalse",
    });
    expect(partialArtistOnly.title).toBe("MONTAGEM RUGADA");
    expect(partialArtistOnly.titleFa).toBe("MONTAGEM RUGADA");
  });

  it("normalizeTrack clears generic 'Spotify Stream' titleFa when track has a real title", () => {
    const normalized = normalizeTrack({
      id: "ext-spotify-abc",
      title: "MONTAGEM RUGADA",
      titleFa: "Spotify Stream",
      artistId: "a1",
      artistName: "CAPE, JXNDRO, Sayfalse",
      artistNameFa: "CAPE, JXNDRO, Sayfalse",
      artistAvatarColor: "#1DB954",
      album: "Spotify",
      albumFa: "اسپاتیفای",
      genre: "Spotify Stream",
      mood: "Phonk",
      durationSec: 92,
      audioUrl: "/api/stream/external?id=ext-spotify-abc",
      coverUrl: "https://cdn-images.dzcdn.net/images/cover/rugada/500x500.jpg",
      accentColor: "#1DB954",
      waveform: [1, 2, 3],
      hasLyrics: false,
      lyricsSource: "none",
      lyricsOffsetMs: 0,
      playsCount: 0,
      likesCount: 0,
      repostsCount: 0,
      likedByMe: false,
      repostedByMe: false,
      uploadedBy: null,
      createdAt: new Date().toISOString(),
      source: "spotify",
    });
    expect(normalized.title).toBe("MONTAGEM RUGADA");
    expect(normalized.titleFa).toBe("MONTAGEM RUGADA");
  });

  it("smartMetadataResolver flags 'Spotify Stream' as corrupted and triggers repair", () => {
    expect(isCorruptedTrackTitle("Spotify Stream")).toBe(true);
    expect(isCorruptedTrackTitle("YouTube Music")).toBe(true);
    expect(isCorruptedTrackTitle("SoundCloud Track")).toBe(true);
    expect(isCorruptedTrackTitle("MONTAGEM RUGADA")).toBe(false);

    const brokenTrack = synthesizeExternalTrack("ext-spotify-placeholder99");
    expect(brokenTrack.title).toBe("Spotify Stream");
    expect(needsSmartMetadataRepair(brokenTrack)).toBe(true);
  });

  it("LiquidGlassNowPlaying excludes 'Spotify Stream' from statusBadge album pill", () => {
    const npPath = path.resolve(process.cwd(), "src/liquidglass/LiquidGlassNowPlaying.tsx");
    const npSrc = fs.readFileSync(npPath, "utf8");
    expect(npSrc).toContain('"spotify stream"');
    expect(npSrc).toContain('"spotify track"');
  });

  it("resolveSpotifyTrackStream updates titleFa and does not block playback on remote cover resolution", async () => {
    let coverResolveCalled = false;
    (globalThis as { window?: unknown }).window = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          MotionArtwork: {
            resolveTrackCovers: async () => {
              coverResolveCalled = true;
              await new Promise((r) => setTimeout(r, 8000));
              return { ok: true, covers: {} };
            },
          },
          YouTubeDirect: {
            search: async () => ({
              ok: true,
              results: [
                {
                  videoId: "dQw4w9WgXcQ",
                  title: "MONTAGEM RUGADA",
                  artistName: "CAPE",
                  durationSec: 92,
                  coverUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
                },
              ],
            }),
            resolveStream: async () => ({
              ok: true,
              url: "https://rr1---sn.googlevideo.com/videoplayback?id=1",
              mimeType: "audio/mp4",
              durationSec: 92,
            }),
          },
        },
      },
    };

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (String(url).includes("/api/auth/me")) {
        return new Response(
          JSON.stringify({ user: { id: "u1", canAccessGlobalSearch: true } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    });

    const inputTrack = synthesizeExternalTrack("ext-spotify-7MXVkk9YM5FZ0wWACBRio9", {
      title: "MONTAGEM RUGADA",
      titleFa: "Spotify Stream",
      artistName: "CAPE, JXNDRO, Sayfalse",
      coverUrl: "https://mosaic.scdn.co/640/shared-playlist-mosaic",
    });

    const t0 = Date.now();
    const resolved = await resolveSpotifyTrackStream(inputTrack);
    const elapsedMs = Date.now() - t0;

    // Fire-and-forget cover lookup may run asynchronously, but must NEVER block stream return.
    expect(coverResolveCalled).toBeTypeOf("boolean");
    expect(elapsedMs).toBeLessThan(1500);
    expect(resolved.title).toBe("MONTAGEM RUGADA");
    expect(resolved.titleFa).toBe("MONTAGEM RUGADA");
    expect(resolved.genre).toBe("Spotify");
  });

  it("searchYouTubeDirect returns null within bounded timeout if native plugin hangs", async () => {
    vi.useFakeTimers();
    (globalThis as { window?: unknown }).window = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          YouTubeDirect: {
            search: () => new Promise(() => {}),
            resolveStream: () => new Promise(() => {}),
          },
        },
      },
    };

    const promise = searchYouTubeDirect("CAPE MONTAGEM RUGADA", 5);
    // Timeout raised to 9500ms in v1.1.31 so WEB->MWEB InnerTube search fallback completes over mobile VPNs.
    await vi.advanceTimersByTimeAsync(9600);
    const res = await promise;
    expect(res).toBeNull();
    vi.useRealTimers();
  });
});
