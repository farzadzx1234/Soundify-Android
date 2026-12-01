import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isMatchingExternalFallback } from "../lib/externalFallbackMatcher";
import { lookupArtistProfile } from "../lib/motionArtwork";
import { searchSoundCloudArtistTracks, searchYouTubeArtistTracks } from "../lib/youtubeDirect";

describe("v1.1.27 regression fixes: verified artist scan, SoundCloud playback, honest state & link protection", () => {
  it("MotionArtworkPlugin scans official Apple Music and Deezer artist tracks in lookupArtistProfile", () => {
    const javaPath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java",
    );
    const src = fs.readFileSync(javaPath, "utf8");
    expect(src).toContain("/top?limit=50");
    expect(src).toContain("entity=musicArtist");
    expect(src).toContain("entity=song&limit=40");
    expect(src).toContain('ret.put("tracks", entry.tracks)');
  });

  it("YouTubeDirectPlugin rejects encrypted/Ogg-HLS SoundCloud streams and scans verified creator accounts", () => {
    const javaPath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java",
    );
    const src = fs.readFileSync(javaPath, "utf8");
    expect(src).toContain('protocol.contains("encrypted")');
    expect(src).toContain('mime.contains("ogg") || mime.contains("opus")');
    expect(src).toContain("public void searchYouTubeArtistTracks(PluginCall call)");
    expect(src).toContain("public void searchSoundCloudArtistTracks(PluginCall call)");
    expect(src).toContain("isCompilationOrGarbageVideo");
    expect(src).toContain("isStrictArtistChannelOrHeader");
    expect(src).toContain('lower.contains("soundcloud.com")');
  });

  it("SoundifyMediaService sets HLS MimeType, keeps ExoPlayer as sole AudioFocus owner, and preserves STATE_READY intent", () => {
    const servicePath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
    );
    const src = fs.readFileSync(servicePath, "utf8");
    expect(src).toContain(".setMimeType(MimeTypes.APPLICATION_M3U8)");
    expect(src).not.toMatch(/^\s*requestAudioFocus\(\);/m);
    expect(src).toContain("nativePlayer.getPlaybackSuppressionReason()");
    expect(src).toContain("boolean isReadyIntent =");
    expect(src).toContain(".setReadTimeoutMs(60_000)");
  });

  it("externalFallbackMatcher rejects slowed/nightcore/instrumental/live mismatches against original version", () => {
    expect(
      isMatchingExternalFallback(
        "PASSO BEM SOLTO",
        "ATLXS",
        "PASSO BEM SOLTO (Slowed)",
        "ATLXS",
        116,
        120,
      ),
    ).toBe(false);
    expect(
      isMatchingExternalFallback(
        "PASSO BEM SOLTO",
        "ATLXS",
        "PASSO BEM SOLTO (Official Audio)",
        "ATLXS",
        116,
        118,
      ),
    ).toBe(true);
    expect(
      isMatchingExternalFallback(
        "MONTAGEM RUGADA",
        "CAPE",
        "MONTAGEM RUGADA (Live Concert)",
        "CAPE",
        92,
        95,
      ),
    ).toBe(false);
  });

  it("PlayerContext removes wildcard mirror fallbacks and refreshes exact user-pasted URL before mirroring", () => {
    const playerPath = path.resolve(process.cwd(), "src/context/PlayerContext.tsx");
    const src = fs.readFileSync(playerPath, "utf8");
    expect(src).not.toContain("relaxedYt");
    expect(src).toContain("isExplicitDirectUrl");
    expect(src).toContain("isExplicitUserLink");
    expect(src).toContain("12_000");
    expect(src).toContain("if (state.active && (state.isPlaying || state.isBuffering || state.trackId))");
  });

  it("LiquidGlassArtistSheet blocks loose substring artist matches and long compilation videos", () => {
    const sheetPath = path.resolve(process.cwd(), "src/liquidglass/LiquidGlassArtistSheet.tsx");
    const src = fs.readFileSync(sheetPath, "utf8");
    expect(src).toContain("isValidArtistTrack");
    expect(src).toContain("track.durationSec > 660");
    expect(src).toContain("COMPILATION_NOISE_RE");
    expect(src).toContain("searchYouTubeArtistTracks");
    expect(src).toContain("searchSoundCloudArtistTracks");
    expect(src).not.toContain("cleanCand.includes(cleanTarget)");
  });

  it("motionArtwork and youtubeDirect normalize verified native artist scan responses cleanly", async () => {
    const origWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = {
        Capacitor: {
          isNativePlatform: () => true,
          getPlatform: () => "android",
          Plugins: {
            MotionArtwork: {
              lookupArtistProfile: async () => ({
                ok: true,
                found: true,
                artistName: "ATLXS",
                albums: [],
                playlists: [],
                tracks: [
                  {
                    id: "ext-spotify-dz-999",
                    title: "PASSO BEM SOLTO",
                    artistName: "ATLXS",
                    album: "PASSO BEM SOLTO",
                    coverUrl: "https://cdn-images.dzcdn.net/images/cover/passo/500x500.jpg",
                    durationSec: 116,
                  },
                ],
              }),
            },
            YouTubeDirect: {
              searchYouTubeArtistTracks: async () => ({
                ok: true,
                results: [
                  {
                    videoId: "abc12345678",
                    title: "PASSO BEM SOLTO",
                    artistName: "ATLXS",
                    durationSec: 116,
                    coverUrl: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
                  },
                ],
              }),
              searchSoundCloudArtistTracks: async () => ({
                ok: true,
                verifiedCreator: false,
                results: [
                  {
                    id: "ext-sc-fake",
                    title: "Fake Track",
                    artistName: "Fake",
                    durationSec: 120,
                    coverUrl: "",
                    pageUrl: "https://soundcloud.com/fake/track",
                    source: "soundcloud",
                  },
                ],
              }),
            },
          },
        },
      };

      const profile = await lookupArtistProfile("ATLXS");
      expect(profile.found).toBe(true);
      expect(profile.tracks?.length).toBe(1);
      expect(profile.tracks?.[0]?.title).toBe("PASSO BEM SOLTO");

      const ytTracks = await searchYouTubeArtistTracks("ATLXS");
      expect(ytTracks?.length).toBe(1);
      expect(ytTracks?.[0]?.title).toBe("PASSO BEM SOLTO");

      // Unverified SoundCloud creator must yield empty track list
      const scRes = await searchSoundCloudArtistTracks("ATLXS", ["PASSO BEM SOLTO"]);
      expect(scRes?.verifiedCreator).toBe(false);
      expect(scRes?.tracks).toEqual([]);
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = origWindow;
      }
    }
  });
});
