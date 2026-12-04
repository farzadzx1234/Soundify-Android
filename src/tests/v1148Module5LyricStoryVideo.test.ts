import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeClipWindowForLines, hasRtlCharacters } from "@/lib/lyricStoryRenderer";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Module 5: Lyric Story Card PNG & Animated MP4 Video Exporter", () => {
  it("computes accurate lead-in audio clip windows and detects RTL lines", () => {
    const win = computeClipWindowForLines(
      [
        { timeMs: 42_000, text: "First lyric line" },
        { timeMs: 46_000, text: "Second lyric line" },
      ],
      15,
      200,
    );
    expect(win.startMs).toBe(41_650);
    expect(win.durationMs).toBe(15_000);

    // Clamps cleanly near the end of shorter tracks
    const endWin = computeClipWindowForLines([{ timeMs: 95_000, text: "End line" }], 20, 100);
    expect(endWin.startMs).toBe(80_000);
    expect(endWin.durationMs).toBe(20_000);

    expect(hasRtlCharacters("وقتی بارون میاد")).toBe(true);
    expect(hasRtlCharacters("Hello world")).toBe(false);
  });

  it("wires LyricVideoExporter -> MediaStorePlugin -> mediaExport -> LyricShareStudioModal -> LyricsPanel", () => {
    const exporter = readRepoFile("android/app/src/main/java/com/soundify/app/media/LyricVideoExporter.java");
    expect(exporter).toContain("MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)");
    expect(exporter).toContain("encodeAudioSegmentM4a");
    expect(exporter).toContain("remuxVideoAndAudio");
    expect(exporter).toContain("IRANYekanX-Bold.ttf");
    expect(exporter).toContain("Layout.Alignment.ALIGN_CENTER");
    expect(exporter).toContain("seekTargetUs");

    const mediaStore = readRepoFile("android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java");
    expect(mediaStore).toContain("public void exportLyricVideo(");
    expect(mediaStore).toContain("optLong(\"startMs\"");
    expect(mediaStore).toContain("public void saveImageToGallery(");
    expect(mediaStore).toContain("public void shareMediaFile(");
    expect(mediaStore).toContain("FileProvider.getUriForFile(");

    const tsExport = readRepoFile("src/lib/mediaExport.ts");
    expect(tsExport).toContain("exportNativeLyricVideo");
    expect(tsExport).toContain("saveNativeStoryImage");
    expect(tsExport).toContain("shareNativeMediaFile");

    const modal = readRepoFile("src/components/LyricShareStudioModal.tsx");
    expect(modal).toContain("renderLyricStoryCardPng");
    expect(modal).toContain("exportNativeLyricVideo");
    expect(modal).toContain("sf-picker-dialog");
    expect(modal).toContain("showModal()");
    expect(modal).toContain("--safe-area-bottom");

    const panel = readRepoFile("src/components/LyricsPanel.tsx");
    expect(panel).toContain("LyricShareStudioModal");
    expect(panel).toContain("soundify-open-lyric-studio");
    expect(panel).toContain("shareAnchorIndex");

    const lgPlayer = readRepoFile("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(lgPlayer).toContain("VideoCameraIcon");
    expect(lgPlayer).toContain("soundify-open-lyric-studio");
    expect(lgPlayer).toContain("startSongRadio");
  });
});
