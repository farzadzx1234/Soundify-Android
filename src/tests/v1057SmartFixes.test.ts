import { describe, expect, it, vi } from "vitest";
import {
  extractSoundCloudNumericId,
  isCorruptedTrackTitle,
  isGenericArtistName,
  isServerCatalogTrack,
  resolveSmartTrackMetadata,
  sanitizeTrackTitleAndArtist,
} from "@/lib/smartMetadataResolver";
import { buildPersonalizedMixes } from "@/lib/listeningPersonalization";
import type { Track } from "@/lib/types";

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "track-01",
    title: "Test Song",
    titleFa: "آهنگ تست",
    artistId: "artist-01",
    artistName: "Test Artist",
    artistNameFa: "هنرمند تست",
    artistAvatarColor: "#4F46E5",
    album: "Test Album",
    albumFa: "آلبوم تست",
    genre: "Pop",
    mood: "Chill",
    durationSec: 210,
    audioUrl: "/api/mobile/v1/tracks/track-01/stream",
    coverUrl: "/api/tracks/track-01/cover",
    accentColor: "#4F46E5",
    waveform: [0.4, 0.7, 0.5],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 100,
    likesCount: 10,
    repostsCount: 1,
    likedByMe: false,
    repostedByMe: false,
    createdAt: "2026-01-01T00:00:00Z",
    source: "local",
    ...overrides,
  };
}

describe("Home Server-Only Catalog Filter & Smart Metadata Repair", () => {
  it("excludes device-local, offline, and external playback stub tracks from server catalog", () => {
    expect(isServerCatalogTrack(makeTrack({ id: "track-01" }))).toBe(true);
    expect(isServerCatalogTrack(makeTrack({ id: "device-1936590329", album: "Soundify Offline" }))).toBe(false);
    expect(isServerCatalogTrack(makeTrack({ id: "local-123", artistId: "local-device", uploadedBy: "device" }))).toBe(false);
    expect(isServerCatalogTrack(makeTrack({ id: "web-local-song", audioUrl: "blob:http://localhost/123" }))).toBe(false);
    expect(
      isServerCatalogTrack(
        makeTrack({
          id: "ext-soundcloud-1936590329",
          source: "soundcloud",
          audioUrl: "/api/stream/external?id=ext-soundcloud-1936590329",
        }),
      ),
    ).toBe(false);
  });

  it("excludes local/downloaded tracks from Home personalized mixes when serverOnly is true", () => {
    const serverTrack = makeTrack({ id: "srv-1", title: "Server Song", artistName: "Server Singer" });
    const phoneTrack = makeTrack({
      id: "device-phone-song",
      title: "۱۹۳۶۵۹۰۳۲۹",
      artistName: "Artist",
      album: "Soundify Offline",
      likedByMe: true,
    });

    const mixes = buildPersonalizedMixes(
      [serverTrack],
      [phoneTrack],
      [serverTrack, phoneTrack],
      "fa",
      undefined,
      { serverOnly: true },
    );

    const mixTrackIds = mixes.flatMap((m) => m.tracks.map((t) => t.id));
    expect(mixTrackIds).toContain("srv-1");
    expect(mixTrackIds).not.toContain("device-phone-song");
  });

  it("detects corrupted numeric titles (including Persian digits) and generic Artist placeholders", () => {
    expect(isCorruptedTrackTitle("1936590329")).toBe(true);
    expect(isCorruptedTrackTitle("۱۹۳۶۵۹۰۳۲۹")).toBe(true);
    expect(isCorruptedTrackTitle("Track 99")).toBe(true);
    expect(isCorruptedTrackTitle("Be Zendegi Etebar Ni")).toBe(false);

    expect(isGenericArtistName("Artist")).toBe(true);
    expect(isGenericArtistName("SoundCloud Artist")).toBe(true);
    expect(isGenericArtistName("فایل گوشی")).toBe(true);
    expect(isGenericArtistName("Poori")).toBe(false);

    expect(extractSoundCloudNumericId({ id: "device-1936590329", title: "۱۹۳۶۵۹۰۳۲۹", artistName: "Artist" })).toBe("1936590329");
  });

  it("sanitizes filenames with embedded artist and spam site watermarks", () => {
    const cleaned = sanitizeTrackTitleAndArtist(
      makeTrack({
        id: "device-song",
        title: "Aron Afshar - Panahe Asheghan~ UpMusic [320].mp3",
        artistName: "Artist",
      }),
    );
    expect(cleaned.artistName).toBe("Aron Afshar");
    expect(cleaned.title).toBe("Panahe Asheghan");
  });

  it("resolves SoundCloud numeric track ID 1936590329 via oEmbed into real title, artist, and cover", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          title: "Be Zendegi Etebar Ni by Poori",
          author_name: "Poori",
          thumbnail_url: "https://i1.sndcdn.com/artworks-jysQlrabahfl7ZRp-OH5ocg-t500x500.jpg",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const brokenTrack = makeTrack({
      id: "ext-soundcloud-1936590329",
      title: "۱۹۳۶۵۹۰۳۲۹",
      titleFa: "۱۹۳۶۵۹۰۳۲۹",
      artistName: "Artist",
      coverUrl: "",
      source: "soundcloud",
      album: "Soundify Offline",
    });

    const repaired = await resolveSmartTrackMetadata(brokenTrack);
    expect(repaired.title).toBe("Be Zendegi Etebar Ni");
    expect(repaired.artistName).toBe("Poori");
    expect(repaired.coverUrl).toBe("https://i1.sndcdn.com/artworks-jysQlrabahfl7ZRp-OH5ocg-t500x500.jpg");

    vi.unstubAllGlobals();
  });
});
