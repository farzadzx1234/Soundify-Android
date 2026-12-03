import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeCssInsetPx } from "@/components/AndroidInitializer";

describe("v1.1.41 mobile navbar Persian-locale safe-area & CSS anchoring fix", () => {
  it("forces Locale.US and inset clamping in MainActivity.updateWebViewInsets", () => {
    const mainActivityPath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/MainActivity.java"
    );
    const source = fs.readFileSync(mainActivityPath, "utf8");

    expect(source).toContain("import java.util.Locale;");
    expect(source).toContain("MAX_SAFE_TOP_INSET_DP");
    expect(source).toContain("MAX_SAFE_BOTTOM_INSET_DP");
    expect(source).toContain("String.format(\n                    Locale.US,");
  });

  it("registers typed @property lengths for --sab and --sat in globals.css to block IACVT collapse", () => {
    const globalsPath = path.resolve(process.cwd(), "src/app/globals.css");
    const globalsCss = fs.readFileSync(globalsPath, "utf8");

    expect(globalsCss).toMatch(/@property --sab\s*\{[\s\S]*?syntax:\s*"<length>"/);
    expect(globalsCss).toMatch(/@property --sat\s*\{[\s\S]*?syntax:\s*"<length>"/);
  });

  it("provides plain pixel bottom fallback and explicit top:auto on mobile floating & classic navbars", () => {
    const liquidCssPath = path.resolve(process.cwd(), "src/liquidglass/liquidGlass.css");
    const liquidShellPath = path.resolve(process.cwd(), "src/liquidglass/LiquidGlassShell.tsx");
    const liquidCss = fs.readFileSync(liquidCssPath, "utf8");
    const liquidShell = fs.readFileSync(liquidShellPath, "utf8");

    expect(liquidCss).toMatch(
      /\.sf-lg-floating-nav\s*\{[\s\S]*?top:\s*auto;[\s\S]*?bottom:\s*15px;[\s\S]*?bottom:\s*max\(15px,/
    );
    expect(liquidCss).toMatch(
      /\.sf-lg-floating-mini\s*\{[\s\S]*?top:\s*auto;[\s\S]*?bottom:\s*calc\(4\.65rem \+ 15px\);/
    );
    expect(liquidCss).toContain(".sf-classic-bottom-nav");
    expect(liquidCss).toContain(".sf-classic-mini-dock");
    expect(liquidShell).toContain("sf-lg-floating-nav");
    expect(liquidShell).toContain("min-h-screen min-h-dvh");
  });

  it("sanitizes Persian/Arabic numerals, negative values, and oversized OEM insets in normalizeCssInsetPx", () => {
    expect(normalizeCssInsetPx("۴۸px", 48, 120, true)).toBe("48px");
    expect(normalizeCssInsetPx("۲۸px", 28, 96, true)).toBe("28px");
    expect(normalizeCssInsetPx("٤٨px", 48, 120, true)).toBe("48px");
    expect(normalizeCssInsetPx("0px", 48, 120, true)).toBe("48px");
    expect(normalizeCssInsetPx("999px", 48, 120, true)).toBe("120px");
    expect(normalizeCssInsetPx("invalid", 48, 120, true)).toBe("48px");
    expect(normalizeCssInsetPx("-12px", 28, 96, true)).toBe("28px");
  });
});
