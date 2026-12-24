import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildWeeklyCrossPlatformMixes,
  createEmptyProfile,
  getIsoWeekKey,
} from "@/lib/listeningPersonalization";
import type { Track } from "@/lib/types";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

function makeTrack(id: string, title: string, artistName: string, genre = "Pop"): Track {
  return {
    id,
    title,
    titleFa: title,
    artistId: `a-${artistName.toLowerCase().replace(/\s+/g, "-")}`,
    artistName,
    artistNameFa: artistName,
    artistAvatarColor: "#6366f1",
    album: "Test Album",
    albumFa: "آلبوم تست",
    genre,
    mood: "Chill",
    durationSec: 200,
    audioUrl: `https://example.com/${id}.mp3`,
    coverUrl: `https://example.com/${id}.jpg`,
    accentColor: "#6366f1",
    waveform: [],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 100,
    likesCount: 10,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    createdAt: "2026-01-01T00:00:00Z",
  };
}

describe("Lyrics close radio flash fix, Explore weekly cross-platform mixes & smooth playlist sheet", () => {
  it("keeps the last panel header/body mounted during close transition so the Radio button never flashes on Lyrics open/close", () => {
    const npSrc = readRepoFile("src/liquidglass/LiquidGlassNowPlaying.tsx");

    expect(npSrc).toContain('const [lastPanelTab, setLastPanelTab] = useState<"lyrics" | "queue">(queueOpen ? "queue" : "lyrics");');
    expect(npSrc).toContain('const activePanelTab: "lyrics" | "queue" =');
    expect(npSrc).toContain('mobileTab === "lyrics" || mobileTab === "queue" ? mobileTab : lastPanelTab;');

    const panelStageStart = npSrc.indexOf('data-testid="mobile-panel-stage"');
    expect(panelStageStart).toBeGreaterThan(-1);
    const panelStageSlice = npSrc.slice(panelStageStart, panelStageStart + 13500);

    expect(panelStageSlice).toContain('{activePanelTab === "lyrics" ? (');
    expect(panelStageSlice).toContain('activePanelTab === "lyrics" ? (');
    expect(panelStageSlice).not.toContain('{mobileTab === "lyrics" ? (');
    expect(panelStageSlice).toContain("from-black/28 via-black/22 to-transparent");
  });

  it("renders weekly cross-platform personalized mixes on the Explore page from Spotify/YouTube/SoundCloud caches", () => {
    const exploreSrc = readRepoFile("src/app/explore/page.tsx");

    expect(exploreSrc).toContain("buildWeeklyCrossPlatformMixes");
    expect(exploreSrc).toContain("getCachedWeeklyCrossPlatformMixes");
    expect(exploreSrc).toContain("getAllCachedConnectedTracks");
    expect(exploreSrc).toContain("CONNECTED_ACCOUNTS_CHANGED_EVENT");
    expect(exploreSrc).toContain("React.useSyncExternalStore(subscribeToHydration");
    expect(exploreSrc).toContain("React.startTransition");
    expect(exploreSrc).toContain('data-testid="explore-personalized-mix-card"');
    expect(exploreSrc).toContain("بروزرسانی هفتگی");
    expect(exploreSrc).toContain("getPlaylistDetailHref(mixItem.id)");
  });

  it("builds deterministic weekly cross-platform mixes incorporating Spotify/YouTube/SoundCloud tracks and rotates on week change", () => {
    const extTracks = [
      makeTrack("ext-spotify-1", "Sp Song 1", "Spotify Artist", "Hip-Hop"),
      makeTrack("ext-spotify-2", "Sp Song 2", "Spotify Artist", "Hip-Hop"),
      makeTrack("ext-youtube-1", "YT Song 1", "YouTube Artist", "Pop"),
      makeTrack("ext-soundcloud-1", "SC Song 1", "SoundCloud Artist", "Electronic"),
    ];
    const catalogTracks = [
      makeTrack("cat-1", "Cat Song 1", "Local Artist", "Pop"),
      makeTrack("cat-2", "Cat Song 2", "Local Artist", "Rock"),
    ];
    const emptyProfile = createEmptyProfile();

    const weekA = buildWeeklyCrossPlatformMixes({
      catalogTracks,
      downloadedTracks: [],
      likedTracks: [],
      externalTracks: extTracks,
      externalSources: ["spotify", "youtube", "soundcloud"],
      lang: "fa",
      profileOverride: emptyProfile,
      weekKey: "2026-W51",
    });
    const weekARepeat = buildWeeklyCrossPlatformMixes({
      catalogTracks,
      downloadedTracks: [],
      likedTracks: [],
      externalTracks: extTracks,
      externalSources: ["spotify", "youtube", "soundcloud"],
      lang: "fa",
      profileOverride: emptyProfile,
      weekKey: "2026-W51",
    });
    const weekB = buildWeeklyCrossPlatformMixes({
      catalogTracks,
      downloadedTracks: [],
      likedTracks: [],
      externalTracks: extTracks,
      externalSources: ["spotify", "youtube", "soundcloud"],
      lang: "fa",
      profileOverride: emptyProfile,
      weekKey: "2026-W52",
    });

    expect(weekA.length).toBeGreaterThanOrEqual(3);
    expect(weekA.some((m) => m.id === "mix-weekly-external")).toBe(true);
    expect(weekA.some((m) => m.subtitleFa.includes("اسپاتیفای"))).toBe(true);
    expect(weekA.map((m) => m.tracks.map((t) => t.id))).toEqual(
      weekARepeat.map((m) => m.tracks.map((t) => t.id)),
    );
    expect(weekA.map((m) => m.tracks.map((t) => t.id)).join("|")).not.toEqual(
      weekB.map((m) => m.tracks.map((t) => t.id)).join("|"),
    );
    expect(getIsoWeekKey(new Date("2026-12-24T12:00:00Z"))).toMatch(/^\d{4}-W\d{2}$/);
  });

  it("hardens ConnectedPlaylistDetailModal scroll/close performance and applies Option A smoked glass", () => {
    const modalSrc = readRepoFile("src/components/ConnectedPlaylistDetailModal.tsx");
    const lgCss = readRepoFile("src/liquidglass/liquidGlass.css");

    expect(modalSrc).toContain("reportClosing: false");
    expect(modalSrc).not.toContain('contentVisibility: "auto"');
    expect(modalSrc).toContain("const accumulatedCovers: Record<string, string> = {};");
    expect(lgCss).toContain('[data-testid="connected-playlist-detail-modal"] > .sf-lg-sheet-surface');
    expect(lgCss).toContain("rgba(16, 18, 28, 0.78) 0%, rgba(10, 12, 20, 0.86) 100%");
    expect(lgCss).toContain("rgba(250, 251, 255, 0.82) 0%, rgba(238, 242, 250, 0.88) 100%");
    expect(lgCss).toContain("rgba(4, 6, 14, 0.52)");
    expect(lgCss).toContain("rgba(15, 23, 42, 0.34)");
  });
});
