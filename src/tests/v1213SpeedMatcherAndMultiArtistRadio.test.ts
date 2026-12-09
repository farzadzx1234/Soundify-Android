import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isMatchingExternalFallback } from "@/lib/externalFallbackMatcher";
import { cleanTitleString } from "@/lib/lyricsCleaner";
import type { Track } from "@/lib/types";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

const mockGetTracks = vi.hoisted(() => vi.fn());
const mockSearchExternal = vi.hoisted(() => vi.fn());
const mockFetchTrackRadioDirect = vi.hoisted(() => vi.fn());
const mockSearchYouTubeArtistTracks = vi.hoisted(() => vi.fn());
const mockSearchYouTubeDirect = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getTracks: mockGetTracks,
      searchExternal: mockSearchExternal,
    },
  };
});

vi.mock("@/lib/youtubeDirect", () => ({
  isYouTubeDirectAvailable: () => true,
  fetchTrackRadioDirect: mockFetchTrackRadioDirect,
  searchYouTubeArtistTracks: mockSearchYouTubeArtistTracks,
  searchYouTubeDirect: mockSearchYouTubeDirect,
}));

import { buildSongRadioQueue } from "@/lib/songRadio";

function makeTrack(overrides: Partial<Track>): Track {
  return {
    id: overrides.id || "t-default",
    title: overrides.title || "Track",
    titleFa: overrides.titleFa || overrides.title || "Track",
    artistId: overrides.artistId || "a-default",
    artistName: overrides.artistName || "Artist",
    artistNameFa: overrides.artistNameFa || overrides.artistName || "Artist",
    artistAvatarColor: "#8B5CF6",
    album: overrides.album || "Album",
    albumFa: overrides.albumFa || "Album",
    genre: overrides.genre || "",
    mood: overrides.mood || "",
    durationSec: overrides.durationSec ?? 180,
    audioUrl: overrides.audioUrl ?? "",
    coverUrl: "/covers/track-01.jpg",
    accentColor: "#8B5CF6",
    waveform: [0.3, 0.5, 0.7],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 0,
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    uploadedBy: "external",
    createdAt: "2026-01-01T00:00:00.000Z",
    source: overrides.source || "deezer",
    pageUrl: overrides.pageUrl || `https://www.deezer.com/track/${overrides.id || "1"}`,
    ...overrides,
  };
}

