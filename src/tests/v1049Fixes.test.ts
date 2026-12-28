import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { formatPlaylistTotalDuration } from "@/lib/lrc";
import { customRecordToPlaylist } from "@/lib/customPlaylists";
import { api, setApiTokens } from "@/lib/api";

describe("Soundify Android v1.0.49 Core Fixes & Features", () => {
  beforeEach(() => {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.clear();
    }
  });

  it("formats playlist total durations in Persian and English accurately", () => {
    expect(formatPlaylistTotalDuration(0, "fa")).toBe("");
    expect(formatPlaylistTotalDuration(45, "en")).toBe("45 sec");
    expect(formatPlaylistTotalDuration(185, "en")).toBe("3 min");
    expect(formatPlaylistTotalDuration(185, "fa")).toBe("۳ دقیقه");
    expect(formatPlaylistTotalDuration(4320, "en")).toBe("1h 12m");
    expect(formatPlaylistTotalDuration(4320, "fa")).toBe("۱ ساعت و ۱۲ دقیقه");
  });

  it("computes totalDurationSec on custom playlists", () => {
    const pl = customRecordToPlaylist({
      id: "cpl-test",
      title: "Road Trip",
      titleFa: "سفر",
      description: "",
      descriptionFa: "",
      accentColor: "#6366f1",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      tracks: [
        {
          id: "t1",
          title: "One",
          titleFa: "یک",
          artistId: "a1",
          artistName: "Artist",
          artistNameFa: "خواننده",
          artistAvatarColor: "#000",
          album: "A",
          albumFa: "آ",
          genre: "Pop",
          mood: "Chill",
          durationSec: 180,
          audioUrl: "/a.mp3",
          coverUrl: "/c.jpg",
          accentColor: "#6366f1",
          waveform: [],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
        },
        {
          id: "t2",
          title: "Two",
          titleFa: "دو",
          artistId: "a1",
          artistName: "Artist",
          artistNameFa: "خواننده",
          artistAvatarColor: "#000",
          album: "A",
          albumFa: "آ",
          genre: "Pop",
          mood: "Chill",
          durationSec: 210,
          audioUrl: "/b.mp3",
          coverUrl: "/d.jpg",
          accentColor: "#6366f1",
          waveform: [],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
        },
      ],
    });
    expect(pl.trackCount).toBe(2);
    expect(pl.totalDurationSec).toBe(390);
  });

  it("searches cached live catalog tracks locally when backend request fails", async () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
    };
    (globalThis as Record<string, unknown>).window = {
      localStorage: mockStorage,
      location: { origin: "https://localhost" },
    };

    mockStorage.setItem(
      "soundify_catalog_swr_v1:tracks",
      JSON.stringify({
        ts: Date.now(),
        data: [
          {
            id: "cached-custom-1",
            title: "Kuskun",
            titleFa: "کوسکون",
            artistId: "a-tr",
            artistName: "BLOK3",
            artistNameFa: "بلوک۳",
            artistAvatarColor: "#111",
            album: "Single",
            albumFa: "تک",
            genre: "Rap",
            mood: "Deep",
            durationSec: 195,
            audioUrl: "/api/tracks/cached-custom-1/stream",
            coverUrl: "/api/tracks/cached-custom-1/cover",
            accentColor: "#10b981",
            waveform: [],
            hasLyrics: false,
            lyricsSource: "none",
            playsCount: 5,
            likesCount: 0,
            repostsCount: 0,
            likedByMe: false,
            repostedByMe: false,
          },
        ],
      }),
    );

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    setApiTokens("test_v1049_token", null);
    try {
      const res = await api.getTracks({ q: "blok3 kuskun" });
      expect(res.tracks).toHaveLength(1);
      expect(res.tracks[0].id).toBe("cached-custom-1");
    } finally {
      globalThis.fetch = origFetch;
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });

  it("includes native lockscreen skip handlers, chunked ID3 export, and Android Auto browse service", () => {
    const manifest = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    expect(manifest).toContain("SoundifyAutoBrowseService");
    expect(manifest).toContain("android.media.browse.MediaBrowserService");
    expect(manifest).toContain("com.google.android.gms.car.application");

    const tagger = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/Mp3Id3Tagger.java"),
      "utf8",
    );
    expect(tagger).toContain("writeId3v23ToFile");
    expect(tagger).toContain("APIC");
    expect(tagger).toContain("USLT");

    const plugin = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java"),
      "utf8",
    );
    expect(plugin).toContain("beginAudioUpload");
    expect(plugin).toContain("appendAudioChunk");
    expect(plugin).toContain("finishAudioUpload");

    const service = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    expect(service).toContain("nativeSkipNextFromServiceOnMainThread");
    expect(service).toContain("nativeSkipPrevFromServiceOnMainThread");
    expect(service).toContain("setCarLyricLine");

    const playerCtx = fs.readFileSync(
      path.resolve(__dirname, "../../src/context/PlayerContext.tsx"),
      "utf8",
    );
    expect(playerCtx).toContain("REPEAT_MODE_STORAGE_KEY");
    expect(playerCtx).toContain("persistRepeatMode");
    expect(playerCtx).toContain("updateAndroidCarLyric");
  });
});
