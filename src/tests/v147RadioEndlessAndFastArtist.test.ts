import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { extractTrackReleaseInfo, sortExternalTracksByReleaseDate } from "../lib/externalSort";
import type { Track } from "../lib/types";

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

import {
  buildRadioContinuationTracks,
  buildSongRadioQueue,
  DEFAULT_RADIO_QUEUE_SIZE,
} from "../lib/songRadio";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeTrack(partial: Partial<Track> & { id: string; title: string; artistName: string }): Track {
  return {
    titleFa: partial.title,
    artistId: partial.artistName.toLowerCase().replace(/\s+/g, "-"),
    artistNameFa: partial.artistName,
    artistAvatarColor: "#6366f1",
    album: "Album",
    albumFa: "Album",
    genre: "Pop",
    mood: "Chill",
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

describe("v1.4.7 Radio >35 tracks, endless non-repeating continuation & fast newest-first artist sheet", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("defaults radio queue size to >= 40 and fills > 35 unique tracks when diverse artists exist", async () => {
    expect(DEFAULT_RADIO_QUEUE_SIZE).toBeGreaterThanOrEqual(40);
    const seed = makeTrack({ id: "seed", title: "Midnight Song", artistName: "Taylor Swift", genre: "Pop" });
    const artists = [
      "Dua Lipa", "Bruno Mars", "Billie Eilish", "Ariana Grande", "Ed Sheeran",
      "Shawn Mendes", "Harry Styles", "Katy Perry", "Justin Bieber", "Adele",
      "Sia", "Rihanna", "Lady Gaga", "Sam Smith",
    ];
    const pool: Track[] = [];
    for (let i = 0; i < artists.length; i++) {
      for (let j = 1; j <= 3; j++) {
        pool.push(makeTrack({
          id: `t-${i}-${j}`,
          title: `Hit ${i} Part ${j}`,
          artistName: artists[i],
          genre: "Pop",
        }));
      }
    }
    mockGetTracks.mockResolvedValue({ tracks: pool });
    mockSearchExternal.mockResolvedValue({ results: [] });

    const q = await buildSongRadioQueue(seed);
    expect(q[0].id).toBe("seed");
    expect(q.length).toBeGreaterThan(35);
    expect(new Set(q.map((t) => t.id)).size).toBe(q.length);
  });

  it("continues radio with fresh non-repeating tracks excluding current queue and seen tracks", async () => {
    const seed = makeTrack({ id: "seed", title: "Song A", artistName: "Dua Lipa", genre: "Pop" });
    const played = [
      makeTrack({ id: "p1", title: "One", artistName: "Bruno Mars", genre: "Pop" }),
      makeTrack({ id: "p2", title: "Two", artistName: "Adele", genre: "Pop" }),
    ];
    const freshPool = [
      ...played,
      makeTrack({ id: "f1", title: "Fresh One", artistName: "Sia", genre: "Pop" }),
      makeTrack({ id: "f2", title: "Fresh Two", artistName: "Billie Eilish", genre: "Pop" }),
      makeTrack({ id: "f3", title: "Fresh Three", artistName: "Ed Sheeran", genre: "Pop" }),
    ];
    mockGetTracks.mockResolvedValue({ tracks: freshPool });
    mockSearchExternal.mockResolvedValue({ results: [] });

    const added = await buildRadioContinuationTracks(seed, [seed, played[0]], [played[1]], 10);
    const ids = added.map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining(["f1", "f2", "f3"]));
    expect(ids).not.toContain("seed");
    expect(ids).not.toContain("p1");
    expect(ids).not.toContain("p2");
  });

  it("wires endless radio replenishment inside PlayerContext", () => {
    const src = read("src/context/PlayerContext.tsx");
    expect(src).toContain("DEFAULT_RADIO_QUEUE_SIZE");
    expect(src).toContain("radioSeedTrackRef");
    expect(src).toContain("radioSeenTracksRef");
    expect(src).toContain("replenishRadioQueueIfNeeded");
    expect(src).toContain("buildRadioContinuationTracks");
    expect(src).toContain("remaining <= 5");
  });

  it("parses SoundCloud slash timestamps and sorts tracks strictly newest to oldest", () => {
    const scTrack = makeTrack({
      id: "ext-sc-123",
      title: "SC Track",
      artistName: "Artist",
      source: "soundcloud",
      releaseDate: "2026/02/14 18:30:00 +0000",
    });
    const info = extractTrackReleaseInfo(scTrack);
    expect(info.source).toBe("metadata");
    expect(info.displayYear).toBe(2026);

    const oldTrack = makeTrack({ id: "old", title: "Old", artistName: "A", releaseDate: "2020-05-01" });
    const midTrack = makeTrack({ id: "mid", title: "Mid", artistName: "A", releaseDate: "2024-09-12" });
    const undated = makeTrack({ id: "undated", title: "Undated", artistName: "A" });
    const sorted = sortExternalTracksByReleaseDate([undated, oldTrack, scTrack, midTrack]);
    expect(sorted.map((t) => t.id)).toEqual(["ext-sc-123", "mid", "old", "undated"]);
  });

  it("parallelizes native YouTube artist search, Deezer related radio, and MotionArtwork portrait lookup without extra conn.disconnect()", () => {
    const ytJava = read("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(ytJava).toContain("YT_ARTIST_TRACKS_CACHE");
    expect(ytJava).toContain('extractTextField(vr.optJSONObject("publishedTimeText"))');
    expect(ytJava).toContain("deriveReleaseDateFromRelativeText(publishedText)");
    expect(ytJava).toContain("relJobs");
    expect((ytJava.match(/conn\.disconnect\(\)/g) ?? []).length).toBe(2);

    const motionJava = read("android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java");
    expect(motionJava).toContain("albumRelMap");
    expect(motionJava).toContain("appleTrackRelMap");
    expect(motionJava).toContain("Collections.sort(officialTracksList");
    expect(motionJava.indexOf("Future<?> portraitF")).toBeLessThan(motionJava.indexOf("Future<?> amSongsF"));

    const sheet = read("src/liquidglass/LiquidGlassArtistSheet.tsx");
    expect(sheet).toContain("isExactCalendarDate");
    expect(sheet).toContain("ytImmediatePromise");
    expect(sheet).toContain("albumDateMap");
    expect(sheet).toContain("isYouTubeDirectAvailable()");
  });
});
