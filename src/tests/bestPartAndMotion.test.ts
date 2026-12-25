import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { computeBestPartSeconds } from "@/liquidglass/bestPart";

describe("Liquid Glass v1.10+ Best Part, AutoMix Artwork, Lag Elimination & Android Auto Media3", () => {
  it("picks the strongest waveform drop window in [20%, 78%] for Best Part", () => {
    const waveform = Array.from({ length: 40 }, (_, i) => (i >= 14 && i <= 18 ? 0.95 : 0.2));
    const res = computeBestPartSeconds({ waveform, durationSec: 200 }, 200);
    expect(res).not.toBeNull();
    expect(res?.source).toBe("waveform");
    expect(res!.seconds).toBeGreaterThanOrEqual(55);
    expect(res!.seconds).toBeLessThanOrEqual(95);
  });

  it("falls back to repeated chorus lyrics when waveform is missing", () => {
    const lyrics = [
      { timeMs: 10000, text: "Opening verse line one" },
      { timeMs: 28000, text: "First chorus hook line!" },
      { timeMs: 33000, text: "Second line of chorus" },
      { timeMs: 92000, text: "First chorus hook line!" },
      { timeMs: 97000, text: "Second line of chorus" },
    ];
    const res = computeBestPartSeconds({ waveform: [], durationSec: 180 }, 180, lyrics);
    expect(res).toEqual({ seconds: 28, source: "lyrics" });
  });

  it("uses clean duration fallback and hides Best Part on short tracks/interludes", () => {
    expect(computeBestPartSeconds({ durationSec: 32 }, 32)).toBeNull();
    const res = computeBestPartSeconds({ durationSec: 160 }, 160);
    expect(res).toEqual({ seconds: 56, source: "fallback" });
  });

  it("wires Best Part, valid-duration scrubber guard, no pause cover shrink, and no YouTube embed", () => {
    const nowPlaying = fs.readFileSync(path.resolve("src/liquidglass/LiquidGlassNowPlaying.tsx"), "utf8");
    const miniPlayer = fs.readFileSync(path.resolve("src/liquidglass/LiquidGlassMiniPlayer.tsx"), "utf8");
    const globalsCss = fs.readFileSync(path.resolve("src/app/globals.css"), "utf8");

    expect(nowPlaying).toContain("LiquidGlassBestPartButton");
    expect(nowPlaying).toContain("hasValidDuration");
    expect(nowPlaying).toContain("showTotalDuration");
    expect(nowPlaying).toContain("sf-automix-artwork-in");
    expect(nowPlaying).not.toContain('scale3d(0.92, 0.92, 1)');
    expect(nowPlaying).not.toContain("youtube-nocookie.com/embed");
    expect(miniPlayer).toContain("sf-automix-artwork-in");
    expect(miniPlayer).toContain("sf-automix-dissolve-out");
    expect(globalsCss).not.toContain("clip-path: circle(");
  });

  it("eliminates idle mobile WebView blur/shimmer, row press jump, and paginates local songs", () => {
    const backdrop = fs.readFileSync(path.resolve("src/liquidglass/LiquidGlassBackdrop.tsx"), "utf8");
    const trackImage = fs.readFileSync(path.resolve("src/components/OptimizedTrackImage.tsx"), "utf8");
    const grid = fs.readFileSync(path.resolve("src/components/VirtualizedTrackGrid.tsx"), "utf8");
    const lgCss = fs.readFileSync(path.resolve("src/liquidglass/liquidGlass.css"), "utf8");
    const library = fs.readFileSync(path.resolve("src/app/library/page.tsx"), "utf8");

    expect(backdrop).toContain("md:sf-lg-ambient-breathe");
    expect(trackImage).not.toContain("sf-skeleton-shimmer");
    expect(trackImage).not.toContain("animate-pulse");
    expect(grid).toContain("threshold = 12");
    expect(lgCss).not.toContain(".sf-content-card:active");
    expect(lgCss).not.toContain(".track-list-row:active");
    expect(lgCss).toContain("backdrop-filter: blur(18px) saturate(1.9)");
    expect(lgCss).toContain(".sf-btn:not(");
    expect(library).toContain("VirtualizedRowList");
    expect(library).toContain("sf-lg-static-pill");

    const homePage = fs.readFileSync(path.resolve("src/app/page.tsx"), "utf8");
    expect(homePage).toContain("HOME_TRACKS_PER_TAB = 16");
    expect(homePage).toContain("homePageTab");
    expect(homePage).toContain("threshold={24}");
  });

  it("exposes Android Auto via Media3 MediaLibraryService + mediaPlayback foregroundServiceType + queries", () => {
    const gradle = fs.readFileSync(path.resolve("android/app/build.gradle"), "utf8");
    const manifest = fs.readFileSync(path.resolve("android/app/src/main/AndroidManifest.xml"), "utf8");
    const autoService = fs.readFileSync(
      path.resolve("android/app/src/main/java/com/soundify/app/media/SoundifyAutoBrowseService.java"),
      "utf8",
    );

    expect(gradle).toContain("androidx.media3:media3-session:1.5.1");
    expect(manifest).toContain("androidx.media3.session.MediaLibraryService");
    expect(manifest).toContain("android.media.browse.MediaBrowserService");
    expect(manifest).toContain('android:foregroundServiceType="mediaPlayback"');
    expect(manifest).toContain("<queries>");
    expect(autoService).toContain("extends MediaLibraryService");
    expect(autoService).toContain("extends SimpleBasePlayer");
    expect(autoService).toContain("NODE_HOME");
  });
});
