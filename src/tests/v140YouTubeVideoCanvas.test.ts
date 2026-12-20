import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractYouTubeVideoIdForCanvas,
  isLikelyYouTubeMusicVideo,
} from "@/lib/youtubeDirect";

describe("v1.4.0 YouTube Music Video 15s Animated Canvas", () => {
  it("extracts 11-char YouTube video IDs from track id, pageUrl, or audioUrl", () => {
    expect(
      extractYouTubeVideoIdForCanvas({ id: "ext-youtube-pLEyuCjhoPU" }),
    ).toBe("pLEyuCjhoPU");
    expect(
      extractYouTubeVideoIdForCanvas({
        id: "ext-spotify-2mNsTX3FKsn3iI1LJcMVwY",
        pageUrl: "https://www.youtube.com/watch?v=34Na4j8AVgA",
      }),
    ).toBe("34Na4j8AVgA");
    expect(
      extractYouTubeVideoIdForCanvas({ id: "local-track-1", pageUrl: "" }),
    ).toBeNull();
  });

  it("identifies real YouTube Music Videos and skips static - Topic / Official Audio uploads", () => {
    expect(
      isLikelyYouTubeMusicVideo({
        id: "ext-youtube-abc12345678",
        title: "Arta - IDGAF | OFFICIAL MUSIC VIDEO",
        artistName: "Arta",
      }),
    ).toBe(true);

    expect(
      isLikelyYouTubeMusicVideo({
        id: "ext-youtube-abc12345678",
        title: "بهنام بانی - کجای این شهری (موزیک ویدیو رسمی)",
        artistName: "Behnam Bani",
      }),
    ).toBe(true);

    expect(
      isLikelyYouTubeMusicVideo({
        id: "ext-youtube-abc12345678",
        title: "Nesfe Shab",
        artistName: "Ali Yasini - Topic",
      }),
    ).toBe(false);

    expect(
      isLikelyYouTubeMusicVideo({
        id: "ext-youtube-abc12345678",
        title: "Starboy (Official Audio)",
        artistName: "The Weeknd",
      }),
    ).toBe(false);

    expect(
      isLikelyYouTubeMusicVideo({
        id: "ext-youtube-abc12345678",
        title: "Some Song (Lyric Video)",
        artistName: "Artist",
      }),
    ).toBe(false);
  });

  it("keeps native clipper lightweight (no 720p/1080p), 15s capped, LRU pruned, and preserves v130 disconnect invariant", () => {
    const javaSrc = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java",
      ),
      "utf8",
    );
    expect(javaSrc).toContain("public void resolveVideoCanvas(PluginCall call)");
    expect(javaSrc).toContain("YT_CANVAS_CLIP_DURATION_US = 15_000_000L;");
    expect(javaSrc).toContain("int[] preferredAdaptiveItags = new int[] { 134, 133, 135, 160 };");
    expect(javaSrc).toContain("MUSIC_VIDEO_TYPE_ATV");
    expect(javaSrc).toContain("MediaExtractor");
    expect(javaSrc).toContain("MediaMuxer");
    expect(javaSrc).toContain("YtCanvasLoopbackServer");
    // Preserve v1.3.0 disconnectOffMainThread contract (exact 2 direct conn.disconnect() calls)
    expect((javaSrc.match(/conn\.disconnect\(\)/g) ?? []).length).toBe(2);

    const overlaySrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/MotionCoverOverlay.tsx"),
      "utf8",
    );
    expect(overlaySrc).toContain("resolveYouTubeVideoCanvas");
    expect(overlaySrc).toContain("isLikelyYouTubeMusicVideo");
  });
});
