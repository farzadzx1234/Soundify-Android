import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("v1.4.13 move Home genre categories into Search Soundify Server tab", () => {
  it("removes the genre filter capsule from Home and hides Trending when server tracks have not loaded yet", () => {
    const homeSrc = readRepoFile("src/app/page.tsx");
    expect(homeSrc).not.toContain('aria-label="Filter by genre"');
    expect(homeSrc).not.toContain("import { GlassSegmented }");
    expect(homeSrc).toContain("{safeTracks.length > 0 && (");
    expect(homeSrc).toContain("HOME_TRACKS_PER_TAB = 16");
    expect(homeSrc).toContain("sf-lg-pagination-glass inline-flex items-center gap-1 rounded-full p-1");
  });

  it("renders dynamic server genres strictly inside Search Soundify Server tab and never shows an empty capsule", () => {
    const searchSrc = readRepoFile("src/app/search/page.tsx");
    expect(searchSrc).toContain("function extractCatalogGenres(tracks: Track[])");
    expect(searchSrc).toContain("{genres.length > 1 && (");
    expect(searchSrc).toContain('aria-label="Filter by genre"');
    expect(searchSrc).toContain('pickText("Categories:", "دسته‌بندی‌ها:")');
    expect(searchSrc).toContain('genre: genre !== "all" ? genre : undefined');
    expect(searchSrc).toContain('!inputValue.trim() && mood === "all" && genre === "all"');
    expect(searchSrc).toContain("setCatalogGenres([]);");
    expect(searchSrc).toContain('setGenre("all");');

    // Verify Filter by genre only appears inside the local Soundify Server branch, before the External branch
    const localBranchIdx = searchSrc.indexOf('(!canAccessGlobal || searchSource === "local") ? (');
    const genreIdx = searchSrc.indexOf('aria-label="Filter by genre"');
    const externalBranchIdx = searchSrc.indexOf('aria-label="External Channel"');
    expect(localBranchIdx).toBeGreaterThan(-1);
    expect(genreIdx).toBeGreaterThan(localBranchIdx);
    expect(genreIdx).toBeLessThan(externalBranchIdx);
  });
});
