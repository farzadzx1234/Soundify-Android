import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hasStaleUniformSpotifyCovers } from "@/lib/connectedAccounts";
import { sanitizeCustomPlaylistArray } from "@/lib/customPlaylists";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.2.45 Archive test cleanup, Spotify per-track covers & strict mirror artist accuracy", () => {
  it("filters leftover automated test fixtures from custom playlists and backups without touching user playlists", () => {
    const cp = readRepoFile("src/lib/customPlaylists.ts");
    expect(cp).toContain("isLeftoverAutomatedTestTrack");
    expect(cp).toContain("ext-youtube-test");
    expect(cp).toContain("Test Artist");

    const sanitized = sanitizeCustomPlaylistArray([
      {
        id: "cpl-mxruepk8-pdef",
        title: "Archive Mix",
        tracks: [
          {
            id: "ext-youtube-test1242-1",
            title: "Track 1 Title",
            artistName: "Test Artist 1",
            source: "youtube",
            pageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          },
        ],
      },
      {
        id: "cpl-user-real",
        title: "MMMMeeee",
        tracks: [
          {
            id: "yt-real-1",
            title: "Chivaz",
            artistName: "Parsalip",
            source: "youtube",
          },
        ],
      },
    ]);
    expect(sanitized.map((p) => p.title)).toEqual(["MMMMeeee"]);
  });

  it("enriches Spotify embed playlist tracks with individual album artwork via /v1/tracks and concurrent oEmbed fallback", () => {
    const plugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java");
    expect(plugin).toContain("enrichSpotifyEmbedTracksWithAlbumCovers(");
    expect(plugin).toContain("https://api.spotify.com/v1/tracks?ids=");
    expect(plugin).toContain("https://open.spotify.com/oembed?url=");

    expect(
      hasStaleUniformSpotifyCovers("conn-sp-37i9dQZF1E39XJWwlKV2jo", [
        { id: "1", title: "A", coverUrl: "https://pickasso.spotifycdn.com/image/ab67c0de/daily/2/en" } as never,
        { id: "2", title: "B", coverUrl: "https://pickasso.spotifycdn.com/image/ab67c0de/daily/2/en" } as never,
        { id: "3", title: "C", coverUrl: "https://pickasso.spotifycdn.com/image/ab67c0de/daily/2/en" } as never,
      ]),
    ).toBe(true);

    expect(
      hasStaleUniformSpotifyCovers("conn-sp-37i9dQZF1E39XJWwlKV2jo", [
        { id: "1", title: "A", coverUrl: "https://image-cdn-fa.spotifycdn.com/image/ab67616d111" } as never,
        { id: "2", title: "B", coverUrl: "https://image-cdn-fa.spotifycdn.com/image/ab67616d222" } as never,
        { id: "3", title: "C", coverUrl: "https://image-cdn-fa.spotifycdn.com/image/ab67616d333" } as never,
      ]),
    ).toBe(false);
  });

  it("enforces artist alignment in Tier 3 fallback matching, delays grace cutoff for weak scores, and probes Monochrome in native queue resolver", () => {
    const ctx = readRepoFile("src/context/PlayerContext.tsx");
    expect(ctx).toContain("artistAligned");
    expect(ctx).toContain("if (bestFastCandidate.score >= 120)");

    const yt = readRepoFile("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(yt).toContain("isQueueMirrorCandidateMatch(");
    expect(yt).toContain("if (probePlayableUrl(streamUrl, WEB_USER_AGENT, false))");
    expect(yt).toContain("api-v2.soundcloud.com/search/tracks");
  });
});
