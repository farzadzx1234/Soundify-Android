import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findActiveLyricIndex, isCollapsedLyricTiming } from "@/lib/lrc";

describe("v1.3.9 11-source live lyrics engine & LyricsPlus last-line lock fix", () => {
  it("detects collapsed/zero-timestamp lyrics and refuses to lock onto the last line", () => {
    const allZero = [
      { timeMs: 0, text: "Line 1" },
      { timeMs: 0, text: "Line 2" },
      { timeMs: 0, text: "Line 3" },
      { timeMs: 0, text: "Line 4" },
    ];
    expect(isCollapsedLyricTiming(allZero, 180)).toBe(true);
    expect(findActiveLyricIndex(allZero, 12_000)).toBe(-1);

    const tinySpan = Array.from({ length: 8 }, (_, i) => ({
      timeMs: 1000 + i * 250,
      text: `Line ${i + 1}`,
    }));
    expect(isCollapsedLyricTiming(tinySpan, 180)).toBe(true);
    expect(findActiveLyricIndex(tinySpan, 25_000)).toBe(-1);

    const validSong = [
      { timeMs: 8390, text: "میدونی چیه بهت حس من" },
      { timeMs: 12010, text: "حتی اگه باشه آخر این قصه بد" },
      { timeMs: 44890, text: "با تو خوبه دیوونگی" },
      { timeMs: 84290, text: "تو همه خرابکاریام میدونم پایمی" },
      { timeMs: 125780, text: "با تو خوبه کار غلط" },
    ];
    expect(isCollapsedLyricTiming(validSong, 146)).toBe(false);
    expect(findActiveLyricIndex(validSong, 13_000)).toBe(1);
    expect(findActiveLyricIndex(validSong, 130_000)).toBe(4);
  });

  it("wires live-verified LRC.RED, Unison, and QQ Music providers without dead/blocked hosts", () => {
    const javaSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/LyricsDirectPlugin.java"),
      "utf8",
    );
    expect(javaSrc).toContain("https://lrc.red/api/v1?q=");
    expect(javaSrc).toContain("https://unison.boidu.dev/lyrics?song=");
    expect(javaSrc).toContain("https://lyrics-api.boidu.dev/qq/getLyrics?s=");
    expect(javaSrc).toContain("isValidSyncedTiming(");
    expect(javaSrc).toContain("buildSortedLrcFromTimedLines(");
    expect(javaSrc).toContain("parseTtmlToLrc(");
    // Dead or blocked hosts must never be called
    expect(javaSrc).not.toContain("lyricsplus.prjktla.my.id");
    expect(javaSrc).not.toContain("lyricsplus.atomix.one");
    expect(javaSrc).not.toContain("lyrics-plus-backend.vercel.app");
    expect(javaSrc).not.toContain("api-lyrics.simpmusic.org");
  });

  it("exposes all live provider filter chips inside LyricsPanel", () => {
    const panelSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/LyricsPanel.tsx"),
      "utf8",
    );
    for (const chipId of ["lrc-red", "unison", "betterlyrics", "lyricsplus", "qq-music", "netease", "kugou", "youtube", "lyrics-ovh"]) {
      expect(panelSrc).toContain(`id: "${chipId}"`);
    }
  });
});
