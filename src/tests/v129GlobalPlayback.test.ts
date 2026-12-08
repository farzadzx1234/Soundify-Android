import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { searchMonochromeDirect } from "@/lib/youtubeDirect";

const rootDir = path.resolve(__dirname, "../..");

describe("v1.2.9 Permanent Global Playback & Monochrome Lossless Fallback", () => {
  it("eliminates thread-pool deadlock and updates YouTube InnerTube profiles + Monochrome search in YouTubeDirectPlugin.java", () => {
    const javaPath = path.join(
      rootDir,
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
    const javaSrc = fs.readFileSync(javaPath, "utf8");

    expect(javaSrc).toContain("BRIDGE_EXECUTOR = Executors.newCachedThreadPool()");
    expect(javaSrc).toContain("PROBE_EXECUTOR = Executors.newCachedThreadPool()");
    expect(javaSrc).not.toContain("newFixedThreadPool(14)");

    // Verified InnerTube profiles + apiHost routing & visitorData rotation
    expect(javaSrc).toContain('"IOS_PRODUCER"');
    expect(javaSrc).toContain('"0.147.945"');
    expect(javaSrc).toContain('"1.65.10"');
    expect(javaSrc).toContain('"VISIONOS"');
    expect(javaSrc).toContain("apiHost");
    expect(javaSrc).toContain("shouldRotateVisitor");

    // Native Monochrome Lossless search method
    expect(javaSrc).toContain("public void searchMonochromeDirect(PluginCall call)");
    expect(javaSrc).toContain("https://tracks.monochrome.st/search/tracks?q=");
    expect(javaSrc).toContain("https://tracks.monochrome.st/track/");
  });

  it("sniffs fLaC magic bytes in MediaStorePlugin.java without writing ID3 tags to FLAC", () => {
    const mediaStorePath = path.join(
      rootDir,
      "android",
      "app",
      "src",
      "main",
      "java",
      "com",
      "soundify",
      "app",
      "media",
      "MediaStorePlugin.java",
    );
    const src = fs.readFileSync(mediaStorePath, "utf8");

    expect(src).toContain("sniffAudioMagicMime");
    expect(src).toContain('return "audio/flac";');
    expect(src).toContain('audioExt = ".flac";');
    expect(src).toContain('resolvedMime = "audio/flac";');
    expect(src).toContain('boolean isMp3 = ".mp3".equals(audioExt);');
    expect(src).toContain('isMono ? "application/octet-stream"');
  });

  it("sends Accept: application/octet-stream for Monochrome FLAC streams in SoundifyMediaService.java", () => {
    const svcPath = path.join(
      rootDir,
      "android",
      "app",
      "src",
      "main",
      "java",
      "com",
      "soundify",
      "app",
      "media",
      "SoundifyMediaService.java",
    );
    const src = fs.readFileSync(svcPath, "utf8");

    expect(src).toContain("tracks.monochrome.st");
    expect(src).toContain('headers.put("Accept", "application/octet-stream")');
  });

  it("maps playable tracks.monochrome.st items safely in searchMonochromeDirect", async () => {
    const mockSearch = vi.fn().mockResolvedValue({
      ok: true,
      results: [
        {
          id: "ext-mono-154012867018887168",
          trackId: "154012867018887168",
          title: "lovely",
          artistName: "Billie Eilish, Khalid",
          album: "Lossless Studio",
          durationSec: 200,
          coverUrl: "https://tracks.monochrome.st/proxy/mi/test.jpg",
          audioUrl: "https://tracks.monochrome.st/track/154012867018887168",
          pageUrl: "https://tracks.monochrome.st/track/154012867018887168",
          isExplicit: false,
          source: "monochrome",
        },
      ],
    });
    (globalThis as unknown as { window?: unknown }).window = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          YouTubeDirect: {
            searchMonochromeDirect: mockSearch,
          },
        },
      },
    };

    try {
      const tracks = await searchMonochromeDirect("Billie Eilish lovely", 6);
      expect(mockSearch).toHaveBeenCalledWith({ query: "Billie Eilish lovely", limit: 6 });
      expect(tracks).toHaveLength(1);
      expect(tracks?.[0]).toMatchObject({
        title: "lovely",
        artistName: "Billie Eilish, Khalid",
        durationSec: 200,
        audioUrl: "https://tracks.monochrome.st/track/154012867018887168",
        source: "direct",
        qualityLabel: "Lossless FLAC",
      });
    } finally {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  });

  it("races Monochrome Lossless in PlayerContext.tsx, fallback downloads in downloadManager.ts, and appends appVersion", () => {
    const playerSrc = fs.readFileSync(path.join(rootDir, "src", "context", "PlayerContext.tsx"), "utf8");
    const dlSrc = fs.readFileSync(path.join(rootDir, "src", "lib", "downloadManager.ts"), "utf8");
    const apiSrc = fs.readFileSync(path.join(rootDir, "src", "lib", "api.ts"), "utf8");

    expect(playerSrc).toContain("tryResolveMonochromePipeline");
    expect(playerSrc).toContain("searchMonochromeDirect");
    expect(playerSrc).toContain("appVersion=${encodeURIComponent(APP_VERSION)}");
    expect(playerSrc).toContain("if (!directAudioSource)");

    expect(apiSrc).toContain("searchMonochromeDirect");
    expect(apiSrc).toContain("tracks.monochrome.st/track/");

    expect(dlSrc).toContain("searchMonochromeDirect");
    expect(dlSrc).toContain("audio/flac");
  });
});
