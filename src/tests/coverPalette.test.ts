import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPaletteFromHex,
  extractPaletteFromPixels,
  extractPaletteFromVideo,
  isGenericFallbackAccent,
  rgbToHsl,
  withPaletteAlpha,
} from "../lib/coverPalette";
import { isLoopbackCorsVideoUrl } from "../components/MotionCoverOverlay";

function makePixelBlock(pixels: Array<[number, number, number, number?]>): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(pixels.length * 4);
  pixels.forEach(([r, g, b, a = 255], idx) => {
    buf[idx * 4] = r;
    buf[idx * 4 + 1] = g;
    buf[idx * 4 + 2] = b;
    buf[idx * 4 + 3] = a;
  });
  return buf;
}

describe("coverPalette", () => {
  it("detects generic indigo fallback accent cleanly", () => {
    expect(isGenericFallbackAccent("#6366F1")).toBe(true);
    expect(isGenericFallbackAccent("#6366f1")).toBe(true);
    expect(isGenericFallbackAccent("")).toBe(true);
    expect(isGenericFallbackAccent("#059669")).toBe(false);
  });

  it("avoids turning generic #6366F1 fallback into purple ambient wash", () => {
    const palette = buildPaletteFromHex("#6366F1");
    expect(palette.isFallback).toBe(true);
    expect(palette.ambientLeft).not.toContain("99, 102, 241");
    expect(palette.glassTint).not.toContain("99, 102, 241");
  });

  it("builds emerald ambient palette from curated emerald track hex", () => {
    const palette = buildPaletteFromHex("#059669");
    expect(palette.isFallback).toBe(true);
    expect(palette.ambientLeft).toMatch(/^rgba\(/);
    // Primary hue should remain in emerald-green family (~140..170deg)
    const clean = palette.primaryHex.replace("#", "");
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const [hue] = rgbToHsl(r, g, b);
    expect(hue).toBeGreaterThan(125);
    expect(hue).toBeLessThan(180);
  });

  it("extracts distinct emerald & warm amber clusters from Bezan-Baran-like pixel mix", () => {
    const pixels: Array<[number, number, number, number?]> = [];
    // Dark background foliage (crushed shadows should not override emerald/yellow)
    for (let i = 0; i < 40; i++) pixels.push([8, 12, 10, 255]);
    // Emerald poster tones
    for (let i = 0; i < 60; i++) pixels.push([28, 118, 66, 255]);
    // Warm golden shirt / title highlights
    for (let i = 0; i < 45; i++) pixels.push([222, 184, 38, 255]);

    const palette = extractPaletteFromPixels(makePixelBlock(pixels));
    expect(palette.isFallback).toBe(false);

    const parseHue = (hex: string) => {
      const c = hex.replace("#", "");
      return rgbToHsl(
        parseInt(c.slice(0, 2), 16),
        parseInt(c.slice(2, 4), 16),
        parseInt(c.slice(4, 6), 16)
      )[0];
    };

    const h1 = parseHue(palette.primaryHex);
    const h2 = parseHue(palette.secondaryHex);
    // Green ~145deg and Gold ~48deg
    expect(h1).toBeGreaterThan(110);
    expect(h1).toBeLessThan(175);
    expect(h2).toBeGreaterThan(25);
    expect(h2).toBeLessThan(75);
  });

  it("keeps cool emerald tone anchored on ambientLeft even when warm shirt pixels dominate saturation", () => {
    const pixels: Array<[number, number, number, number?]> = [];
    for (let i = 0; i < 65; i++) pixels.push([230, 195, 34, 255]); // Bright yellow shirt
    for (let i = 0; i < 40; i++) pixels.push([20, 108, 62, 255]);  // Emerald background

    const palette = extractPaletteFromPixels(makePixelBlock(pixels));
    const clean = palette.primaryHex.replace("#", "");
    const [primaryHue] = rgbToHsl(
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16)
    );
    expect(primaryHue).toBeGreaterThan(105);
    expect(primaryHue).toBeLessThan(185);
  });

  it("handles empty or transparent pixel buffers safely", () => {
    expect(extractPaletteFromPixels(new Uint8ClampedArray(0)).isFallback).toBe(true);
    const transparent = makePixelBlock([
      [255, 0, 0, 0],
      [0, 255, 0, 20],
    ]);
    expect(extractPaletteFromPixels(transparent).isFallback).toBe(true);
  });

  it("handles monochrome artwork gracefully without crashing", () => {
    const mono = makePixelBlock([
      [60, 60, 60, 255],
      [140, 140, 140, 255],
      [180, 180, 180, 255],
    ]);
    const palette = extractPaletteFromPixels(mono);
    expect(palette.isFallback).toBe(false);
    expect(palette.ambientLeft).toMatch(/^rgba\(/);
  });

  it("treats Spotify brand green #1DB954 as a generic fallback and uses neutral slate instead of green", () => {
    expect(isGenericFallbackAccent("#1DB954")).toBe(true);
    expect(isGenericFallbackAccent("#1db954")).toBe(true);
    const palette = buildPaletteFromHex("#1DB954");
    expect(palette.isFallback).toBe(true);
    const match = palette.ambientLeft.match(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+)/);
    expect(match).not.toBeNull();
    const r = Number(match![1]);
    const g = Number(match![2]);
    const b = Number(match![3]);
    // Neutral cool slate (blue >= green >= red), never a green cast
    expect(b).toBeGreaterThanOrEqual(g);
    expect(g).toBeGreaterThanOrEqual(r);
  });

  it("does not over-saturate subtle dark teal/slate covers into vivid green", () => {
    const pixels: Array<[number, number, number, number?]> = [];
    for (let i = 0; i < 60; i++) pixels.push([18, 28, 28, 255]); // dark cool slate/teal parking garage
    for (let i = 0; i < 40; i++) pixels.push([12, 16, 20, 255]);
    const palette = extractPaletteFromPixels(makePixelBlock(pixels));
    const match = palette.ambientLeft.match(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+)/);
    expect(match).not.toBeNull();
    const [, sat] = rgbToHsl(Number(match![1]), Number(match![2]), Number(match![3]));
    expect(sat).toBeLessThan(0.35);
  });

  it("replaces alpha safely via withPaletteAlpha for rgba, rgb, and hex colors", () => {
    expect(withPaletteAlpha("rgba(22, 30, 40, 0.82)", 0.27)).toBe("rgba(22, 30, 40, 0.27)");
    expect(withPaletteAlpha("rgb(10, 20, 30)", 0.8)).toBe("rgba(10, 20, 30, 0.8)");
    expect(withPaletteAlpha("#112233", 0.5)).toBe("rgba(17, 34, 51, 0.5)");
  });

  it("returns null safely from extractPaletteFromVideo when video is absent or unready", () => {
    expect(extractPaletteFromVideo(null)).toBeNull();
  });

  it("treats Spotify secondary brand green #1ED760 as a generic fallback", () => {
    expect(isGenericFallbackAccent("#1ED760")).toBe(true);
    expect(buildPaletteFromHex("#1ED760").isFallback).toBe(true);
  });

  it("returns monochrome slate when a dark neutral frame contains only tiny green noise specks", () => {
    const pixels: Array<[number, number, number, number?]> = [];
    for (let i = 0; i < 200; i++) pixels.push([28, 30, 32, 255]); // dark neutral video/cover
    for (let i = 0; i < 5; i++) pixels.push([18, 40, 24, 255]); // tiny 2.4% green compression artifact
    const palette = extractPaletteFromPixels(makePixelBlock(pixels));
    const match = palette.ambientLeft.match(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+)/);
    expect(match).not.toBeNull();
    const r = Number(match![1]);
    const g = Number(match![2]);
    const b = Number(match![3]);
    expect(b).toBeGreaterThanOrEqual(g);
    expect(g).toBeGreaterThanOrEqual(r);
  });

  it("enables crossOrigin='anonymous' only for loopback canvas servers and clears stale ambient prevBg layers", () => {
    expect(isLoopbackCorsVideoUrl("http://127.0.0.1:49123/ytcanvas_v3_abc12345678.mp4")).toBe(true);
    expect(isLoopbackCorsVideoUrl("http://localhost:8080/motion.mp4")).toBe(true);
    expect(isLoopbackCorsVideoUrl("https://mvod.itunes.apple.com/itunes-assets/video.mp4")).toBe(false);

    const overlaySrc = fs.readFileSync(
      path.resolve(__dirname, "../components/MotionCoverOverlay.tsx"),
      "utf8",
    );
    expect(overlaySrc).toContain('crossOrigin={isLoopbackVideo ? "anonymous" : undefined}');
    expect(overlaySrc).toContain("markReadyIfRendering(e.currentTarget, !shouldPlay || e.currentTarget.currentTime > 0)");

    const nowPlayingSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassNowPlaying.tsx"),
      "utf8",
    );
    expect(nowPlayingSrc).toContain("if (!trackId || !palette || palette.isFallback) return;");
    expect(nowPlayingSrc).toContain("!sampledCanvasPalette.palette.isFallback");
    expect(nowPlayingSrc).toContain('e.animationName !== "sf-ambient-fade-in"');
    expect(nowPlayingSrc).toContain("prevBg: null");
  });
});
