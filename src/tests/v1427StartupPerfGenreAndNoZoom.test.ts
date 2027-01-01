import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { filterSensitiveTracks, isPoliticallySensitive } from "@/lib/contentFilter";

const rootDir = path.resolve(__dirname, "..", "..");
const readRel = (relPath: string) => fs.readFileSync(path.join(rootDir, relPath), "utf8");

describe("v1.4.27 Startup Freeze Fix, Persian Cover Search Genre & Disable Pinch-to-Zoom", () => {
  it("1. contentFilter uses compiled single-pass regex and filters 1,500 tracks quickly", () => {
    expect(isPoliticallySensitive("Normal Persian Pop Track")).toBe(false);
    expect(isPoliticallySensitive("مهسا امینی")).toBe(true);
    expect(isPoliticallySensitive("Woman Life Freedom")).toBe(true);

    const sample = Array.from({ length: 1500 }, (_, i) => ({
      id: `t-${i}`,
      title: `Track Title ${i}`,
      titleFa: `آهنگ شماره ${i}`,
      artistName: `Artist ${i % 50}`,
      artistNameFa: `هنرمند ${i % 50}`,
      album: "Album",
      albumFa: "آلبوم",
    }));
    const t0 = performance.now();
    const out = filterSensitiveTracks(sample);
    const dt = performance.now() - t0;
    expect(out.length).toBe(1500);
    expect(dt).toBeLessThan(120);
  });

  it("2. disables pinch-to-zoom completely across MainActivity, viewport, and AndroidInitializer", () => {
    const mainActivity = readRel("android/app/src/main/java/com/soundify/app/MainActivity.java");
    const layout = readRel("src/app/layout.tsx");
    const init = readRel("src/components/AndroidInitializer.tsx");

    expect(mainActivity).toContain("settings.setSupportZoom(false);");
    expect(mainActivity).toContain("settings.setBuiltInZoomControls(false);");
    expect(mainActivity).toContain("settings.setDisplayZoomControls(false);");
    expect(layout).toContain("maximumScale: 1,");
    expect(layout).toContain("userScalable: false,");
    expect(init).toContain("preventPinchZoom");
    expect(init).toContain("preventGestureZoom");
  });

  it("3. api.ts exposes getGenres(), defers catalog localStorage writes, and memoizes normalized tracks", () => {
    const apiSrc = readRel("src/lib/api.ts");
    expect(apiSrc).toContain("async getGenres()");
    expect(apiSrc).toContain('"/api/genres"');
    expect(apiSrc).toContain("data.slice(0, 800)");
    expect(apiSrc).toContain("memoryNormalizedTracks");
    expect(apiSrc).toContain("pendingCatalogPersistTimers");
    expect(apiSrc).toContain("requestIdleCallback");
  });

  it("4. Search merges live server genres, displays Persian Cover, and wraps genre chips", () => {
    const searchSrc = readRel("src/app/search/page.tsx");
    expect(searchSrc).toContain("function mergeCatalogGenres(");
    expect(searchSrc).toContain("api.getGenres()");
    expect(searchSrc).toContain('title: "Persian Cover"');
    expect(searchSrc).toContain('titleFa: "پرشین کاور"');
    expect(searchSrc).toContain('id="search-genre-filter-panel"');
    expect(searchSrc).toContain("flex flex-wrap items-center gap-1.5");
  });

  it("5. Home & Auth eliminate redundant startup fetches and wrap catalog updates in startTransition", () => {
    const homeSrc = readRel("src/app/page.tsx");
    const authSrc = readRel("src/context/AuthContext.tsx");
    const syncSrc = readRel("src/lib/mobileSync.ts");

    expect(homeSrc).toContain("[userId, canAccessArchive, authLoading]");
    expect(homeSrc).toContain("React.startTransition(");
    expect(authSrc).toContain("function isSameUserSnapshot(");
    expect(authSrc).toContain("runAfterInitialPaint(");
    expect(syncSrc).toContain("memoryUserSyncCache");
  });
});
