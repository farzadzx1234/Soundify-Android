import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.3.1 header alignment, 8-source lyrics cascade, and Soundify Connect redesign", () => {
  it("keeps RTL/LTR track title and artist aligned next to artwork with end-side ellipsis", () => {
    const npSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/liquidglass/LiquidGlassNowPlaying.tsx"),
      "utf8",
    );
    expect(npSrc).toContain("function detectTextDir(");
    expect(npSrc).toContain("dir={detectTextDir(title)}");
    expect(npSrc).toContain("dir={detectTextDir(artist)}");
    // Ensures we do NOT put raw dir="auto" on block <p>/<h2> tags in player header
    expect(npSrc).not.toContain('<h2 dir="auto"');
    expect(npSrc).not.toContain('<p dir="auto"');
  });

  it("upgrades LyricsDirectPlugin to 8 live sources without dead prjktla URL or permanent miss caching", () => {
    const javaSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/LyricsDirectPlugin.java"),
      "utf8",
    );
    expect(javaSrc).not.toContain("lyricsplus.prjktla.workers.dev");
    expect(javaSrc).toContain("https://lyricsplus.binimum.org/v2/lyrics/get");
    expect(javaSrc).toContain("https://api.lyrics.ovh/v1/");
    expect(javaSrc).toContain("MISS_CACHE_TTL_MS");
    expect(javaSrc).toContain("ExecutorCompletionService");
    expect(javaSrc).toContain("forceRefresh");
    expect(javaSrc).toContain("parseLrclibSearchArray");
  });

  it("runs native 8-source lyrics first on Android and wires forceRefresh through LyricsPanel", () => {
    const apiSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/api.ts"), "utf8");
    const cleanerSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/lyricsCleaner.ts"), "utf8");
    const lyricsSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/LyricsPanel.tsx"), "utf8");

    expect(cleanerSrc).toContain("forceRefresh: Boolean(forceRefresh)");
    expect(apiSrc).toContain("if (isNativeAndroid && cleanTitle)");
    expect(lyricsSrc).toContain("handleAutoFetch(true)");
    expect(lyricsSrc).toContain('data-testid="lyric-instrumental-break"');
    expect(lyricsSrc).toContain("sf-lyric-break-dot");
    // Top-Layer <dialog> prevents clipping inside transformed .sf-lg-panel-stage
    expect(lyricsSrc).toContain('data-testid="lyrics-sources-dialog"');
    expect(lyricsSrc).toContain("createPortal(");
    expect(lyricsSrc).toContain("dlg.showModal()");
  });

  it("upgrades Soundify Connect sheet and global sheet/backdrop transitions", () => {
    const pickerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/DevicePickerPopover.tsx"),
      "utf8",
    );
    const cssSrc = fs.readFileSync(path.resolve(process.cwd(), "src/app/globals.css"), "utf8");

    expect(pickerSrc).toContain('data-closing={isClosing ? "true" : undefined}');
    expect(pickerSrc).toContain("sf-connect-eq-bar");
    expect(pickerSrc).toContain("detectTextDir(displayedTitle)");
    expect(pickerSrc).toContain("var(--sab,env(safe-area-inset-bottom,0px))+0.6rem");
    expect(pickerSrc).toContain("<OptimizedTrackImage");

    expect(cssSrc).toContain("@keyframes sf-backdrop-out");
    expect(cssSrc).toContain("transform: translate3d(0, 100%, 0);");
    expect(cssSrc).toContain("@keyframes sf-lyric-break-pulse");
    expect(cssSrc).toContain("@keyframes sf-connect-eq-bar");
  });
});
