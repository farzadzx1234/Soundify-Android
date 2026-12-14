import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

describe("v1.2.32 YouTube VPN/SABR stream rescue, swipe cover peek, and pill thumbnail fix", () => {
  it("disables serverAbrStreamingUrl in StealthWV, provides CORS headers, and strips ump/srfvp/alr", () => {
    const engine = fs.readFileSync(
      path.join(ROOT, "android/app/src/main/java/com/soundify/app/media/YouTubeBotGuardEngine.java"),
      "utf8",
    );
    expect(engine).toContain("patchWatchHtmlDisableSabr");
    expect(engine).toContain("serverAbrStreamingUrl");
    expect(engine).toContain("buildCorsHeaders(request)");
    expect(engine).toContain("fallbackProgressiveRef");
    expect(engine).toContain("range|rn|rbuf|ump|srfvp|alr");
  });

  it("fixes TVHTML5 thirdParty omission, GVS vs content PO token binding, Origin probe headers, and StealthWV fallback", () => {
    const yt = fs.readFileSync(
      path.join(ROOT, "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    expect(yt).toContain('"TVHTML5_SIMPLY".equals(profile.clientName) || "WEB_EMBEDDED_PLAYER".equals(profile.clientName)');
    expect(yt).toContain("mintPoTokenIfWarm(ctx, videoId)");
    expect(yt).toContain("mintPoTokenIfWarm(ctx, visitorData)");
    expect(yt).toContain('conn.setRequestProperty("Origin", "https://m.youtube.com")');
    expect(yt).toContain("(forceRefresh || !anonBotBlocked || !stealthAttemptedSinceBlock)");
    expect(yt).not.toContain("TVHTML5_SIMPLY_EMBEDDED_PLAYER");
  });

  it("uses OptimizedTrackImage in artwork-swipe-indicator and renders adjacent cover peek stages with zero gap", () => {
    const lgPlayer = fs.readFileSync(path.join(ROOT, "src/liquidglass/LiquidGlassNowPlaying.tsx"), "utf8");
    expect(lgPlayer).toContain('data-testid="artwork-swipe-peek-prev"');
    expect(lgPlayer).toContain('data-testid="artwork-swipe-peek-next"');
    expect(lgPlayer).not.toContain("previewTrack?.coverUrl");

    const classicPlayer = fs.readFileSync(path.join(ROOT, "src/components/NowPlayingOverlay.tsx"), "utf8");
    expect(classicPlayer).toContain('data-testid="artwork-swipe-peek-prev"');
    expect(classicPlayer).toContain('data-testid="artwork-swipe-peek-next"');
    const indicatorIdx = classicPlayer.indexOf('data-testid="artwork-swipe-indicator"');
    expect(classicPlayer.slice(indicatorIdx, indicatorIdx + 2200)).toContain("<OptimizedTrackImage");
  });

  it("ensures Light Mode GlassSegmented track contrast, pill selector without :not(.bg-white), and unclipped search source row", () => {
    const css = fs.readFileSync(path.join(ROOT, "src/liquidglass/liquidGlass.css"), "utf8").replace(/\r\n/g, "\n");
    expect(css).toContain(
      ':root[data-ui-skin="liquid-glass"][data-resolved-theme="light"] .sf-lg-segmented-glass {\n  background: rgba(15, 23, 42, 0.065) !important;',
    );
    expect(css).toContain(':root[data-ui-skin="liquid-glass"][data-resolved-theme="light"] .sf-lg-segmented-pill {');
    expect(css).not.toContain(
      ':root[data-ui-skin="liquid-glass"][data-resolved-theme="light"] .sf-lg-segmented-pill:not(.bg-white)',
    );

    const searchPage = fs.readFileSync(path.join(ROOT, "src/app/search/page.tsx"), "utf8");
    const extIdx = searchPage.indexOf('aria-label="External Channel"');
    expect(extIdx).toBeGreaterThan(-1);
    const surrounding = searchPage.slice(Math.max(0, extIdx - 180), extIdx);
    expect(surrounding).toContain('<div className="w-full min-w-0">');
    expect(surrounding).not.toContain("overflow-x-auto no-scrollbar");
  });

  it("includes watch-page visitorData + PlayerJsSolver base.js n/sig solver, multi-format candidates, and wider swipe peek travel", () => {
    const engine = fs.readFileSync(
      path.join(ROOT, "android/app/src/main/java/com/soundify/app/media/YouTubeBotGuardEngine.java"),
      "utf8",
    );
    expect(engine).toContain("ensureWatchPageMeta");
    expect(engine).toContain("PlayerJsSolver");
    expect(engine).toContain("solveStreamUrl");

    const yt = fs.readFileSync(
      path.join(ROOT, "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    expect(yt).toContain("collectOrderedAudioCandidates");

    const lgPlayer = fs.readFileSync(path.join(ROOT, "src/liquidglass/LiquidGlassNowPlaying.tsx"), "utf8");
    expect(lgPlayer).toContain("Math.min(136, Math.abs(deltaX) * 0.72)");

    const classicPlayer = fs.readFileSync(path.join(ROOT, "src/components/NowPlayingOverlay.tsx"), "utf8");
    expect(classicPlayer).toContain("Math.min(136, Math.abs(deltaX) * 0.72)");
  });
});
