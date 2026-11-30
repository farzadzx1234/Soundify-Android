import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearMotionArtworkCache,
  getMotionArtworkEnabled,
  lookupMotionArtwork,
  MOTION_ARTWORK_STORAGE_KEY,
  setMotionArtworkEnabled,
} from "@/lib/motionArtwork";
import type { Track } from "@/lib/types";

function makeTrack(id: string, title = "Blinding Lights", artistName = "The Weeknd"): Track {
  return {
    id,
    title,
    titleFa: title,
    artistId: "art-1",
    artistName,
    artistNameFa: artistName,
    artistAvatarColor: "#ef4444",
    album: "After Hours",
    albumFa: "After Hours",
    genre: "Pop",
    mood: "Energetic",
    durationSec: 200,
    audioUrl: "/api/tracks/t1/stream",
    coverUrl: "/covers/track-01.jpg",
    accentColor: "#ef4444",
    waveform: [],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 100,
    likesCount: 10,
    repostsCount: 1,
    likedByMe: false,
    repostedByMe: false,
    uploadedBy: "admin",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("Motion Artwork (Canvas) Lookup, LRU Cache & Settings Preference", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    clearMotionArtworkCache();
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    vi.restoreAllMocks();
  });

  it("defaults motion artwork to enabled and persists updates to localStorage", () => {
    const store = new Map<string, string>();
    const dispatchSpy = vi.fn();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
      dispatchEvent: dispatchSpy,
    };

    expect(getMotionArtworkEnabled()).toBe(true);
    setMotionArtworkEnabled(false);
    expect(store.get(MOTION_ARTWORK_STORAGE_KEY)).toBe("false");
    expect(getMotionArtworkEnabled()).toBe(false);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
  });

  it("caches both hits and misses in the LRU cache without duplicate native plugin calls", async () => {
    const lookupMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        found: true,
        url: "https://resources.tidal.com/videos/11/22/33/44/55/1280x1280.mp4",
        source: "tidal",
        isHls: false,
      })
      .mockResolvedValueOnce({ ok: true, found: false });

    (globalThis as { window?: unknown }).window = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          MotionArtwork: { lookup: lookupMock },
        },
      },
    };

    const hitTrack = makeTrack("tr-hit-1");
    const first = await lookupMotionArtwork(hitTrack);
    const second = await lookupMotionArtwork(hitTrack);
    expect(first.found).toBe(true);
    expect(first.url).toContain("resources.tidal.com/videos");
    expect(second.url).toBe(first.url);
    expect(lookupMock).toHaveBeenCalledTimes(1);

    const missTrack = makeTrack("tr-miss-2", "Rare Indie Song", "Unknown Singer");
    const miss1 = await lookupMotionArtwork(missTrack);
    const miss2 = await lookupMotionArtwork(missTrack);
    expect(miss1.found).toBe(false);
    expect(miss2.found).toBe(false);
    expect(lookupMock).toHaveBeenCalledTimes(2);
  });
});
