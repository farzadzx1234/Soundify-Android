import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { compareSemver, isTrustedReleaseUrl } from "../lib/appVersion";
import { extractTrueArtist, isAggregatorOrGenericChannel } from "../lib/artistResolver";
import { api } from "../lib/api";
import { clearGlobalAccessCache } from "../lib/youtubeDirect";

describe("v1.1.37 GitHub Updater, Direct Global Engine & Watermark Fixes", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    clearGlobalAccessCache();
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it("compares semantic versions accurately and validates GitHub Release URLs strictly", () => {
    expect(compareSemver("v1.1.37", "1.1.36")).toBe(1);
    expect(compareSemver("1.2.0", "1.1.99")).toBe(1);
    expect(compareSemver("1.1.37", "v1.1.37")).toBe(0);
    expect(compareSemver("1.1.35", "1.1.37")).toBe(-1);

    expect(
      isTrustedReleaseUrl("https://github.com/farzadzx1234/Soundify-Android/releases/download/v1.1.37/Soundify-v1.1.37.apk"),
    ).toBe(true);
    expect(isTrustedReleaseUrl("https://objects.githubusercontent.com/github-production-release-asset/foo.apk")).toBe(true);
    expect(isTrustedReleaseUrl("http://github.com/farzadzx1234/Soundify-Android/releases/latest")).toBe(false);
    expect(isTrustedReleaseUrl("https://evil.example.com/Soundify.apk")).toBe(false);
    expect(isTrustedReleaseUrl("https://github.com/otheruser/repo/releases/latest")).toBe(false);
  });

  it("treats Persian music portal archives like Musics-Fa as aggregator noise and protects Artist Sheet", () => {
    expect(isAggregatorOrGenericChannel("آرشیو موزیک‌فا")).toBe(true);
    expect(isAggregatorOrGenericChannel("Musics-Fa")).toBe(true);
    expect(isAggregatorOrGenericChannel("گلسار موزیک")).toBe(true);
    expect(isAggregatorOrGenericChannel("Shadmehr Aghili")).toBe(false);

    const extracted = extractTrueArtist({
      title: "Sajad Shahi - 3AM",
      titleFa: "سجاد شاهی - 3AM",
      artistName: "موزیک‌فا",
      artistNameFa: "آرشیو موزیک‌فا",
    });
    expect(extracted.displayName).toBe("Sajad Shahi");

    const sheetSrc = fs.readFileSync(
      path.resolve(__dirname, "..", "liquidglass", "LiquidGlassArtistSheet.tsx"),
      "utf8",
    );
    expect(sheetSrc).toContain("PORTAL_WATERMARK_REGEX");
    expect(sheetSrc).toContain("displayArtistName");
  });

  it("executes all global sources directly on Android without routing through /api/external/search", async () => {
    const calledUrls: string[] = [];
    const searchAppleDirectMock = vi.fn().mockResolvedValue({
      ok: true,
      results: [
        {
          id: "ext-apple-1",
          title: "Sunset Drive",
          artistName: "Shayan Yo",
          album: "Apple Music",
          durationSec: 195,
          pageUrl: "https://music.apple.com/us/album/sunset-drive/1",
        },
      ],
    });
    const searchYouTubeMock = vi.fn().mockResolvedValue({ ok: true, results: [] });
    const searchSoundCloudMock = vi.fn().mockResolvedValue({ ok: true, results: [] });
    const searchDeezerDirectMock = vi.fn().mockResolvedValue({ ok: true, results: [] });
    const searchDirectPortalsMock = vi.fn().mockResolvedValue({ ok: true, results: [] });

    (globalThis as { window?: unknown }).window = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          YouTubeDirect: {
            search: searchYouTubeMock,
            resolveStream: vi.fn().mockResolvedValue({ ok: false }),
            searchSoundCloud: searchSoundCloudMock,
            searchAppleDirect: searchAppleDirectMock,
            searchDeezerDirect: searchDeezerDirectMock,
            searchDirectPortals: searchDirectPortalsMock,
          },
        },
      },
      localStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
    };

    vi.spyOn(api, "me").mockResolvedValue({
      user: {
        id: "u-1",
        username: "tester",
        email: "tester@soundify.app",
        displayName: "Tester",
        displayNameFa: "تستر",
        role: "user",
        avatarColor: "#6366f1",
        isActive: true,
        canAccessGlobalSearch: true,
      },
    });

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      calledUrls.push(String(url));
      throw new Error(`Unexpected server proxy call: ${url}`);
    }) as unknown as typeof fetch;

    const appleRes = await api.searchExternal("Sunset Drive", "apple", 10, { forceRefresh: true });
    expect(appleRes.results.length).toBe(1);
    expect(appleRes.results[0].source).toBe("apple");
    expect(searchAppleDirectMock).toHaveBeenCalledTimes(1);
    expect(calledUrls.some((u) => u.includes("/api/external/search"))).toBe(false);

    const allRes = await api.searchExternal("Sunset Drive", "all", 16);
    expect(allRes.results.length).toBe(1);
    expect(searchYouTubeMock).toHaveBeenCalled();
    expect(searchSoundCloudMock).toHaveBeenCalled();
    expect(searchDeezerDirectMock).toHaveBeenCalled();
    expect(searchDirectPortalsMock).toHaveBeenCalled();
    expect(calledUrls.some((u) => u.includes("/api/external/search"))).toBe(false);
  });

  it("preserves debug signing config without creating any release keystore and ships chunk/seek stability in Java", () => {
    const root = path.resolve(__dirname, "..", "..");
    const gradle = fs.readFileSync(path.join(root, "android", "app", "build.gradle"), "utf8");
    expect(gradle).toContain("signingConfig signingConfigs.debug");

    const mediaRoot = path.join(root, "android", "app", "src", "main", "java", "com", "soundify", "app", "media");
    const chunked = fs.readFileSync(path.join(mediaRoot, "ChunkedDataSource.java"), "utf8");
    expect(chunked).toContain("INITIAL_SLICE_BYTES = 2048L * 1024L");

    const service = fs.readFileSync(path.join(mediaRoot, "SoundifyMediaService.java"), "utf8");
    expect(service).toContain("pendingInitialSeekMs");
    expect(service).toContain("buildLoadControl");
  });
});
