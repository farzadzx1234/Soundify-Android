import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectExternalMediaLink, detectPlaylistLink } from "@/lib/externalPlaylist";

describe("Android External Playlist Importer", () => {
  it("detects YouTube, YouTube Music, Spotify, and SoundCloud playlist URLs and rejects invalid URLs", () => {
    const yt = detectPlaylistLink("https://www.youtube.com/playlist?list=PL9tY0BWXOZFvtest123");
    expect(yt).toEqual({
      source: "youtube",
      normalizedUrl: "https://www.youtube.com/playlist?list=PL9tY0BWXOZFvtest123",
    });

    const ytMix = detectPlaylistLink("https://music.youtube.com/watch?v=abcdefghijk&list=OLAK5uy_abc12345");
    expect(ytMix?.source).toBe("youtube");
    expect(ytMix?.normalizedUrl).toBe("https://www.youtube.com/playlist?list=OLAK5uy_abc12345");

    const sp = detectPlaylistLink("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=xyz");
    expect(sp?.source).toBe("spotify");
    expect(sp?.normalizedUrl).toBe("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M");

    const sc = detectPlaylistLink("https://soundcloud.com/dj-persia/sets/night-drive");
    expect(sc?.source).toBe("soundcloud");
    expect(sc?.normalizedUrl).toBe("https://soundcloud.com/dj-persia/sets/night-drive");

    expect(detectPlaylistLink("https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT")).toBeNull();
    expect(detectPlaylistLink("mohsen yeganeh")).toBeNull();

    // detectExternalMediaLink accepts BOTH playlists AND single track URLs
    const spTrack = detectExternalMediaLink("https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=1");
    expect(spTrack).toEqual({
      source: "spotify",
      kind: "track",
      normalizedUrl: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
    });

    const ytTrack = detectExternalMediaLink("https://youtu.be/dQw4w9WgXcQ?si=test");
    expect(ytTrack).toEqual({
      source: "youtube",
      kind: "track",
      normalizedUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });

    const scTrack = detectExternalMediaLink("https://soundcloud.com/godpoori/be-zendegi-etebar-ni");
    expect(scTrack).toEqual({
      source: "soundcloud",
      kind: "track",
      normalizedUrl: "https://soundcloud.com/godpoori/be-zendegi-etebar-ni",
    });

    const amSong = detectExternalMediaLink("https://music.apple.com/us/album/passo-bem-solto-single/1794436423?i=1794436425");
    expect(amSong).toEqual({
      source: "apple",
      kind: "track",
      normalizedUrl: "https://music.apple.com/us/album/passo-bem-solto-single/1794436423?i=1794436425",
    });

    const amPlaylist = detectPlaylistLink("https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb");
    expect(amPlaylist).toEqual({
      source: "apple",
      normalizedUrl: "https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb",
    });

    const spIntlTrack = detectExternalMediaLink("https://open.spotify.com/intl-de/track/4cOdK2wGLETKBW3PvgPWqT?si=abc");
    expect(spIntlTrack).toEqual({
      source: "spotify",
      kind: "track",
      normalizedUrl: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
    });

    const scShort = detectExternalMediaLink("https://on.soundcloud.com/abc123XYZ");
    expect(scShort).toEqual({
      source: "soundcloud",
      kind: "track",
      normalizedUrl: "https://on.soundcloud.com/abc123XYZ",
    });
  });

  it("wires ExternalPlaylistImporter cleanly in Search, Library, and API client", () => {
    const apiSrc = fs.readFileSync(path.resolve(__dirname, "../lib/api.ts"), "utf8");
    expect(apiSrc).toContain("fetchExternalPlaylist");
    expect(apiSrc).toContain("importExternalPlaylist");

    const importerSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/ExternalPlaylistImporter.tsx"),
      "utf8",
    );
    expect(importerSrc).toContain("detectExternalMediaLink");
    expect(importerSrc).toContain("batchDownloadTracks");
    expect(importerSrc).toContain("createCustomPlaylist");
    expect(importerSrc).toContain("importExternalPlaylist");

    const searchSrc = fs.readFileSync(path.resolve(__dirname, "../app/search/page.tsx"), "utf8");
    expect(searchSrc).toContain("detectExternalMediaLink");
    expect(searchSrc).toContain("ExternalPlaylistImporter");

    const librarySrc = fs.readFileSync(path.resolve(__dirname, "../app/library/page.tsx"), "utf8");
    expect(librarySrc).toContain("ExternalPlaylistImporter");
  });
});
