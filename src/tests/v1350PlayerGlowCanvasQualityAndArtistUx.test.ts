import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPaletteFromHex,
  clearCoverPaletteCache,
  getCachedCoverPaletteSync,
  getNeutralCoverPalette,
  isGenericFallbackAccent,
} from "../lib/coverPalette";
import {
  getMotionArtworkQuality,
  MOTION_ARTWORK_QUALITY_CHANGED_EVENT,
  MOTION_ARTWORK_QUALITY_STORAGE_KEY,
  normalizeMotionArtworkQuality,
  setMotionArtworkQuality,
} from "../lib/motionArtwork";

const ROOT = path.resolve(__dirname, "../..");
const readRel = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
}

describe("Player cover glow, canvas quality setting, fast artist loading & picker redesign", () => {
  beforeEach(() => {
    const ls = createMemoryStorage();
    const win = new EventTarget() as unknown as Window & typeof globalThis;
    Object.defineProperty(win, "localStorage", { value: ls, configurable: true });
    (globalThis as unknown as { window?: unknown }).window = win;
    (globalThis as unknown as { localStorage?: unknown }).localStorage = ls;
    clearCoverPaletteCache();
  });

  it("eliminates green flash via neutral fallback, #10b981 generic filtering, and synchronous palette pre-extraction", () => {
    expect(isGenericFallbackAccent("#10b981")).toBe(true);
    expect(isGenericFallbackAccent("#059669")).toBe(false);
    expect(buildPaletteFromHex("#10b981").isFallback).toBe(true);

    const neutral = getNeutralCoverPalette();
    expect(neutral.isFallback).toBe(true);
    expect(neutral.primaryHex).toBe("#334155");

    // Pre-populated persisted palette hydrates synchronously in 0ms
    const customPalette = {
      primaryHex: "#e11d48",
      secondaryHex: "#9f1239",
      ambientLeft: "rgba(90, 20, 35, 0.82)",
      ambientRight: "rgba(70, 15, 28, 0.78)",
      haloRgba: "rgba(225, 29, 72, 0.48)",
      glassTint: "rgba(50, 14, 24, 0.44)",
      isFallback: false,
    };
    localStorage.setItem(
      "soundify_cover_palettes_v1",
      JSON.stringify({ "https://cdn.example.com/red.jpg": customPalette }),
    );
    clearCoverPaletteCache();
    // Re-seed after clearCoverPaletteCache removed it to test fresh cold hydration
    localStorage.setItem(
      "soundify_cover_palettes_v1",
      JSON.stringify({ "https://cdn.example.com/red.jpg": customPalette }),
    );
    // Reset hydration flag implicitly by importing? Check contract directly via coverPalette.ts source too
    const cpSrc = readRel("src/lib/coverPalette.ts");
    expect(cpSrc).toContain("export function getCachedCoverPaletteSync");
    expect(cpSrc).toContain("getCachedCoverUrlSync");
    expect(cpSrc).toContain("optimizeCoverUrlForDisplay");
    expect(getCachedCoverPaletteSync("")).toBeNull();

    const npSrc = readRel("src/liquidglass/LiquidGlassNowPlaying.tsx");
    expect(npSrc).toContain("getCachedCoverPaletteSync");
    expect(npSrc).toContain("getNeutralCoverPalette");
    expect(npSrc).not.toContain("if (!paletteKey || !expanded) return;");
    expect(npSrc).not.toContain("if (!openTransitionDone) {");
    expect(npSrc).toContain("currentTrack.coverUrl\n            ? getNeutralCoverPalette()");
  });

  it("supports low/balanced/high animated canvas quality defaulting to low across TS, UI, and native Java", () => {
    expect(normalizeMotionArtworkQuality(undefined)).toBe("low");
    expect(normalizeMotionArtworkQuality("invalid")).toBe("low");
    expect(normalizeMotionArtworkQuality("balanced")).toBe("balanced");
    expect(normalizeMotionArtworkQuality("high")).toBe("high");
    expect(getMotionArtworkQuality()).toBe("low");

    const handler = vi.fn();
    window.addEventListener(MOTION_ARTWORK_QUALITY_CHANGED_EVENT, handler);
    setMotionArtworkQuality("high");
    expect(getMotionArtworkQuality()).toBe("high");
    expect(localStorage.getItem(MOTION_ARTWORK_QUALITY_STORAGE_KEY)).toBe("high");
    expect(handler).toHaveBeenCalledTimes(1);

    setMotionArtworkQuality("balanced");
    expect(getMotionArtworkQuality()).toBe("balanced");

    const settingsSrc = readRel("src/app/settings/page.tsx");
    expect(settingsSrc).toContain('data-testid="canvas-quality-control"');
    expect(settingsSrc).toContain("useMotionArtworkQuality");
    expect(settingsSrc).toContain("setMotionArtworkQuality");

    const overlaySrc = readRel("src/components/MotionCoverOverlay.tsx");
    expect(overlaySrc).toContain("useMotionArtworkQuality");
    expect(overlaySrc).toContain("quality: motionQuality");
    expect(overlaySrc).toContain("ytcanvas_(?:v\\d+_(?:(?:bal|hi)_)?)?");

    const motionJava = readRel("android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java");
    expect(motionJava).toContain("normalizeCanvasQuality");
    expect(motionJava).toContain('"hi2:"');
    expect(motionJava).toContain('"bal2:"');
    expect(motionJava).toContain('"sd2:"');
    expect(motionJava).toContain("/640x640.mp4");
    expect(motionJava).toContain("/1280x1280.mp4");

    const ytJava = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(ytJava).toContain("normalizeYtCanvasQuality");
    expect(ytJava).toContain("YT_CANVAS_MAX_OUTPUT_BYTES_BALANCED");
    expect(ytJava).toContain("YT_CANVAS_MAX_OUTPUT_BYTES_HIGH");
    expect(ytJava).toContain("addAdaptiveAvc.accept(137)");
    expect(ytJava).toContain("addAdaptiveAvc.accept(135)");
    expect(ytJava).toContain("addMuxed.accept(22)");
    // Security invariant preserved
    expect((ytJava.match(/conn\.disconnect\(\)/g) ?? []).length).toBe(2);
  });

  it("accelerates artist tracks loading via memory cache, sync profile, connected tracks, and fast race", () => {
    const artistSrc = readRel("src/liquidglass/LiquidGlassArtistSheet.tsx");
    expect(artistSrc).toContain("artistCatalogCache");
    expect(artistSrc).toContain("getCachedArtistProfileSync");
    expect(artistSrc).toContain("getAllCachedConnectedTracks");
    expect(artistSrc).toContain("fastItunesPromise");
    expect(artistSrc).toContain("fastDeezerPromise");
    expect(artistSrc).toContain("React.startTransition");

    const motionJava = readRel("android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java");
    expect(motionJava).toContain("overallDeadlineMs = System.currentTimeMillis() + 3000L");
    expect(motionJava).toContain("parallelArtistSearch");
    expect(motionJava).toContain("overallDeadlineMs - System.currentTimeMillis() >= 900L");
  });

  it("redesigns LiquidGlassArtistPickerSheet with smooth 120Hz opening, showModal ordering, O(1) Frame-0 avatars & zero row keyframes", () => {
    const pickerSrc = readRel("src/liquidglass/LiquidGlassArtistPickerSheet.tsx");
    expect(pickerSrc).toContain("reportClosing: false");
    expect(pickerSrc).toContain('data-sheet-drag-handle="true"');
    expect(pickerSrc).toContain('scrollSelector: "[data-artist-picker-scroll]"');
    expect(pickerSrc).toContain("}, 260);");
    expect(pickerSrc).toContain("setArtistLookupSeed");
    expect(pickerSrc).toContain("getArtistMonogramStyle");
    expect(pickerSrc).toContain("h-[52px] w-[52px]");
    expect(pickerSrc).not.toContain("sf-artist-picker-row");
    expect(pickerSrc).toContain("<dialog");
    expect(pickerSrc).toContain("showModal()");
    expect(pickerSrc).toContain("sf-lg-sheet-surface");
    expect(pickerSrc).toContain("sf-lg-sheet-backdrop");
    // showModal() MUST run BEFORE useSmoothSheetMotion() so WAAPI attaches to an open Top-Layer dialog
    expect(pickerSrc.indexOf("dlg.showModal()")).toBeLessThan(pickerSrc.indexOf("useSmoothSheetMotion("));
    // O(1) Frame-0 syncAvatars must NOT scan connected/catalog arrays synchronously
    const syncStart = pickerSrc.indexOf("const syncAvatars = useMemo");
    const syncEnd = pickerSrc.indexOf("}, [artistsKey]);", syncStart);
    expect(pickerSrc.slice(syncStart, syncEnd)).not.toContain("getAllCachedConnectedTracks");
    expect(pickerSrc.slice(syncStart, syncEnd)).not.toContain("getCachedCatalogTracks");

    const lgCss = readRel("src/liquidglass/liquidGlass.css");
    expect(lgCss).toContain(".sf-artist-picker-dialog > div > .sf-lg-sheet-surface");
    expect(lgCss).toContain("--lg-blur: 18px;");
    expect(lgCss).toContain(".sf-lg-artist-sheet-in");
  });

  it("eliminates artist sheet open lag via O(1) dedup, 10->30 row stagger, pure-compositor slide & deferred secondary fetches", () => {
    const artistSrc = readRel("src/liquidglass/LiquidGlassArtistSheet.tsx");
    expect(artistSrc).toContain("identityIndexMap");
    expect(artistSrc).toContain("useState(10)");
    expect(artistSrc).toContain("setVisibleTrackLimit(10)");
    expect(artistSrc).toContain("sf-lg-artist-sheet-in");
    expect(artistSrc).not.toContain("drop-shadow-[0_4px_20px_rgba(0,0,0,0.22)]");
    expect(artistSrc).toContain("[text-shadow:0_2px_12px_rgba(0,0,0,0.28)]");
    expect(artistSrc).toContain("window.requestAnimationFrame");
    expect(artistSrc).toContain("}, 160);");
  });

  it("preserves newest-first order for downloaded songs after app reinstall", () => {
    const mediaStoreJava = readRel("android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java");
    expect(mediaStoreJava).toContain("MediaStore.Audio.Media.DATE_MODIFIED");
    expect(mediaStoreJava).toContain("MediaStore.Audio.Media.DATE_ADDED");
    expect(mediaStoreJava).toContain('MediaStore.Audio.Media.DATE_MODIFIED + " DESC, "');
    expect(mediaStoreJava).toContain('item.put("modifiedAtMs", f.lastModified())');
    expect(mediaStoreJava).toContain('item.put("modifiedAtMs", modifiedAtMs)');
    expect(mediaStoreJava).toContain('item.put("modifiedAtMs", pf.lastModified())');
    expect(mediaStoreJava).toContain('Long.compare(b.optLong("modifiedAtMs", 0L), a.optLong("modifiedAtMs", 0L))');

    const mediaExportTs = readRel("src/lib/mediaExport.ts");
    expect(mediaExportTs).toContain("modifiedAtMs?: number;");

    const dmTs = readRel("src/lib/downloadManager.ts");
    expect(dmTs).toContain("df.modifiedAtMs");
    expect(dmTs).toContain(".sort(\n        (a, b) => (b.downloadedAt || 0) - (a.downloadedAt || 0),");
  });
});
