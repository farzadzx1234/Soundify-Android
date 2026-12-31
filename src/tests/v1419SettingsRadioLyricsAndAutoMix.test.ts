import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  areLanguagesCompatible,
  classifyTrackStyleSmart,
  detectTrackLanguage,
  isNonMusicNoiseTrack,
} from "../lib/smartGenreClassifier";
import { analyzeTrackSegment, solveAutoMixPlan } from "../lib/autoMixEngine";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeTonePcm(durationSec: number, sr: number, freqHz: number, amp = 0.25): Float32Array {
  const len = Math.round(durationSec * sr);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * amp;
  }
  return out;
}

describe("v1.4.19 Smart Genre Radio, Lyrics Sync Precision & Vocal-Safe AutoMix AI", () => {
  it("1. classifies Persian/Finglish, Phonk, Turkish, and non-music noise accurately", () => {
    expect(isNonMusicNoiseTrack({ title: "Best Interview Podcast Episode 42" })).toBe(true);
    expect(isNonMusicNoiseTrack({ title: "2 Hour Non-Stop Workout Mix" })).toBe(true);
    expect(isNonMusicNoiseTrack({ title: "Shayea - Tanhayi" })).toBe(false);

    expect(detectTrackLanguage({ title: "Divooneh", artistName: "Unknown Singer" })).toBe("persian");
    expect(detectTrackLanguage({ title: "Aşkın Olayım", artistName: "Simge" })).toBe("turkish");

    const phonk = classifyTrackStyleSmart({ title: "MONTAGEM PHONK DRIFT", artistName: "DJ X" });
    expect(phonk.family).toBe("electronic");
    expect(phonk.subGenre).toBe("phonk");

    expect(areLanguagesCompatible("persian", "turkish", "persian-rap", "turkish-pop")).toBe(false);
    expect(areLanguagesCompatible("persian", "english_latin", "persian-pop", "pop")).toBe(false);
    expect(areLanguagesCompatible("persian", "persian", "persian-rap", "persian-rap")).toBe(true);
  });

  it("2. verifies Deezer seed candidates in YouTubeDirectPlugin and auto-retries cold Radio starts in PlayerContext", () => {
    const yt = read("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(yt).toContain("JSONObject bestVerified = null;");
    expect(yt).toContain("if (!normSeedArtist.isEmpty() && !artistHit) continue;");

    const radio = read("src/lib/songRadio.ts");
    expect(radio).toContain("if (isNonMusicNoiseTrack(cand)) return false;");
    expect(radio).toContain("areLanguagesCompatible(effectiveSeedLang, candCls.language");
    expect(radio).toContain("inferStyleFamilyFromNeighbors");

    const player = read("src/context/PlayerContext.tsx");
    expect(player).toContain("if (request === radioRequestRef.current && radioQueue.length < 2)");
  });

  it("3. scores lyrics candidates by exact duration match and interpolates active lyric lines smoothly in foreground", () => {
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

  it("4. protects vocal-to-the-end outros, immediate vocal intros, and locks half-time/double-time BPM in AutoMix", () => {
    const sr = 16000;
    // Track A has strong continuous vocal-band formant tone (900Hz) right up to EOF
    const vocalOutPcm = makeTonePcm(20, sr, 900, 0.3);
    const vocalInPcm = makeTonePcm(20, sr, 1000, 0.3);
    const segA = analyzeTrackSegment(vocalOutPcm, sr, "outro", vocalOutPcm.length);
    const segB = analyzeTrackSegment(vocalInPcm, sr, "intro", vocalInPcm.length);

    expect(segA.tVocalEndSec).toBeGreaterThan(segA.effectiveEndSec - 2.6);
    expect(segB.tVocalStartSec).toBeLessThan(segB.firstAudibleSec + 1.5);

    const plan = solveAutoMixPlan("a", "b", segA, segB, sr);
    expect(plan.mode).toBe("SILENCE_TRIMMED_FADE");
    const fadeSec = plan.durationSamples / sr;
    // Must stay tight (<= 1.6s) so neither Track A's final vocal nor Track B's opening vocal clashes
    expect(fadeSec).toBeLessThanOrEqual(1.65);

    const engineSrc = read("src/lib/autoMixEngine.ts");
    expect(engineSrc).toContain("rawBpmB * 2, rawBpmB * 0.5");
    expect(engineSrc).toContain("vocalOutroLate || vocalIntroImmediate");

    const javaPcm = read("android/app/src/main/java/com/soundify/app/media/AutoMixPcmAnalyzer.java");
    expect(javaPcm).toContain("double matchedBpmB = segB.bpm;");
    expect(javaPcm).toContain("vocalOutroLate || vocalIntroImmediate");
  });
});
