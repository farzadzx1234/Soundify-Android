import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { api, resolveSpotifyTrackStream } from "../lib/api";
import { detectExternalMediaLink, detectPlaylistLink } from "../lib/externalPlaylist";
import { resolveExternalLinkNative } from "../lib/motionArtwork";

describe("v1.1.28 regression fixes: auto-pause root cause, 4-platform links & downloads", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("SoundifyMediaService eliminates dual AudioFocus calls and preserves STATE_READY playback intent", () => {
    const serviceSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    expect(serviceSrc).not.toMatch(/^\s*requestAudioFocus\(\);/m);
    expect(serviceSrc).toContain("if (nativeAudioActive) {");
    expect(serviceSrc).toContain("boolean isReadyIntent = (state == Player.STATE_READY");
    expect(serviceSrc).toContain("boolean readyPlaying = nativePlayer.isPlaying() || (nativePlayer.getPlayWhenReady() && !hasSuppression);");
    expect(serviceSrc).toContain(".setReadTimeoutMs(60_000)");
  });

  it("MediaStorePlugin strips auth headers for external CDNs, handles M3U8 HLS natively, and rejects HTML/JSON", () => {
    const storeSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java"),
      "utf8",
    );
    expect(storeSrc).toContain("YouTubeDirectPlugin.isSoundifyBackendUrl(currentUrl)");
    expect(storeSrc).toContain('currentUrl.contains("sndcdn.com")');
    expect(storeSrc).toContain('currentUrl.contains("soundcloud.cloud")');
    expect(storeSrc).toContain("downloadHlsAudioPlaylistToFile(");
    expect(storeSrc).toContain('lowerHdr.contains("text/html") || lowerHdr.contains("application/json")');
    expect(storeSrc).toContain("Unsupported non-audio response:");
  });

  it("Java plugins expose native resolveExternalLink (Apple Music & Spotify) and resolveSoundCloudLink", () => {
    const motionSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java"),
      "utf8",
    );
    expect(motionSrc).toContain("public void resolveExternalLink(PluginCall call)");
    expect(motionSrc).toContain("https://itunes.apple.com/lookup?id=");
    expect(motionSrc).toContain("https://open.spotify.com/embed/");
    expect(motionSrc).toContain("__NEXT_DATA__");

    const ytSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    expect(ytSrc).toContain("public void resolveSoundCloudLink(PluginCall call)");
    expect(ytSrc).toContain("canonicalizeSoundCloudUrl");
    expect(ytSrc).toContain("api-v2.soundcloud.com/tracks?ids=");
  });

  it("detects Apple Music, Spotify (/intl-xx/), SoundCloud (short & sets), and YouTube URLs cleanly", () => {
    expect(detectExternalMediaLink("https://music.apple.com/us/song/passo-bem-solto-slowed/1794436425")?.source).toBe("apple");
    expect(detectPlaylistLink("https://music.apple.com/us/album/some-album/1794436423")?.source).toBe("apple");
    expect(detectPlaylistLink("https://music.apple.com/us/album/some-album/1794436423?i=1794436425")).toBeNull();
    expect(detectExternalMediaLink("https://music.apple.com/us/album/some-album/1794436423?i=1794436425")?.kind).toBe("track");
    expect(detectExternalMediaLink("https://open.spotify.com/intl-fa/track/4cOdK2wGLETKBW3PvgPWqT")?.normalizedUrl).toBe(
      "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
    );
    expect(detectExternalMediaLink("https://www.youtube.com/live/dQw4w9WgXcQ")?.normalizedUrl).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );
  });

  it("resolveExternalLinkNative resolves Apple Music songs via iTunes CORS lookup even outside native plugin", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          resultCount: 1,
          results: [
            {
              wrapperType: "track",
              trackId: 1794436425,
              trackName: "PASSO BEM SOLTO (Slowed)",
              artistName: "ATLXS",
              collectionName: "PASSO BEM SOLTO - Single",
              artworkUrl100: "https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg",
              trackTimeMillis: 116072,
              releaseDate: "2024-03-01T08:00:00Z",
              trackExplicitness: "notExplicit",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const resolved = await resolveExternalLinkNative(
      "https://music.apple.com/us/album/passo-bem-solto-single/1794436423?i=1794436425",
    );
    expect(resolved?.ok).toBe(true);
    expect(resolved?.playlist.source).toBe("apple");
    expect(resolved?.tracks[0]?.title).toBe("PASSO BEM SOLTO (Slowed)");
    expect(resolved?.tracks[0]?.artistName).toBe("ATLXS");
    expect(resolved?.tracks[0]?.coverUrl).toContain("600x600bb");

    const plRes = await api.fetchExternalPlaylist(
      "https://music.apple.com/us/album/passo-bem-solto-single/1794436423?i=1794436425",
    );
    expect(plRes.playlist.source).toBe("apple");
    expect(plRes.tracks).toHaveLength(1);
    expect(plRes.tracks[0]?.source).toBe("apple");
  });

  it("resolveSpotifyTrackStream maps Apple Music tracks cleanly to YouTube stream fallback", async () => {
    vi.spyOn(api, "searchExternal").mockResolvedValueOnce({
      query: "ATLXS PASSO BEM SOLTO (Slowed)",
      source: "youtube",
      total: 1,
      results: [
        {
          id: "ext-youtube-abc12345678",
          title: "PASSO BEM SOLTO (Slowed)",
          titleFa: "PASSO BEM SOLTO (Slowed)",
          artistId: "ext-artist-yt",
          artistName: "ATLXS",
          artistNameFa: "ATLXS",
          artistAvatarColor: "#EF4444",
          album: "YouTube Audio",
          albumFa: "صوتی یوتیوب",
          genre: "YouTube Stream",
          mood: "Energetic",
          durationSec: 116,
          audioUrl: "/api/stream/external?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabc12345678",
          coverUrl: "https://i.ytimg.com/vi/abc12345678/hqdefault.jpg",
          accentColor: "#EF4444",
          waveform: [0.5],
          hasLyrics: false,
          lyricsSource: "none",
          playsCount: 0,
          likesCount: 0,
          repostsCount: 0,
          likedByMe: false,
          repostedByMe: false,
          source: "youtube",
          pageUrl: "https://www.youtube.com/watch?v=abc12345678",
        },
      ],
    });

    const mapped = await resolveSpotifyTrackStream({
      id: "ext-apple-1794436425",
      title: "PASSO BEM SOLTO (Slowed)",
      titleFa: "PASSO BEM SOLTO (Slowed)",
      artistId: "ext-artist-apple",
      artistName: "ATLXS",
      artistNameFa: "ATLXS",
      artistAvatarColor: "#FA243C",
      album: "PASSO BEM SOLTO - Single",
      albumFa: "PASSO BEM SOLTO - Single",
      genre: "Apple Music",
      mood: "Energetic",
      durationSec: 116,
      audioUrl: "/api/stream/external?url=https%3A%2F%2Fmusic.apple.com%2Fus%2Fsong%2F1794436425",
      coverUrl: "https://is1-ssl.mzstatic.com/image/thumb/600x600bb.jpg",
      accentColor: "#FA243C",
      waveform: [0.5],
      hasLyrics: false,
      lyricsSource: "none",
      playsCount: 0,
      likesCount: 0,
      repostsCount: 0,
      likedByMe: false,
      repostedByMe: false,
      source: "apple",
      pageUrl: "https://music.apple.com/us/song/1794436425",
    });

    expect(mapped.pageUrl).toContain("youtube.com/watch?v=abc12345678");
    expect(mapped.audioUrl).toContain("abc12345678");
  });

  it("downloadManager resolves SoundCloud progressive/HLS fallbacks and ext-spotify-/apple streams cleanly", () => {
    const dlSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/downloadManager.ts"), "utf8");
    expect(dlSrc).toContain("isProgressiveDownloadableAudio");
    expect(dlSrc).toContain("resolveProgressiveDownloadFallback");
    expect(dlSrc).toContain("resolveSoundCloudStreamDirect");
    expect(dlSrc).toContain('workingTrack.audioUrl.includes("ext-spotify-")');
    expect(dlSrc).toContain('workingTrack.source === "apple"');
  });

  it("PlayerContext rescues encrypted SoundCloud & supports Apple Music alongside Spotify", () => {
    const playerSrc = fs.readFileSync(path.resolve(process.cwd(), "src/context/PlayerContext.tsx"), "utf8");
    expect(playerSrc).toContain('resolvedNext.source === "apple"');
    expect(playerSrc).toContain("const isExplicitSoundCloudUrl =");
    expect(playerSrc).toContain("const isExplicitDirectUrl =");
    expect(playerSrc).toContain("resolveYouTubeStreamDirect(skipYtId, true)");
    expect(playerSrc).toContain("if (state.active && (state.isPlaying || state.isBuffering || state.trackId))");
    expect(playerSrc).toContain("nativeAudioGetState()");

    const offlineStorageSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/offlineAudioStorage.ts"), "utf8");
    expect(offlineStorageSrc).toContain("record.audioBlob.size === 0");
  });
});
