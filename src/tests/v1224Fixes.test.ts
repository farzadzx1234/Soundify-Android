import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.2.24 AutoMix Bounce Fix, VBR MP3 Duration Accuracy, Proportional Brand Scale, Bottom Player Remote Pill & Realistic Water Drop", () => {
  it("prevents VBR MP3 CBR-forced duration jumps and clears trackId on fadeOutAndStopNative in SoundifyMediaService", () => {
    const javaSrc = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );

    expect(javaSrc).not.toContain("FLAG_ENABLE_CONSTANT_BITRATE_SEEKING_ALWAYS");
    expect(javaSrc).not.toContain("setConstantBitrateSeekingAlwaysEnabled(true)");
    expect(javaSrc).toContain("Mp3Extractor.FLAG_ENABLE_INDEX_SEEKING");
    expect(javaSrc).toContain('currentTrackId = "";');
  });

  it("stamps switch grace window across AutoMix paths and syncs HTML5 audio.duration immediately in PlayerContext", () => {
    const playerCtxSrc = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );

    expect(playerCtxSrc).toContain("Math.abs(durationRef.current - audio.duration) > 0.35");
    // Ensure native-to-web, web, crossfadeStarted, and crossfadeComplete all stamp lastUserTrackSwitchAtRef
    const matches = playerCtxSrc.match(/lastUserTrackSwitchAtRef\.current = Date\.now\(\);/g) || [];
    expect(matches.length).toBeGreaterThanOrEqual(5);
  });

  it("scales Soundify mobile header brand and logo proportionally and adds realistic gravity water-drop ripple animation", () => {
    const shellSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassShell.tsx"),
      "utf8",
    );
    const cssSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/liquidGlass.css"),
      "utf8",
    );

    expect(shellSrc).toContain("h-[33px] w-[33px]");
    expect(shellSrc).toContain("text-[17.5px]");
    expect(shellSrc).toContain("sf-lg-brand-ripple");
    expect(cssSrc).toContain("@keyframes sf-lg-water-ripple");
    expect(cssSrc).toMatch(/sf-lg-water-drop-fall \d+ms linear forwards/);
    const fall = cssSrc.split("@keyframes sf-lg-water-drop-fall")[1].split("@keyframes")[0];
    const frames = Array.from(fall.matchAll(/(\d+)%\s*\{[^}]*translate3d\(-50%, (-?\d+)px/g),
      ([, time, y]) => ({ time: Number(time), y: Number(y) }));
    expect(frames.length).toBeGreaterThanOrEqual(4);
    const speeds = frames.slice(1, 4).map((frame, i) =>
      (frame.y - frames[i].y) / (frame.time - frames[i].time));
    expect(speeds[0]).toBeGreaterThan(0);
    expect(speeds[1]).toBeGreaterThan(speeds[0]);
    expect(speeds[2]).toBeGreaterThan(speeds[1]);
  });

  it("moves Play On This Device out of the top artwork area to the bottom output footer in LiquidGlassNowPlaying", () => {
    const npSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassNowPlaying.tsx"),
      "utf8",
    );

    expect(npSrc).toContain('data-testid="nowplaying-bottom-remote-pill"');
    // Ensure the top scrim no longer overlays a remote device banner across the album cover
    const topScrimStart = npSrc.indexOf("sf-lg-player-top-scrim");
    const artworkStart = npSrc.indexOf("Full-Bleed Edge-to-Edge Artwork");
    const topScrimSection = npSrc.slice(topScrimStart, artworkStart);
    expect(topScrimSection).not.toContain("playOnThisDevice");
  });
});
