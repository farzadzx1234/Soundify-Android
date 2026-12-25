import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  canLookupCrossSourceYouTubeCanvas,
  extractYouTubeVideoIdForCanvas,
  invalidateYouTubeVideoCanvasCache,
  resolveYouTubeVideoCanvas,
} from "@/lib/youtubeDirect";

describe("v1.3.11 YouTube Canvas stability & decoder release", () => {
  beforeEach(() => {
    invalidateYouTubeVideoCanvasCache();
    vi.restoreAllMocks();
  });

  it("extracts 11-char video IDs from ext-yt- IDs as well as ext-youtube- and URLs", () => {
    expect(extractYouTubeVideoIdForCanvas({ id: "ext-yt-buCNEMsqK-A" })).toBe("buCNEMsqK-A");
    expect(extractYouTubeVideoIdForCanvas({ id: "ext-youtube-mGnDjjWYy7I" })).toBe("mGnDjjWYy7I");
    expect(extractYouTubeVideoIdForCanvas({ pageUrl: "https://youtu.be/mGnDjjWYy7I" })).toBe("mGnDjjWYy7I");
  });

  it("does not poison js cache on transient native failures and deduplicates in-flight calls", async () => {
    const resolveVideoCanvas = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, found: false, transient: true })
      .mockResolvedValueOnce({ ok: true, found: true, url: "http://127.0.0.1:12345/ytcanvas_mGnDjjWYy7I.mp4?v=1" });

    (globalThis as Record<string, unknown>).window = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          YouTubeDirect: { resolveVideoCanvas },
        },
      },
    };

    // First call returns transient miss -> must NOT be cached
    const first = await resolveYouTubeVideoCanvas({ videoId: "mGnDjjWYy7I", title: "Arta - IDGAF", artist: "Arta" });
    expect(first).toEqual({ found: false });

    // Second call (plus concurrent third call) must retry and share one in-flight native call
    const [second, third] = await Promise.all([
      resolveYouTubeVideoCanvas({ videoId: "mGnDjjWYy7I", title: "Arta - IDGAF", artist: "Arta" }),
      resolveYouTubeVideoCanvas({ videoId: "mGnDjjWYy7I", title: "Arta - IDGAF", artist: "Arta" }),
    ]);
    expect(second.found).toBe(true);
    expect(third).toEqual(second);
    expect(resolveVideoCanvas).toHaveBeenCalledTimes(2);
  });

  it("releases hardware MediaCodec decoders on unmount/change and uses cache fast path + bot cooldown in native Java", () => {
    const overlaySrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/MotionCoverOverlay.tsx"), "utf8");
    expect(overlaySrc).toContain("function releaseVideoDecoder");
    expect(overlaySrc).toContain('el.removeAttribute("src")');
    expect(overlaySrc).toContain("el.load()");
    expect(overlaySrc).toContain("invalidateYouTubeVideoCanvasCache");
    expect(overlaySrc).toContain("activeTrackIdRef");
    expect(overlaySrc).toContain("trackDurationRef");

    const motionSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/motionArtwork.ts"), "utf8");
    expect(motionSrc).toContain("const motionInFlight");

    const javaSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    expect(javaSrc).toContain("YT_CANVAS_CACHE_EXECUTOR");
    expect(javaSrc).toContain("tryServeCachedYtCanvas");
    expect(javaSrc).toContain("YT_CANVAS_PROFILE_BOT_COOLDOWN");
    expect(javaSrc).toContain("YT_CANVAS_TRANSIENT_COOLDOWN_MS");
    expect(javaSrc).toContain("probeVideoStreamReachable");
    expect(javaSrc).toContain("buildYtCanvasLoopbackUrl");
    // Preserve v1.3.0 disconnectOffMainThread invariant
    expect((javaSrc.match(/conn\.disconnect\(\)/g) ?? []).length).toBe(2);
    expect(javaSrc).toContain('call.getBoolean("cacheOnly", false)');
    expect(javaSrc).toContain('ret.put("cacheMiss", true)');

    const serviceSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    expect(serviceSrc).toContain("setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, true)");

    expect(overlaySrc).toContain("cacheOnly: true");
    expect(overlaySrc).toContain('e.currentTarget.getAttribute("src")');
    expect(overlaySrc).toContain("ytRetriedRef.current.delete(ytId)");
    expect(overlaySrc).toContain("ytFallbackTriedRef");
    expect(overlaySrc).toContain("canLookupCrossSourceYouTubeCanvas");

    expect(canLookupCrossSourceYouTubeCanvas({ title: "Badi", artistName: "PutaK" })).toBe(true);
    expect(canLookupCrossSourceYouTubeCanvas({ title: "Badi (Official Audio)", artistName: "PutaK" })).toBe(false);
    expect(canLookupCrossSourceYouTubeCanvas({ title: "Badi", artistName: "PutaK - Topic" })).toBe(false);
    expect(canLookupCrossSourceYouTubeCanvas({ title: "PUTAK BADI REACTION", artistName: "Reviewer" })).toBe(false);

    expect(javaSrc).toContain("lookupYtCanvasIndex");
    expect(javaSrc).toContain("saveYtCanvasIndex");
    expect(javaSrc).toContain("findYouTubeMusicVideoIdForCanvas");
    expect(javaSrc).toContain("isStrictCanvasSearchMatch");
    expect(javaSrc).toContain("YT_CANVAS_MAX_FILES = 5;");
    expect(javaSrc).toContain("YT_CANVAS_MAX_TOTAL_BYTES = 24L * 1024L * 1024L;");
    expect(javaSrc).toContain("pruneOrphanYtCanvasIndex");
    expect(javaSrc).toContain("putBoundedYtCanvasTimestamp");

    const imgSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/OptimizedTrackImage.tsx"), "utf8");
    expect(imgSrc).toContain("absolute inset-0 z-[1] flex items-center justify-center");
    expect(imgSrc).not.toContain("absolute inset-0 z-10 flex items-center justify-center");

    const npSrc = fs.readFileSync(path.resolve(process.cwd(), "src/liquidglass/LiquidGlassNowPlaying.tsx"), "utf8");
    expect(npSrc).toContain("hidden md:block absolute inset-0");

    // Must preserve H.264 B-frames for full 24/30fps playback & center clip in middle of MV
    expect(javaSrc).toContain('YT_CANVAS_FILE_PREFIX = "ytcanvas_v3_";');
    expect(javaSrc).toContain("(effDurSec / 2.0) - 7.5");
    expect(javaSrc).not.toContain("relTimeUs < lastSampleTimeUs");
  });
});
