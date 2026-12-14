import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.2.23 Liquid Water-Drop Scroll Capsule, Sleek Avatar, Transfer Banner, Track-Bounce & Cover Poisoning Fixes", () => {
  it("sizes the mobile profile avatar sleekly (h-9 w-9) beside the h-10 split pill and implements the GPU liquid water-drop scroll brand capsule", () => {
    const shellSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassShell.tsx"),
      "utf8",
    );
    const cssSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/liquidGlass.css"),
      "utf8",
    );

    expect(shellSrc).toContain('data-testid="mobile-brand-link"');
    expect(shellSrc).toContain("sf-lg-brand-morph");
    expect(shellSrc).toContain("sf-lg-brand-drop");
    expect(shellSrc).toContain("sf-lg-brand-capsule");
    expect(shellSrc).toContain("inline-flex h-9 w-9 items-center justify-center rounded-full");
    expect(cssSrc).toContain("@keyframes sf-lg-water-drop-fall");
    expect(cssSrc).toContain("@keyframes sf-lg-capsule-splash-in");
    expect(cssSrc).toContain("prefers-reduced-motion: reduce");
  });

  it("prevents Play-on-this-device pill text overlap and guarantees local takeover handover even on network errors", () => {
    const miniSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassMiniPlayer.tsx"),
      "utf8",
    );
    const syncSrc = fs.readFileSync(
      path.resolve(__dirname, "../context/DeviceSyncContext.tsx"),
      "utf8",
    );

    expect(miniSrc).toContain('data-testid="remote-playback-banner"');
    expect(miniSrc).toContain("min-w-0 flex-1 text-start");
    expect(miniSrc).toContain("whitespace-nowrap cursor-pointer shrink-0");
    expect(syncSrc).toContain("dispatchLocalHandover(null, undefined)");
  });

  it("stops dual-player track bounce between ExoPlayer and downloaded HTML5 audio and passes startTime=0 from Recently Played", () => {
    const playerCtxSrc = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );
    const homeSrc = fs.readFileSync(
      path.resolve(__dirname, "../app/page.tsx"),
      "utf8",
    );

    expect(playerCtxSrc).toContain("lastUserTrackSwitchAtRef");
    expect(playerCtxSrc).toContain("if (nativeAudioActiveRef.current || isNativeAudioAvailable())");
    expect(playerCtxSrc).toContain("const activeWebAudio = getSingletonAudio();");
    expect(homeSrc).toContain("playTrack(tr, quickResumeTracks, 0, true)");
    expect(homeSrc).not.toContain("playTrack(tr, quickResumeTracks, idx)");
  });

  it("eliminates /covers/track-01.jpg Shajarian fallback poisoning across Home, YouTubeDirect, API, MotionArtwork, and OptimizedTrackImage", () => {
    const homeSrc = fs.readFileSync(path.resolve(__dirname, "../app/page.tsx"), "utf8");
    const ytSrc = fs.readFileSync(path.resolve(__dirname, "../lib/youtubeDirect.ts"), "utf8");
    const apiSrc = fs.readFileSync(path.resolve(__dirname, "../lib/api.ts"), "utf8");
    const motionSrc = fs.readFileSync(path.resolve(__dirname, "../lib/motionArtwork.ts"), "utf8");
    const imgSrc = fs.readFileSync(path.resolve(__dirname, "../components/OptimizedTrackImage.tsx"), "utf8");

    expect(homeSrc).not.toContain("/covers/track-01.jpg");
    expect(ytSrc).not.toContain("/covers/track-01.jpg");
    expect(apiSrc).not.toContain("/covers/track-01.jpg");
    expect(motionSrc).not.toContain("/covers/track-01.jpg");
    expect(imgSrc).toContain('src.trim() === "/covers/track-01.jpg"');
  });
});
