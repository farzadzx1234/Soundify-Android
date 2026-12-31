import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.4.16 collapsible Search genre & mood filter buttons", () => {
  it("renders separate collapsible buttons for Categories (genre) and Mood with aria-expanded and 1-tap reset", () => {
    const search = read("src/app/search/page.tsx");
    expect(search).toContain('useState<"none" | "genre" | "mood">("none")');
    expect(search).toContain('data-testid="search-filter-genre-btn"');
    expect(search).toContain('data-testid="search-filter-mood-btn"');
    expect(search).toContain('data-testid="search-filter-reset-btn"');
    expect(search).toContain('aria-expanded={openFilterMenu === "genre"}');
    expect(search).toContain('aria-expanded={openFilterMenu === "mood"}');
    expect(search).toContain('id="search-genre-filter-panel"');
    expect(search).toContain('id="search-mood-filter-panel"');
    expect(search).toContain('openFilterMenu === "genre" && genres.length > 1');
    expect(search).toContain('openFilterMenu === "mood"');
    expect(search).toContain('pickText("Mood", "حال‌وهوا")');
    expect(search).toContain('pickText("Categories:", "دسته‌بندی‌ها:")');
  });
});
