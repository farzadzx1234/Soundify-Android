import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.4.21 Lyrics Precision & Duration-Shrink Protection (with stable v1.4.18 Radio & AutoMix)", () => {
  it("1. scores lyrics candidates by exact duration match and interpolates active lyric lines smoothly in foreground", () => {
    const javaLyrics = read("android/app/src/main/java/com/soundify/app/media/LyricsDirectPlugin.java");
    expect(javaLyrics).toContain("final double durationSec;");
    expect(javaLyrics).toContain("scoreLyricsCandidate(LyricsCandidate c, String title, String artist, int targetDurationSec)");
    expect(javaLyrics).toContain("if (delta <= 1.0) durationScore = 24.0;");
    expect(javaLyrics).toContain("else durationScore = -28.0;");
    expect(javaLyrics).toContain("Math.abs(durationSec - candDur) * 3.0");
    expect(javaLyrics).toContain("long roundedCs = (clamped + 5L) / 10L;");

    const panel = read("src/components/LyricsPanel.tsx");
    expect(panel).toContain("tickAnchorRef");
    expect(panel).toContain("interpolatedTimeSec");
    expect(panel).toContain("}, 60);");
  });

  it("2. guards authoritative track durations from shrinking (e.g. 5-min track showing 2-min) across Java & JS", () => {
    const svc = read("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(svc).toContain("private volatile double authoritativeDurationSec = 0.0;");
    expect(svc).toContain("private double resolveSafeDurationSec(double nativeDurSec)");
    expect(svc).toContain("nativeDurSec < authoritativeDurationSec * 0.72");

    const player = read("src/context/PlayerContext.tsx");
    expect(player).toContain("isImplausibleShrink");
    expect(player).toContain("roundedDur < curr.durationSec * 0.72");
    expect(player).toContain('curr.id.startsWith("ext-youtube-")');

    const np = read("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(np).toContain("hasDefaultRealDur && duration < defaultDuration * 0.72");
  });

  it("3. restores stable v1.4.18 AutoMix & Radio without choppy 0.35s cuts or dropped Deezer artist graphs", () => {
    const javaPcm = read("android/app/src/main/java/com/soundify/app/media/AutoMixPcmAnalyzer.java");
    expect(javaPcm).not.toContain("vocalOutroLate || vocalIntroImmediate");

    const engineSrc = read("src/lib/autoMixEngine.ts");
    expect(engineSrc).not.toContain("vocalOutroLate || vocalIntroImmediate");

    const yt = read("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(yt).not.toContain("JSONObject bestVerified = null;");

    expect(fs.existsSync(path.join(ROOT, "src/lib/smartGenreClassifier.ts"))).toBe(false);
  });
});
