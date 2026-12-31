import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.4.17 Apple HIG Settings Hub & Frosted Category Sheets", () => {
  it("renders a reusable frosted SettingsCategorySheet with drag-to-dismiss, Back button, and Escape support", () => {
    const sheet = read("src/components/SettingsCategorySheet.tsx");
    expect(sheet).toContain("useSmoothSheetMotion");
    expect(sheet).toContain("registerBackButtonHandler");
    expect(sheet).toContain("sf-lg-sheet-surface relative overflow-hidden");
    expect(sheet).toContain('data-sheet-backdrop="true"');
    expect(sheet).toContain('data-sheet-drag-handle="true"');
    expect(sheet).toContain("z-[115]");
    expect(sheet).toContain('e.key === "Escape"');
  });

  it("replaces the long scrolling Settings wall with a compact hub + sheets while preserving live search", () => {
    const settings = read("src/app/settings/page.tsx");
    expect(settings).toContain('data-testid="settings-hub"');
    expect(settings).toContain('data-testid="settings-hub-account"');
    expect(settings).toContain('data-testid="settings-hub-appearance"');
    expect(settings).toContain('data-testid="settings-hub-playback"');
    expect(settings).toContain('data-testid="settings-hub-connections"');
    expect(settings).toContain('data-testid="settings-hub-storage"');
    expect(settings).toContain('data-testid="settings-hub-admin"');
    expect(settings).toContain('data-testid="settings-hub-about"');
    expect(settings).toContain("hasProminentUpdate");
    expect(settings).toContain("isSearchingSettings");
    expect(settings.match(/sf-lg-sheet-surface relative overflow-hidden/g)?.length).toBe(2);
    expect(settings.match(/بافر هوشمند کل ترک/g)?.length).toBe(2);
  });
});
