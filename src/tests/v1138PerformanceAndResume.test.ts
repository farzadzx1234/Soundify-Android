import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("v1.1.38 Direct Playback Speed, Reconnect Resume & Artist Sheet Parallelism", () => {
  const root = path.resolve(__dirname, "..", "..");
  const mediaDir = path.join(root, "android", "app", "src", "main", "java", "com", "soundify", "app", "media");

  it("races YouTube InnerTube and Invidious concurrently and removes sequential host loops", () => {
    const ytJava = fs.readFileSync(path.join(mediaDir, "YouTubeDirectPlugin.java"), "utf8");
    expect(ytJava).toContain("searchWithInvidiousBridge");
    expect(ytJava).toContain("IO_EXECUTOR = Executors.newFixedThreadPool(16)");
    expect(ytJava).toContain("PROBE_EXECUTOR = Executors.newCachedThreadPool()");
    expect(ytJava).toContain("BRIDGE_EXECUTOR = Executors.newCachedThreadPool()");
    // resolveWithInvidiousBridge uses ExecutorCompletionService instead of sequential for-loop stalls
    const invBlock =
      ytJava.match(/private static CachedStream resolveWithInvidiousBridge[\s\S]*?private static boolean probePlayableUrl/)?.[0] ||
      "";
    expect(invBlock).toContain("new ExecutorCompletionService<>(BRIDGE_EXECUTOR)");
    expect(invBlock).toContain("ecs.poll(");
  });

  it("parallelizes lookupArtistProfile across Deezer and Apple with a 5.4s hard deadline", () => {
    const motionJava = fs.readFileSync(path.join(mediaDir, "MotionArtworkPlugin.java"), "utf8");
    expect(motionJava).toContain("COVER_BATCH_EXECUTOR = Executors.newFixedThreadPool(12)");
    const lookupBlock = motionJava.match(/public void lookupArtistProfile[\s\S]*?public void fetchArtistCollectionTracks/)?.[0] || "";
    expect(lookupBlock).toContain("overallDeadlineMs = System.currentTimeMillis() + 5400L");
    expect(lookupBlock).toContain("Future<?> deezerFuture = COVER_BATCH_EXECUTOR.submit");
    expect(lookupBlock).toContain("Future<?> appleFuture = COVER_BATCH_EXECUTOR.submit");
  });

  it("preserves exact playback position on ChunkedDataSource drops, ExoPlayer onPlayerError, and online auto-resume", () => {
    const chunkedJava = fs.readFileSync(path.join(mediaDir, "ChunkedDataSource.java"), "utf8");
    expect(chunkedJava).toContain("for (int retry = 0; retry < 5; retry++)");

    const serviceJava = fs.readFileSync(path.join(mediaDir, "SoundifyMediaService.java"), "utf8");
    expect(serviceJava).toContain("lastErrorResumeMs");
    expect(serviceJava).toContain("lastErrorTrackId");
    const nativePlayBlock = serviceJava.match(/public void nativePlay\(\)[\s\S]*?public void nativePause\(\)/)?.[0] || "";
    expect(nativePlayBlock).toContain("pendingInitialSeekMs = resumeMs;");
    expect(nativePlayBlock).toContain("nativePlayer.seekTo(resumeMs);");

    const playerCtx = fs.readFileSync(path.join(root, "src", "context", "PlayerContext.tsx"), "utf8");
    expect(playerCtx).toContain("networkInterruptedResumeRef");
    expect(playerCtx).toContain("lastValidProgressRef");
    expect(playerCtx).toContain("buildCleanMirrorSearchQuery");
    expect(playerCtx).toContain("tryResolveSoundCloudPipeline");
    expect(playerCtx).toContain("hasPersianScript");
    expect(playerCtx).toContain("handleOnline");
  });

  it("loads local artist tracks immediately without blocking behind lookupArtistProfile", () => {
    const sheetSrc = fs.readFileSync(path.join(root, "src", "liquidglass", "LiquidGlassArtistSheet.tsx"), "utf8");
    expect(sheetSrc).toContain("mergeTracksIncremental");
    expect(sheetSrc).toContain("api.getTracks({ q: artistName, limit: 32 }).then");
    expect(sheetSrc).toContain("Promise.race([");
    expect(sheetSrc).toContain("lookupArtistProfile(artistName)");
  });
});
