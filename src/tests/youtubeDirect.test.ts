import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearGlobalAccessCache,
  hasGlobalSearchPrivilege,
  isYouTubeDirectAvailable,
  normalizeYouTubeDirectItemToTrack,
  resolveYouTubeStreamDirect,
  searchYouTubeDirect,
  verifyGlobalSearchAccessFromServer,
} from "@/lib/youtubeDirect";
import type { User } from "@/lib/types";

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: "usr_1",
    username: "listener",
    email: "listener@soundify.local",
    displayName: "Listener",
    displayNameFa: "شنونده",
    role: "user",
    avatarColor: "#6366f1",
    isActive: true,
    canAccessGlobalSearch: false,
    ...overrides,
  };
}

describe("YouTube Direct On-Device Bridge & Server Access Gate", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    clearGlobalAccessCache();
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    vi.restoreAllMocks();
  });

  it("correctly evaluates global search privileges from server user payload", () => {
    expect(hasGlobalSearchPrivilege(null)).toBe(false);
    expect(hasGlobalSearchPrivilege(makeUser({ canAccessGlobalSearch: false, role: "user" }))).toBe(false);
    expect(hasGlobalSearchPrivilege(makeUser({ canAccessGlobalSearch: true }))).toBe(true);
    expect(hasGlobalSearchPrivilege(makeUser({ role: "admin" }))).toBe(true);
    expect(hasGlobalSearchPrivilege(makeUser({ isAdmin: true }))).toBe(true);
  });

  it("caches server access verification within TTL and refreshes when forced", async () => {
    const fetchMe = vi
      .fn()
      .mockResolvedValueOnce({ user: makeUser({ canAccessGlobalSearch: true }) })
      .mockResolvedValueOnce({ user: makeUser({ canAccessGlobalSearch: false }) });

    const first = await verifyGlobalSearchAccessFromServer(fetchMe);
    const second = await verifyGlobalSearchAccessFromServer(fetchMe);
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(fetchMe).toHaveBeenCalledTimes(1);

    const refreshed = await verifyGlobalSearchAccessFromServer(fetchMe, true);
    expect(refreshed).toBe(false);
    expect(fetchMe).toHaveBeenCalledTimes(2);
  });

  it("normalizes direct YouTube items to valid Track objects with canonical external fallback URL", () => {
    const track = normalizeYouTubeDirectItemToTrack({
      id: "ext-youtube-dQw4w9WgXcQ",
      videoId: "dQw4w9WgXcQ",
      title: "Sample Track",
      artistName: "Sample Artist",
      durationSec: 213,
      coverUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      pageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      source: "youtube",
    });

    expect(track.id).toBe("ext-youtube-dQw4w9WgXcQ");
    expect(track.source).toBe("youtube");
    expect(track.pageUrl).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(track.audioUrl).toContain("/api/stream/external");
    expect(track.durationSec).toBe(213);
  });

  it("returns null gracefully when native Capacitor YouTubeDirect plugin is unavailable", async () => {
    expect(isYouTubeDirectAvailable()).toBe(false);
    expect(await searchYouTubeDirect("test query", 10)).toBeNull();
    expect(await resolveYouTubeStreamDirect("dQw4w9WgXcQ")).toBeNull();
  });

  it("invokes Capacitor YouTubeDirect plugin search & resolveStream on Android native runtime", async () => {
    const mockSearch = vi.fn().mockResolvedValue({
      ok: true,
      results: [
        {
          id: "ext-youtube-abc12345678",
          videoId: "abc12345678",
          title: "Direct Track",
          artistName: "Direct Artist",
          durationSec: 195,
          coverUrl: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
          pageUrl: "https://www.youtube.com/watch?v=abc12345678",
          source: "youtube",
        },
      ],
    });
    const mockResolve = vi.fn().mockResolvedValue({
      ok: true,
      url: "https://rr3---sn-test.googlevideo.com/videoplayback?itag=140",
      mimeType: "audio/mp4",
      bitrate: 128000,
      contentLength: 3145728,
      durationSec: 195,
      userAgent: "YouTubeVR",
      title: "Direct Track",
      artist: "Direct Artist",
      coverUrl: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
    });

    (globalThis as { window?: unknown }).window = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          YouTubeDirect: {
            search: mockSearch,
            resolveStream: mockResolve,
          },
        },
      },
    };

    expect(isYouTubeDirectAvailable()).toBe(true);
    const tracks = await searchYouTubeDirect("Direct", 12);
    expect(tracks).not.toBeNull();
    expect(tracks?.length).toBe(1);
    expect(tracks?.[0].title).toBe("Direct Track");

    const stream = await resolveYouTubeStreamDirect("abc12345678");
    expect(stream?.url).toContain("googlevideo.com");
    expect(stream?.mimeType).toBe("audio/mp4");
  });
});
