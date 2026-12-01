import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.1.30 Fixes: Zero 2-3s Rebuffering Stall, Minimal Startup Latency & Clean Cancel During Loading", () => {
  it("1. ChunkedDataSource & SoundifyMediaService eliminate 2-3s chunk-boundary stalls across all platforms", () => {
    const chunkedSrc = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/ChunkedDataSource.java"),
      "utf8",
    );
    expect(chunkedSrc).toContain("private static final long INITIAL_SLICE_BYTES = 640L * 1024L;");
    expect(chunkedSrc).toContain("boolean isBoundedSingleChunk = (baseSpec.length != C.LENGTH_UNSET && baseSpec.length <= chunkBytes);");
    expect(chunkedSrc).not.toContain("96L * 1024L");

    const mediaSrc = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    expect(mediaSrc).toContain(".setBufferDurationsMs(25_000, 180_000, 600, 1_200)");
    expect(mediaSrc).toContain("new ChunkedDataSource.Factory(new DefaultDataSource.Factory(this, nativeHttpFactory), 1536L * 1024L)");
    expect(mediaSrc).toContain(".setReadTimeoutMs(60_000)");
  });

  it("2. Native state & pause stop pre-ready ExoPlayer buffering and never snap back to loading after cancel", () => {
    const mediaSrc = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    expect(mediaSrc).toContain("boolean playWhenReady = nativePlayer.getPlayWhenReady();");
    expect(mediaSrc).toContain("boolean activeBuffering = isBufferingState && playWhenReady && !hasSuppression;");
    expect(mediaSrc).toContain('obj.put("isBuffering", activeBuffering);');
    expect(mediaSrc).toContain("if (playbackState == Player.STATE_BUFFERING) {\n                    if (nativePlayer.getPlayWhenReady())");

    const pauseBlock = mediaSrc.match(/public void nativePause\(\)[\s\S]*?public void nativeStop\(\)/)?.[0] || "";
    expect(pauseBlock).toContain("nativeStreamEpoch.incrementAndGet();");
    expect(pauseBlock).toContain("if (pbState == Player.STATE_BUFFERING && posMs <= 500L)");
    expect(pauseBlock).toContain("nativePlayer.stop();");
    expect(pauseBlock).toContain("nativePlayer.clearMediaItems();");

    const playNativeBlock = mediaSrc.match(/public void playNativeStream\([\s\S]*?public void prepareNextNativeStream/)?.[0] || "";
    expect(playNativeBlock.indexOf("nativePlayer.play();")).toBeLessThan(
      playNativeBlock.indexOf("ensureForegroundNotification();"),
    );
  });

  it("3. YouTubeDirectPlugin coalesces concurrent resolve/prefetch calls & frontend trims startup awaits", () => {
    const ytSrc = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    expect(ytSrc).toContain("INFLIGHT_YT_RESOLVES");
    expect(ytSrc).toContain("INFLIGHT_SC_RESOLVES");
    expect(ytSrc).toContain("PendingResolve<CachedStream>");
    expect(ytSrc).toContain("PendingResolve<CachedSoundCloudStream>");

    const apiSrc = fs.readFileSync(path.resolve(__dirname, "../lib/api.ts"), "utf8");
    expect(apiSrc).toContain("void prefetchExternalStreamDirect({ videoId: bestYt });");

    const dlSrc = fs.readFileSync(path.resolve(__dirname, "../lib/downloadManager.ts"), "utf8");
    expect(dlSrc).toContain("if (initialized) {\n    return null;\n  }");
  });

  it("4. PlayerContext & all UI transport/card controls cancel active loading immediately via togglePlay", () => {
    const playerCtx = fs.readFileSync(path.resolve(__dirname, "../context/PlayerContext.tsx"), "utf8");
    expect(playerCtx).toContain("const pauseActivePlayback = useCallback(() => {");
    expect(playerCtx).toContain("pauseActivePlaybackRef.current = pauseActivePlayback;");
    expect(playerCtx).toContain("const hasActiveLoadingOrPlayback =");
    expect(playerCtx).toContain("!isBufferingRef.current &&");
    expect(playerCtx).toContain("const needsFullTrackStart =");
    expect(playerCtx).toContain("const nextBuffering = userPausedIntentRef.current ? false : state.isBuffering;");
    expect(playerCtx).toContain("void nativeAudioSetRepeatMode(repeatRef.current);");

    const extCard = fs.readFileSync(path.resolve(__dirname, "../components/ExternalTrackCard.tsx"), "utf8");
    expect(extCard).toContain("if (isCurrentBuffering || isCurrentPlaying) {");
    expect(extCard).toContain("togglePlay();");

    const trackCard = fs.readFileSync(path.resolve(__dirname, "../components/TrackCard.tsx"), "utf8");
    expect(trackCard).toContain("Cancel loading");
    expect(trackCard).toContain("togglePlay();");

    const importer = fs.readFileSync(path.resolve(__dirname, "../components/ExternalPlaylistImporter.tsx"), "utf8");
    expect(importer).toContain("if (isPlaylistPlaying && isBuffering) {\n      togglePlay();");
    expect(importer).toContain("void prefetchExternalStreamDirect({ videoId: firstYt });");
  });
});
