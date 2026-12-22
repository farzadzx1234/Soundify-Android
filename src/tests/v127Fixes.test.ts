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
      makeTrack({ id: "wrong-style", title: "Metal Live", artistName: "Ali Yasini", genre: "Heavy Metal" }),
      makeTrack({ id: "pool-rap", title: "Look At Me!", artistName: "XXXTENTACION", genre: "Hip-Hop", mood: "Aggressive" }),
      makeTrack({ id: "pool-same-artist", title: "Nafahmidam", artistName: "Ali Yasini", genre: "Pop", mood: "Sad" }),
    ];

    const radio = await buildSongRadioQueue(seed, existingPool, 15);
    const ids = radio.map((t) => t.id);
    expect(ids).toContain("match-pop");
    expect(ids).toContain("pool-same-artist");
    expect(ids).not.toContain("wrong-style");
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

  it("6. deduplicates cross-script Yas/یاس seed song Sefareshi/سفارشی while keeping peer Persian rap artists", async () => {
    const seed = makeTrack({
      id: "yt-yas-1",
      title: "Sefareshi",
      titleFa: "Sefareshi",
      artistName: "Yas",
      artistNameFa: "Yas",
      genre: "Persian Rap",
    });

    mockGetTracks.mockResolvedValue({
      tracks: [
        makeTrack({ id: "yt-yas-dup", title: "سفارشی", titleFa: "سفارشی", artistName: "یاس", artistNameFa: "یاس", genre: "Persian Rap" }),
        makeTrack({ id: "rap-shayea", title: "Ye Moghehayi", artistName: "Shayea", genre: "Persian Rap" }),
        makeTrack({ id: "rap-ho3ein", title: "Sobh Zohr Shab", artistName: "Ho3ein", genre: "Persian Rap" }),
      ],
    });
    mockSearchExternal.mockResolvedValue({ results: [] });

    const radio = await buildSongRadioQueue(seed, [], 15);
    const ids = radio.map((t) => t.id);
    expect(ids).not.toContain("yt-yas-dup");
    expect(ids).toContain("rap-shayea");
    expect(ids).toContain("rap-ho3ein");
  });

  it("7. isolates Ebi from Ebi Aali and EBIRAM while keeping Dariush and Moein", async () => {
    const seed = makeTrack({
      id: "ebi-khalij",
      title: "Khalij",
      artistName: "Ebi",
      artistNameFa: "ابی",
      genre: "Persian Pop",
    });

    mockGetTracks.mockResolvedValue({
      tracks: [
        makeTrack({ id: "bad-ebi-aali", title: "Sample", artistName: "Ebi Aali", genre: "unknown" }),
        makeTrack({ id: "bad-ebiram", title: "Another", artistName: "EBIRAM", genre: "unknown" }),
        makeTrack({ id: "good-dariush", title: "Yavare Hamisheh Momen", artistName: "Dariush", artistNameFa: "داریوش", genre: "Persian Pop" }),
        makeTrack({ id: "good-moein", title: "Isfahan", artistName: "Moein", artistNameFa: "معین", genre: "Persian Pop" }),
      ],
    });
    mockSearchExternal.mockResolvedValue({ results: [] });

    const radio = await buildSongRadioQueue(
      seed,
      [
        makeTrack({ id: "pool-ebi-aali", title: "Pool Sample", artistName: "Ebi Aali", genre: "unknown" }),
        makeTrack({ id: "pool-ebiram", title: "Pool Other", artistName: "EBIRAM", genre: "unknown" }),
      ],
      15,
    );
    const ids = radio.map((t) => t.id);
    expect(ids).toContain("good-dariush");
    expect(ids).toContain("good-moein");
    expect(ids).not.toContain("bad-ebi-aali");
    expect(ids).not.toContain("bad-ebiram");
    expect(ids).not.toContain("pool-ebi-aali");
    expect(ids).not.toContain("pool-ebiram");
  });

  it("8. blocks Turkish rap and Persian tracks from Michael Jackson radio while keeping Prince and Madonna", async () => {
    const seed = makeTrack({
      id: "mj-billie",
      title: "Billie Jean",
      titleFa: "Billie Jean",
      artistName: "Michael Jackson",
      artistNameFa: "Michael Jackson",
      genre: "Pop",
    });

    mockGetTracks.mockResolvedValue({
      tracks: [
        makeTrack({ id: "bad-tr-rap", title: "Havhavhav", titleFa: "Havhavhav", artistName: "Lvbel C5", artistNameFa: "Lvbel C5", genre: "Rap" }),
        makeTrack({ id: "bad-tr-script", title: "Aşk Şarkısı", titleFa: "Aşk Şarkısı", artistName: "Sanatçı", artistNameFa: "Sanatçı", genre: "Pop" }),
        makeTrack({ id: "bad-fa", title: "تقدیر", titleFa: "تقدیر", artistName: "شادمهر", artistNameFa: "شادمهر", genre: "Pop" }),
        makeTrack({ id: "good-prince", title: "Kiss", titleFa: "Kiss", artistName: "Prince", artistNameFa: "Prince", genre: "Pop" }),
        makeTrack({ id: "good-madonna", title: "Like a Virgin", titleFa: "Like a Virgin", artistName: "Madonna", artistNameFa: "Madonna", genre: "Pop" }),
      ],
    });
    mockSearchExternal.mockResolvedValue({ results: [] });

    const radio = await buildSongRadioQueue(seed, [], 15);
    const ids = radio.map((t) => t.id);
    expect(ids).toContain("good-prince");
    expect(ids).toContain("good-madonna");
    expect(ids).not.toContain("bad-tr-rap");
    expect(ids).not.toContain("bad-tr-script");
    expect(ids).not.toContain("bad-fa");
  });

  it("9. deduplicates Eagles Hotel California remaster variants while keeping Queen and Pink Floyd", async () => {
    const seed = makeTrack({
      id: "eagles-hc",
      title: "Hotel California",
      titleFa: "Hotel California",
      artistName: "Eagles",
      artistNameFa: "Eagles",
      genre: "Rock",
    });

    mockGetTracks.mockResolvedValue({
      tracks: [
        makeTrack({ id: "eagles-remaster-1", title: "Hotel California (2013 Remaster)", titleFa: "Hotel California (2013 Remaster)", artistName: "Eagles", artistNameFa: "Eagles", genre: "Rock" }),
        makeTrack({ id: "eagles-remaster-2", title: "Hotel California - Remastered", titleFa: "Hotel California - Remastered", artistName: "Eagles", artistNameFa: "Eagles", genre: "Rock" }),
        makeTrack({ id: "good-queen", title: "Bohemian Rhapsody", titleFa: "Bohemian Rhapsody", artistName: "Queen", artistNameFa: "Queen", genre: "Rock" }),
        makeTrack({ id: "good-floyd", title: "Wish You Were Here", titleFa: "Wish You Were Here", artistName: "Pink Floyd", artistNameFa: "Pink Floyd", genre: "Rock" }),
      ],
    });
    mockSearchExternal.mockResolvedValue({ results: [] });

    const radio = await buildSongRadioQueue(seed, [], 15);
    const ids = radio.map((t) => t.id);
    expect(ids).not.toContain("eagles-remaster-1");
    expect(ids).not.toContain("eagles-remaster-2");
    expect(ids).toContain("good-queen");
    expect(ids).toContain("good-floyd");
  });

  it("10. interleaves diverse Persian Pop artists with zero consecutive same-artist tracks for Ali Yasini", async () => {
    const seed = makeTrack({
      id: "yasini-seed",
      title: "Behtar Az Mane",
      artistName: "Ali Yasini",
      genre: "Persian Pop",
    });

    mockGetTracks.mockResolvedValue({
      tracks: [
        makeTrack({ id: "yasini-2", title: "Nafahmidam", artistName: "Ali Yasini", genre: "Persian Pop" }),
        makeTrack({ id: "yasini-3", title: "Nemitoonam", artistName: "Ali Yasini", genre: "Persian Pop" }),
        makeTrack({ id: "yasini-4", title: "Behtar Az Mane Live", artistName: "Ali Yasini", genre: "Persian Pop" }),
        makeTrack({ id: "bani-1", title: "Kojaye In Shahri", artistName: "Behnam Bani", genre: "Persian Pop" }),
        makeTrack({ id: "yeganeh-1", title: "Behet Ghol Midam", artistName: "Mohsen Yeganeh", genre: "Persian Pop" }),
        makeTrack({ id: "talischi-1", title: "Divooneh Doost Dashtani", artistName: "Alireza Talischi", genre: "Persian Pop" }),
        makeTrack({ id: "razavi-1", title: "Dastkhat", artistName: "Majid Razavi", genre: "Persian Pop" }),
      ],
    });
    mockSearchExternal.mockResolvedValue({ results: [] });

    const radio = await buildSongRadioQueue(seed, [], 15);
    const ids = radio.map((t) => t.id);
    expect(ids).toContain("bani-1");
    expect(ids).toContain("yeganeh-1");
    expect(ids).toContain("talischi-1");
    expect(ids).toContain("razavi-1");
    for (let i = 1; i < radio.length; i++) {
      expect(radio[i].artistName).not.toBe(radio[i - 1].artistName);
    }
    const seedArtistCount = radio.slice(1).filter((t) => t.artistName === "Ali Yasini").length;
    expect(seedArtistCount).toBeLessThanOrEqual(2);
  });

  it("11. prioritizes artist taxonomy over noisy Deezer genre tags so Shayea radio blocks Persian Pop", async () => {
    const seed = makeTrack({
      id: "shayea-pishe-to",
      title: "Shayea - Pishe To | Official Audio",
      titleFa: "Shayea - Pishe To | Official Audio",
      artistName: "Shayea",
      artistNameFa: "شایع",
      genre: "Pop",
    });

    mockGetTracks.mockResolvedValue({
      tracks: [
        makeTrack({ id: "bad-afshin", title: "Sheytoonak", artistName: "Afshin", genre: "Pop" }),
        makeTrack({ id: "bad-fataneh", title: "Bezarin Beram Man", artistName: "Fataneh", genre: "unknown" }),
        makeTrack({ id: "bad-razavi-mislabeled", title: "Mesle To", artistName: "Majid Razavi", genre: "Rap" }),
        makeTrack({ id: "good-hidden", title: "Bekhand", artistName: "Mehrad Hidden", genre: "unknown" }),
        makeTrack({ id: "good-mahyar", title: "Har Ki Mikhad Bere", artistName: "MahyaR", genre: "unknown" }),
      ],
    });
    mockSearchExternal.mockResolvedValue({ results: [] });

    const radio = await buildSongRadioQueue(seed, [], 15);
    const ids = radio.map((t) => t.id);
    expect(ids).toContain("good-hidden");
    expect(ids).toContain("good-mahyar");
    expect(ids).not.toContain("bad-afshin");
    expect(ids).not.toContain("bad-fataneh");
    expect(ids).not.toContain("bad-razavi-mislabeled");
  });
});
