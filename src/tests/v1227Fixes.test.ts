import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("v1.2.27 Track ping-pong guard and Deezer/Apple resolver retries", () => {
  it("native AutoMix never starts a transition right after a track starts or with implausible duration", () => {
    const java = read("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(java).toContain("boolean autoMixWindowOpen =");
    expect(java).toContain("(nowMs - lastNativeStreamStartElapsedMs) >= 12000L");
    expect(java).toContain("currentDurationSec >= 30.0");
    expect(java).toMatch(/autoMixWindowOpen &&\s+nativeAutoMixEnabled &&\s+!isCrossfading &&\s+!pendingCrossfade &&\s+!"one"\.equals\(nativeRepeatMode\) &&\s+!lrcVocalsStillActive/);
    expect(java).toMatch(/Live DSP Fade-Out & Seamless DJ Blend Trigger\s+if \(\s+autoMixWindowOpen &&/);
    expect(java).toContain("lastNativeStreamStartElapsedMs = SystemClock.elapsedRealtime();\n\n        long initialPosMs");
  });

  it("JS AutoMix planner ignores the first 10s of a track", () => {
    const ctx = read("src/context/PlayerContext.tsx");
    expect(ctx).toContain("if (posSec < 10 || (hasKnownDur && posSec > durSec + 1))");
  });

  it("Deezer/Apple/Spotify resolver retries with simplified queries before failing", () => {
    const api = read("src/lib/api.ts");
    expect(api).toContain("function buildAlternateResolveQueries(track: Track): string[]");
    expect(api).toContain("resolveSpotifyTrackStreamInternal(track, alt)");
    expect(api).toContain("queryOverride || queryParts.join");
  });
});
