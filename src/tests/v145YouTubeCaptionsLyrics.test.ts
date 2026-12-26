import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const LYRICS_JAVA = fs.readFileSync(
  path.resolve(ROOT, "android/app/src/main/java/com/soundify/app/media/LyricsDirectPlugin.java"),
  "utf8",
);
const YT_JAVA = fs.readFileSync(
  path.resolve(ROOT, "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
  "utf8",
);

function extractCueRegex(): RegExp {
  const m = LYRICS_JAVA.match(/YT_NON_VOCAL_CUE_PATTERN\s*=\s*Pattern\.compile\(\s*"((?:\\.|[^"\\])*)"/);
  if (!m) throw new Error("YT_NON_VOCAL_CUE_PATTERN not found");
  const javaPattern = JSON.parse(`"${m[1]}"`) as string;
  return new RegExp(javaPattern, "giu");
}

function simulateClean(raw: string): string {
  const re = extractCueRegex();
  let s = raw.replace(/[\u266A\u266B\u266C\u{1F3B5}\u{1F3B6}]+/gu, " ");
  s = s.replace(re, " ");
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/^(?:>>+|>\s*|[-\u2022]\s+)+/, "").trim();
  return /[\p{L}\p{N}]/u.test(s) ? s : "";
}

describe("v1.4.5 YouTube synced captions/transcripts lyrics engine", () => {
  it("adds findYouTubeVideoIdForLyrics without adding conn.disconnect() calls", () => {
    expect(YT_JAVA).toContain("public static String findYouTubeVideoIdForLyrics(");
    expect(YT_JAVA).toContain("YT_LYRICS_REJECT_TITLE_PATTERN");
    expect((YT_JAVA.match(/conn\.disconnect\(\)/g) ?? []).length).toBe(2);
  });

  it("wires signed-in cookie auth, json3/srv3 parsers, and cross-source fallback in LyricsDirectPlugin", () => {
    expect(LYRICS_JAVA).toContain("hasSignedInYouTubeCookiePublic()");
    expect(LYRICS_JAVA).toContain("attachYouTubeCookieAuthPublic(");
    expect(LYRICS_JAVA).toContain("getYouTubeAuthCookieStringPublic()");
    expect(LYRICS_JAVA).toContain("findYouTubeVideoIdForLyrics(");
    expect(LYRICS_JAVA).toContain("parseYouTubeJson3ToTimedLines(");
    expect(LYRICS_JAVA).toContain("parseYouTubeCaptionXmlToTimedLines(");
    expect(LYRICS_JAVA).toContain("YT_SRV3_P_PATTERN");
    expect(LYRICS_JAVA).toContain("cleanYouTubeCaptionLine(");
    expect(LYRICS_JAVA).toContain("appendYouTubeFmtJson3(");
    expect(LYRICS_JAVA).toContain("selectBestYouTubeCaptionTrack(");
    expect(LYRICS_JAVA).toContain("YT_LYRICS_VID_CACHE");
    expect(LYRICS_JAVA).toContain("else if (\"youtube-captions\".equals(c.source)) sourceBonus = 3.0;");
    expect(LYRICS_JAVA).toContain("if (bestSynced == null && videoId.isEmpty() && !artist.isEmpty())");
    expect(LYRICS_JAVA).toContain("if (searchAll || \"youtube-captions\".equals(preferredSource) || \"youtube\".equals(preferredSource))");
  });

  it("strips non-vocal Persian/English cues and musical notes while preserving real lyric words", () => {
    expect(simulateClean("[موسیقی]")).toBe("");
    expect(simulateClean("[صدای آواز]")).toBe("");
    expect(simulateClean("[آواز]")).toBe("");
    expect(simulateClean("[صدای موسیقی و آواز]")).toBe("");
    expect(simulateClean("[موسیقی پس‌زمینه]")).toBe("");
    expect(simulateClean("[Music]")).toBe("");
    expect(simulateClean("[Singing]")).toBe("");
    expect(simulateClean("(applause)")).toBe("");
    expect(simulateClean("♪♫")).toBe("");
    expect(simulateClean("[موسیقی] تب دارم و شب بیدارم")).toBe("تب دارم و شب بیدارم");
    expect(simulateClean("♪ تب دارم [صدای موسیقی و آواز] ♪")).toBe("تب دارم");
    expect(simulateClean("[Music] I feel alive (singing)")).toBe("I feel alive");
    expect(simulateClean(">> صدای بارون میاد")).toBe("صدای بارون میاد");
  });
});
