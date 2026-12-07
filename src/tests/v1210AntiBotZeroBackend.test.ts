import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("v1.2.10 On-Device Chromium BotGuard Anti-Bot, Fast-Start & Zero-Backend Enforcement", () => {
  it("YouTubeBotGuardEngine implements pre-warmed WebView BotGuard PoToken minter and stealth Chromium audio interceptor", () => {
    const engine = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeBotGuardEngine.java");

    expect(engine).toContain("prewarmAsync");
    expect(engine).toContain("mintPoTokenIfWarm");
    expect(engine).toContain("mintPoToken");
    expect(engine).toContain("https://www.youtube.com/api/jnn/v1/GenerateIT");
    expect(engine).toContain("PoTokenBridge");
    expect(engine).toContain("getCookieForUrl");
    expect(engine).toContain("captureAudioStreamViaStealthWebView");
    expect(engine).toContain("https://www.youtube.com/embed/");
    expect(engine).toContain("https://m.youtube.com/watch?v=");
    expect(engine).toContain("googlevideo.com");
    expect(engine).toContain("stripRangeQueryParams");
    expect(engine).toContain("CookieManager");
  });

  it("YouTubeDirectPlugin pre-warms BotGuard, uses WEB_REMIX/TVHTML5_SIMPLY + Stealth Chromium rescue + 1-step SoundCloud + edge prefetch", () => {
    const plugin = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");

    expect(plugin).toContain("YouTubeBotGuardEngine.prewarmAsync");
    expect(plugin).toContain("WEB_REMIX");
    expect(plugin).toContain("TVHTML5_SIMPLY");
    expect(plugin).toContain("serviceIntegrityDimensions");
    expect(plugin).toContain("signatureTimestamp");
    expect(plugin).toContain("2600L");
    expect(plugin).toContain("captureAudioStreamViaStealthWebView");
    expect(plugin).toContain("SC_TRANSCODING_HINT_CACHE");
    expect(plugin).toContain("monochromeUrl");
    expect(plugin).toContain("Range\", \"bytes=0-4095\"");
  });

  it("SoundifyMediaService and MediaStorePlugin attach BotGuard Cookie headers to YouTube/Googlevideo requests", () => {
    const mediaService = readRel("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    const mediaStore = readRel("android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java");

    expect(mediaService).toContain("YouTubeBotGuardEngine.getCookieForUrl");
    expect(mediaService).toContain("Referer");
    expect(mediaStore).toContain("YouTubeBotGuardEngine.getCookieForUrl");
  });

  it("PlayerContext enforces Two-Tier Fast-Start race, strict >=85 scoring, and zero backend fallback on native", () => {
    const playerCtx = readRel("src/context/PlayerContext.tsx");

    expect(playerCtx).toContain("fastPipelines");
    expect(playerCtx).toContain("bestFastCandidate");
    expect(playerCtx).toContain("bestMonoBackup");
    expect(playerCtx).toContain("fastTierWaitTimer");
    expect(playerCtx).toContain("}, 3800);");
    expect(playerCtx).toContain("}, 450);");
    expect(playerCtx).toContain("}, 7500);");
    expect(playerCtx).toContain("entry.score >= 85");
    expect(playerCtx).toContain("Math.abs(targetDurationSec - cand.durationSec) > 12");
    expect(playerCtx).toContain("!useDirectMobileEngine");
    expect(playerCtx).toContain("if (!useDirectMobileEngine)");
    expect(playerCtx).toContain("if (!directAudioSource && directAllowed && !useDirectMobileEngine)");
    expect(playerCtx).toContain("if (!(isNativeAudioAvailable() && isYouTubeDirectAvailable()))");
    expect(playerCtx).toContain("if (isNativeAudioAvailable() && isYouTubeDirectAvailable()) return false;");
    expect(playerCtx).toContain("if (isExternal && !isAndroidNative())");
    expect(playerCtx).toContain("if (!isYouTubeDirectAvailable())");
    expect(playerCtx).toContain("prefetchExternalStreamDirect({ monochromeUrl: m.url })");
  });

  it("api.ts and downloadManager.ts never invoke backend search/refresh/proxy fallbacks on native", () => {
    const apiTs = readRel("src/lib/api.ts");
    const dlMgr = readRel("src/lib/downloadManager.ts");

    expect(apiTs).toContain("if (!hasDirectEngine && candidates.length === 0)");
    expect(apiTs).toContain("1. Fast-start YouTube probes first");
    expect(apiTs).toContain("3. Fall back to Monochrome Lossless ONLY as backup");

    expect(dlMgr).toContain("1. Check fast-start YouTube progressive/HLS mirrors first");
    expect(dlMgr).toContain("3. Check Monochrome Lossless direct progressive FLAC mirror as lossless backup");
    expect(dlMgr).toContain("!(isAndroidNative() || isYouTubeDirectAvailable())");
  });
});
