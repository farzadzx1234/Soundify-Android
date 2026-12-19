import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  hasUnofficialMirrorNoise,
  isMatchingExternalFallback,
} from "@/lib/externalFallbackMatcher";

describe("v1.3.7 Spotify wrong-version matcher guards & MiniPlayer lyric overflow fix", () => {
  it("blocks real-world SoundCloud DJ rips and third-party mashups caught on device", () => {
    // Real bad match #1 caught on SOMBRCDQFUFQA6ZT for Ali Yasini - Nesfe Shab
    expect(
      hasUnofficialMirrorNoise(
        "Nesfe Shab",
        "Ali Yasini",
        "Ali_yasini_Nesfe_Shab_deej.farzad.mp3",
        "deej.farzad",
        "https://soundcloud.com/farzad-falamarzi/ali_yasini_nesfe_shab_deej",
      ),
    ).toBe(true);

    expect(
      isMatchingExternalFallback(
        "Nesfe Shab",
        "Ali Yasini",
        "Ali_yasini_Nesfe_Shab_deej.farzad.mp3",
        "deej.farzad",
        138,
        138,
      ),
    ).toBe(false);

    // Real bad match #2 caught on SOMBRCDQFUFQA6ZT for Behnam Bani - Kojaye In Shahri
    expect(
      hasUnofficialMirrorNoise(
        "Kojaye In Shahri",
        "Behnam Bani",
        "Amin Safari Ft (behnam bani)&(KAGAN - Kojaye in shahri",
        "Amin Safari",
        "https://soundcloud.com/amin-safari-394503097/amin-safari-ft-behnam-bani",
      ),
    ).toBe(true);

    expect(
      isMatchingExternalFallback(
        "Kojaye In Shahri",
        "Behnam Bani",
        "Amin Safari Ft (behnam bani)&(KAGAN - Kojaye in shahri",
        "Amin Safari",
        157,
        157,
      ),
    ).toBe(false);
  });

  it("still allows authentic official studio uploads for the same Persian tracks", () => {
    expect(
      hasUnofficialMirrorNoise(
        "Nesfe Shab",
        "Ali Yasini",
        "Ali Yasini - Nesfe Shab (Official Audio)",
        "Ali Yasini - Topic",
        "https://www.youtube.com/watch?v=abc12345678",
      ),
    ).toBe(false);

    expect(
      isMatchingExternalFallback(
        "Nesfe Shab",
        "Ali Yasini",
        "Ali Yasini - Nesfe Shab (Official Audio)",
        "Ali Yasini - Topic",
        146,
        146,
      ),
    ).toBe(true);

    expect(
      hasUnofficialMirrorNoise(
        "Kojaye In Shahri",
        "Behnam Bani",
        "Behnam Bani - Kojaye In Shahri",
        "Behnam Bani",
        "https://www.youtube.com/watch?v=xyz98765432",
      ),
    ).toBe(false);

    expect(
      isMatchingExternalFallback(
        "Kojaye In Shahri",
        "Behnam Bani",
        "Behnam Bani - Kojaye In Shahri",
        "Behnam Bani",
        169,
        169,
      ),
    ).toBe(true);
  });

  it("constrains MiniPlayerLyricOrArtist width with max-w-full (without w-full/text-start flipping RTL alignment) and script-aware dir", () => {
    const miniSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/liquidglass/LiquidGlassMiniPlayer.tsx"),
      "utf8",
    );
    expect(miniSrc).toContain(
      'const uiAlign = dir === "rtl" ? "text-right" : "text-left";',
    );
    expect(miniSrc).toContain(
      "max-w-full truncate ${uiAlign} text-[11.5px] font-medium text-slate-600 dark:text-white/65 leading-tight",
    );
    expect(miniSrc).not.toContain("max-w-full w-full truncate text-start");
    expect(miniSrc).toContain('dir={isRtlText ? "rtl" : "ltr"}');
  });

  it("prevents unofficial SoundCloud uploads from winning at 0ms over official YouTube/direct tracks", () => {
    const playerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/context/PlayerContext.tsx"),
      "utf8",
    );
    expect(playerSrc).toContain("hasUnofficialMirrorNoise(");
    expect(playerSrc).toContain("isInstantOfficialWin");
    expect(playerSrc).not.toContain("if (match.score >= 130)");
  });
});
