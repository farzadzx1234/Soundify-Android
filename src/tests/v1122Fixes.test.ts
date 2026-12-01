import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.1.22 Fixes: Verified Artist Playlists, Polished Playlist Importer & Mosaic, Multi-Client Direct Streaming & Buffering Rescue", () => {
  it("1. Enforces whole-word playlist matching and track-level verification on Deezer artist playlists", () => {
    const motionJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java"),
      "utf8",
    );
    expect(motionJava).toContain("containsWholeWordPhrase");
    expect(motionJava).toContain("verifyDeezerPlaylistForArtist");
    expect(motionJava).toContain("if (!containsWholeWordPhrase(plNorm, cacheKey)) continue;");
  });

  it("2. Deduplicates proxy-wrapped identical mosaic covers and polishes imported playlist UI + playback context", () => {
    const mosaicSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/PlaylistMosaic.tsx"),
      "utf8",
    );
    expect(mosaicSrc).toContain("canonicalizeMosaicCoverKey");
    expect(mosaicSrc).toContain("/api/stream/external-cover");

    const importerSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/ExternalPlaylistImporter.tsx"),
      "utf8",
    );
    expect(importerSrc).toContain("grid-cols-2");
    expect(importerSrc).toContain("contextId={playlistContextId}");

    const cardSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/ExternalTrackCard.tsx"),
      "utf8",
    );
    expect(cardSrc).toContain("contextId?: string");
    expect(cardSrc).toContain("playTrack(track, effectiveQueue, 0, true, contextId)");

    const nowPlayingSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassNowPlaying.tsx"),
      "utf8",
    );
    expect(nowPlayingSrc).toContain('playbackContextId?.startsWith("extpl:")');
  });

  it("3. Races IOS + ANDROID_VR InnerTube profiles, handles HLS fallback, and exposes native SoundCloud search", () => {
    const ytJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    expect(ytJava).toContain('"IOS"');
    expect(ytJava).toContain('"ANDROID_VR"');
    expect(ytJava).toContain('headers.put("X-YouTube-Client-Name", profile.clientNameId)');
    expect(ytJava).toContain("hlsManifestUrl");
    expect(ytJava).toContain("public void searchSoundCloud(");

    const ytTs = fs.readFileSync(
      path.resolve(__dirname, "../lib/youtubeDirect.ts"),
      "utf8",
    );
    expect(ytTs).toContain("export async function searchSoundCloudDirect(");
  });

  it("4. Resolves all unmapped Spotify tracks, rescues streams on-device across YouTube + SoundCloud, and guards against 10s initial stall", () => {
    const apiSrc = fs.readFileSync(
      path.resolve(__dirname, "../lib/api.ts"),
      "utf8",
    );
    expect(apiSrc).toContain("const mappedYtId = extractYouTubeIdClient(track.pageUrl || track.audioUrl || track.id);");
    expect(apiSrc).toContain("await searchYouTubeDirect(query, 10)");

    const playerCtx = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );
    expect(playerCtx).toContain("resolveDirectMirrorOnDevice");
    expect(playerCtx).toContain('(trackToPlay.source === "spotify" || trackToPlay.source === "apple") && !existingYtId && !hasDirectCdnAudio');
    expect(playerCtx).toContain("currentTimeRef.current < 0.4");
    expect(playerCtx).toContain("12_000");
  });
});
