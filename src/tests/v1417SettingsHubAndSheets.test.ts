import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.4.18 native inline Settings Accordions", () => {
  it("renders native inline expandable Accordion cards with aria-expanded and rotating chevrons (no category popup sheets)", () => {
    const settings = read("src/app/settings/page.tsx");
    expect(settings).not.toContain("SettingsCategorySheet");
    expect(settings).toContain("renderAccordionCard");
    expect(settings).toContain('aria-expanded={isExpanded}');
    expect(settings).toContain("settings-accordion-panel-");
    expect(settings).toContain("setActiveSheet((prev) => (prev === id ? null : id))");
    expect(settings).toContain('data-testid={`settings-accordion-${id}`}');
    expect(settings).toContain('data-testid={`settings-hub-${id}`}');
    expect(settings).toContain("hasProminentUpdate");
    expect(settings).toContain("isSearchingSettings");
    expect(settings.match(/sf-lg-sheet-surface relative overflow-hidden/g)?.length).toBe(2);
    expect(settings.match(/بافر هوشمند کل ترک/g)?.length).toBe(2);
  });
});
