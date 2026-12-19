import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.3.3 unified Liquid Glass sheets & smooth motion across app", () => {
  it("unifies backdrop blur, fade, and full sheet glide across all .sf-picker-dialog sheets", () => {
    const globals = fs.readFileSync(path.resolve(process.cwd(), "src/app/globals.css"), "utf8");
    const lgCss = fs.readFileSync(path.resolve(process.cwd(), "src/liquidglass/liquidGlass.css"), "utf8");

    expect(globals).toContain("dialog.sf-picker-dialog::backdrop");
    expect(globals).toContain("animation: sf-sheet-up 0.38s cubic-bezier(0.32, 0.72, 0, 1) both;");
    expect(globals).toContain("backdrop-filter: blur(14px);");
    expect(globals).toContain(".sf-picker-sheet,");
    expect(lgCss).toContain("backdrop-filter: blur(26px) saturate(1.85) !important;");
    expect(lgCss).toContain("sf-lg-page-enter-mobile 210ms cubic-bezier(0.22, 1, 0.36, 1) both;");
  });

  it("upgrades AudioEffectsSheet, PlaylistPickerSheet, ReplayModal, DownloadActionSheet, and AppUpdateDialog to Liquid Glass sheets with safe bottom insets", () => {
    for (const rel of [
      "src/components/AudioEffectsSheet.tsx",
      "src/components/PlaylistPickerSheet.tsx",
      "src/components/ReplayModal.tsx",
      "src/components/DownloadActionSheet.tsx",
      "src/components/AppUpdateDialog.tsx",
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(src, rel).toContain("rounded-t-[32px]");
      expect(src, rel).toContain("var(--sab,env(safe-area-inset-bottom,0px))");
      expect(src, rel).toMatch(/backdrop-blur-(2xl|3xl)/);
    }

    const dlSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/DownloadActionSheet.tsx"), "utf8");
    expect(dlSrc).toContain("sf-sheet-up");
    expect(dlSrc).toContain("sf-backdrop-in");
    expect(dlSrc).toContain("hasEntered");

    const updSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/AppUpdateDialog.tsx"), "utf8");
    expect(updSrc).toContain("sf-sheet-up");
    expect(updSrc).toContain("sf-backdrop-in");
  });
});
