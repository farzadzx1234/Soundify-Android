import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  getMaxSelectableLyricsForDuration,
  selectLyricIndicesForDuration,
} from "@/lib/lyricStoryRenderer";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.2.35 duration-based Lyric Story line limits & adaptive PNG/MP4 card layout", () => {
  it("maps clip durations (15s, 20s, 30s) to dynamic max selectable lyric counts", () => {
    expect(getMaxSelectableLyricsForDuration(15)).toBe(5);
    expect(getMaxSelectableLyricsForDuration(20)).toBe(8);
    expect(getMaxSelectableLyricsForDuration(30)).toBe(10);
  });

  it("auto-selects 4-5 lines for 15s, 6-8 lines for 20s, and 8-10 lines for 30s bounded cleanly", () => {
    const denseLyrics = Array.from({ length: 20 }, (_, i) => ({ timeMs: i * 3_000 }));

    const sel15 = selectLyricIndicesForDuration(denseLyrics, 2, 15);
    expect(sel15.length).toBe(5);
    expect(sel15).toEqual([2, 3, 4, 5, 6]);

    const sel20 = selectLyricIndicesForDuration(denseLyrics, 2, 20);
    expect(sel20.length).toBeGreaterThanOrEqual(6);
    expect(sel20.length).toBeLessThanOrEqual(8);
    expect(sel20).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);

    const sel30 = selectLyricIndicesForDuration(denseLyrics, 2, 30);
    expect(sel30.length).toBeGreaterThanOrEqual(8);
    expect(sel30.length).toBeLessThanOrEqual(10);
    expect(sel30).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

    // Near end of song: backfills safely up to minimum target without duplicates or out-of-bounds indices
    const nearEnd = selectLyricIndicesForDuration(denseLyrics, 18, 30);
    expect(nearEnd.length).toBe(8);
    expect(nearEnd[0]).toBe(12);
    expect(nearEnd[nearEnd.length - 1]).toBe(19);
    expect(new Set(nearEnd).size).toBe(nearEnd.length);

    // Sparse / untimed lyrics still get sensible minimum fills within cap
    const untimedLyrics = Array.from({ length: 12 }, () => ({ timeMs: 0 }));
    expect(selectLyricIndicesForDuration(untimedLyrics, 0, 15).length).toBe(5);
    expect(selectLyricIndicesForDuration(untimedLyrics, 0, 20).length).toBe(8);
    expect(selectLyricIndicesForDuration(untimedLyrics, 0, 30).length).toBe(10);
  });

  it("wires dynamic duration limits and handler into LyricShareStudioModal without hardcoded /4 caps", () => {
    const modal = readRepoFile("src/components/LyricShareStudioModal.tsx");

    expect(modal).toContain("getMaxSelectableLyricsForDuration(clipSec)");
    expect(modal).toContain("selectLyricIndicesForDuration");
    expect(modal).toContain("handleClipDurationChange");
    expect(modal).toContain("if (next.length > maxSelectableLines)");
    expect(modal).toContain("{selectedIndices.length}/{maxSelectableLines}");
    expect(modal).not.toContain("if (next.length > 4)");
    expect(modal).not.toContain("{selectedIndices.length}/4");
  });

  it("scales typography adaptively across 5-10 lines in both PNG renderer and MP4 LyricVideoExporter", () => {
    const renderer = readRepoFile("src/lib/lyricStoryRenderer.ts");
    expect(renderer).toContain("maxLyricsBudget");
    expect(renderer).toContain("mainPx: 54");
    expect(renderer).toContain("mainPx: 30");

    const exporter = readRepoFile("android/app/src/main/java/com/soundify/app/media/LyricVideoExporter.java");
    expect(exporter).toContain("Math.min(45_000L,");
    expect(exporter).toContain("maxLyricsBudget");
    expect(exporter).toContain("new float[]{ 54f, 46f, 40f, 34f, 30f }");
    expect(exporter).toContain("canvas.clipRect(");
    expect(exporter).toContain("totalMeasuredLyricsHeight > viewportH");
  });
});
