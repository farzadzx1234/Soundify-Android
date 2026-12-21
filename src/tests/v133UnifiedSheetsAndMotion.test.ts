import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.3.3 unified Liquid Glass sheets & smooth motion across app", () => {
  it("uses a single scrim, compositor motion and opaque mobile picker surfaces", () => {
    const globals = fs.readFileSync(path.resolve(process.cwd(), "src/app/globals.css"), "utf8");
    const lgCss = fs.readFileSync(path.resolve(process.cwd(), "src/liquidglass/liquidGlass.css"), "utf8");

    expect(globals).toContain("dialog.sf-picker-dialog::backdrop");
    expect(globals).toContain("animation: sf-sheet-up 0.46s cubic-bezier(0.22, 1, 0.36, 1) 24ms both;");
    expect(globals).toMatch(/dialog\.sf-picker-dialog\[data-custom-backdrop="true"\]::backdrop\s*\{\s*background: transparent;/);
    expect(lgCss).toMatch(/\[data-sheet-moving="true"\]\s*\{\s*backdrop-filter: none !important/);
    expect(lgCss).toContain("background: #12141c !important;");
    expect(lgCss).toContain("background: #f8f9fc !important;");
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
      expect(src, rel).toContain("useSmoothSheetMotion({");
      expect(src, rel).toMatch(/ref=\{backdropRef\}[\s\S]*?ref=\{sheetRef\}/);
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
