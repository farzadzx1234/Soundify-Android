import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addTrackToCustomPlaylist,
  clearCustomPlaylists,
  createCustomPlaylist,
  getCustomPlaylists,
  isCorruptedOrBlobCover,
  sanitizeStoredCoverUrl,
} from "../lib/customPlaylists";
import type { Track } from "../lib/types";

function createQuotaStorage(maxChars: number) {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => {
      if (val.length > maxChars) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      store.set(key, val);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

function makeDownloadedTrack(id: string, overrides: Partial<Track> = {}): Track {
  return {
    id,
    title: `Downloaded Track ${id}`,
    titleFa: `آهنگ دانلودی ${id}`,
    artistId: "artist-1",
    artistName: "Ceren Sagu",
    artistNameFa: "سرن ساگو",
    artistAvatarColor: "#10b981",
    album: "Soundify Offline",
    albumFa: "آفلاین ساندیفای",
    genre: "Pop",
    mood: "Chill",
    durationSec: 195,
    audioUrl: "content://media/external/audio/media/501",
    coverUrl: `data:image/jpeg;base64,${"A".repeat(80000)}`,
    accentColor: "#10b981",
    waveform: [0.1, 0.2, 0.3],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 0,
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    source: "youtube",
    ...overrides,
  };
}

describe("v1.2.21: Bidirectional VirtualizedRowList, Lag Removal & Downloaded Playlist Quota Fix", () => {
  beforeEach(() => {
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      localStorage: createQuotaStorage(100_000),
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
  });

  afterEach(() => {
    clearCustomPlaylists();
    vi.restoreAllMocks();
  });

  it("strips oversized base64 data:image covers so downloaded tracks always persist into playlists", () => {
    const hugeCover = `data:image/jpeg;base64,${"B".repeat(120_000)}`;
    expect(isCorruptedOrBlobCover("ext-youtube-abc12345678", hugeCover)).toBe(true);

    const dlYt = makeDownloadedTrack("ext-youtube-abc12345678", {
      pageUrl: "https://www.youtube.com/watch?v=abc12345678",
      coverUrl: hugeCover,
    });
    const sanitized = sanitizeStoredCoverUrl(dlYt);
    expect(sanitized.startsWith("data:")).toBe(false);
    expect(sanitized).toContain("abc12345678");

    const pl = createCustomPlaylist({ title: "Offline Favorites" });
    const res1 = addTrackToCustomPlaylist(pl.id, dlYt);
    const dl2 = makeDownloadedTrack("ext-soundcloud-998877", {
      title: "Second Downloaded",
      titleFa: "دومین دانلود",
      coverUrl: hugeCover,
      source: "soundcloud",
    });
    const res2 = addTrackToCustomPlaylist(pl.id, dl2);

    expect(res1.saved).toBe(true);
    expect(res1.added).toBe(true);
    expect(res2.saved).toBe(true);
    expect(res2.added).toBe(true);

    const persisted = getCustomPlaylists()[0];
    expect(persisted?.tracks.length).toBe(2);
    expect(persisted?.tracks.every((t) => !t.coverUrl.startsWith("data:"))).toBe(true);
  });

  it("reports alreadyExists cleanly instead of silently failing when re-adding an identical track", () => {
    const pl = createCustomPlaylist({ title: "Dedup Check" });
    const tr = makeDownloadedTrack("ext-youtube-dQw4w9WgXcQ", {
      coverUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    });
    const first = addTrackToCustomPlaylist(pl.id, tr);
    const second = addTrackToCustomPlaylist(pl.id, tr);
    expect(first.added).toBe(true);
    expect(first.saved).toBe(true);
    expect(second.added).toBe(false);
    expect(second.alreadyExists).toBe(true);
  });

  it("wires bidirectional VirtualizedRowList in Library and eliminates eager cover decoding in useDownloadedTracks", () => {
    const librarySrc = fs.readFileSync(path.resolve(__dirname, "../app/library/page.tsx"), "utf8");
    const dlMgrSrc = fs.readFileSync(path.resolve(__dirname, "../lib/downloadManager.ts"), "utf8");
    const virtSrc = fs.readFileSync(path.resolve(__dirname, "../components/VirtualizedRowList.tsx"), "utf8");

    expect(librarySrc).toContain("VirtualizedRowList");
    expect(librarySrc).toContain("customPlaylistTrackIds");
    expect(librarySrc).not.toContain("localVisibleCount");
    expect(virtSrc).toContain("translate3d(0, ${offsetY}px, 0)");
    expect(virtSrc).toContain("items.slice(startIdx, endIdx)");

    // Ensure useDownloadedTracks no longer eagerly runs getLocalDeviceCoverDataUrl across every track
    const hookStart = dlMgrSrc.indexOf("export function useDownloadedTracks()");
    const hookBody = dlMgrSrc.slice(hookStart, hookStart + 4500);
    expect(hookBody).not.toContain("getLocalDeviceCoverDataUrl");
  });
});
