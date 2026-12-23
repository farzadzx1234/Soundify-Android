import { describe, expect, it } from "vitest";
import { playlistArtworkUrls } from "@/lib/connectedAccounts";

describe("Spotify playlist artwork", () => {
  const url = (n: number) => "https://i.scdn.co/image/" + n;
  it("looks past blank, repeated and broken covers for four distinct songs", () => {
    const tracks = ["", url(0), url(1), url(1), url(2), url(3), url(4), url(5)].map(coverUrl => ({ coverUrl }));
    expect(playlistArtworkUrls(tracks, [], url(0))).toEqual([url(1), url(2), url(3), url(4)]);
  });
  it("uses cached previews for sparse playlists and ignores insecure URLs", () => {
    expect(playlistArtworkUrls([{ coverUrl: url(1) }], ["http://example.com", url(1), url(2)])).toEqual([url(1), url(2)]);
    expect(playlistArtworkUrls([])).toEqual([]);
  });
});
