import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  ApiError,
  getApiToken,
  getRefreshToken,
  setApiTokens,
} from "../lib/api";
import {
  clearGlobalAccessCache,
  hasPersistedGlobalAccess,
  seedGlobalSearchAccess,
  verifyGlobalSearchAccessFromServer,
} from "../lib/youtubeDirect";
import {
  clearVerifiedPlayableStreams,
  rememberVerifiedPlayableStream,
} from "../lib/verifiedStreamCache";
import {
  initializeDownloadManager,
  resetDownloadManagerState,
  startTrackDownload,
} from "../lib/downloadManager";
import { clearAllDownloadedTracks } from "../lib/offlineAudioStorage";
import type { Track, User } from "../lib/types";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: "usr_v128",
    username: "farzad",
    email: "farzad@soundify.app",
    displayName: "Farzad",
    displayNameFa: "فرزاد",
    role: "user",
    avatarColor: "#6366f1",
    isActive: true,
    canAccessGlobalSearch: true,
    ...overrides,
  };
}

describe("Soundify v1.2.8 Android Download Reliability & Zero-Backend Global Search", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    clearGlobalAccessCache();
    clearVerifiedPlayableStreams();
    resetDownloadManagerState();
    await clearAllDownloadedTracks();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    setApiTokens(null, null);
    clearGlobalAccessCache();
    clearVerifiedPlayableStreams();
    resetDownloadManagerState();
    await clearAllDownloadedTracks();
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    vi.restoreAllMocks();
  });

  it("1. keeps persisted global search access alive when backend returns 502/network error, while respecting explicit 403/false denial", async () => {
    const lsStore = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => lsStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          lsStore.set(k, v);
        },
        removeItem: (k: string) => {
          lsStore.delete(k);
        },
      },
    };

    seedGlobalSearchAccess(true, "usr_v128");
    expect(hasPersistedGlobalAccess()).toBe(true);

    const allowedDuringOutage = await verifyGlobalSearchAccessFromServer(
      async () => {
        throw new Error("HTTP 502 Bad Gateway");
      },
      true,
    );
    expect(allowedDuringOutage).toBe(true);

    await expect(
      verifyGlobalSearchAccessFromServer(
        async () => {
          throw new ApiError("Forbidden", 403, "GLOBAL_SEARCH_ACCESS_REQUIRED");
        },
        true,
      ),
    ).rejects.toThrow(/Forbidden/);

    const explicitFalse = await verifyGlobalSearchAccessFromServer(
      async () => ({ user: makeUser({ canAccessGlobalSearch: false }) }),
      true,
    );
    expect(explicitFalse).toBe(false);
    expect(hasPersistedGlobalAccess()).toBe(false);
  });

  it("2. executes Android native searchExternal purely on-device when backend is down and never calls /api/external/search even on null/empty providers", async () => {
    const lsStore = new Map<string, string>();
    const fetchUrls: string[] = [];

    const searchYouTubeMock = vi.fn().mockResolvedValue({
      ok: true,
      results: [
        {
          id: "ext-youtube-dQw4w9WgXcQ",
          videoId: "dQw4w9WgXcQ",
          title: "Never Gonna Give You Up",
          artistName: "Rick Astley",
          durationSec: 213,
          coverUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
          pageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          source: "youtube",
        },
      ],
    });
    const searchSoundCloudMock = vi.fn().mockResolvedValue({ ok: false, results: [] });
    const searchAppleDirectMock = vi.fn().mockResolvedValue({ ok: true, results: [] });
    const searchDeezerDirectMock = vi.fn().mockRejectedValue(new Error("Deezer timeout"));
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
        getItem: (k: string) => lsStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          lsStore.set(k, v);
        },
        removeItem: (k: string) => {
          lsStore.delete(k);
        },
      },
    };

    seedGlobalSearchAccess(true, "usr_v128");

    vi.spyOn(api, "me").mockRejectedValue(new Error("HTTP 502 Bad Gateway"));
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      fetchUrls.push(String(url));
      return new Response(JSON.stringify({ error: "Backend down" }), {
        status: 502,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const allRes = await api.searchExternal("Rick Astley", "all", 16, { forceRefresh: true });
    expect(allRes.results.length).toBe(1);
    expect(allRes.results[0].source).toBe("youtube");

    // Empty / failed single-provider calls must return [] cleanly on-device without hitting /api/external/search
    const emptyScRes = await api.searchExternal("Rick Astley", "soundcloud", 10);
    expect(emptyScRes.results).toEqual([]);
    const emptyDzRes = await api.searchExternal("Rick Astley", "deezer", 10);
    expect(emptyDzRes.results).toEqual([]);

    expect(fetchUrls.some((u) => u.includes("/api/external/search"))).toBe(false);
    expect(fetchUrls.some((u) => u.includes("/api/mobile/v1/soundcloud/search"))).toBe(false);
    expect(fetchUrls.some((u) => u.includes("/api/mobile/v1/deezer/search"))).toBe(false);
  });

  it("3. preserves auth tokens on backend 502/503 refresh failures and clears tokens only on 401/403", async () => {
    setApiTokens("expired-access-token", "valid-refresh-token");

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (String(url).includes("/auth/refresh")) {
        return new Response(JSON.stringify({ error: "Bad Gateway" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await expect(api.me()).rejects.toBeDefined();
    expect(getApiToken()).toBe("expired-access-token");
    expect(getRefreshToken()).toBe("valid-refresh-token");

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (String(url).includes("/auth/refresh")) {
        return new Response(JSON.stringify({ error: "Invalid refresh token" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await expect(api.me()).rejects.toBeDefined();
    expect(getApiToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
  });

  it("4. downloadManager prioritizes verified playable stream on Android native even when backend is unreachable", async () => {
    const lsStore = new Map<string, string>();
    const downloadAudioDirectMock = vi.fn().mockResolvedValue({
      success: true,
      uri: "content://media/external/audio/media/999",
      privateUri: "file:///data/user/0/com.soundify.app/files/soundify_offline/ext-spotify-v128.m4a",
      sizeBytes: 3_200_000,
      durationSec: 198,
    });
    const resolveYouTubeMock = vi.fn().mockResolvedValue({ ok: false });

    (globalThis as { window?: unknown }).window = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          YouTubeDirect: {
            search: vi.fn().mockResolvedValue({ ok: true, results: [] }),
            resolveStream: resolveYouTubeMock,
          },
          MediaStorePlugin: {
            downloadAudioDirect: downloadAudioDirectMock,
            listDeviceSoundifyAudio: vi.fn().mockResolvedValue({ files: [] }),
          },
        },
      },
      localStorage: {
        getItem: (k: string) => lsStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          lsStore.set(k, v);
        },
        removeItem: (k: string) => {
          lsStore.delete(k);
        },
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };

    await initializeDownloadManager(true);
    seedGlobalSearchAccess(true, "usr_v128");

    const sampleSpotifyTrack: Track = {
      id: "ext-spotify-v128",
      title: "Midnight City",
      titleFa: "شهر نیمه‌شب",
      artistId: "art-m83",
      artistName: "M83",
      artistNameFa: "M83",
      artistAvatarColor: "#1DB954",
      album: "Spotify",
      albumFa: "اسپاتیفای",
      genre: "Synthpop",
      mood: "Energetic",
      durationSec: 210,
      audioUrl: "/api/stream/external?id=ext-spotify-v128",
      coverUrl: "https://i.scdn.co/image/testcover",
      accentColor: "#1DB954",
      waveform: [],
      hasLyrics: false,
      lyricsSource: "none",
      playsCount: 0,
      likesCount: 0,
      repostsCount: 0,
      likedByMe: false,
      repostedByMe: false,
      source: "spotify",
      pageUrl: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
      createdAt: "2026-12-06T00:00:00Z",
    };

    rememberVerifiedPlayableStream(sampleSpotifyTrack.id, {
      url: "https://cf-hls-media.sndcdn.com/playlist/verified-track.m3u8",
      userAgent: "SoundCloud-Custom-UA",
      mimeType: "application/x-mpegURL",
      protocol: "hls",
      durationSec: 198,
    });

    // Simulate backend down for all /api/* requests
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("Backend offline")) as unknown as typeof fetch;

    const ok = await startTrackDownload(sampleSpotifyTrack);
    expect(ok).toBe(true);
    expect(downloadAudioDirectMock).toHaveBeenCalledTimes(1);
    expect(downloadAudioDirectMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://cf-hls-media.sndcdn.com/playlist/verified-track.m3u8",
        userAgent: "SoundCloud-Custom-UA",
      }),
    );
    expect(resolveYouTubeMock).not.toHaveBeenCalled();
  });

  it("5. hardens MediaStorePlugin.java (Range/clen/plain-GET fallback, TS PID demuxer, backend-only cover auth) and PlayerContext verified stream caching", () => {
    const msJava = readRepoFile("android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java");
    expect(msJava).toContain('contains("range=")');
    expect(msJava).toContain('getQueryParameter("clen")');
    expect(msJava).toContain("fallbackToPlainGet");
    expect(msJava).toContain("nonAudioPids");
    expect(msJava).toContain("YouTubeDirectPlugin.isSoundifyBackendUrl(urlStr)");

    const playerSrc = readRepoFile("src/context/PlayerContext.tsx");
    expect(playerSrc).toContain("hasPersistedGlobalAccess()");
    expect(playerSrc).toContain("rememberVerifiedPlayableStream(curr.id");
    expect(playerSrc).toContain("rememberVerifiedPlayableStream(rescuedTrack.id");
  });
});
