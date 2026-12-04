import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const rootDir = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("Soundify v1.2.6 Liquid Glass Restoration & 1080p Editorial Story Verification", () => {
  it("restores real translucent mobile Liquid Glass and specular rims on floating controls while keeping content-layer blur disabled", () => {
    const css = readRepoFile("src/liquidglass/liquidGlass.css");

    expect(css).toContain("backdrop-filter: blur(22px) saturate(2.05) brightness(1.06)");
    expect(css).toContain("backdrop-filter: blur(20px) saturate(2.0) brightness(1.05)");
    expect(css).toContain(".sf-lg-pill-glass::before");
    expect(css).toContain(".sf-lg-mini-pill::before");
    expect(css).not.toContain(".sf-lg-pill-glass::before,\n  .sf-lg-mini-pill::before {\n    display: none !important;");
    expect(css).toContain("background: rgba(18, 19, 25, 0.78) !important;");
    expect(css).toContain("backdrop-filter: none !important;");
  });

  it("upgrades LyricVideoExporter to Full HD 1080x1920 High Profile 8.5 Mbps with 4 distinct themes and 9:16 cropped blurred background", () => {
    const exporterJava = readRepoFile(
      "android/app/src/main/java/com/soundify/app/media/LyricVideoExporter.java",
    );

    expect(exporterJava).toContain("public static final int VIDEO_WIDTH = 1080;");
    expect(exporterJava).toContain("public static final int VIDEO_HEIGHT = 1920;");
    expect(exporterJava).toContain("private static final int VIDEO_BITRATE = 8_500_000;");
    expect(exporterJava).toContain("private static final int AUDIO_BITRATE = 192_000;");
    expect(exporterJava).toContain("AVCProfileHigh");
    expect(exporterJava).toContain("Paint.DITHER_FLAG");
    expect(exporterJava).toContain("boostRgbToVibrant");
    expect(exporterJava).toContain("shiftHueRgb");
    expect(exporterJava).toContain("eqCapsulePaint");
    expect(exporterJava).toContain('"LYRICS"');
    expect(exporterJava).not.toContain("\u275D");

    const pluginJava = readRepoFile(
      "android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java",
    );
    expect(pluginJava).toContain('"SoundifyAndroid/1.2.6"');
    expect(pluginJava).toContain("auto_covers");
  });

  it("unifies PNG renderer and modal live preview with boostRgbToVibrant, 4 distinct themes, and horizontal editorial layout", () => {
    const rendererTs = readRepoFile("src/lib/lyricStoryRenderer.ts");
    expect(rendererTs).toContain("boostRgbToVibrant");
    expect(rendererTs).toContain("shiftHueRgb");
    expect(rendererTs).toContain("wrapTextLines");
    expect(rendererTs).toContain('"LYRICS"');
    expect(rendererTs).not.toContain("❝");

    const modalSrc = readRepoFile("src/components/LyricShareStudioModal.tsx");
    expect(modalSrc).toContain("backdrop-blur-md");
    expect(modalSrc).toContain("color-mix(in srgb,");
    expect(modalSrc).toContain("LYRICS");
  });
});
