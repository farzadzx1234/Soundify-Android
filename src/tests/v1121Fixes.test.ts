import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sortExternalTracksByReleaseDate } from "@/lib/externalSort";
import type { Track } from "@/lib/types";

function makeTrack(overrides: Partial<Track>): Track {
  return {
    id: overrides.id || "t-1",
    title: overrides.title || "Track",
    titleFa: overrides.titleFa || "Track",
    artistId: "a-1",
    artistName: overrides.artistName || "Armani White",
    artistNameFa: overrides.artistNameFa || "Armani White",
    artistAvatarColor: "#4F46E5",
    album: overrides.album || "Album",
    albumFa: overrides.albumFa || "Album",
    genre: "Hip-Hop",
    mood: "Energetic",
    durationSec: 180,
    audioUrl: "",
    coverUrl: "https://example.com/c.jpg",
    accentColor: "#4F46E5",
    waveform: [],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 0,
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    ...overrides,
  };
}

describe("v1.1.21 Fixes: Back Stack & Minimize, Native Service Sync, Real Artist Profile, Multi-Platform Artist Tracks & Stable Ordering", () => {
  it("1. Routes Android back navigation across instant primary tabs & modal sheets, and minimizes instead of killing at root", () => {
    const androidInit = fs.readFileSync(
      path.resolve(__dirname, "../components/AndroidInitializer.tsx"),
      "utf8",
    );
    expect(androidInit).toContain("useInstantPathname");
    expect(androidInit).toContain("normalizePrimaryTab");
    expect(androidInit).toContain("capApp.minimizeApp");

    const artistSheet = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassArtistSheet.tsx"),
      "utf8",
    );
    expect(artistSheet).toContain("registerBackButtonHandler");

    const playlistPicker = fs.readFileSync(
      path.resolve(__dirname, "../components/PlaylistPickerSheet.tsx"),
      "utf8",
    );
    expect(playlistPicker).toContain("registerBackButtonHandler");

    const searchPage = fs.readFileSync(
      path.resolve(__dirname, "../app/search/page.tsx"),
      "utf8",
    );
    expect(searchPage).toContain("registerBackButtonHandler");
  });

  it("2. Hydrates PlayerContext unconditionally from SoundifyMediaService on cold mount, foreground resume & native events", () => {
    const playerCtx = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );
    expect(playerCtx).toContain("hydrateFromNativeAudioState");
    expect(playerCtx).not.toContain("if (!st || !st.active || !nativeAudioActiveRef.current) return;");
    expect(playerCtx).toContain("if (state.active && (state.isPlaying || state.isBuffering || state.trackId))");
  });

  it("3. Implements native Deezer + Apple Music real artist portrait, albums, and curated playlists lookup", () => {
    const pluginJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java"),
      "utf8",
    );
    expect(pluginJava).toContain("public void lookupArtistProfile(");
    expect(pluginJava).toContain("public void fetchArtistCollectionTracks(");
    expect(pluginJava).toContain("d41d8cd98f00b204e9800998ecf8427e");
    expect(pluginJava).toContain("fetchAppleArtistPortraitUrl");

    const motionTs = fs.readFileSync(
      path.resolve(__dirname, "../lib/motionArtwork.ts"),
      "utf8",
    );
    expect(motionTs).toContain("lookupArtistProfile");
    expect(motionTs).toContain("fetchArtistCollectionTracks");
  });

  it("4. Queries Spotify + YouTube + SoundCloud on artist sheet, loads playlists, and never promotes playing track to index 0", () => {
    const artistSheet = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassArtistSheet.tsx"),
      "utf8",
    );
    expect(artistSheet).toContain('api.searchExternal(artistName, "spotify", 24)');
    expect(artistSheet).toContain("searchYouTubeArtistTracks(artistName, 24)");
    expect(artistSheet).toContain("searchSoundCloudArtistTracks(artistName, knownTitles, 24)");
    expect(artistSheet).toContain("lookupArtistProfile(artistName)");
    expect(artistSheet).toContain("This Is ${artistName}");
    expect(artistSheet).toContain("sortExternalTracksByReleaseDate");
    expect(artistSheet).toContain('"اسپاتیفای"');
    expect(artistSheet).toContain('"صوتی یوتیوب"');
    expect(artistSheet).not.toContain("if (currentTrack && matchesArtist(currentTrack, artistName)) pool.push(currentTrack);");

    // Verify deterministic newest-first sorting
    const tracks = [
      makeTrack({ id: "old", title: "Old Track", releaseDate: "2020-01-10" }),
      makeTrack({ id: "newest", title: "Newest Track", releaseDate: "2026-03-01" }),
      makeTrack({ id: "mid", title: "Mid Track", releaseDate: "2023-06-15" }),
    ];
    const sorted = sortExternalTracksByReleaseDate(tracks);
    expect(sorted.map((t) => t.id)).toEqual(["newest", "mid", "old"]);
  });
});
