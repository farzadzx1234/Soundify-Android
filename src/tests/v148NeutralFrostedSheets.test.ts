import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function assertAllRgbTripletsAchromatic(label: string, cssFragment: string) {
  const rgbaMatches = [...cssFragment.matchAll(/rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)/g)];
  expect(rgbaMatches.length, `${label} must contain RGB color stops`).toBeGreaterThan(0);
  for (const m of rgbaMatches) {
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    expect(
      r === g && g === b,
      `${label} must be strictly achromatic (got rgb(${r}, ${g}, ${b}) in "${m[0]}")`,
    ).toBe(true);
  }
}

describe("v1.4.8 pure neutral frosted translucent sheets (zero blue haze)", () => {
  it("keeps every --sf-lg-sheet-bg, --sf-lg-sheet-scrim, --lg-surface, and --lg-glass declaration strictly achromatic", () => {
    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");
    const globalsCss = readRepoFile("src/app/globals.css");

    for (const token of ["--sf-lg-sheet-bg", "--sf-lg-sheet-scrim", "--lg-surface", "--lg-glass"]) {
      const re = new RegExp(`${token}:\\s*([^;]+);`, "g");
      const matches = [...lgCss.matchAll(re)];
      expect(matches.length, `liquidGlass.css ${token}`).toBeGreaterThan(0);
      for (const m of matches) {
        assertAllRgbTripletsAchromatic(`liquidGlass.css ${token}`, m[1]);
      }
    }

    for (const token of ["--lg-surface", "--lg-glass"]) {
      const re = new RegExp(`${token}:\\s*([^;]+);`, "g");
      const matches = [...globalsCss.matchAll(re)];
      expect(matches.length, `globals.css ${token}`).toBeGreaterThan(0);
      for (const m of matches) {
        assertAllRgbTripletsAchromatic(`globals.css ${token}`, m[1]);
      }
    }
  });

  it("uses neutral backdrop saturation (1.35) on frosted sheets while leaving bottom navbar pills untouched", () => {
    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");
    const sheetBlurMatches = [...lgCss.matchAll(/blur\(var\(--lg-blur,\s*24px\)\)\s*saturate\(([^)]+)\)/g)];
    expect(sheetBlurMatches.length).toBeGreaterThanOrEqual(4);
    for (const m of sheetBlurMatches) {
      expect(m[1]).toBe("1.35");
    }

    // Navbar pills retain their existing saturation rule
    expect(lgCss).toContain("backdrop-filter: blur(20px) saturate(2.0) brightness(1.05);");
  });

  it("keeps ::backdrop literal fallbacks and connected modal scrims strictly achromatic", () => {
    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");
    expect(lgCss).not.toContain("rgba(4, 6, 14,");
    expect(lgCss).not.toContain("rgba(15, 23, 42, 0.24)");
    expect(lgCss).not.toContain("rgba(15, 23, 42, 0.34)");
    expect(lgCss).toContain("background: rgba(0, 0, 0, 0.22);");
    expect(lgCss).toContain("background: rgba(0, 0, 0, 0.38);");
    expect(lgCss).toContain("background: rgba(0, 0, 0, 0.52) !important;");
    expect(lgCss).toContain("background: rgba(0, 0, 0, 0.28) !important;");
  });

  it("removes indigo/sky ambient top sheen from AppUpdateDialog", () => {
    const updSrc = readRepoFile("src/components/AppUpdateDialog.tsx");
    expect(updSrc).not.toContain("from-indigo-500/[0.11]");
    expect(updSrc).not.toContain("via-sky-500/[0.03]");
    expect(updSrc).not.toContain("dark:from-indigo-400/[0.14]");
    expect(updSrc).toContain("bg-gradient-to-b from-black/[0.04] via-transparent to-transparent dark:from-white/[0.06]");
  });
});
