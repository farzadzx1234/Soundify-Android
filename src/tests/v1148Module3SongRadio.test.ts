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

import { buildSongRadioQueue } from "../lib/songRadio";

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
        makeTrack({ id: "t5", title: "Cruel Summer", artistName: "Taylor Swift", durationSec: 178, source: "youtube" }),
        makeTrack({ id: "t3-dup", title: "Style", artistName: "Taylor Swift", durationSec: 230, source: "youtube" }),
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
});
