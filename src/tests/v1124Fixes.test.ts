import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { resolveSpotifyTrackStream } from "@/lib/api";
import type { Track } from "@/lib/types";

describe("v1.1.24 Fixes: Instant Single-Tap Imported Playlist Playback & Zero Old External Track Hijacking", () => {
  it("1. PlayerContext commits track changes eagerly, dedupes in-flight same-track taps, and tracks nativeLoadedTrackIdRef", () => {
    const playerCtx = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );
    expect(playerCtx).toContain("inFlightPlayTrackIdRef");
    expect(playerCtx).toContain("nativeLoadedTrackIdRef");
    expect(playerCtx).toContain("const isTrackChanging = currentTrackRef.current?.id !== normalizedTrack.id;");
    expect(playerCtx).toContain("nativeLoadedTrackIdRef.current === trackToPlay.id");
    expect(playerCtx).toContain("nativeLoadedTrackIdRef.current === curr.id");

    // Eager track commit and silencing of previous native audio happen before async awaits
    const eagerStopIdx = playerCtx.indexOf("if (isTrackChanging) {");
    const firstAwaitIdx = playerCtx.indexOf("const matchedDownloadedId = await resolveDownloadedTrackIdAsync(normalizedTrack);");
    expect(eagerStopIdx).toBeGreaterThan(-1);
    expect(firstAwaitIdx).toBeGreaterThan(eagerStopIdx);

    // Preserve existing contract for nativeAudioGetState().then with syncSeq guard
    expect(playerCtx).toContain("nativeAudioGetState().then");
    expect(playerCtx).toContain("const syncSeq = playRequestIdRef.current;");
    expect(playerCtx).toContain("const mountSyncSeq = playRequestIdRef.current;");
  });

  it("2. Web onError, native error, and foreground/event hydration cannot hijack a newly selected or paused track", () => {
    const playerCtx = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );
    expect(playerCtx).toContain("const errSeq = playRequestIdRef.current;");
    expect(playerCtx).toContain("const isStaleErr = () =>");
    expect(playerCtx).toContain("if (isStaleErr()) return;");
    expect(playerCtx).toContain("playRequestIdRef.current !== errSeq ||");
    expect(playerCtx).toContain("!st.isPlaying &&");
    expect(playerCtx).toContain("!st.isBuffering");
  });

  it("3. ExternalTrackCard and ExternalPlaylistImporter show loading state and allow clean cancellation on tap", () => {
    const cardSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/ExternalTrackCard.tsx"),
      "utf8",
    );
    expect(cardSrc).toContain("const isCurrentBuffering = isCurrent && isBuffering;");
    expect(cardSrc).toContain("if (isCurrentBuffering || isCurrentPlaying) {");
    expect(cardSrc).toContain("if (!isCurrentPlaying && !isCurrentBuffering)");
    expect(cardSrc).toContain("isCurrentBuffering ? (");

    const importerSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/ExternalPlaylistImporter.tsx"),
      "utf8",
    );
    expect(importerSrc).toContain("if (isPlaylistPlaying && isBuffering) {\n      togglePlay();");
  });

  it("4. SoundifyMediaService clears transient focus state, sets playWhenReady(false), and clears stale track metadata on pause/stop", () => {
    const mediaSvc = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    const pauseStart = mediaSvc.indexOf("public void nativePause()");
    const stopStart = mediaSvc.indexOf("public void nativeStop()");
    expect(pauseStart).toBeGreaterThan(-1);
    expect(stopStart).toBeGreaterThan(pauseStart);

    const pauseBlock = mediaSvc.slice(pauseStart, stopStart);
    expect(pauseBlock).toContain("wasPlayingBeforeTransientLoss = false;");
    expect(pauseBlock).toContain("nativePlayer.setPlayWhenReady(false);");
    expect(pauseBlock).toContain("nativePlayer.pause();");

    const stopBlock = mediaSvc.slice(stopStart, stopStart + 1100);
    expect(stopBlock).toContain("wasPlayingBeforeTransientLoss = false;");
    expect(stopBlock).toContain('currentTrackId = "";');
    expect(stopBlock).toContain('lastNativeStreamUrl = "";');
    expect(stopBlock).toContain("nativePlayer.setPlayWhenReady(false);");
  });

  describe("5. resolveSpotifyTrackStream deduplicates concurrent in-flight lookups", () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
      vi.restoreAllMocks();
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    it("coalesces simultaneous calls for the same Spotify track into one lookup", async () => {
      let fetchCalls = 0;
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
        fetchCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        if (String(url).includes("/api/external/search")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              results: [
                {
                  id: "ext-youtube-abc123def45",
                  title: "Dedup Track",
                  artistName: "Test Artist",
                  coverUrl: "https://example.com/cover.jpg",
                  audioUrl: "/api/stream/external?url=https://youtube.com/watch?v=abc123def45",
                  pageUrl: "https://www.youtube.com/watch?v=abc123def45",
                  durationSec: 185,
                  source: "youtube",
                },
              ],
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ covers: {} }),
        } as unknown as Response;
      });

      const spTrack: Track = {
        id: "ext-spotify-dedup1234567890",
        title: "Dedup Track",
        titleFa: "Dedup Track",
        artistId: "artist-dedup",
        artistName: "Test Artist",
        artistNameFa: "Test Artist",
        artistAvatarColor: "#1DB954",
        album: "Playlist",
        albumFa: "Playlist",
        genre: "Spotify",
        mood: "Global",
        durationSec: 185,
        coverUrl: "https://example.com/orig.jpg",
        audioUrl: "",
        pageUrl: "https://open.spotify.com/track/dedup1234567890",
        source: "spotify",
        accentColor: "#1DB954",
        waveform: [],
        hasLyrics: false,
        lyricsSource: "none",
        playsCount: 0,
        likesCount: 0,
        repostsCount: 0,
        likedByMe: false,
        repostedByMe: false,
        createdAt: new Date().toISOString(),
      };

      const [r1, r2, r3] = await Promise.all([
        resolveSpotifyTrackStream(spTrack),
        resolveSpotifyTrackStream(spTrack),
        resolveSpotifyTrackStream(spTrack),
      ]);

      expect(r1.audioUrl).toContain("abc123def45");
      expect(r2.audioUrl).toBe(r1.audioUrl);
      expect(r3.audioUrl).toBe(r1.audioUrl);
      expect(fetchCalls).toBe(1);
    });
  });
});
