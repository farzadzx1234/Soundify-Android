import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BITCHORD_LYRIC_SETTLE_MS, evaluateBitChordLyricEase } from "@/components/LyricsPanel";

describe("v1.3.4 BitChord lyric scroll physics & uncluttered Lyrics header", () => {
  it("evaluates BitChord cubic-bezier(0.41, 0, 0.12, 0.99) monotonically with exact endpoints", () => {
    expect(BITCHORD_LYRIC_SETTLE_MS).toBe(400);
    expect(evaluateBitChordLyricEase(0)).toBe(0);
    expect(evaluateBitChordLyricEase(1)).toBe(1);

    const p25 = evaluateBitChordLyricEase(0.25);
    const p50 = evaluateBitChordLyricEase(0.5);
    const p75 = evaluateBitChordLyricEase(0.75);
    expect(p25).toBeGreaterThan(0);
    expect(p50).toBeGreaterThan(p25);
    expect(p75).toBeGreaterThan(p50);
    expect(p75).toBeLessThan(1);
    // BitChord's curve accelerates fast and settles gently (high progress by t=0.5)
    expect(p50).toBeGreaterThan(0.7);
  });

  it("uses BitChord LYRIC_EASING rAF scroll animator and wave stagger inside LyricsPanel", () => {
    const lyricsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/LyricsPanel.tsx"),
      "utf8",
    );
    expect(lyricsSrc).toContain("evaluateBitChordLyricEase");
    expect(lyricsSrc).toContain("window.requestAnimationFrame(step)");
    expect(lyricsSrc).toContain("cancelScrollAnim()");
    expect(lyricsSrc).toContain("duration-[400ms] ease-[cubic-bezier(0.41,0,0.12,0.99)]");
    expect(lyricsSrc).toContain("waveDelayMs");
  });

  it("moves KeepScreenOn toggle out of the Lyrics header into the '...' track options menu", () => {
    const npSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/liquidglass/LiquidGlassNowPlaying.tsx"),
      "utf8",
    );
    const headerStart = npSrc.indexOf("Persistent Single-Row Morphing Sleeve Header");
    const headerEnd = npSrc.indexOf("Staged Panel Body", headerStart);
    const headerSlice = npSrc.slice(headerStart, headerEnd);
    expect(headerSlice).not.toContain("lyrics-keep-screen-on-toggle");

    const menuStart = npSrc.indexOf('data-testid="player-theme-toggle"');
    const menuEnd = npSrc.indexOf("startSongRadio(currentTrack)", menuStart);
    const menuSlice = npSrc.slice(menuStart, menuEnd);
    expect(menuSlice).toContain('data-testid="lyrics-keep-screen-on-toggle"');
  });
});
