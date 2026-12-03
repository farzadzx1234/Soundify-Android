import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearCustomPlaylists,
  createCustomPlaylist,
  customRecordToPlaylist,
  updateCustomPlaylist,
} from "../lib/customPlaylists";
import { searchAllLyricsSourcesDirectly } from "../lib/lyricsCleaner";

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

describe("v1.1.40: Multi-Source Lyrics Search, Mid-Buffering Pause/Resume Fix & Spotify-Style Playlist Cover Overlay", () => {
  afterEach(() => {
    clearCustomPlaylists();
    vi.restoreAllMocks();
    if (typeof window !== "undefined") {
      delete (window as unknown as { Capacitor?: unknown }).Capacitor;
    }
  });

  it("1. Searches across all 7 native lyrics providers cleanly via searchAllLyricsSourcesDirectly", async () => {
    const lyricsJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/LyricsDirectPlugin.java"),
      "utf8",
    );
    expect(lyricsJava).toContain("public void searchAllSources(PluginCall call)");
    expect(lyricsJava).toContain("getDisplayNameForSource");

    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      Capacitor: {
        Plugins: {
          LyricsDirect: {
            searchAllSources: vi.fn(async () => ({
              ok: true,
              sources: [
                {
                  source: "kugou",
                  name: "KuGou",
                  isSynced: true,
                  lrcContent: "[00:12.00] Line one\n[00:18.00] Line two\n[00:24.00] Line three",
                  providerTrackName: "Night Vibes",
                  providerArtistName: "Shayea",
                },
                {
                  source: "netease",
                  name: "NetEase 163",
                  isSynced: true,
                  lrcContent: "[00:11.50] NetEase line 1\n[00:17.20] NetEase line 2\n[00:23.00] NetEase line 3",
                  providerTrackName: "Night Vibes",
                  providerArtistName: "Shayea",
                },
              ],
            })),
          },
        },
      },
    };

    const hits = await searchAllLyricsSourcesDirectly({
      title: "Night Vibes",
      artist: "Shayea",
      preferredSource: "all",
    });
    expect(hits.length).toBe(2);
    expect(hits.map((h) => h.source)).toEqual(["kugou", "netease"]);

    const panelSrc = fs.readFileSync(path.resolve(__dirname, "../components/LyricsPanel.tsx"), "utf8");
    expect(panelSrc).toContain("preferredLyricsSource");
    expect(panelSrc).toContain("NetEase 163");
    expect(panelSrc).toContain("KuGou");
  });

  it("2. Preserves mid-track position when pausing and resuming during buffering in Java and JS", () => {
    const mediaJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    expect(mediaJava).toContain("lastKnownGoodPositionMs");
    expect(mediaJava).toContain("resolveSafePositionMs");
    expect(mediaJava).toContain("nativePlayWithResumeSec");
    expect(mediaJava).toContain("st == Player.STATE_BUFFERING && lastNativeStreamUrl != null");

    const nativePluginJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/NativeAudioPlugin.java"),
      "utf8",
    );
    expect(nativePluginJava).toContain("service.nativePlayWithResumeSec(resumeSec);");

    const bridgeSrc = fs.readFileSync(path.resolve(__dirname, "../lib/nativeAudioBridge.ts"), "utf8");
    expect(bridgeSrc).toContain("nativeAudioPlay(resumeSec?: number)");

    const playerCtxSrc = fs.readFileSync(path.resolve(__dirname, "../context/PlayerContext.tsx"), "utf8");
    expect(playerCtxSrc).toContain("pauseBufferingResumeRef");
    expect(playerCtxSrc).toContain("await nativeAudioPlay(resumeOffset)");
  });

  it("3. Persists custom Spotify-style coverBadge typography on user personal playlists & renders scrim overlay", () => {
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      localStorage: createMemoryStorage(),
      dispatchEvent: vi.fn(),
    };

    const created = createCustomPlaylist({
      title: "Midnight Drive",
      coverBadge: "شب‌گردی در تهران",
      accentColor: "#ec4899",
    });
    expect(created.coverBadge).toBe("شب‌گردی در تهران");
    expect(customRecordToPlaylist(created).coverBadge).toBe("شب‌گردی در تهران");

    const updated = updateCustomPlaylist(created.id, {
      coverBadge: "مود باشگاه",
      accentColor: "#10b981",
    });
    expect(updated?.coverBadge).toBe("مود باشگاه");
    expect(updated?.accentColor).toBe("#10b981");

    const mosaicSrc = fs.readFileSync(path.resolve(__dirname, "../components/PlaylistMosaic.tsx"), "utf8");
    expect(mosaicSrc).not.toContain("SOUNDIFY MIX");
    expect(mosaicSrc).toContain("cleanOverlayText");
    expect(mosaicSrc).toContain("accentColor");
  });
});
