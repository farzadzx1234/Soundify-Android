import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isExternalTrack, isServerHostedTrack } from "../lib/api";
import type { Track } from "../lib/types";

function readRepoFile(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

function makeTrack(overrides: Partial<Track>): Track {
  return {
    id: "track-af196f5f",
    title: "Ba Man Bash",
    titleFa: "با من باش",
    artistId: "artist-1",
    artistName: "Test Artist",
    artistNameFa: "خواننده تستی",
    artistAvatarColor: "#14b8a6",
    album: "Test Album",
    albumFa: "آلبوم تستی",
    genre: "Pop",
    mood: "Chill",
    durationSec: 210,
    audioUrl: "https://soundify.mashhad-ix.ir/api/mobile/v1/tracks/track-af196f5f/stream",
    coverUrl: "https://soundify.mashhad-ix.ir/api/tracks/track-af196f5f/cover",
    accentColor: "#14b8a6",
    waveform: [],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 1,
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    qualityLabel: "AAC",
    createdAt: "2026-12-28T00:00:00.000Z",
    ...overrides,
  };
}

describe("v1.4.11 server-hosted imported track classification & scrollable Home pagination", () => {
  it("treats server-hosted tracks imported from YouTube/SoundCloud/direct as local server streams, not external streams", () => {
    const serverYtTrack = makeTrack({
      id: "track-af196f5f",
      source: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=L2Lx8Ox_4kM",
      audioUrl: "https://soundify.mashhad-ix.ir/api/mobile/v1/tracks/track-af196f5f/stream",
    });
    expect(isServerHostedTrack(serverYtTrack)).toBe(true);
    expect(isExternalTrack(serverYtTrack)).toBe(false);

    const serverScTrack = makeTrack({
      id: "track-123",
      source: "soundcloud",
      pageUrl: "https://soundcloud.com/artist/song",
      audioUrl: "/api/tracks/track-123/stream",
    });
    expect(isServerHostedTrack(serverScTrack)).toBe(true);
    expect(isExternalTrack(serverScTrack)).toBe(false);

    const serverDirectTrack = makeTrack({
      id: "track-456",
      source: "direct",
      audioUrl: "https://soundify.mashhad-ix.ir/api/tracks/track-456/stream?token=abc",
    });
    expect(isServerHostedTrack(serverDirectTrack)).toBe(true);
    expect(isExternalTrack(serverDirectTrack)).toBe(false);
  });

  it("keeps true external tracks and search candidates classified as external", () => {
    const extYtTrack = makeTrack({
      id: "ext-youtube-dQw4w9WgXcQ",
      source: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      audioUrl: "/api/stream/external?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ",
    });
    expect(isServerHostedTrack(extYtTrack)).toBe(false);
    expect(isExternalTrack(extYtTrack)).toBe(true);

    const candidateYt = makeTrack({
      id: "track-candidate",
      source: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      audioUrl: "",
    });
    expect(isServerHostedTrack(candidateYt)).toBe(false);
    expect(isExternalTrack(candidateYt)).toBe(true);

    const directGoogleVideo = makeTrack({
      id: "track-temp",
      source: "youtube",
      audioUrl: "https://rr1---sn-abc.googlevideo.com/videoplayback?id=123",
    });
    expect(isServerHostedTrack(directGoogleVideo)).toBe(false);
    expect(isExternalTrack(directGoogleVideo)).toBe(true);
  });

  it("raises Android default catalog fetch limit and strips waveforms from localStorage cache", () => {
    const apiSrc = readRepoFile("src/lib/api.ts");
    const match = apiSrc.match(/qs\.set\("limit",\s*String\(params\?\.limit\s*\|\|\s*(\d+)\)\)/);
    expect(match).not.toBeNull();
    expect(Number(match?.[1] ?? 0)).toBeGreaterThanOrEqual(1000);
    expect(apiSrc).toContain("waveform: []");
    expect(apiSrc).toContain("data.slice(0, 800)");
  });

  it("renders all Home page tabs in a horizontally scrollable pill without dropping translucent glass classes", () => {
    const homeSrc = readRepoFile("src/app/page.tsx");
    expect(homeSrc).toContain("sf-lg-pagination-glass inline-flex items-center gap-1 rounded-full p-1");
    expect(homeSrc).toContain('data-testid="home-pagination-scroll"');
    expect(homeSrc).toContain("overflow-x-auto no-scrollbar scroll-smooth touch-pan-x");
    expect(homeSrc).toContain("const allPages = Array.from({ length: totalTabs }, (_, i) => i);");
    expect(homeSrc).toContain("container.scrollBy({ left: delta, behavior: \"smooth\" });");
    expect(homeSrc).not.toContain("const maxButtons = 5;");
  });

  it("guards PlayerContext explicit YouTube recovery path with isExternalTrack", () => {
    const playerCtx = readRepoFile("src/context/PlayerContext.tsx");
    expect(playerCtx).toContain("(isExternalTrack(curr) && curr.source === \"youtube\" && Boolean(skipYtId))");
  });
});
