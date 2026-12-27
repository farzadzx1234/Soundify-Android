import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "../lib/types";

const mockGetTracks = vi.fn();
const mockSearchExternal = vi.fn();
const mockFetchTrackRadioDirect = vi.fn();
const mockSearchYouTubeArtistTracks = vi.fn();
const mockSearchYouTubeDirect = vi.fn();
const mockIsYouTubeDirectAvailable = vi.fn(() => true);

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
    isYouTubeDirectAvailable: () => mockIsYouTubeDirectAvailable(),
    fetchTrackRadioDirect: (...args: unknown[]) => mockFetchTrackRadioDirect(...args),
    searchYouTubeArtistTracks: (...args: unknown[]) => mockSearchYouTubeArtistTracks(...args),
    searchYouTubeDirect: (...args: unknown[]) => mockSearchYouTubeDirect(...args),
  };
});

import { buildSongRadioQueue, classifyTrackStyleFamily } from "../lib/songRadio";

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

describe("v1.4.9 translucent pagination, symmetric rims, monochrome queue pills, diverse radio & YouTube captions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsYouTubeDirectAvailable.mockReturnValue(true);
    mockGetTracks.mockResolvedValue({ tracks: [] });
    mockSearchExternal.mockResolvedValue({ results: [] });
    mockFetchTrackRadioDirect.mockResolvedValue({ ok: true, inferredGenre: "", tracks: [] });
    mockSearchYouTubeArtistTracks.mockResolvedValue([]);
    mockSearchYouTubeDirect.mockResolvedValue([]);
  });

  it("uses frosted translucent pagination glass on Home without touching blur-free sf-lg-static-pill", () => {
    const home = read("src/app/page.tsx");
    const css = read("src/liquidglass/liquidGlass.css");
    expect(home).toContain("sf-lg-pagination-glass inline-flex items-center gap-1 rounded-full p-1");
    expect(css).toContain(".sf-lg-pagination-glass");
    const pagIdx = css.indexOf(".sf-lg-pagination-glass {");
    expect(pagIdx).toBeGreaterThan(-1);
    const pagBlock = css.slice(pagIdx, pagIdx + 520);
    expect(pagBlock).toContain("backdrop-filter: blur(20px) saturate(1.4) brightness(1.06)");
    expect(pagBlock).toContain("-webkit-backdrop-filter: blur(20px) saturate(1.4) brightness(1.06)");

    const staticIdx = css.indexOf(".sf-lg-static-pill {");
    const staticBlock = css.slice(staticIdx, staticIdx + 320);
    expect(staticBlock).not.toContain("backdrop-filter");
  });

  it("removes asymmetric top-left white corner glare from bottom sheet rims and backgrounds", () => {
    const css = read("src/liquidglass/liquidGlass.css");
    expect(css).not.toContain("ellipse 118px 70px at 18px 0, #fff");
    expect(css).not.toContain("ellipse 150px 90px at 14px 0");
    expect(css).toContain("ellipse 68% 18px at 50% 0, rgba(255, 255, 255, 0.28)");
    expect(css).toContain("ellipse 68% 18px at 50% 0, rgba(255, 255, 255, 0.92)");
  });

  it("removes queue dark backdrop gradient, switches mode pills to crisp monochrome white, and wires animated radio rebuild pill", () => {
    const np = read("src/liquidglass/LiquidGlassNowPlaying.tsx");
    const css = read("src/liquidglass/liquidGlass.css");
    const ctx = read("src/context/PlayerContext.tsx");

    expect(np).not.toContain("from-black/28 via-black/22 to-transparent");
    expect(np).not.toContain("bg-emerald-400/24");
    expect(np.match(/bg-white text-slate-950 ring-1 ring-white\/80/g)?.length).toBe(3);

    expect(np).toContain('data-testid="radio-active-split-pill"');
    expect(np).toContain('data-testid="radio-active-divider"');
    expect(np).toContain('data-testid="radio-rebuild-btn"');
    expect(np).toContain('data-testid="radio-rebuild-hint"');
    expect(np).toContain("بازسازی رادیو");
    expect(np).toContain("forceRebuild: true");
    expect(np).toContain("ArrowsClockwiseIcon");

    expect(css).toContain(".sf-radio-split-in");
    expect(css).toContain(".sf-radio-rebuild-label");
    expect(ctx).toContain("options?: { forceRebuild?: boolean }");
  });

  it("classifies HesamTiem as persian-rap and returns diverse artists instead of only HesamTiem/Big Shaggy", async () => {
    const seed = makeTrack({
      id: "ext-youtube-joft6",
      title: "Joft 6",
      artistName: "HesamTiem",
      source: "youtube",
    });
    expect(classifyTrackStyleFamily(seed)).toBe("persian-rap");

    mockFetchTrackRadioDirect.mockResolvedValue({
      ok: true,
      inferredGenre: "",
      tracks: [
        makeTrack({ id: "h1", title: "Spider", artistName: "HesamTiem", source: "youtube" }),
        makeTrack({ id: "h2", title: "I Told U", artistName: "HesamTiem", source: "youtube" }),
        makeTrack({ id: "b1", title: "Two Big Ones", artistName: "Big Shaggy", source: "youtube" }),
        makeTrack({ id: "u1", title: "Underground Flow", artistName: "NewRapperX", source: "youtube" }),
      ],
    });
    mockSearchYouTubeArtistTracks.mockImplementation(async (peer: string) => [
      makeTrack({ id: `yt-${peer}-1`, title: `${peer} Track 1`, artistName: peer, source: "youtube" }),
      makeTrack({ id: `yt-${peer}-2`, title: `${peer} Track 2`, artistName: peer, source: "youtube" }),
    ]);

    const q = await buildSongRadioQueue(seed, [], 20);
    const nonSeed = q.slice(1);
    const distinctArtists = new Set(nonSeed.map((t) => t.artistName.toLowerCase()));
    expect(distinctArtists.size).toBeGreaterThanOrEqual(6);
    expect(distinctArtists.has("newrapperx")).toBe(true);
  });

  it("preserves multi-artist diversity for completely unknown artists using native radio graph + rebuild exclusion", async () => {
    const seed = makeTrack({
      id: "ext-youtube-indie0",
      title: "Neon Sky",
      artistName: "UnknownIndieX",
      genre: "",
      source: "youtube",
    });
    mockFetchTrackRadioDirect.mockResolvedValue({
      ok: true,
      inferredGenre: "",
      tracks: [
        makeTrack({ id: "n1", title: "Echo 1", artistName: "Shayea", source: "youtube" }),
        makeTrack({ id: "n2", title: "Echo 2", artistName: "Ho3ein", source: "youtube" }),
        makeTrack({ id: "n3", title: "Echo 3", artistName: "IndieFriendA", source: "youtube" }),
        makeTrack({ id: "n4", title: "Echo 4", artistName: "IndieFriendB", source: "youtube" }),
      ],
    });
    mockSearchYouTubeArtistTracks.mockImplementation(async (peer: string) => [
      makeTrack({ id: `peer-${peer}-fresh`, title: `${peer} Fresh`, artistName: peer, source: "youtube" }),
    ]);

    const q = await buildSongRadioQueue(seed, [], 30, "guest", [], { forceRebuild: true });
    const ids = q.slice(1).map((t) => t.id);
    expect(new Set(q.slice(1).map((t) => t.artistName.toLowerCase())).size).toBeGreaterThanOrEqual(8);
    expect(ids).toContain("n1");
    expect(ids).toContain("n2");
    expect(ids).toContain("n3");
    expect(ids).toContain("n4");

    const rebuilt = await buildSongRadioQueue(
      seed,
      [],
      10,
      "guest",
      [makeTrack({ id: "n1", title: "Echo 1", artistName: "Shayea", source: "youtube" })],
      { forceRebuild: true },
    );
    expect(rebuilt.map((t) => t.id)).not.toContain("n1");
  });

  it("orders ANDROID caption profile before WEB_REMIX and validates json3/XML inside profile loop with fallback video lookup", () => {
    const java = read("android/app/src/main/java/com/soundify/app/media/LyricsDirectPlugin.java");
    const helperIdx = java.indexOf("private static LyricsCandidate fetchYouTubeCaptionsForVideoId(");
    expect(helperIdx).toBeGreaterThan(-1);
    const helperBody = java.slice(helperIdx, helperIdx + 9000);
    const androidIdx = helperBody.indexOf('"ANDROID", "21.26.364"');
    const webRemixIdx = helperBody.indexOf('"WEB_REMIX", "1.20260707.12.00"');
    expect(androidIdx).toBeGreaterThan(-1);
    expect(webRemixIdx).toBeGreaterThan(androidIdx);
    expect(helperBody).toContain("if (timedLines == null || timedLines.size() < 4) continue;");
    expect(java).toContain("return fetchYouTubeCaptionsForVideoId(fallbackVid, title, artist, durationSec, responded);");
  });
});
