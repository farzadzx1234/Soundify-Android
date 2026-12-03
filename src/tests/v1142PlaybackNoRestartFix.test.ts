import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.1.42 mid-song 0:00 restart on network disconnect/reconnect fix", () => {
  it("guards subscribeNetworkResilience against hijacking active/buffering native ExoPlayer streams", () => {
    const playerCtxPath = path.resolve(process.cwd(), "src/context/PlayerContext.tsx");
    const source = fs.readFileSync(playerCtxPath, "utf8");

    expect(source).toContain("networkResumeInFlightUntilRef");
    expect(source).toMatch(
      /const nativeActive = nativeAudioActiveRef\.current;\s*if \(nativeActive && \(isPlayingRef\.current \|\| isBufferingRef\.current\)\)/
    );
    expect(source).toMatch(
      /if \(nativeActive \|\| isNativeAudioAvailable\(\)\)[\s\S]*?const resumeSec = Math\.max\(/
    );
  });

  it("keeps preservePlaybackIntent synced during native progress ticks and guards the 12s watchdog", () => {
    const playerCtxPath = path.resolve(process.cwd(), "src/context/PlayerContext.tsx");
    const source = fs.readFileSync(playerCtxPath, "utf8");

    expect(source).toMatch(/preservePlaybackIntent\(curr\.id, stablePos, true\)/);
    expect(source).toMatch(/preservePlaybackIntent\(curr\.id, resumePos, true\)/);
    expect(source).toMatch(
      /!\(lastValidProgressRef\.current\.trackId === targetTrack\.id && lastValidProgressRef\.current\.sec > 0\.8\)/
    );
  });

  it("tracks lastKnownGoodPositionMs on native progress ticks, preserves it in onPlayerError, and configures 6-retry LoadErrorHandlingPolicy", () => {
    const mediaServicePath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"
    );
    const source = fs.readFileSync(mediaServicePath, "utf8");

    expect(source).toMatch(
      /runNativeProgressTickInternal[\s\S]*?lastKnownGoodTrackId = currentTrackId;\s*lastKnownGoodPositionMs = posMs;/
    );
    expect(source).toMatch(
      /onPlayerError[\s\S]*?long knownGoodMs = \(currentTrackId != null && currentTrackId\.equals\(lastKnownGoodTrackId\)\)\s*\?\s*lastKnownGoodPositionMs\s*:\s*0L;/
    );
    expect(source).toContain("buildResilientLoadErrorPolicy()");
    expect(source).toContain("new DefaultLoadErrorHandlingPolicy(6)");
    expect(source).toContain("if (code == 401 || code == 403 || code == 404 || code == 410)");
  });
});
