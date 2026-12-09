import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isMatchingExternalFallback } from "@/lib/externalFallbackMatcher";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("v1.2.12 Playback Reliability, Non-Blocking VisitorData, Single-Client First & Real-World Matcher", () => {
  it("matches single-word, featured (with/ft.), remastered & VEVO/Music channel tracks without lowering safety guards", () => {
    expect(
      isMatchingExternalFallback(
        "lovely",
        "Billie Eilish, Khalid",
        "Billie Eilish - lovely (with Khalid)",
        "Billie Eilish",
        200,
        201,
      ),
    ).toBe(true);

    expect(
      isMatchingExternalFallback(
        "Starboy",
        "The Weeknd, Daft Punk",
        "The Weeknd - Starboy (Audio) ft. Daft Punk",
        "The Weeknd",
        230,
        230,
      ),
    ).toBe(true);

    expect(
      isMatchingExternalFallback(
        "Bohemian Rhapsody - Remastered 2011",
        "Queen",
        "Queen - Bohemian Rhapsody (Official Video)",
        "Queen Official",
        354,
        355,
      ),
    ).toBe(true);

    expect(
      isMatchingExternalFallback("Kill Bill", "SZA", "Kill Bill", "SZAVEVO", 153, 154),
    ).toBe(true);

    expect(
      isMatchingExternalFallback("Chandelier", "Sia", "Chandelier", "SiaVEVO", 216, 217),
    ).toBe(true);

    expect(
      isMatchingExternalFallback("Mockingbird", "Eminem", "Mockingbird", "EminemMusic", 250, 251),
    ).toBe(true);

    // Safety invariants must remain strict
    expect(
      isMatchingExternalFallback(
        "Starboy",
        "The Weeknd",
        "The Weeknd - Starboy (Slowed + Reverb)",
        "The Weeknd",
        230,
        230,
      ),
    ).toBe(false);

    expect(
      isMatchingExternalFallback(
        "lovely",
        "Billie Eilish",
        "Billie Eilish - lovely (Remix)",
        "Billie Eilish",
        200,
        200,
      ),
    ).toBe(false);

    expect(
      isMatchingExternalFallback("Love Story", "Ali", "Love Story", "High Quality Audio", 200, 200),
    ).toBe(false);

    expect(
      isMatchingExternalFallback("Fact", "Shapur", "Fact", "Shapur", 180, 210),
    ).toBe(false);
  });

  it("removes synchronized lock contention on getYouTubeVisitorData and uses Phase 1A IOS_PRODUCER-first resolution", () => {
    const plugin = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");

    expect(plugin).not.toContain("synchronized String getYouTubeVisitorData");
    expect(plugin).toContain("private static String getYouTubeVisitorData(Context ctx, boolean forceRefresh)");
    expect(plugin).toContain('int maxAttempts = "IOS_PRODUCER".equals(profile.clientName) ? 3 : 1;');
    expect(plugin).toContain("Phase 1A: Single clean IOS_PRODUCER request first");
    expect(plugin).toContain("Phase 1B: Fallback parallel race ONLY if IOS_PRODUCER");
    expect(plugin).toContain("producerFuture.get(4800L, TimeUnit.MILLISECONDS)");

    const ytTs = readRel("src/lib/youtubeDirect.ts");
    expect(ytTs).toContain("forceRefresh ? 12000 : 11000");
  });

  it("includes cutscene/relaxed rescue fallback and semi-vowel Persian cross-script matching in PlayerContext.tsx", () => {
    const playerCtx = readRel("src/context/PlayerContext.tsx");

    expect(playerCtx).toContain("pickSafeCutsceneOrRelaxedFallback");
    expect(playerCtx).toContain("stripSemiVowels");
    expect(playerCtx).toContain("if (matchedYt.length === 0 && isLikelyPersianLatin)");
    expect(playerCtx).toContain("if (matchedSc.length === 0 && isLikelyPersianLatin)");
  });
});
