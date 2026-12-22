import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  classifyArtistRelease,
  formatDiscographySummary,
  splitArtistDiscography,
} from "../lib/artistDiscography";
import {
  _resetDataSaverCacheForTests,
  DATA_SAVER_STORAGE_KEY,
  getDataSaverEnabled,
  setDataSaverEnabled,
  subscribeDataSaver,
} from "../lib/dataSaver";
import {
  buildFullBackupPayload,
  FOLLOWED_ARTISTS_STORAGE_KEY,
  restoreFullBackupJson,
} from "../lib/backupRestore";
import { buildLiveAutocompleteSuggestions } from "../lib/searchAutocomplete";
import type { Track } from "../lib/types";

function installMockWindow() {
  const store = new Map<string, string>();
  const target = new EventTarget();
  const mockLocalStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  const mockWindow = Object.assign(target, {
    localStorage: mockLocalStorage,
  });
  vi.stubGlobal("window", mockWindow);
  vi.stubGlobal("localStorage", mockLocalStorage);
  return mockWindow;
}

function makeTrack(overrides: Partial<Track>): Track {
  return {
    id: overrides.id || "t-1",
    title: overrides.title || "Track",
    titleFa: overrides.titleFa || "",
    artistName: overrides.artistName || "Artist",
    artistNameFa: overrides.artistNameFa || "",
    album: overrides.album || "",
    albumFa: overrides.albumFa || "",
    coverUrl: overrides.coverUrl || "",
    audioUrl: overrides.audioUrl || "",
    durationSec: overrides.durationSec ?? 210,
    ...overrides,
  } as Track;
}

describe("artistDiscography", () => {
  it("classifies albums vs singles/EPs accurately", () => {
    expect(classifyArtistRelease({ recordType: "album", title: "Tajrobeh Kon" })).toBe("album");
    expect(classifyArtistRelease({ recordType: "compilation", title: "Best Of" })).toBe("album");
    expect(classifyArtistRelease({ recordType: "single", title: "Hamishagi" })).toBe("single");
    expect(classifyArtistRelease({ recordType: "ep", title: "Mini" })).toBe("single");
    expect(classifyArtistRelease({ trackCount: 10 })).toBe("album");
    expect(classifyArtistRelease({ trackCount: 2 })).toBe("single");
    expect(classifyArtistRelease({ title: "Unknown" })).toBe("single");
  });

  it("splits and sorts albums and singles newest-first", () => {
    const { albums, singles } = splitArtistDiscography([
      { id: "a1", title: "Old Album", recordType: "album", releaseDate: "2010-05-01" },
      { id: "s1", title: "New Single", recordType: "single", releaseDate: "2025-02-01" },
      { id: "a2", title: "New Album", recordType: "album", releaseDate: "2022-09-10" },
      { id: "s2", title: "Old EP", recordType: "ep", releaseDate: "2018-01-01" },
    ]);
    expect(albums.map((a) => a.id)).toEqual(["a2", "a1"]);
    expect(singles.map((s) => s.id)).toEqual(["s1", "s2"]);
  });

  it("formats localized discography summary", () => {
    const tracks = [makeTrack({ durationSec: 180 }), makeTrack({ id: "t-2", durationSec: 240 })];
    expect(formatDiscographySummary(tracks, "fa")).toEqual({
      count: 2,
      totalMinutes: 7,
      label: "2 آهنگ · 7 دقیقه",
    });
    expect(formatDiscographySummary(tracks, "en")).toEqual({
      count: 2,
      totalMinutes: 7,
      label: "2 tracks · 7 min",
    });
  });
});

describe("dataSaver", () => {
  beforeEach(() => {
    installMockWindow();
    _resetDataSaverCacheForTests();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to false and persists toggle + notifies subscribers", () => {
    expect(getDataSaverEnabled()).toBe(false);
    const listener = vi.fn();
    const unsub = subscribeDataSaver(listener);

    setDataSaverEnabled(true);
    expect(getDataSaverEnabled()).toBe(true);
    expect(window.localStorage.getItem(DATA_SAVER_STORAGE_KEY)).toBe("1");
    expect(listener).toHaveBeenCalledTimes(1);

    setDataSaverEnabled(false);
    expect(getDataSaverEnabled()).toBe(false);
    expect(window.localStorage.getItem(DATA_SAVER_STORAGE_KEY)).toBe("0");
    expect(listener).toHaveBeenCalledTimes(2);
    unsub();
  });
});

