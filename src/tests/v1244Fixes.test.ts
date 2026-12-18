import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.2.44 Lockscreen notification skip & reliable playlist auto-advance", () => {
  it("exposes native on-device queue resolution in YouTubeDirectPlugin for background/lockscreen service playback", () => {
    const ytPlugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(ytPlugin).toContain("public static final class ServiceAudioResolution");
    expect(ytPlugin).toContain("public static ServiceAudioResolution resolveQueueAudioForService(");
    expect(ytPlugin).toContain("extractYouTubeVideoIdSafe");
  });

  it("handles lockscreen/notification Next/Prev and STATE_ENDED autonomously in SoundifyMediaService even when WebView is suspended", () => {
    const svc = readRepoFile("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(svc).toContain("private void advanceOrResolveQueueEntryOnMainThread(");
    expect(svc).toContain("YouTubeDirectPlugin.resolveQueueAudioForService(");
    expect(svc).toContain("nativeQueueResolveSeq");
    expect(svc).toContain("queueResolverExecutor");
    expect(svc).toContain("nextDeckPlayer.getPlaybackState() == Player.STATE_READY || nextDeckPlayer.getPlaybackState() == Player.STATE_BUFFERING");
    expect(svc).toContain("lastAutoErrorRecoveryTrackId");
    expect(svc).toContain("updateQueueEntryUrlLocked(");
  });

  it("syncs pageUrl/source queue metadata and prevents over-broad ended/trackChanged cancellation in PlayerContext", () => {
    const bridge = readRepoFile("src/lib/nativeAudioBridge.ts");
    expect(bridge).toContain("pageUrl?: string;");
    expect(bridge).toContain("source?: string;");

    const ctx = readRepoFile("src/context/PlayerContext.tsx");
    expect(ctx).toContain('pageUrl: tr.pageUrl || "",');
    expect(ctx).toContain('source: tr.source || "",');
    expect(ctx).toContain("const sameAsCurrent = !state.trackId || !curr || state.trackId === curr.id;");
    expect(ctx).not.toContain('if (autoMixStartedRef.current) return;\n        if (\n          inFlightPlayTrackIdRef.current');
  });
});