describe("v1.2.13 Playback Speed, Multilingual Matcher & Multi-Artist Radio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetTracks.mockResolvedValue({ tracks: [] });
    mockSearchExternal.mockResolvedValue({ results: [] });
    mockSearchYouTubeArtistTracks.mockResolvedValue([]);
    mockSearchYouTubeDirect.mockResolvedValue([]);
  });

  it("1. strips zero-width chars and multilingual upload tags (Paroles, Letra, Testo, Officiel) for single-word titles like xénon", () => {
    expect(cleanTitleString("Wallace Cleaver - \u200b\u200bxénon (Paroles)")).toBe("Wallace Cleaver - xénon");

    expect(
      isMatchingExternalFallback(
        "xénon",
        "Wallace Cleaver",
        "Wallace Cleaver - \u200b\u200bxénon (Paroles)",
        "Paroles Françaises",
        179,
        179,
      ),
    ).toBe(true);

    expect(
      isMatchingExternalFallback(
        "Djadja",
        "Aya Nakamura",
        "Aya Nakamura - Djadja (Clip Officiel) [Traduction]",
        "Aya Nakamura",
        171,
        172,
      ),
    ).toBe(true);

    expect(
      isMatchingExternalFallback(
        "Tití Me Preguntó",
        "Bad Bunny",
        "Bad Bunny - Tití Me Preguntó (Letra Oficial)",
        "Bad Bunny",
        243,
        244,
      ),
    ).toBe(true);

    // Must still block remixes, slowed versions, fake channels, and large duration mismatches
    expect(
      isMatchingExternalFallback(
        "xénon",
        "Wallace Cleaver",
        "Wallace Cleaver - xénon [kingcsix remix]",
        "kingcsix",
        179,
        180,
      ),
    ).toBe(false);

    expect(
      isMatchingExternalFallback("Love Story", "Ali", "Love Story", "High Quality Audio", 200, 200),
    ).toBe(false);
  });

  it("2. builds diverse multi-artist same-style Radio queue and blocks unrelated genres even when seed genre is external/empty", async () => {
    const seed = makeTrack({
      id: "ext-deezer-2844913172",
      title: "xénon",
      artistName: "Wallace Cleaver",
      genre: "Deezer",
      durationSec: 179,
      source: "deezer",
      pageUrl: "https://www.deezer.com/track/2844913172",
    });

    mockFetchTrackRadioDirect.mockResolvedValue({
      inferredGenre: "Rap/Hip Hop",
      tracks: [
        makeTrack({ id: "ext-yt-1", title: "Paris", artistName: "Nono La Grinta", source: "youtube", genre: "Rap/Hip Hop" }),
        makeTrack({ id: "ext-yt-2", title: "1994", artistName: "Yvnnis", source: "youtube", genre: "Rap/Hip Hop" }),
        makeTrack({ id: "ext-dz-3", title: "Garçon", artistName: "Luther", source: "deezer", genre: "Rap/Hip Hop" }),
        makeTrack({ id: "ext-dz-4", title: "Merveille", artistName: "Wallace Cleaver", source: "deezer", genre: "Rap/Hip Hop" }),
        makeTrack({ id: "ext-dz-5", title: "plus rien n'est grave", artistName: "Wallace Cleaver", source: "deezer", genre: "Rap/Hip Hop" }),
        makeTrack({ id: "ext-dz-6", title: "de l'amour", artistName: "Wallace Cleaver", source: "deezer", genre: "Rap/Hip Hop" }),
        makeTrack({ id: "ext-yt-7", title: "Cœur", artistName: "BEN plg", source: "youtube", genre: "Rap/Hip Hop" }),
        makeTrack({ id: "ext-yt-8", title: "Nuit", artistName: "Siaka", source: "youtube", genre: "Rap/Hip Hop" }),
      ],
    });

    const unrelatedPool = [
      makeTrack({ id: "pool-metal", title: "Master of Puppets", artistName: "Metallica", genre: "Heavy Metal", source: "local" }),
      makeTrack({ id: "pool-classical", title: "Nocturne", artistName: "Chopin", genre: "Classical", source: "local" }),
    ];

    const queue = await buildSongRadioQueue(seed, unrelatedPool, 7);
    const ids = queue.map((t) => t.id);

    expect(ids[0]).toBe(seed.id);
    expect(ids).toContain("ext-yt-1");
    expect(ids).toContain("ext-yt-2");
    expect(ids).toContain("ext-dz-3");
    expect(ids).toContain("ext-yt-7");
    expect(ids).not.toContain("pool-metal");
    expect(ids).not.toContain("pool-classical");

    // Same seed artist is capped at <= 2 while diverse artists are available
    const wallaceCount = queue.slice(1).filter((t) => t.artistName === "Wallace Cleaver").length;
    expect(wallaceCount).toBeLessThanOrEqual(2);
    expect(new Set(queue.slice(1).map((t) => t.artistName)).size).toBeGreaterThanOrEqual(4);
  });

  it("3. enforces native speed optimizations, standby SW_VISITOR_POOL, smaller prebuffer, and multi-artist Radio bridge", () => {
    const pluginSrc = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(pluginSrc).toContain("SW_VISITOR_POOL");
    expect(pluginSrc).toContain("refillSwVisitorPool");
    expect(pluginSrc).toContain("skipProducerProbe");
    expect(pluginSrc).toContain("probePlayableUrl(streamUrl, effectiveUa, isHlsStream)");
    expect(pluginSrc).toContain("probePlayableUrl(stealth.url, stealth.userAgent, false, 0, true)");
    expect(pluginSrc).toContain("fetchTrackRadioDirect");
    expect(pluginSrc).toContain("playlistId\", \"RD\" + ytVid");
    expect(pluginSrc).toContain("api.deezer.com/artist/");

    const botGuardSrc = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeBotGuardEngine.java");
    expect(botGuardSrc).toContain("Math.min(3800L, (budgetMs * 2L) / 3L)");

    const mediaSrc = readRel("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(mediaSrc).toContain("FAST_START_FIRST_CHUNK_BYTES = 96L * 1024L");
    expect(mediaSrc).toContain("long firstLen = FAST_START_FIRST_CHUNK_BYTES;");
    expect(mediaSrc).toContain(".setReadTimeoutMs(60_000)");

    const playerSrc = readRel("src/context/PlayerContext.tsx");
    expect(playerSrc).toContain("Promise.allSettled([");
    expect(playerSrc).toContain("if (matchedYt.length === 0 && hasPersianScript)");
  });
});
