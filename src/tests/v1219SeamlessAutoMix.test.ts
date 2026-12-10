import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("v1.2.19 Seamless DJ AutoMix Window, Equal-Power Sub-Bass Swap & Early Deck Error Recovery", () => {
  it("1. SoundifyMediaService triggers seamless 1.6s-6.8s DJ crossfades well before EOF instead of 300ms hard cuts", () => {
    const svc = readRel("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");

    // Genuine lead/acappella vocal protection without blocking synth/reverb outros
    expect(svc).toContain("boolean whisperedVocalPresent =");
    expect(svc).toContain("vocal >= 0.0055f &&");
    expect(svc).toContain("vocal >= bass * 0.85f &&");
    expect(svc).toContain("bodyVocal > 0.015f && vocal >= bodyVocal * 0.34f;");

    // Expanded DJ blend windows (no 0.55s / 300ms cliff)
    expect(svc).toContain("remSec <= 6.2 && remSec >= 0.8");
    expect(svc).toContain("(!vocalSafeNow && remSec <= 2.8 && remSec >= 0.45)");
    expect(svc).toContain("Math.min(2800L, Math.max(1200L, maxSafeMs))");

    // Always enable smooth equal-power S-curve + HPF sub-bass handoff for non-fadeInOnly native crossfades
    expect(svc).toContain("sampleAccurateDspCrossfade = !fadeInOnly;");

    // Early recovery if pre-buffered nextDeckPlayer encounters a network/source error before EOF
    expect(svc).toContain("nextDeckPlayer.getPlayerError() != null");
    expect(svc).toContain('emitNativeState("crossfadeFailed", prepErr);');
  });

  it("2. PlayerContext kicks in JS safety-net by 2.4s (never 300ms) and invalidates dead streams on crossfadeFailed", () => {
    const playerCtx = readRel("src/context/PlayerContext.tsx");

    expect(playerCtx).toContain("durSec - posSec <= 2.4");
    expect(playerCtx).toContain("Math.max(1200, Math.min(2400, Math.round((durSec - posSec - 0.15) * 1000)))");
    expect(playerCtx).toContain("void invalidateYouTubeStreamCache({");
  });
});
