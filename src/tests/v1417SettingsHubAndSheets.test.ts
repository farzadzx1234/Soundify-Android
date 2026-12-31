import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.4.22 Settings drill-down sub-pages with single top Back button", () => {
  it("opens each Settings category as a dedicated pushed sub-page using only the top header Back button, history sync, and hardware back support", () => {
    const settings = read("src/app/settings/page.tsx");
    expect(settings).not.toContain("SettingsCategorySheet");
    expect(settings).toContain('data-testid="settings-subpage-header"');
    expect(settings).not.toContain('data-testid="settings-subpage-back-btn"');
    expect(settings).toContain('data-testid={`settings-subpage-${id}`}');
    expect(settings).toContain('data-testid={`settings-nav-row-${id}`}');
    expect(settings).toContain("window.history.pushState");
    expect(settings).toContain("popstate");
    expect(settings).toContain("registerBackButtonHandler");
    expect(settings).not.toContain("settings-accordion-panel-");
    expect(settings.match(/sf-lg-sheet-surface relative overflow-hidden/g)?.length).toBe(2);
    expect(settings.match(/بافر هوشمند کل ترک/g)?.length).toBe(2);
  });
});
