import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MOTION_ARTWORK_QUALITY_CHANGED_EVENT,
  setMotionArtworkQuality,
} from "../lib/motionArtwork";

const ROOT = path.resolve(__dirname, "../..");
const readRel = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
}

describe("v1.4.2 Animated Canvas quality selection & download speed fixes", () => {
  beforeEach(() => {
    const ls = createMemoryStorage();
    const win = new EventTarget() as unknown as Window & typeof globalThis;
    Object.defineProperty(win, "localStorage", { value: ls, configurable: true });
    (globalThis as unknown as { window?: unknown }).window = win;
    (globalThis as unknown as { localStorage?: unknown }).localStorage = ls;
  });

  it("picks lowest-bitrate crisp Apple Music SDR AVC variants, avoids double sequential orientation assembly, and cools down Tidal 401", () => {
    const motionJava = readRel(
      "android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java",
    );
    expect(motionJava).toContain("bestAvcHighFullHd");
    expect(motionJava).toContain("bestAvcHigh960");
    expect(motionJava).toContain("width >= 1000 && width <= 1440");
    expect(motionJava).toContain("bw < bestAvcHighFullHdBw");
    expect(motionJava).toContain("width >= 640 && width <= 860 && bw < bestAvcBalancedBw");
    expect(motionJava).not.toContain("effectiveBw > bestAvcHigh1440Bw");
    expect(motionJava).not.toContain("effectiveBw >= bestAvcBalancedBw");
    expect(motionJava).toContain('call.getBoolean("preferPortrait", false)');
    expect(motionJava).toContain("tidalRetryAfterMs");
    expect(motionJava).toContain('"HTTP_401".equals(e.getMessage())');
    expect(motionJava).toContain("inlineAlbumsById");
  });

  it("slices YouTube DASH adaptive streams directly via sidx + query range and enforces overall deadline without conn.disconnect()", () => {
    const ytJava = readRel(
      "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java",
    );
    expect(ytJava).toContain("appendGoogleVideoRangeParam");
    expect(ytJava).toContain("downloadDashSidxSliceToFile");
    expect(ytJava).toContain("downloadHttpBytes");
    expect(ytJava).toContain("overallDeadlineMs");
    expect(ytJava).toContain("muxVideoClipInternal");
    expect(ytJava).toContain("compactCandArtist.length() >= 4");
    expect(ytJava).toContain("boolean needsSolve = !sigCipher.isEmpty() || rawUrl.contains(\"n=\");");
    expect(ytJava).not.toContain("boolean isNativeDirectClient =");
    expect(ytJava).toContain("downloadHttpBytesAttempt");
    expect(ytJava).toContain("sliceDeadlineMs");
    expect(ytJava).toContain("f.cancel(true);");
    expect(ytJava).toContain("YT_CANVAS_ADAPTIVE_403_COOLDOWN");
    expect(ytJava).toContain("adaptiveForbiddenOnProfile");
    expect(ytJava).toContain("if (!usedLocalSlice)");
    expect(ytJava).toContain("YouTubeBotGuardEngine.mintPoToken(ctx, visitorData)");
    expect(ytJava).toContain("out.length != expectedLen");
    expect(ytJava).toContain("sliceFile.length() == initLen + sliceLen");
    expect(ytJava).toContain("addAdaptiveAvc.accept(136);");
    expect(ytJava).toContain("final boolean signedInNow = hasSignedInYouTubeCookie();");
    expect(ytJava).toContain('attachYouTubeCookieAuth(headers, "https://www.youtube.com");');
    expect(ytJava).toContain("if (!result.botBlocked)");
    expect(ytJava).not.toContain("SFDYT");
    expect(ytJava).not.toContain("diagYt");
    // Preserve strict disconnectOffMainThread invariant
    expect((ytJava.match(/conn\.disconnect\(\)/g) ?? []).length).toBe(2);
    // Preserve v1350 & v1311 invariants
    expect(ytJava).toContain("YT_CANVAS_MAX_FILES = 5;");
    expect(ytJava).toContain("YT_CANVAS_MAX_TOTAL_BYTES = 24L * 1024L * 1024L;");
    expect(ytJava).toContain('YT_CANVAS_FILE_PREFIX = "ytcanvas_v3_";');
  });

  it("clears both MotionArtwork and YouTubeDirect negative caches on quality change and adds remote stall watchdog", () => {
    const clearMotion = vi.fn().mockResolvedValue({ ok: true });
    const clearYt = vi.fn().mockResolvedValue({ ok: true });
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => "android",
      Plugins: {
        MotionArtwork: { clearNegativeCache: clearMotion },
        YouTubeDirect: { clearCanvasNegativeCache: clearYt },
      },
    };
    const eventSpy = vi.fn();
    window.addEventListener(MOTION_ARTWORK_QUALITY_CHANGED_EVENT, eventSpy);

    setMotionArtworkQuality("balanced");
    expect(clearMotion).toHaveBeenCalledTimes(1);
    expect(clearYt).toHaveBeenCalledTimes(1);
    expect(eventSpy).toHaveBeenCalledTimes(1);

    const ytTs = readRel("src/lib/youtubeDirect.ts");
    expect(ytTs).toContain("MOTION_ARTWORK_QUALITY_CHANGED_EVENT");
    expect(ytTs).toContain("invalidateYouTubeVideoCanvasCache()");
    expect(ytTs).toContain("const timeoutMs = cacheOnly ? 3000 : 35000;");

    const overlayTsx = readRel("src/components/MotionCoverOverlay.tsx");
    expect(overlayTsx).toContain("preferPortrait,");
    expect(overlayTsx).toContain("15_000");
    expect(overlayTsx).toContain("parallelYtTimer");
    expect(overlayTsx).toContain("isLoopbackCorsVideoUrl(videoUrl)");
  });
});
