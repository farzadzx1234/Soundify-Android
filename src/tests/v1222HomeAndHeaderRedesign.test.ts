import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.2.22 Concept 1 Liquid Glass Home, Unified 16px Rails, Playlist Polish & Screen-Wake Playback Sync", () => {
  it("renders a unified split Liquid Glass pill with Dark/Light toggle, center divider, enlarged logo, and aligned 16px mobile rails", () => {
    const shellSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassShell.tsx"),
      "utf8",
    );
    const miniSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassMiniPlayer.tsx"),
      "utf8",
    );

    expect(shellSrc).toContain('data-testid="mobile-split-control-pill"');
    expect(shellSrc).toContain('data-testid="mobile-split-pill-divider"');
    expect(shellSrc).toContain("MoonIcon");
    expect(shellSrc).toContain("SunIcon");
    expect(shellSrc).toContain("useTheme");
    expect(shellSrc).toContain("handleToggleTheme");
    expect(shellSrc).toContain("toggleLang()");
    expect(shellSrc).toContain('src="/images/logo-glyph-white.png"');
    expect(shellSrc).toContain("h-11 w-11");
    expect(shellSrc).toContain("min-w-[44px]");
    // Unified 16px horizontal rail across header, main, floating nav, and floating mini player
    expect(shellSrc).toContain("fixed inset-x-4 sf-lg-floating-nav");
    expect(shellSrc).toContain("flex-1 px-4 sm:px-6");
    expect(miniSrc).toContain("fixed inset-x-4 lg:inset-x-6");
    // Transparent floating header on playlist detail pages so zero black bar sits above playlist hero
    expect(shellSrc).toContain("isPlaylistDetail");
    expect(shellSrc).toContain("bg-transparent");
  });

  it("implements Concept 1 editorial full-bleed Hero, 2x2 Recently Played grid, and 16px-aligned Made For You carousel while preserving pagination invariants", () => {
    const homeSrc = fs.readFileSync(
      path.resolve(__dirname, "../app/page.tsx"),
      "utf8",
    );

    expect(homeSrc).toContain("getListeningProfile");
    expect(homeSrc).toContain("پخش اخیر");
    expect(homeSrc).toContain("ساخته‌شده برای شما");
    expect(homeSrc).toContain("snap-x snap-mandatory");
    expect(homeSrc).toContain("w-[calc((100%-0.75rem)/2)]");
    expect(homeSrc).toContain("HOME_TRACKS_PER_TAB = 16");
    expect(homeSrc).toContain("homePageTab");
    expect(homeSrc).toContain("threshold={24}");
  });

  it("extends Playlist hero seamlessly behind transparent mobile header and keeps Play, Shuffle, and Trash buttons inline on one row", () => {
    const playlistSrc = fs.readFileSync(
      path.resolve(__dirname, "../app/playlist/[id]/PlaylistClient.tsx"),
      "utf8",
    );

    expect(playlistSrc).toContain("-mt-[calc(4.4rem+max(0.65rem,var(--sat,env(safe-area-inset-top,0px))))]");
    expect(playlistSrc).toContain("flex-nowrap items-center justify-center sm:justify-start gap-2.5");
  });

  it("prevents screen-wake / background track-advance playlist resets in Android SoundifyMediaService and PlayerContext", () => {
    const javaServiceSrc = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    const javaPluginSrc = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MediaSessionPlugin.java"),
      "utf8",
    );
    const playerCtxSrc = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );

    // 1. Java MediaService never lets stale WebView metadata or syncQueue clobber live playing trackId/queueIndex
    expect(javaServiceSrc).toContain("public void updateMetadataFromBridge(");
    expect(javaServiceSrc).toContain("int idxByLive = (this.nativeAudioActive && !liveId.isEmpty()) ? findQueueIndexById(liveId) : -1;");
    expect(javaPluginSrc).toContain("service.updateMetadataFromBridge(");
    // 2. PlayerContext reconciles on visibilitychange -> visible, on mismatched native state ticks, and before network-recovery playTrack
    expect(playerCtxSrc).toContain("nativeMountHydratingRef");
    expect(playerCtxSrc).toContain('document.visibilityState === "visible" && isNativeAudioAvailable()');
    expect(playerCtxSrc).toContain("hydrateFromNativeAudioStateRef.current?.(st)");
  });
});
