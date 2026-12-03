import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { APP_VERSION, APP_BUILD_NUMBER } from "../lib/appVersion";
import { detectExternalMediaLink, detectPlaylistLink } from "../lib/externalPlaylist";
import { isExternalTrack, synthesizeExternalTrack } from "../lib/api";

describe("v1.1.35 Multi-Platform & YouTube Bridge Support", () => {
  it("synchronizes version and versionCode across TS, package.json, and Gradle", () => {
    expect(APP_BUILD_NUMBER).toBeGreaterThanOrEqual(86);
    const root = path.resolve(__dirname, "..", "..");
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    expect(pkg.version).toBe(APP_VERSION);
    const gradle = fs.readFileSync(path.join(root, "android", "app", "build.gradle"), "utf8");
    expect(gradle).toContain(`versionCode ${APP_BUILD_NUMBER}`);
    expect(gradle).toContain(`versionName "${APP_VERSION}"`);
  });

  it("includes Invidious bridge fallback in YouTubeDirectPlugin.java", () => {
    const javaPath = path.resolve(
      __dirname,
      "..",
      "..",
      "android",
      "app",
      "src",
      "main",
      "java",
      "com",
      "soundify",
      "app",
      "media",
      "YouTubeDirectPlugin.java",
    );
    const src = fs.readFileSync(javaPath, "utf8");
    expect(src).toContain("INVIDIOUS_BRIDGE_HOSTS");
    expect(src).toContain("resolveWithInvidiousBridge");
  });

  it("detects Apple Music and Deezer links and synthesizes tracks cleanly", () => {
    expect(detectPlaylistLink("https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb")?.source).toBe("apple");
    expect(detectPlaylistLink("https://www.deezer.com/album/987654")?.source).toBe("deezer");
    expect(detectExternalMediaLink("https://www.deezer.com/track/963256462")?.kind).toBe("track");

    expect(isExternalTrack("ext-apple-1488408568")).toBe(true);
    expect(isExternalTrack("ext-deezer-963256462")).toBe(true);
    expect(isExternalTrack("ext-direct-999")).toBe(true);

    expect(synthesizeExternalTrack("ext-apple-1").source).toBe("apple");
    expect(synthesizeExternalTrack("ext-deezer-1").source).toBe("deezer");
    expect(synthesizeExternalTrack("ext-direct-1").source).toBe("direct");
  });
});
