import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.3.5 live visual sweep fixes", () => {
  it("hides the dark bottom gradient slab behind 'Jump to Playing Line' inside borderless/dark LyricsPanel", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "src/components/LyricsPanel.tsx"), "utf8");
    expect(src).toContain("!borderless && !darkSurface && !isEffectiveFullScreen");
    expect(src).toContain("bg-[#151822]/94");
  });

  it("wraps Soundify Connect sync toggle in a unified rounded card with generous bottom clearance", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "src/components/DevicePickerPopover.tsx"), "utf8");
    expect(src).toContain("Unified Sync Toggle Card");
    expect(src).toContain("pb-[max(2.9rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+0.6rem))]");
    expect(src).toContain('"همگام‌سازی دستگاه‌ها"');
  });

  it("uses script-aware dir with flex items-start on Home quick-resume and MiniPlayer titles", () => {
    const home = fs.readFileSync(path.resolve(process.cwd(), "src/app/page.tsx"), "utf8");
    const mini = fs.readFileSync(path.resolve(process.cwd(), "src/liquidglass/LiquidGlassMiniPlayer.tsx"), "utf8");
    expect(home).toContain("min-w-0 flex-1 pe-1 flex flex-col items-start");
    expect(mini).toContain("min-w-0 flex-1 flex flex-col items-start");
  });
});
