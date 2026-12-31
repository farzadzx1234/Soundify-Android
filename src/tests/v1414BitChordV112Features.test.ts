import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isInstrumentalLyricText } from "@/lib/lrc";
import { analyzePcmAutoMixPoints, computeAutoMixPlan } from "@/lib/smartAutoMix";
import type { Track } from "@/lib/types";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "local-1",
    title: "Song A",
    titleFa: "آهنگ الف",
    artistId: "a1",
    artistName: "Artist",
    artistNameFa: "هنرمند",
    artistAvatarColor: "#10b981",
    album: "Album",
    albumFa: "آلبوم",
    genre: "Pop",
    mood: "Chill",
    durationSec: 20,
    audioUrl: "/api/tracks/local-1/stream",
    coverUrl: "/api/tracks/local-1/cover",
    accentColor: "#10b981",
    waveform: Array.from({ length: 64 }, () => 0.7),
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 100,
    likesCount: 10,
    repostsCount: 2,
    likedByMe: false,
    repostedByMe: false,
    ...overrides,
  };
}

describe("v1.4.14 BitChord v1.12 parity features", () => {
  it("1. detects music-symbol-only YouTube Music cues as instrumental breaks without affecting sung lines", () => {
    expect(isInstrumentalLyricText("")).toBe(true);
    expect(isInstrumentalLyricText("   ")).toBe(true);
    expect(isInstrumentalLyricText("♪")).toBe(true);
    expect(isInstrumentalLyricText("♪ ♪ ♪")).toBe(true);
    expect(isInstrumentalLyricText("[♪]")).toBe(true);
    expect(isInstrumentalLyricText("(♫)")).toBe(true);
    expect(isInstrumentalLyricText("🎵")).toBe(true);
    expect(isInstrumentalLyricText("♪ Baby tonight")).toBe(false);
    expect(isInstrumentalLyricText("سلام دنیا")).toBe(false);
    expect(isInstrumentalLyricText("Where are you now?")).toBe(false);

    const lyricsPanel = read("src/components/LyricsPanel.tsx");
    expect(lyricsPanel).toContain("isInstrumentalLyricText(line.text)");
  });

  it("2. enforces final-quarter (>= 75%) AutoMix start floor on short and long tracks", () => {
    const shortPlan = computeAutoMixPlan(makeTrack({ durationSec: 16 }), makeTrack({ id: "local-2", durationSec: 180 }), 16);
    expect(shortPlan.mixOutSec).toBeGreaterThanOrEqual(16 * 0.75);

    const mediumPlan = computeAutoMixPlan(makeTrack({ durationSec: 26 }), makeTrack({ id: "local-2", durationSec: 180 }), 26);
    expect(mediumPlan.mixOutSec).toBeGreaterThanOrEqual(26 * 0.75);

    const pcm = new Float32Array(20 * 8000);
    for (let i = 0; i < 14 * 8000; i++) pcm[i] = Math.sin(i * 0.1) * 0.4;
    const pcmPlan = analyzePcmAutoMixPoints(pcm, 8000);
    expect(pcmPlan.mixOutSec).toBeGreaterThanOrEqual(pcmPlan.durationSec * 0.75);

    const engineSrc = read("src/lib/autoMixEngine.ts");
    expect(engineSrc).toContain("segA.effectiveEndSec * 0.75");
  });

  it("3. wires opt-in Smart Track Buffering (default OFF, 512MB LRU SimpleCache, fail-open) and fast HTTP 429 bail-out", () => {
    const svc = read("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(svc).toContain("smartTrackBufferingEnabled = false");
    expect(svc).toContain("new SimpleCache(");
    expect(svc).toContain("LeastRecentlyUsedCacheEvictor");
    expect(svc).toContain("CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR");
    expect(svc).toContain("if (code == 429)");
    expect(svc).toContain("buildStableSmartCacheKey");

    const plugin = read("android/app/src/main/java/com/soundify/app/media/MediaSessionPlugin.java");
    expect(plugin).toContain("public void setSmartTrackBuffering(");

    const settings = read("src/app/settings/page.tsx");
    expect(settings).toContain('useLocalStorageBool("soundify_smart_track_buffering", false)');
    expect(settings).toContain("setNativeSmartTrackBuffering");
    expect(settings.match(/بافر هوشمند کل ترک/g)?.length).toBe(2); // label + aria-label once only
  });

  it("4. configures multi-ABI Gradle APK splits alongside universal APK", () => {
    const gradle = read("android/app/build.gradle");
    expect(gradle).toContain('include "armeabi-v7a", "arm64-v8a", "x86_64"');
    expect(gradle).toContain("universalApk true");
    expect(gradle).toContain("Soundify-v${defaultConfig.versionName}_${abi}.apk");
    expect(gradle).toContain("Soundify-v${defaultConfig.versionName}.apk");
  });
});
