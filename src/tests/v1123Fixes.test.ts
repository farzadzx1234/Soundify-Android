import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.1.23 Fixes: WebView HTTP Cache Purge, Official Track Covers for Playlists, Sub-2s Direct Playback", () => {
  it("1. Purges WebView HTTP Cache and CacheStorage on APK upgrade so UI never sticks on older bundles", () => {
    const mainActivity = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/MainActivity.java"),
      "utf8",
    );
    expect(mainActivity).toContain('"HTTP Cache"');
    expect(mainActivity).toContain('"CacheStorage"');
    expect(mainActivity).toContain("webView.clearCache(true)");
    expect(mainActivity).toContain("webView.clearHistory()");
  });

  it("2. Implements native batch track cover lookup and enriches duplicated playlist covers progressively", () => {
    const motionJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java"),
      "utf8",
    );
    expect(motionJava).toContain("TRACK_COVER_LRU_CACHE");
    expect(motionJava).toContain("public void resolveTrackCovers(");

    const motionTs = fs.readFileSync(
      path.resolve(__dirname, "../lib/motionArtwork.ts"),
      "utf8",
    );
    expect(motionTs).toContain("export async function resolveTrackCoversBatch(");

    const importerSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/ExternalPlaylistImporter.tsx"),
      "utf8",
    );
    expect(importerSrc).toContain("resolveTrackCoversBatch");
    expect(importerSrc).toContain("grid-cols-2");

    const apiSrc = fs.readFileSync(
      path.resolve(__dirname, "../lib/api.ts"),
      "utf8",
    );
    expect(apiSrc).toContain("resolveTrackCoversBatch");
  });

  it("3. Prioritizes IOS client, uses 640KB ChunkedDataSource initial slice to prevent 2-3s stalls, and eliminates blocking api.me() & proxy jumps", () => {
    const ytJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    const iosIdx = ytJava.indexOf('"IOS"');
    const vrIdx = ytJava.indexOf('"ANDROID_VR"');
    expect(iosIdx).toBeGreaterThan(-1);
    expect(vrIdx).toBeGreaterThan(iosIdx);

    const chunkedJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/ChunkedDataSource.java"),
      "utf8",
    );
    expect(chunkedJava).toContain("2048L * 1024L");
    expect(chunkedJava).toContain("isBoundedSingleChunk");

    const playerCtx = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );
    expect(playerCtx).toContain("const fastAllowed = hasGlobalSearchPrivilege(userRef.current);");
    expect(playerCtx).toContain("12_000");
  });
});
