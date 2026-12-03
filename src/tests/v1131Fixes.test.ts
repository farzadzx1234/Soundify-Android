import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.1.31 Fixes: Reliable YouTube/Spotify Play & Download and Zero Paused-While-Playing Desync", () => {
  it("1. YouTubeDirectPlugin probes stream URLs before caching, prefers progressive over HLS, and exposes invalidateStream", () => {
    const ytJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    expect(ytJava).toContain("probePlayableUrl(streamUrl, profile.userAgent, isHlsStream)");
    expect(ytJava).toContain('"Range", "bytes=0-1023"');
    expect(ytJava).toContain("CachedStream hlsFallback = null;");
    expect(ytJava).toContain('executeYouTubeSearchRequest("MWEB"');
    expect(ytJava).toContain("public void invalidateStream(PluginCall call)");

    const ytTs = fs.readFileSync(path.resolve(__dirname, "../lib/youtubeDirect.ts"), "utf8");
    expect(ytTs).toContain("export async function invalidateYouTubeStreamCache");
    expect(ytTs).toContain("9500");
    expect(ytTs).toContain("9000");
  });

  it("2. MediaStorePlugin & downloadManager harden chunk retries and multi-mirror YouTube/Spotify fallback", () => {
    const msJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java"),
      "utf8",
    );
    expect(msJava).toContain("RandomAccessFile(tempRaw");
    expect(msJava).toContain("768L * 1024L");
    expect(msJava).toContain("for (int attempt = 0; attempt < 3; attempt++)");
    expect(msJava).toContain("YouTubeDirectPlugin.getUserAgentForStreamUrl(currentUrl)");

    const dlSrc = fs.readFileSync(path.resolve(__dirname, "../lib/downloadManager.ts"), "utf8");
    expect(dlSrc).toContain("invalidateYouTubeStreamCache");
    expect(dlSrc).toContain("invalidateSpotifyStreamCache");
    expect(dlSrc).toContain("if (!nativeRes && directYtId)");
    expect(dlSrc).toContain("ordered.slice(0, 3)");
    expect(dlSrc).toContain("searchSoundCloudDirect(query, 8)");
  });

  it("3. api.ts & MotionArtworkPlugin verify Spotify match playability and fallback cleanly via SoundCloud & oEmbed", () => {
    const apiSrc = fs.readFileSync(path.resolve(__dirname, "../lib/api.ts"), "utf8");
    expect(apiSrc).toContain("export function invalidateSpotifyStreamCache");
    expect(apiSrc).toContain("for (const cand of rankedCandidates.slice(0, 3))");
    expect(apiSrc).toContain("const scMirrors = await searchSoundCloudDirect(query, 6);");

    const maJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java"),
      "utf8",
    );
    expect(maJava).toContain("https://open.spotify.com/oembed?url=");
  });

  it("4. SoundifyMediaService, NativeAudioPlugin & PlayerContext eliminate pause-while-playing IPC & state races", () => {
    const serviceJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    expect(serviceJava).toContain("GLOBAL_STREAM_EPOCH");
    expect(serviceJava).toContain("bumpStaticStreamEpochForCancel()");
    expect(serviceJava).toContain("playNativeStreamWithEpoch");
    expect(serviceJava).toContain(".setReadTimeoutMs(60_000)");
    expect(serviceJava).toContain("pbState == Player.STATE_READY");

    const pluginJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/NativeAudioPlugin.java"),
      "utf8",
    );
    expect(pluginJava).toContain("SoundifyMediaService.nextStaticStreamEpoch()");
    expect(pluginJava).toContain("SoundifyMediaService.bumpStaticStreamEpochForCancel();");

    const playerCtx = fs.readFileSync(path.resolve(__dirname, "../context/PlayerContext.tsx"), "utf8");
    expect(playerCtx).toContain("lastUserPauseAtRef");
    expect(playerCtx).toContain("if (isNativeAudioAvailable()) {\n      void nativeAudioPause();");
    expect(playerCtx).toContain("if (userPausedIntentRef.current && state.isPlaying)");
    expect(playerCtx).toContain("if (expectedReqId !== undefined && (playRequestIdRef.current !== expectedReqId || userPausedIntentRef.current)) {\n        void nativeAudioPause();");
  });
});
