import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lookupArtistProfile, setArtistLookupSeed } from "@/lib/motionArtwork";
import { translateLyricsDirectly } from "@/lib/lyricsCleaner";

const ROOT = path.resolve(__dirname, "../..");

describe("v1.2.31 lyrics translation, artist homonym disambiguation, and UI polish", () => {
  it("provides native parallel Google Translate with LRU cache in LyricsDirectPlugin", () => {
    const java = fs.readFileSync(
      path.join(ROOT, "android/app/src/main/java/com/soundify/app/media/LyricsDirectPlugin.java"),
      "utf8",
    );
    expect(java).toContain("TRANSLATE_LRU_CACHE");
    expect(java).toContain("public void translateLyrics(PluginCall call)");
    expect(java).toContain("https://translate.googleapis.com/translate_a/single");
    expect(java).toContain("translateChunkWithAlignedFallback");

    const cleaner = fs.readFileSync(path.join(ROOT, "src/lib/lyricsCleaner.ts"), "utf8");
    expect(cleaner).toContain("export async function translateLyricsDirectly");
    expect(typeof translateLyricsDirectly).toBe("function");

    const apiSrc = fs.readFileSync(path.join(ROOT, "src/lib/api.ts"), "utf8");
    expect(apiSrc).toContain('path.includes("/lyrics/translate")');
    expect(apiSrc).toContain("translateLyricsDirectly(");
  });

  it("shows live translation status, retry pill, and reveal animation in LyricsPanel", () => {
    const panel = fs.readFileSync(path.join(ROOT, "src/components/LyricsPanel.tsx"), "utf8");
    expect(panel).toContain("translateError");
    expect(panel).toContain("translateRetryNonce");
    expect(panel).toContain("sf-lyric-trans-reveal");
    expect(panel).toContain("در حال ترجمه متن آهنگ");
  });

  it("supports seed-track disambiguation and Persian canonical aliases without breaking pinned signatures", () => {
    expect(typeof setArtistLookupSeed).toBe("function");
    expect(typeof lookupArtistProfile).toBe("function");

    const motionTs = fs.readFileSync(path.join(ROOT, "src/lib/motionArtwork.ts"), "utf8");
    expect(motionTs).toContain("export function setArtistLookupSeed");
    expect(motionTs).toContain("`${cleanArtist.toLowerCase()}${seedKey}`");

    const java = fs.readFileSync(
      path.join(ROOT, "android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java"),
      "utf8",
    );
    expect(java).toContain("resolveCanonicalPersianArtistAlias");
    expect(java).toContain("Shervin Hajipour");
    expect(java).toContain("overallDeadlineMs = System.currentTimeMillis() + 5400L");
    expect(java).toContain("Future<?> deezerFuture = COVER_BATCH_EXECUTOR.submit");
    expect(java).toContain("Future<?> appleFuture = COVER_BATCH_EXECUTOR.submit");
    expect(java).toContain('cleanId.matches("^am-\\\\d+$")');

    const sheet = fs.readFileSync(path.join(ROOT, "src/liquidglass/LiquidGlassArtistSheet.tsx"), "utf8");
    expect(sheet).toContain("setArtistLookupSeed(");
    expect(sheet).toContain('cleanTarget.includes(" ") && cleanTarget.length >= 4');
    expect(sheet).toContain("lookupArtistProfile(artistName)");
  });

  it("renders tactile artwork swipe indicator pill and strengthened mobile header scrim", () => {
    const lgPlayer = fs.readFileSync(path.join(ROOT, "src/liquidglass/LiquidGlassNowPlaying.tsx"), "utf8");
    expect(lgPlayer).toContain('data-testid="artwork-swipe-indicator"');
    expect(lgPlayer).toContain("sf-swipe-pill-enter");

    const classicPlayer = fs.readFileSync(path.join(ROOT, "src/components/NowPlayingOverlay.tsx"), "utf8");
    expect(classicPlayer).toContain('data-testid="artwork-swipe-indicator"');
    expect(classicPlayer).toContain("sf-swipe-pill-enter");

    const shell = fs.readFileSync(path.join(ROOT, "src/liquidglass/LiquidGlassShell.tsx"), "utf8");
    expect(shell).toContain("headerScrolled");
    expect(shell).toContain("backdrop-blur-xl");
  });
});
