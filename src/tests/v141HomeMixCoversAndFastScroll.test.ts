import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPersonalizedMixes,
  collectMixCoverUrls,
  createEmptyProfile,
} from "@/lib/listeningPersonalization";
import { computeTrackDownloadFingerprints } from "@/lib/downloadManager";
import type { Track } from "@/lib/types";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeTrack(overrides: Partial<Track> & { id: string }): Track {
  return {
    title: `Song ${overrides.id}`,
    titleFa: `آهنگ ${overrides.id}`,
    artistId: "artist-shadi",
    artistName: "Shadi Amini",
    artistNameFa: "شادی امینی",
    artistAvatarColor: "#6366f1",
    album: "Single",
    albumFa: "تک‌آهنگ",
    genre: "Pop",
    mood: "Chill",
    durationSec: 200,
    audioUrl: "",
    coverUrl: "",
    accentColor: "#6366f1",
    waveform: [],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 5,
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("v1.4.1 Home Made For You cover recovery and fast-scroll optimization", () => {
  it("collects valid deduplicated covers beyond index 3 and skips blob/content/corrupted defaults", () => {
    const tracks: Track[] = [
      makeTrack({ id: "t1", coverUrl: "" }),
      makeTrack({ id: "t2", coverUrl: "blob:https://localhost/abc" }),
      makeTrack({ id: "t3", coverUrl: "content://media/external/audio/12" }),
      makeTrack({ id: "t4", coverUrl: "/covers/track-01.jpg" }),
      makeTrack({ id: "t5", coverUrl: "https://cdn-images.dzcdn.net/images/cover/aaa/500x500-000000-80-0-0.jpg" }),
      makeTrack({ id: "t6", coverUrl: "https://cdn-images.dzcdn.net/images/cover/aaa/500x500-000000-80-0-0.jpg" }),
      makeTrack({ id: "t7", coverUrl: "https://cdn-images.dzcdn.net/images/cover/bbb/500x500-000000-80-0-0.jpg" }),
      makeTrack({ id: "track-01", coverUrl: "/covers/track-01.jpg" }),
    ];

    expect(collectMixCoverUrls(tracks, 4)).toEqual([
      "https://cdn-images.dzcdn.net/images/cover/aaa/500x500-000000-80-0-0.jpg",
      "https://cdn-images.dzcdn.net/images/cover/bbb/500x500-000000-80-0-0.jpg",
      "/covers/track-01.jpg",
    ]);

    const likedTracks = tracks.slice(0, 5).map((t) => ({ ...t, likedByMe: true }));
    const mixes = buildPersonalizedMixes(tracks, [], likedTracks, "fa", createEmptyProfile());
    const repeatMix = mixes.find((m) => m.id === "mix-on-repeat");
    const artistMix = mixes.find((m) => m.id.startsWith("mix-artist-"));
    expect(repeatMix?.coverUrls).toEqual([
      "https://cdn-images.dzcdn.net/images/cover/aaa/500x500-000000-80-0-0.jpg",
    ]);
    expect(artistMix?.coverUrls).toContain(
      "https://cdn-images.dzcdn.net/images/cover/aaa/500x500-000000-80-0-0.jpg",
    );
  });

  it("memoizes track download fingerprints identically across repeated calls", () => {
    const tr = { title: "Ey Jan", artistName: "Sijal & Sami Beigi" };
    const first = computeTrackDownloadFingerprints(tr);
    const second = computeTrackDownloadFingerprints(tr);
    expect(first.length).toBeGreaterThan(0);
    expect(second).toBe(first);
  });

  it("wires two-pass artwork selection and persisted online recovery in PlaylistMosaic", () => {
    const mosaic = read("src/components/PlaylistMosaic.tsx");
    expect(mosaic).toContain("soundify_mosaic_cover_recovery_v1");
    expect(mosaic).toContain("Pass 1: Prefer tracks with confirmed artwork");
    expect(mosaic).toContain("Pass 2: Fallback only if zero confirmed-artwork tracks existed");
    expect(mosaic).toContain("resolveTrackCoversBatch");
    expect(mosaic).toContain("searchSoundCloudDirect");
    expect(mosaic).toContain("searchYouTubeDirect");
    expect(mosaic).toContain("lookupArtistProfile");
    expect(mosaic).toContain("failedRecoveredUrlsRef");
  });

  it("loads first 2 Made For You cards eagerly and removes in-flow mobile blur on Home", () => {
    const home = read("src/app/page.tsx");
    expect(home).toContain("lazy={mixIdx >= 2}");
    expect(home).toContain("sf-lg-pagination-glass inline-flex items-center gap-1 rounded-full p-1");
    expect(home).toContain("md:backdrop-blur-md");
    expect(home).toContain("md:backdrop-blur-xl");
    expect(home).not.toContain("bg-black/42 backdrop-blur-md");
  });

  it("eliminates mobile content-visibility storms and shrinks mobile header blur", () => {
    const globals = read("src/app/globals.css");
    const mobileIdx = globals.lastIndexOf("@media (max-width: 768px), (pointer: coarse)");
    expect(mobileIdx).toBeGreaterThan(-1);
    const mobileBlock = globals.slice(mobileIdx, mobileIdx + 260);
    expect(mobileBlock).toContain(".sf-scroll-card");
    expect(mobileBlock).toContain(".sf-scroll-row");
    expect(mobileBlock).not.toContain("content-visibility: auto");

    const lgCss = read("src/liquidglass/liquidGlass.css");
    expect(lgCss).toContain(".sf-lg-mobile-header-frost");
    expect(lgCss).toContain("backdrop-filter: blur(10px) !important;");
    expect(lgCss).toContain(":root[data-ui-skin=\"liquid-glass\"] .sf-lg-segmented-glass");
  });

  it("uses cached container top, quantized window ranges, and startTransition in virtualized lists", () => {
    for (const rel of [
      "src/components/VirtualizedTrackGrid.tsx",
      "src/components/VirtualizedRowList.tsx",
      "src/components/VirtualizedTrackTable.tsx",
    ]) {
      const src = read(rel);
      expect(src, rel).toContain("containerTopRef");
      expect(src, rel).toContain("quantizedStart");
      expect(src, rel).toContain("React.startTransition");
      expect(src, rel).toContain("ResizeObserver");
      const scrollIdx = src.indexOf("const onScroll = () =>");
      expect(scrollIdx, rel).toBeGreaterThan(-1);
      const scrollBody = src.slice(scrollIdx, scrollIdx + 320);
      expect(scrollBody, rel).not.toContain("getBoundingClientRect");
    }
  });

  it("resets canvas state cleanly across quality switches and falls back to low on failure", () => {
    const overlay = read("src/components/MotionCoverOverlay.tsx");
    expect(overlay).toContain("quality: MotionArtworkQuality;");
    expect(overlay).toContain("prevQualityRef.current !== motionQuality");
    expect(overlay).toContain("[trackId, active, trackPageUrl, trackAudioUrl, motionQuality]");
    expect(overlay).toContain("lowQualityFallbackRef");
    expect(overlay).toContain("activeQualityRef.current !== motionQuality");
    expect(overlay.match(/quality:\s*motionQuality/g)?.length ?? 0).toBeGreaterThanOrEqual(4);

    const motionClient = read("src/lib/motionArtwork.ts");
    expect(motionClient).toContain("motionInFlight.clear()");
    expect(motionClient).toContain("clearNegativeCache");

    const ytClient = read("src/lib/youtubeDirect.ts");
    expect(ytClient).toContain("MOTION_ARTWORK_QUALITY_CHANGED_EVENT");
    expect(ytClient).toContain("ytCanvasInFlight.clear()");
    expect(ytClient).toContain("clearCanvasNegativeCache");

    const motionJava = read("android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java");
    expect(motionJava).toContain("String fallbackUrl = \"low\".equals(quality) ? url1280 : url640;");
    expect(motionJava).toContain("assembleAppleHlsVariantToLocalMp4");
    expect(motionJava).toContain("isLoopbackEntryFileAlive");
    expect(motionJava).toContain("public void clearNegativeCache(PluginCall call)");
    expect(motionJava).toContain("boolean truncated = false;");

    const ytJava = read("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(ytJava).toContain("getYtCanvasClipFile(cacheDir, videoId, \"high\")");
    expect(ytJava).toContain("final String knownVideoId =");
    expect(ytJava).toContain("public void clearCanvasNegativeCache(PluginCall call)");
    expect(ytJava).toContain("fetchAndCutYouTubeVideoCanvas(appCtx, targetVideoId, title, artist, durationSec, false, \"low\")");
    expect(ytJava).toContain("\"TVHTML5\".equals(profile.clientName)");
    expect(ytJava).toContain("\"IOS\".equals(profile.clientName)");
    expect(ytJava).toContain("\"TVHTML5_SIMPLY\".equals(profile.clientName) || \"WEB_EMBEDDED_PLAYER\".equals(profile.clientName)");
  });

  it("removes idle compositor layer promotion from buttons, adapts grid row height, and memoizes card menu items", () => {
    const globals = read("src/app/globals.css");
    const pressBlock = globals.slice(globals.indexOf(".sf-press {"), globals.indexOf(".sf-press:active"));
    expect(pressBlock).not.toContain("translate3d(0, 0, 0)");
    expect(pressBlock).not.toContain("backface-visibility: hidden");
    const btnBlock = globals.slice(globals.indexOf(".sf-btn {"), globals.indexOf(".sf-btn:active"));
    expect(btnBlock).not.toContain("translate3d(0, 0, 0)");
    expect(btnBlock).not.toContain("backface-visibility: hidden");

    const grid = read("src/components/VirtualizedTrackGrid.tsx");
    expect(grid).toContain("rowHeightRef");
    expect(grid).toContain("cols === 2 && width < 640");
    expect(grid).toContain(".sf-lg-track-grid-item");

    const card = read("src/components/TrackCard.tsx");
    expect(card).toContain("const menuItems = useMemo(");
    expect(card).toContain("const isExplicit = useMemo(");

    const optImg = read("src/components/OptimizedTrackImage.tsx");
    expect(optImg).toContain("isLoaded && !showFallbackDisc && coverShapeMode !== \"small\"");
  });
});
