import { describe, expect, it, vi, beforeEach } from "vitest";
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

import { buildSongRadioQueue, rememberRadioQueue } from "../lib/songRadio";

function makeTrack(partial: Partial<Track> & { id: string; title: string; artistName: string }): Track {
  return {
    titleFa: partial.title,
    artistId: "a1",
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

describe("Module 3: Start Song Radio queue builder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("builds a deduplicated radio queue excluding 1-hour mixes and slowed/remix mismatches", async () => {
    const seed = makeTrack({
      id: "ext-yt-seed",
      title: "Midnight Rain",
      artistName: "Taylor Swift",
      genre: "Pop",
      mood: "Night",
      source: "youtube",
    });

    mockGetTracks.mockResolvedValue({
      tracks: [
        seed,
        makeTrack({ id: "t2", title: "Midnight Rain (Slowed)", artistName: "Taylor Swift", durationSec: 215 }),
        makeTrack({ id: "t3", title: "Style", artistName: "Taylor Swift", durationSec: 230 }),
        makeTrack({ id: "t4", title: "1 Hour Study Mix", artistName: "Various", durationSec: 3600 }),
      ],
    });
    mockSearchExternal.mockResolvedValue({
      results: [
        makeTrack({
          id: "t5",
          title: "Cruel Summer",
          artistName: "Taylor Swift",
          durationSec: 178,
          source: "youtube",
          audioUrl: "/api/stream/external?id=t5",
        }),
        makeTrack({
          id: "t3-dup",
          title: "Style",
          artistName: "Taylor Swift",
          durationSec: 230,
          source: "youtube",
          audioUrl: "/api/stream/external?id=t3-dup",
        }),
      ],
    });

    const q = await buildSongRadioQueue(seed, [], 15);
    expect(q[0].id).toBe("ext-yt-seed");
    const ids = q.map((t) => t.id);
    expect(ids).toContain("t3");
    expect(ids).toContain("t5");
    expect(ids).not.toContain("t2");
    expect(ids).not.toContain("t4");
    // Identity deduplication prevents playing "Style" twice
    expect(ids.filter((id) => id === "t3" || id === "t3-dup").length).toBe(1);
  });

  it("keeps seven days of recommendations across sources, but separates listeners", async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    const clock = vi.spyOn(Date, "now");
    const day = 86400000;
    try {
      clock.mockReturnValue(10 * day);
      const seed = makeTrack({ id: "seed", title: "Billie Jean", artistName: "Michael Jackson" });
      const first = makeTrack({ id: "a", title: "Vogue", artistName: "Madonna" });
      const fresh = makeTrack({ id: "b", title: "Kiss", artistName: "Prince" });
      mockSearchExternal.mockResolvedValue({ results: [] });
      mockGetTracks.mockResolvedValue({ tracks: [first] });
      const station = await buildSongRadioQueue(seed, [], 18, "alice");
      expect(station.map(t => t.id)).toEqual(["seed", "a"]);
      rememberRadioQueue(station, "alice");
      clock.mockReturnValue(11 * day);
      mockGetTracks.mockResolvedValue({ tracks: [{ ...first, id: "another-provider" }, fresh] });
      const next = await buildSongRadioQueue(seed, [], 18, "alice");
      expect(next.map(t => t.id)).toEqual(["seed", "b"]);
      expect(await buildSongRadioQueue(seed, [], 18, "bob")).toHaveLength(3);
      rememberRadioQueue(next, "alice");
      expect(await buildSongRadioQueue(seed, [], 18, "alice")).toHaveLength(1);
      clock.mockReturnValue(17 * day);
      expect((await buildSongRadioQueue(seed, [], 18, "alice")).map(t => t.id)).toEqual(["seed", "another-provider"]);
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("rejects classic rock, electronic and unidentified tracks on a pop station", async () => {
    const seed = makeTrack({ id: "seed", title: "Billie Jean", artistName: "Michael Jackson" });
    mockSearchExternal.mockResolvedValue({ results: [] });
    mockGetTracks.mockResolvedValue({ tracks: [
      makeTrack({ id: "rock", title: "Hotel California", artistName: "Eagles", genre: "Rock" }),
      makeTrack({ id: "dance", title: "Rave", artistName: "Unknown Group", genre: "Techno" }),
      makeTrack({ id: "untagged", title: "Track", artistName: "Unknown Group", genre: "YouTube" }),
    ] });
    expect((await buildSongRadioQueue(seed)).map(t => t.id)).toEqual(["seed"]);
  });

  it("keeps classic rock separate and recognizes abbreviated part numbers", async () => {
    const seed = makeTrack({ id: "eagles", title: "Hotel California", artistName: "Eagles", genre: "Rock" });
    const wall = makeTrack({ id: "wall", title: "Another Brick in the Wall, Part 2", artistName: "Pink Floyd", genre: "Rock" });
    mockSearchExternal.mockResolvedValue({ results: [] });
    mockGetTracks.mockResolvedValue({ tracks: [
      wall,
      { ...wall, id: "alt", title: "Another Brick in the Wall, Pt. 2", titleFa: "" },
      makeTrack({ id: "metal", title: "Enter Sandman", artistName: "Metallica", genre: "Rock" }),
      makeTrack({ id: "grunge", title: "Smells Like Teen Spirit", artistName: "Nirvana", genre: "Rock" }),
      makeTrack({ id: "queen", title: "Under Pressure (Remastered 2011)", artistName: "Queen", genre: "Rock" }),
      makeTrack({ id: "queen-alt", title: "Under Pressure (feat. David Bowie)", artistName: "Queen", genre: "Rock" }),
    ] });
    expect((await buildSongRadioQueue(seed)).map(t => t.id).sort()).toEqual(["eagles", "queen", "wall"]);
  });
});
