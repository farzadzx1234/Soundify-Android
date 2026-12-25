import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("v1.3.47 Explore freeze fix, Library blank tile fix, and Delete sheet redesign", () => {
  it("removes nested blur(40px)/blur-3xl stalls from Explore hero banner", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "src/app/explore/page.tsx"), "utf8");
    expect(src).not.toContain("backdrop-blur-2xl");
    expect(src).not.toContain("blur-3xl");
    expect(src).not.toContain("backdrop-blur-md");
    expect(src).toContain("radial-gradient(circle, rgba(99,102,241,0.32)");
  });

  it("caches getAllCachedConnectedTracks in memory and invalidates on mutations", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "src/lib/connectedAccounts.ts"), "utf8");
    expect(src).toContain("allConnectedTracksMemCache");
    expect(src).toContain("if (allConnectedTracksMemCache) return allConnectedTracksMemCache;");
    expect(src).toContain("invalidateAllConnectedTracksCache");
  });

  it("uses non-evicting sf-lg-static-pill for scrolling Library action buttons", () => {
    const lib = fs.readFileSync(path.resolve(process.cwd(), "src/app/library/page.tsx"), "utf8");
    expect(lib).not.toContain("sf-lg-pill-glass");
    expect(lib).toContain("sf-lg-static-pill");

    const css = fs.readFileSync(path.resolve(process.cwd(), "src/liquidglass/liquidGlass.css"), "utf8");
    const staticIdx = css.indexOf(".sf-lg-static-pill");
    expect(staticIdx).toBeGreaterThan(-1);
    const block = css.slice(staticIdx, staticIdx + 320);
    expect(block).not.toContain("backdrop-filter");
    expect(block).not.toContain("translate3d");
  });

  it("scopes mobile content-visibility away from scrolling tracks in liquidGlass.css", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/liquidglass/liquidGlass.css"), "utf8");
    expect(css).toContain("@media (min-width: 769px) and (pointer: fine)");
  });

  it("renders delete confirmation sheets with top-only border, frosted glass, and bidi track isolation", () => {
    const lib = fs.readFileSync(path.resolve(process.cwd(), "src/app/library/page.tsx"), "utf8");
    expect(lib).toContain("sf-delete-sheet");
    expect(lib).toContain("<bdi>");
    expect(lib).not.toContain("border-t border-x sm:border");
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/liquidglass/liquidGlass.css"), "utf8");
    expect(css).toContain(".sf-delete-sheet::before");
    expect(css).toContain("border-left: 0 !important");
    expect(css).toContain("border-right: 0 !important");
  });
});
