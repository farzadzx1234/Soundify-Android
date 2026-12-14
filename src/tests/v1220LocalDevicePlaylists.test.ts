import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addTrackToCustomPlaylist,
  adoptCloudPlaylistWithTrack,
  clearCustomPlaylists,
  createCustomPlaylist,
  getCustomPlaylists,
  sanitizeStoredCoverUrl,
} from "../lib/customPlaylists";
import { areTracksSameIdentity, isDeviceLocalOnlyTrack } from "../lib/trackIdentity";
import type { Playlist, Track } from "../lib/types";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => {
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

function makeDeviceTrack(mediaId: string, overrides: Partial<Track> = {}): Track {
  return {
    id: `device-audio-${mediaId}`,
    title: "My Phone Song",
    titleFa: "آهنگ گوشی",
    artistId: "local-unknown-artist",
    artistName: "Unknown Artist",
    artistNameFa: "هنرمند ناشناس",
    artistAvatarColor: "#10b981",
    album: "Local Music",
    albumFa: "آهنگ‌های دستگاه",
    genre: "Local",
    mood: "Device",
    durationSec: 210,
    audioUrl: `content://media/external/audio/media/${mediaId}`,
    coverUrl: `content://media/external/audio/albumart/${mediaId}`,
    accentColor: "#10b981",
    waveform: [],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 0,
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    uploadedBy: "device",
    ...overrides,
  };
}

describe("v1.2.20: Adding Local Android Phone Songs to Custom and Cloud Playlists", () => {
  beforeEach(() => {
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      localStorage: createMemoryStorage(),
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
  });

  afterEach(() => {
    clearCustomPlaylists();
    vi.restoreAllMocks();
  });

  it("identifies phone MediaStore and local tracks accurately without flagging catalog/external tracks", () => {
    expect(isDeviceLocalOnlyTrack(makeDeviceTrack("101"))).toBe(true);
    expect(isDeviceLocalOnlyTrack({ id: "web-local-song.mp3-1024-0", audioUrl: "blob:https://localhost/1" })).toBe(true);
    expect(isDeviceLocalOnlyTrack({ id: "track-01", audioUrl: "file:///data/user/0/track-01.mp3" })).toBe(false);
    expect(isDeviceLocalOnlyTrack({ id: "ext-youtube-dQw4w9WgXcQ", audioUrl: "/api/stream/external?id=x" })).toBe(false);
  });

  it("keeps distinct device-audio MediaStore tracks separate even when tags share generic metadata", () => {
    const a = makeDeviceTrack("5001", { title: "Voice Note", artistName: "Unknown Artist" });
    const b = makeDeviceTrack("5002", { title: "Voice Note", artistName: "Unknown Artist" });
    expect(areTracksSameIdentity(a, a)).toBe(true);
    expect(areTracksSameIdentity(a, b)).toBe(false);
  });

  it("adds phone songs to custom playlists without rewriting covers to 404 server URLs", () => {
    const phoneTrackNoArt = makeDeviceTrack("777", { coverUrl: "" });
    expect(sanitizeStoredCoverUrl(phoneTrackNoArt)).toBe("/images/logo-icon.png");

    const phoneTrackContentArt = makeDeviceTrack("888");
    const pl = createCustomPlaylist({ title: "Car Mix" });
    const res1 = addTrackToCustomPlaylist(pl.id, phoneTrackContentArt);
    const res2 = addTrackToCustomPlaylist(pl.id, phoneTrackNoArt);

    expect(res1.added).toBe(true);
    expect(res2.added).toBe(true);
    expect(res2.playlist?.tracks.length).toBe(2);
    expect(res2.playlist?.tracks[0]?.audioUrl).toBe("content://media/external/audio/media/888");
  });

  it("adopts a cloud playlist seamlessly when adding a local phone song instead of failing with 404", () => {
    const cloudPl: Playlist = {
      id: "pl-cloud-99",
      title: "Road Trip",
      titleFa: "سفر جاده‌ای",
      description: "Cloud playlist",
      descriptionFa: "",
      ownerId: "user-1",
      isFeatured: false,
      accentColor: "#0ea5e9",
      trackCount: 1,
      coverUrls: ["/covers/track-01.jpg"],
    };
    const serverTrack = makeDeviceTrack("unused", {
      id: "track-01",
      title: "Cloud Song",
      titleFa: "آهنگ ابری",
      artistId: "artist-1",
      artistName: "Artist 1",
      artistNameFa: "هنرمند ۱",
      album: "Album",
      audioUrl: "/api/tracks/track-01/stream",
      coverUrl: "/covers/track-01.jpg",
      uploadedBy: "admin",
    });
    const phoneSong1 = makeDeviceTrack("901", { title: "Local Tehran" });
    const phoneSong2 = makeDeviceTrack("902", { title: "Local Rasht" });

    const adopted = adoptCloudPlaylistWithTrack(cloudPl, [serverTrack], phoneSong1);
    expect(adopted.cloudPlaylistId).toBe("pl-cloud-99");
    expect(adopted.tracks.map((t) => t.id)).toEqual(["track-01", "device-audio-901"]);

    const adoptedAgain = adoptCloudPlaylistWithTrack(cloudPl, [serverTrack], phoneSong2);
    expect(adoptedAgain.id).toBe(adopted.id);
    expect(adoptedAgain.tracks.map((t) => t.id)).toEqual(["track-01", "device-audio-901", "device-audio-902"]);
    expect(getCustomPlaylists().length).toBe(1);
  });

  it("exposes Add to Playlist action directly on My Songs local phone tracks in Library", () => {
    const librarySrc = fs.readFileSync(path.resolve(__dirname, "../app/library/page.tsx"), "utf8");
    const pickerSrc = fs.readFileSync(path.resolve(__dirname, "../components/PlaylistPickerSheet.tsx"), "utf8");
    expect(librarySrc).toContain("openPlaylistPicker(tr)");
    expect(librarySrc).toContain("audioUri={tr.audioUrl}");
    expect(pickerSrc).toContain("adoptCloudPlaylistWithTrack");
    expect(pickerSrc).toContain("isDeviceLocalOnlyTrack(targetTrack)");
  });
});
