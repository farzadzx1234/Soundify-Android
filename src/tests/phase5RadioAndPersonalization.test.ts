import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@/lib/types";
import { inferArtistStyleFamily } from "@/lib/artistResolver";
import {
  computeUserTasteProfile,
  pickPersonalizedHeroTrack,
  scoreTrackForUserTaste,
  type ListeningProfile,
} from "@/lib/listeningPersonalization";

const mockGetTracks = vi.fn();
const mockSearchExternal = vi.fn();

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      getTracks: (...args: unknown[]) => mockGetTracks(...args),
      searchExternal: (...args: unknown[]) => mockSearchExternal(...args),
    },
  };
});

vi.mock("@/lib/youtubeDirect", async () => {
  const actual = await vi.importActual<typeof import("@/lib/youtubeDirect")>("@/lib/youtubeDirect");
  return {
    ...actual,
    isYouTubeDirectAvailable: () => false,
  };
});

import { buildSongRadioQueue, classifyTrackStyleFamily } from "@/lib/songRadio";

function makeTrack(partial: Partial<Track> & { id: string; title: string; artistName: string }): Track {
  return {
    titleFa: partial.title,
    artistId: "a1",
    artistNameFa: partial.artistName,
    artistAvatarColor: "#6366f1",
    album: "Album",
    albumFa: "Album",
    genre: "",
    mood: "",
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

describe("Phase 5 — Style-accurate diverse radio & personalized recommendations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("infers artist style family accurately even when external track genre is empty", () => {
    expect(inferArtistStyleFamily("Shayea")).toBe("persian-rap");
    expect(inferArtistStyleFamily("Homayoun Shajarian")).toBe("persian-traditional");
    expect(inferArtistStyleFamily("Behnam Bani")).toBe("persian-pop");
    expect(inferArtistStyleFamily("Linkin Park")).toBe("rock");
    expect(inferArtistStyleFamily("J. Cole & Dr. Dre")).toBe("hiphop");
    expect(classifyTrackStyleFamily(makeTrack({ id: "t1", title: "Demo", artistName: "Ho3ein" }))).toBe("persian-rap");
  });

  it("keeps Persian rap radio style-accurate and diverse (no rock/traditional leaks, >= 6 distinct artists, no consecutive duplicates)", async () => {
    const seed = makeTrack({
      id: "seed-rap",
      title: "Khalse Track",
      artistName: "Shayea",
      source: "youtube",
    });

    const pool: Track[] = [
      makeTrack({ id: "r1", title: "Song 1", artistName: "Ho3ein" }),
      makeTrack({ id: "r2", title: "Song 2", artistName: "Ho3ein" }),
      makeTrack({ id: "r3", title: "Song 3", artistName: "Yas" }),
      makeTrack({ id: "r4", title: "Song 4", artistName: "Reza Pishro" }),
      makeTrack({ id: "r5", title: "Song 5", artistName: "Ali Sorena" }),
      makeTrack({ id: "r6", title: "Song 6", artistName: "Bahram" }),
      makeTrack({ id: "r7", title: "Song 7", artistName: "Hichkas" }),
      makeTrack({ id: "r8", title: "Song 8", artistName: "Putak" }),
      makeTrack({ id: "r9", title: "Song 9", artistName: "Fadaei" }),
      makeTrack({ id: "r10", title: "Song 10", artistName: "Dorcci" }),
      makeTrack({ id: "r11", title: "Song 11", artistName: "Mehrad Hidden" }),
      makeTrack({ id: "r12", title: "Song 12", artistName: "Sijal" }),
      // Wrong styles that must be rejected
      makeTrack({ id: "bad-rock", title: "Numb", artistName: "Linkin Park", genre: "Rock" }),
      makeTrack({ id: "bad-trad", title: "Avaz", artistName: "Homayoun Shajarian", genre: "Traditional" }),
    ];

    mockGetTracks.mockResolvedValue({ tracks: pool.slice(0, 6) });
    mockSearchExternal.mockResolvedValue({ results: pool.slice(6) });

    const q = await buildSongRadioQueue(seed, [], 10);
    const tail = q.slice(1);
    const ids = tail.map((t) => t.id);

    expect(ids).not.toContain("bad-rock");
    expect(ids).not.toContain("bad-trad");

    const distinctArtists = new Set(tail.map((t) => t.artistName.toLowerCase()));
    expect(distinctArtists.size).toBeGreaterThanOrEqual(6);

    for (let i = 1; i < q.length; i++) {
      expect(q[i].artistName.toLowerCase()).not.toBe(q[i - 1].artistName.toLowerCase());
    }
  });

  it("personalizes hero spotlight and scores tracks by logged-in user style & listening volume", () => {
    const profile: ListeningProfile = {
      tracks: {
        "rap-old": {
          trackId: "rap-old",
          title: "Old Rap",
          artistName: "Shayea",
          genre: "Rap",
          plays: 14,
          lastPlayedAt: Date.now(),
        },
      },
      artists: { shayea: 14 },
      genres: { rap: 14 },
      moods: {},
      totalListens: 14,
    };
    const taste = computeUserTasteProfile(profile);
    expect(taste.topStyle).toBe("persian-rap");

    const popChartHit = makeTrack({ id: "pop-hit", title: "Global Pop", artistName: "Taylor Swift", genre: "Pop", playsCount: 999999 });
    const freshRap = makeTrack({ id: "rap-new", title: "New Rap", artistName: "Ho3ein", genre: "Persian Rap", playsCount: 50 });

    expect(scoreTrackForUserTaste(freshRap, taste)).toBeGreaterThan(scoreTrackForUserTaste(popChartHit, taste));
    expect(pickPersonalizedHeroTrack([popChartHit, freshRap], taste, popChartHit)?.id).toBe("rap-new");
  });
});
