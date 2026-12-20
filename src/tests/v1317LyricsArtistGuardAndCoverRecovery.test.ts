import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { isPlaceholderLyrics } from "@/lib/lyricsCleaner";

describe("v1.3.17 Lyrics Artist/Duration Guard & Fallback Cover Recovery", () => {
  it("validates artist and duration in LRCLIB, LyricsPlus, Unison, KuGou, and NetEase to stop wrong-song lyrics", () => {
    const javaSrc = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "android/app/src/main/java/com/soundify/app/media/LyricsDirectPlugin.java",
      ),
      "utf8",
    );
    expect(javaSrc).toContain("private static boolean isValidLyricsArtistMatch");
    expect(javaSrc).toContain("private static boolean isValidLyricsMatch");
    expect(javaSrc).toContain("Math.abs(targetDurationSec - candDurationSec) > 22.0");
    expect(javaSrc).toMatch(
      /parseLrclibSearchArray\(\s*String searchBody,\s*String title,\s*String artist,\s*int durationSec,/,
    );
    expect(javaSrc).toContain("isValidLyricsMatch(artist, an, durationSec, candDur)");
    expect(javaSrc).toContain("isValidLyricsMatch(artist, metaArtist, durationSec, selDur)");
    expect(javaSrc).toContain("isValidLyricsArtistMatch(artist, an)");
    expect(javaSrc).toContain("isValidLyricsMatch(artist, singer, durationSec, candDur)");
    expect(javaSrc).toContain("isValidLyricsMatch(artist, candArtist, durationSec, candDur)");
    expect(javaSrc).toContain("private static boolean isScriptCompatible");
    expect(javaSrc).toContain("private static double scoreLyricsCandidate");
    expect(javaSrc).toContain("SYNCED_CONSENSUS_WINDOW_MS");

    const cleanerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/lyricsCleaner.ts"),
      "utf8",
    );
    expect(cleanerSrc).toContain("isLyricsArtistMatchClient");
    expect(cleanerSrc).toContain("isLyricsDurationMatchClient");
    expect(cleanerSrc).toContain("isLyricsScriptCompatibleClient");
    expect(cleanerSrc).toContain("res?.ok && res?.found === false");
    expect(javaSrc).toContain("extractEmbeddedArtistTitle");
    expect(javaSrc).toContain("isCrossScriptArtistPair");
  });

  it("rejects bundled placeholder lyrics so downloaded tracks always persist real offline lyrics", () => {
    expect(
      isPlaceholderLyrics({
        source: "bundled-offline",
        lines: [
          { timeMs: 0, text: "Soundify Live Lyrics" },
          { timeMs: 5000, text: "موسیقی در حال پخش است..." },
          { timeMs: 15000, text: "♫ ♫ ♫" },
        ],
      }),
    ).toBe(true);
    expect(
      isPlaceholderLyrics({
        source: "lrclib",
        lines: [
          { timeMs: 1000, text: "Shine bright like a diamond" },
          { timeMs: 6000, text: "Find light in the beautiful sea" },
        ],
      }),
    ).toBe(false);
    const dmSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/downloadManager.ts"),
      "utf8",
    );
    expect(dmSrc).toContain("isPlaceholderLyrics(");
    expect(dmSrc).toContain("updateDownloadedLyrics(");
  });

  it("keeps lyric timestamps immutable inside adjustLyricsOffset to prevent double-offset and collapse", () => {
    const playerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/context/PlayerContext.tsx"),
      "utf8",
    );
    const start = playerSrc.indexOf("const adjustLyricsOffset = useCallback(");
    const end = playerSrc.indexOf("const saveLyricsOffset = useCallback(", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = playerSrc.slice(start, end);
    expect(body).toContain("setLyricsOffsetMs(");
    expect(body).not.toContain("setLyrics(");
    expect(body).not.toContain("timeMs: Math.max(0,");
  });

  it("recovers missing or broken external covers once via resolveTrackCoversBatch in OptimizedTrackImage", () => {
    const imgSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/OptimizedTrackImage.tsx"),
      "utf8",
    );
    expect(imgSrc).toContain("resolveTrackCoversBatch");
    expect(imgSrc).toContain("coverMetaLookupAttemptedRef");
  });
});
