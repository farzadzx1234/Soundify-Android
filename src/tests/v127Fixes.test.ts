import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { computeClipWindowForLines } from "@/lib/lyricStoryRenderer";
import type { Track } from "@/lib/types";

const mockGetTracks = vi.fn();
const mockSearchExternal = vi.fn();

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../lib/api")>("../lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      getTracks: (...args: unknown[]) => mockGetTracks(...args),
      searchExternal: (...args: unknown[]) => mockSearchExternal(...args),
    },
  };
});

vi.mock("../lib/youtubeDirect", async () => {
  const actual = await vi.importActual<typeof import("../lib/youtubeDirect")>("../lib/youtubeDirect");
  return {
    ...actual,
    isYouTubeDirectAvailable: () => false,
  };
});

import { buildSongRadioQueue } from "../lib/songRadio";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeTrack(partial: Partial<Track> & { id: string; title: string; artistName: string }): Track {
  return {
    titleFa: partial.title,
    artistId: "a1",
    artistNameFa: partial.artistName,
    artistAvatarColor: "#6366f1",
    album: "Album",
    albumFa: "Album",
    genre: "Persian Pop",
    mood: "Sad",
    durationSec: 200,
    audioUrl: `/api/tracks/${partial.id}/stream`,
    coverUrl: `/api/tracks/${partial.id}/cover`,
    accentColor: "#6366f1",
    waveform: [],
    hasLyrics: false,
    lyricsSource: "none",
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    playsCount: 0,
    ...partial,
  };
}

describe("Soundify v1.2.7 Regression & Bugfix Verification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("1. removes Replay story card generator/button while preserving Replay stats UI", () => {
    const replaySrc = readRepoFile("src/components/ReplayModal.tsx");
    expect(replaySrc).not.toContain("renderReplayCardPng");
    expect(replaySrc).not.toContain("handleShareCard");
    expect(replaySrc).not.toContain("ساخت و اشتراک کارت Replay");
    expect(replaySrc).toContain("getReplaySummary");
    expect(replaySrc).toContain("var(--sab,env(safe-area-inset-bottom,0px))");
  });

  it("2. expands Lyric Story clip window so final selected lyric line finishes completely before fade", () => {
    const win = computeClipWindowForLines(
      [
        { timeMs: 42_000, text: "خط اول" },
        { timeMs: 55_500, text: "آخرین خط که باید کامل بخونه" },
      ],
      15,
      200,
      61_000,
    );
    expect(win.startMs).toBe(41_650);
    // Must extend past 61,000ms + tail instead of cutting off at 41,650 + 15,000 = 56,650ms
    expect(win.startMs + win.durationMs).toBeGreaterThanOrEqual(61_450);

    const exporterSrc = readRepoFile("android/app/src/main/java/com/soundify/app/media/LyricVideoExporter.java");
    expect(exporterSrc).toContain("220L * TARGET_AUDIO_SAMPLE_RATE");
    expect(exporterSrc).toContain("endUs + 500_000L");
  });

  it("3. locks Song Radio to compatible genres and excludes unrelated styles from queue pool", async () => {
    const seed = makeTrack({
      id: "seed-1",
      title: "Behtar Az Mane",
      artistName: "Ali Yasini",
      genre: "Persian Pop",
      mood: "Sad",
    });

    mockGetTracks.mockResolvedValue({
      tracks: [
        seed,
        makeTrack({ id: "match-pop", title: "Ghalbam", artistName: "Mehrad", genre: "Persian Pop", mood: "Sad" }),
        makeTrack({ id: "bad-metal", title: "Master of Puppets", artistName: "Metallica", genre: "Heavy Metal", mood: "Energetic" }),
        makeTrack({ id: "bad-trad", title: "Tasniif", artistName: "Shajarian", genre: "Traditional", mood: "Sad" }),
      ],
    });
    mockSearchExternal.mockResolvedValue({ results: [] });

    const existingPool = [
      makeTrack({ id: "pool-rap", title: "Look At Me!", artistName: "XXXTENTACION", genre: "Hip-Hop", mood: "Aggressive" }),
      makeTrack({ id: "pool-same-artist", title: "Nafahmidam", artistName: "Ali Yasini", genre: "Pop", mood: "Sad" }),
    ];

    const radio = await buildSongRadioQueue(seed, existingPool, 15);
    const ids = radio.map((t) => t.id);
    expect(ids).toContain("match-pop");
    expect(ids).toContain("pool-same-artist");
    expect(ids).not.toContain("bad-metal");
    expect(ids).not.toContain("bad-trad");
    expect(ids).not.toContain("pool-rap");
  });

  it("4. enforces whispered-vocal AutoMix protection & LRC vocal tail delay in native engine", () => {
    const pcmSrc = readRepoFile("android/app/src/main/java/com/soundify/app/media/AutoMixPcmAnalyzer.java");
    expect(pcmSrc).toContain("0.0022");
    expect(pcmSrc).toContain("whisperScore");
    expect(pcmSrc).toContain("protectedOut");

    const svcSrc = readRepoFile("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(svcSrc).toContain("getLastSyncedVocalMsForActiveTrack");
    expect(svcSrc).toContain("whisperedVocalPresent");
    expect(svcSrc).toContain("buildUrlAwareDataSourceFactory");
  });

  it("5. fixes MotionArtwork CMAF byterange HLS support, Search all-provider fallback, and YouTube bridge discovery", () => {
    const motionSrc = readRepoFile("android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java");
    expect(motionSrc).toContain("downloadRangeUrlIntoStream");
    expect(motionSrc).toContain("types=songs,albums");
    expect(motionSrc).toContain("searchAppleMusicArtistViaAmpApi");

    const apiSrc = readRepoFile("src/lib/api.ts");
    expect(apiSrc).toContain('if (src === "all")');
    expect(apiSrc).toContain("fetchSourceBatch(qStr, src, lim)");

    const ytSrc = readRepoFile("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(ytSrc).toContain('"EgIQAQ=="');
    expect(ytSrc).toContain("getInvidiousHosts");
    expect(ytSrc).toContain("invalidateCachedUrl");
  });
});