describe("backupRestore", () => {
  beforeEach(() => {
    installMockWindow();
    _resetDataSaverCacheForTests();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds a secret-free backup payload and restores playlists/artists/prefs", () => {
    window.localStorage.setItem("soundify_token", "super-secret-token");
    window.localStorage.setItem(FOLLOWED_ARTISTS_STORAGE_KEY, JSON.stringify(["shadmehr aghili"]));
    setDataSaverEnabled(true);

    const payload = buildFullBackupPayload();
    expect(payload.schema).toBe("soundify.backup.v1");
    expect(JSON.stringify(payload)).not.toContain("super-secret-token");
    expect(payload.followedArtists).toEqual(["shadmehr aghili"]);
    expect(payload.preferences.dataSaver).toBe(true);

    window.localStorage.clear();
    _resetDataSaverCacheForTests();

    const restorePayload = {
      ...payload,
      playlists: [
        {
          id: "custom-pl-1",
          title: "Roadtrip",
          titleFa: "سفر",
          description: "",
          descriptionFa: "",
          accentColor: "#6366f1",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
          tracks: [makeTrack({ id: "trk-100", title: "Taghdir", artistName: "Shadmehr Aghili" })],
        },
      ],
      followedArtists: ["shadmehr aghili", "mohsen yeganeh"],
    };

    const res = restoreFullBackupJson(JSON.stringify(restorePayload));
    expect(res.ok).toBe(true);
    expect(res.playlistsImported).toBe(1);
    expect(res.followedRestored).toBe(2);
    expect(res.preferencesRestored).toBe(true);
    expect(getDataSaverEnabled()).toBe(true);
  });

  it("rejects malformed or empty backup JSON safely", () => {
    expect(restoreFullBackupJson("").ok).toBe(false);
    expect(restoreFullBackupJson("{bad json").ok).toBe(false);
    expect(restoreFullBackupJson(JSON.stringify({ random: 123 })).ok).toBe(false);
  });
});

describe("searchAutocomplete", () => {
  it("matches Finglish prefix queries to bilingual Persian/English artists", () => {
    const res = buildLiveAutocompleteSuggestions({
      query: "shadm",
      lang: "fa",
      canSearchPlaylists: true,
    });
    expect(res.some((r) => r.kind === "artist" && r.query === "Shadmehr Aghili")).toBe(true);
    expect(res.some((r) => r.kind === "playlist" && r.preferredExtKind === "playlists")).toBe(true);
  });

  it("matches Persian prefix queries and short Latin names cleanly", () => {
    const faRes = buildLiveAutocompleteSuggestions({ query: "شای", lang: "fa" });
    expect(faRes.some((r) => r.kind === "artist" && r.label.includes("شایع"))).toBe(true);

    const ebiRes = buildLiveAutocompleteSuggestions({ query: "ebi", lang: "fa" });
    expect(ebiRes.some((r) => r.kind === "artist" && r.query === "Ebi")).toBe(true);
  });

  it("includes matching recent searches & local catalog tracks and suppresses URLs", () => {
    const res = buildLiveAutocompleteSuggestions({
      query: "tagh",
      recentSearches: ["Taghdir Shadmehr"],
      catalogTracks: [
        makeTrack({
          id: "cat-1",
          title: "Taghdir",
          titleFa: "تقدیر",
          artistName: "Shadmehr Aghili",
        }),
      ],
      lang: "en",
    });
    expect(res.some((r) => r.kind === "recent" && r.label === "Taghdir Shadmehr")).toBe(true);
    expect(res.some((r) => r.kind === "track" && r.label === "Taghdir")).toBe(true);

    expect(
      buildLiveAutocompleteSuggestions({
        query: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      }),
    ).toEqual([]);
  });
});
