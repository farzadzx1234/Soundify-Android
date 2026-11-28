import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { computeBestPartSeconds } from "@/bitchord/bestPart";

describe("BitChord v1.10+ Best Part, AutoMix Artwork, Lag Elimination & Android Auto Media3", () => {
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

  it("wires Best Part, remaining/total duration toggle, and AutoMix artwork dissolve into players", () => {
    const nowPlaying = fs.readFileSync(path.resolve("src/bitchord/BitChordNowPlaying.tsx"), "utf8");
    const miniPlayer = fs.readFileSync(path.resolve("src/bitchord/BitChordMiniPlayer.tsx"), "utf8");
    const globalsCss = fs.readFileSync(path.resolve("src/app/globals.css"), "utf8");

    expect(nowPlaying).toContain("BitChordBestPartButton");
    expect(nowPlaying).toContain("showTotalDuration");
    expect(nowPlaying).toContain("sf-automix-artwork-in");
    expect(miniPlayer).toContain("sf-automix-artwork-in");
    expect(miniPlayer).toContain("sf-automix-dissolve-out");
    expect(globalsCss).toContain("clip-path: circle(100% at 50% 50%)");
  });

  it("eliminates idle mobile WebView blur/shimmer bottlenecks and enables virtualization", () => {
    const backdrop = fs.readFileSync(path.resolve("src/bitchord/BitChordBackdrop.tsx"), "utf8");
    const trackImage = fs.readFileSync(path.resolve("src/components/OptimizedTrackImage.tsx"), "utf8");
    const grid = fs.readFileSync(path.resolve("src/components/VirtualizedTrackGrid.tsx"), "utf8");
    const bcCss = fs.readFileSync(path.resolve("src/bitchord/bitchord.css"), "utf8");

    expect(backdrop).toContain("md:bc-ambient-breathe");
    expect(trackImage).not.toContain("sf-skeleton-shimmer");
    expect(trackImage).not.toContain("animate-pulse");
    expect(grid).toContain("threshold = 12");
    expect(bcCss).toContain("content-visibility: auto");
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
    expect(autoService).not.toContain("Radio");
  });
});
