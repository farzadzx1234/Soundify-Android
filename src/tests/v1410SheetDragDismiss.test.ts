import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Drag-to-dismiss parity across Lyrics Sources, Lyric Share, Lyrics Offset & confirmation bottom sheets", () => {
  it("wires useSmoothSheetMotion, sibling backdrop, and generous drag handle on LyricsSourcesDialog", () => {
    const src = read("src/components/LyricsPanel.tsx");
    expect(src).toContain("useSmoothSheetMotion");
    expect(src).toContain("sourcesDragHandlers");
    expect(src).toContain('data-custom-backdrop="true"');
    expect(src).toContain('data-sheet-backdrop="true"');
    expect(src).toContain('data-sheet-drag-handle="true"');
    expect(src).toContain('data-sheet-scroll="true"');
    expect(src).toContain("onTouchStart={(e) => e.stopPropagation()}");
  });

  it("prevents portaled child sheet drags from bubbling into LiquidGlassNowPlaying dismiss handler", () => {
    const np = read("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(np).toContain("lyricsSourcesOpen || e.touches.length !== 1");
    expect(np).toContain("!containerRef.current.contains(targetEl)");
  });

  it("wires useSmoothSheetMotion and drag handle on LyricShareStudioModal", () => {
    const src = read("src/components/LyricShareStudioModal.tsx");
    expect(src).toContain("useSmoothSheetMotion");
    expect(src).toContain("useLayoutEffect");
    expect(src).toContain('data-custom-backdrop="true"');
    expect(src).toContain('data-sheet-backdrop="true"');
    expect(src).toContain('data-sheet-drag-handle="true"');
    expect(src).toContain("{...dragHandlers}");
    expect(src).toContain('data-sheet-scroll="true"');
    expect(src).toContain("onTouchStart={(e) => e.stopPropagation()}");
  });

  it("prevents portaled child sheet drags from bubbling into LiquidGlassNowPlaying dismiss handler", () => {
    const np = read("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(np).toContain("lyricsSourcesOpen || e.touches.length !== 1");
    expect(np).toContain("!containerRef.current.contains(targetEl)");
  });

  it("wires useSmoothSheetMotion and drag handle on Lyrics Offset sheet in LiquidGlassNowPlaying", () => {
    const src = read("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(src).toContain("useSmoothSheetMotion");
    expect(src).toContain("lyricsOffsetDragHandlers");
    expect(src).toContain("lyricsOffsetBackdropRef");
    expect(src).toContain("lyricsOffsetSheetRef");
    expect(src).toContain("requestCloseLyricsOffset");
    expect(src).toMatch(/aria-label=\{t\("lyricsSyncOffset"\)\}[\s\S]{0,1200}data-sheet-drag-handle="true"/);
  });

  it("wires useSmoothSheetMotion and sibling backdrop on confirmation sheets in SettingsCard, Library, and Settings", () => {
    const card = read("src/liquidglass/LiquidGlassSettingsCard.tsx");
    expect(card).toContain("useSmoothSheetMotion");
    expect(card).toContain('data-sheet-backdrop="true"');
    expect(card).toContain('data-sheet-drag-handle="true"');
    expect(card).toContain("restartDragHandlers");

    const lib = read("src/app/library/page.tsx");
    expect(lib).toContain("useSmoothSheetMotion");
    expect(lib.match(/data-sheet-backdrop="true"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(lib.match(/data-sheet-drag-handle="true"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(lib).toContain("plDeleteDragHandlers");
    expect(lib).toContain("trDeleteDragHandlers");

    const settings = read("src/app/settings/page.tsx");
    expect(settings).toContain("useSmoothSheetMotion");
    expect(settings.match(/data-sheet-backdrop="true"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(settings.match(/data-sheet-drag-handle="true"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(settings).toContain("clearCacheDragHandlers");
    expect(settings).toContain("deleteAllDragHandlers");
  });
});
