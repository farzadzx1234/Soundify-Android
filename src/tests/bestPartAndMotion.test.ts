import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { computeBestPartSeconds } from "@/bitchord/bestPart";
import {
  computeYouTubePreviewClipWindow,
  extractYouTubeVideoIdForPreview,
  getYouTubeVideoPreviewEnabled,
} from "@/lib/youtubeDirectPreview";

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

  it("wires Best Part, valid-duration scrubber guard, and flicker-free AutoMix artwork", () => {
    const nowPlaying = fs.readFileSync(path.resolve("src/bitchord/BitChordNowPlaying.tsx"), "utf8");
    const miniPlayer = fs.readFileSync(path.resolve("src/bitchord/BitChordMiniPlayer.tsx"), "utf8");
    const globalsCss = fs.readFileSync(path.resolve("src/app/globals.css"), "utf8");

    expect(nowPlaying).toContain("BitChordBestPartButton");
    expect(nowPlaying).toContain("hasValidDuration");
    expect(nowPlaying).toContain("showTotalDuration");
    expect(nowPlaying).toContain("sf-automix-artwork-in");
    expect(miniPlayer).toContain("sf-automix-artwork-in");
    expect(miniPlayer).toContain("sf-automix-dissolve-out");
    expect(globalsCss).not.toContain("clip-path: circle(");
  });

  it("eliminates idle mobile WebView blur/shimmer, row press jump, and paginates local songs", () => {
    const backdrop = fs.readFileSync(path.resolve("src/bitchord/BitChordBackdrop.tsx"), "utf8");
    const trackImage = fs.readFileSync(path.resolve("src/components/OptimizedTrackImage.tsx"), "utf8");
    const grid = fs.readFileSync(path.resolve("src/components/VirtualizedTrackGrid.tsx"), "utf8");
    const bcCss = fs.readFileSync(path.resolve("src/bitchord/bitchord.css"), "utf8");
    const library = fs.readFileSync(path.resolve("src/app/library/page.tsx"), "utf8");

    expect(backdrop).toContain("md:bc-ambient-breathe");
    expect(trackImage).not.toContain("sf-skeleton-shimmer");
    expect(trackImage).not.toContain("animate-pulse");
    expect(grid).toContain("threshold = 12");
    expect(bcCss).not.toContain(".sf-content-card:active");
    expect(bcCss).not.toContain(".track-list-row:active");
    expect(bcCss).toContain("backdrop-filter: blur(14px) saturate(1.8)");
    expect(library).toContain("localVisibleCount");
    expect(library).toContain("bc-pill-glass");
  });

  it("defaults YouTube direct video preview to OFF and extracts valid YouTube IDs", () => {
    expect(getYouTubeVideoPreviewEnabled()).toBe(false);
    expect(
      extractYouTubeVideoIdForPreview({
        id: "yt_dQw4w9WgXcQ",
        pageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        audioUrl: "",
        coverUrl: "",
      }),
    ).toBe("dQw4w9WgXcQ");
    expect(
      extractYouTubeVideoIdForPreview({
        id: "local-123",
        pageUrl: "",
        audioUrl: "",
        coverUrl: "",
      }),
    ).toBeNull();

    const clip = computeYouTubePreviewClipWindow(180, 0.5);
    expect(clip.endSec - clip.startSec).toBe(10);
    expect(clip.startSec).toBeGreaterThanOrEqual(24);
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
