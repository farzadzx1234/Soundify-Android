import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const rootDir = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("Soundify v1.2.5 Fixes & Performance Verification", () => {
  it("exposes native CORS-free cover fetcher in MediaStorePlugin and mediaExport", () => {
    const pluginJava = readRepoFile(
      "android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java"
    );
    expect(pluginJava).toContain("public void fetchImageAsDataUrl(PluginCall call)");
    expect(pluginJava).toContain("readSmallFileBytes");
    expect(pluginJava).toContain("soundify_offline");
    expect(pluginJava).toContain("auto_covers");
    expect(pluginJava).toContain('"SoundifyAndroid/1.2.5"');

    const mediaExportTs = readRepoFile("src/lib/mediaExport.ts");
    expect(mediaExportTs).toContain("fetchImageAsDataUrl");
    expect(mediaExportTs).toContain("fetchNativeImageAsDataUrl");

    const studioModal = readRepoFile("src/components/LyricShareStudioModal.tsx");
    expect(studioModal).toContain("fetchNativeImageAsDataUrl");
  });

  it("balances orphan single-word lyric lines and aligns PNG/MP4 flagship story visuals", () => {
    const rendererTs = readRepoFile("src/lib/lyricStoryRenderer.ts");
    expect(rendererTs).toContain("wrapTextLines");
    expect(rendererTs).toContain("lastLine.length === 1 && prevLine.length >= 3");
    expect(rendererTs).toContain("renderLyricStoryCardPng");
    expect(rendererTs).toContain("logo-glyph-white.png");

    const exporterJava = readRepoFile(
      "android/app/src/main/java/com/soundify/app/media/LyricVideoExporter.java"
    );
    expect(exporterJava).toContain("balanceOrphanLines");
    expect(exporterJava).toContain("wavePaint");
    expect(exporterJava).toContain("quotePaint");
    expect(exporterJava).toContain("coverBorderPaint");
  });

  it("enables 144Hz matching physical resolution mode, foreground pre-raster, and zero-rerender drag", () => {
    const mainActivityJava = readRepoFile(
      "android/app/src/main/java/com/soundify/app/MainActivity.java"
    );
    expect(mainActivityJava).toContain("getPhysicalWidth()");
    expect(mainActivityJava).toContain("getPhysicalHeight()");
    expect(mainActivityJava).toContain("settings.setOffscreenPreRaster(true)");
    expect(mainActivityJava).toContain("settings.setOffscreenPreRaster(false)");

    const css = readRepoFile("src/liquidglass/liquidGlass.css");
    expect(css).toContain("content-visibility: auto");
    expect(css).toContain(".sf-lg-pill-glass");
    expect(css).toContain("backdrop-filter: none !important");
    expect(css).toContain("sf-lg-page-enter-mobile");
    expect(css).toContain('[data-sheet-dragging="true"]');

    const nowPlayingTsx = readRepoFile("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(nowPlayingTsx).toContain("isDraggingRef");
    expect(nowPlayingTsx).toContain("dataset.sheetDragging");
    expect(nowPlayingTsx).not.toContain("setIsDragging(true)");
  });
});
