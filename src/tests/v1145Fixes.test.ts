import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { detectTrackExplicit } from "@/lib/explicitContent";
import { sortExternalTracksByReleaseDate, extractTrackReleaseInfo } from "@/lib/externalSort";
import {
  extractTrackVersionTag,
  hasMismatchedVersionQualifier,
  isMatchingExternalFallback,
} from "@/lib/externalFallbackMatcher";
import {
  importCustomPlaylistsBackupJson,
  mergeCustomPlaylistLists,
  type CustomPlaylistRecord,
} from "@/lib/customPlaylists";
import type { Track } from "@/lib/types";

function makeExtTrack(overrides: Partial<Track>): Track {
  return {
    id: "ext-youtube-test123",
    title: "Test Song",
    titleFa: overrides.title || "Test Song",
    artistId: "ext-artist-1",
    artistName: "Test Artist",
    artistNameFa: "Test Artist",
    artistAvatarColor: "#10b981",
    album: "Test Album",
    albumFa: "Test Album",
    genre: "Pop",
    mood: "Pop",
    durationSec: 180,
    audioUrl: "/api/stream/external?url=https://example.com",
    coverUrl: "/covers/track-01.jpg",
    accentColor: "#10b981",
    waveform: [],
    hasLyrics: false,
    lyricsSource: "none",
    playsCount: 0,
    likesCount: 0,
    repostsCount: 0,
    likedByMe: false,
    repostedByMe: false,
    uploadedBy: "youtube",
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
    source: "youtube",
    ...overrides,
  };
}

describe("Soundify v1.1.45 Comprehensive Fixes Suite", () => {
  describe("1. Explicit Tag Accuracy", () => {
    it("does not flag clean pop tracks containing [E] or benign lyrics when source says non-explicit", () => {
      expect(
        detectTrackExplicit({
          title: "Pop Hit [E] (Club Edit)",
          titleFa: "",
          album: "Electronic Mix",
          genre: "Pop",
          isExplicit: false,
        }),
      ).toBe(false);

      expect(
        detectTrackExplicit(
          {
            title: "Clean Pop Song",
            titleFa: "",
            album: "Summer Pop",
            genre: "Pop",
            isExplicit: false,
          },
          [{ timeMs: 1000, text: "This bitchin beat got us dancing" }],
        ),
      ).toBe(false);

      expect(
        detectTrackExplicit({
          title: "BILLIE EILISH. [Explicit]",
          titleFa: "",
          album: "Glisten",
          genre: "Hip-Hop",
        }),
      ).toBe(true);
    });

    it("checks Deezer explicit_content_lyrics and strict YouTube badges in native plugins", () => {
      const ytJava = fs.readFileSync(
        path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
        "utf8",
      );
      const maJava = fs.readFileSync(
        path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java"),
        "utf8",
      );

      expect(ytJava).toContain("explicit_content_lyrics");
      expect(ytJava).toContain('"BADGE_STYLE_TYPE_EXPLICIT".equals(style)');
      expect(ytJava).not.toContain('lowerTitle.contains("[e]")');
      expect(maJava).toContain("isDeezerTrackExplicit");
    });
  });

  describe("2. Artist Chronological Ordering (Ignore Fake External Fetch createdAt)", () => {
    it("does not promote a searched external track with old fetch createdAt above real release dates", () => {
      const nowMs = Date.UTC(2026, 11, 3, 18, 0, 0);
      const playedSearchTrack = makeExtTrack({
        id: "ext-youtube-searchhit",
        title: "BILLIE EILISH.",
        artistName: "Armani White",
        // Fetched earlier today -> must NOT be treated as a 2026-12 release!
        createdAt: new Date(nowMs - 3600_000).toISOString(),
        releaseDate: "2022-05-20",
      });
      const undatedYt = makeExtTrack({
        id: "ext-youtube-nodate99",
        title: "Older Live Video",
        artistName: "Armani White",
        createdAt: new Date(nowMs - 7200_000).toISOString(),
      });
      const newerDrop = makeExtTrack({
        id: "ext-spotify-fresh25",
        title: "Fresh 2025 Release",
        artistName: "Armani White",
        source: "spotify",
        releaseDate: "2025-08-10",
      });

      expect(extractTrackReleaseInfo(undatedYt, nowMs)).toEqual({
        timestampMs: null,
        displayYear: null,
        source: "none",
      });

      const sorted = sortExternalTracksByReleaseDate([playedSearchTrack, undatedYt, newerDrop], nowMs);
      expect(sorted.map((t) => t.id)).toEqual([
        "ext-spotify-fresh25",
        "ext-youtube-searchhit",
        "ext-youtube-nodate99",
      ]);
    });
  });

  describe("3. Slowed Version Rejection, Deep HLS Probing & Honest Connection Notice", () => {
    it("blocks Slow + Reverb, Slow, Sped Up, 0.8x, and Chopped variants for Armani White - BILLIE EILISH.", () => {
      expect(extractTrackVersionTag("Armani White - BILLIE EILISH (Slow + Reverb)")).toBe("slowed");
      expect(extractTrackVersionTag("Armani White - BILLIE EILISH [Slow]")).toBe("slowed");
      expect(extractTrackVersionTag("Armani White - BILLIE EILISH (0.85x)")).toBe("slowed");
      expect(extractTrackVersionTag("Slow Hands")).toBe("");

      expect(
        isMatchingExternalFallback(
          "BILLIE EILISH.",
          "Armani White",
          "Armani White - BILLIE EILISH (Slow + Reverb)",
          "YouTube",
        ),
      ).toBe(false);
      expect(
        isMatchingExternalFallback(
          "BILLIE EILISH.",
          "Armani White",
          "Armani White - BILLIE EILISH (Slow)",
          "SoundCloud",
        ),
      ).toBe(false);
      expect(
        hasMismatchedVersionQualifier("BILLIE EILISH.", "BILLIE EILISH s l o w e d"),
      ).toBe(true);
    });

    it("guards cross-script mirror fallback to Persian tracks and checks HLS segments natively", () => {
      const playerCode = fs.readFileSync(path.resolve(__dirname, "../context/PlayerContext.tsx"), "utf8");
      const ytJava = fs.readFileSync(
        path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
        "utf8",
      );

      expect(playerCode).toContain("matchedSc.length === 0 && hasPersianScript");
      expect(playerCode).toContain("matchedYt.length === 0 && hasPersianScript");
      expect(playerCode).toContain("این قطعه در حال حاضر قابل پخش نیست — منبع یا نسخه دیگری را امتحان کنید");

      expect(ytJava).toContain("ANDROID_MUSIC");
      expect(ytJava).toContain("TVHTML5_SIMPLY_EMBEDDED_PLAYER");
      expect(ytJava).toContain('thirdParty.put("embedUrl"');
      expect(ytJava).toContain("probePlayableUrl(resolvedChild, userAgent, childIsHls, hlsDepth + 1)");
    });
  });

  describe("4. Redesigned Smooth PlaylistPickerSheet & Cross-Reinstall Playlist Persistence", () => {
    it("merges and imports playlist backups without losing tracks across reinstalls", () => {
      const local: CustomPlaylistRecord[] = [
        {
          id: "cpl-1",
          title: "Gym",
          titleFa: "Gym",
          description: "",
          descriptionFa: "",
          accentColor: "#10b981",
          createdAt: "2026-10-01T10:00:00Z",
          updatedAt: "2026-12-01T10:00:00Z",
          tracks: [makeExtTrack({ id: "ext-yt-a", title: "Song A", audioUrl: "/api/stream/external?url=https://example.com/a", pageUrl: "https://example.com/a" })],
        },
      ];
      const remote: CustomPlaylistRecord[] = [
        {
          id: "cpl-1",
          title: "Gym Updated",
          titleFa: "Gym Updated",
          description: "",
          descriptionFa: "",
          accentColor: "#10b981",
          createdAt: "2026-10-01T10:00:00Z",
          updatedAt: "2026-12-03T10:00:00Z",
          tracks: [makeExtTrack({ id: "ext-yt-b", title: "Song B", audioUrl: "/api/stream/external?url=https://example.com/b", pageUrl: "https://example.com/b" })],
        },
        {
          id: "cpl-2",
          title: "Chill",
          titleFa: "Chill",
          description: "",
          descriptionFa: "",
          accentColor: "#0ea5e9",
          createdAt: "2026-11-01T10:00:00Z",
          updatedAt: "2026-11-01T10:00:00Z",
          tracks: [makeExtTrack({ id: "ext-yt-c", title: "Song C", audioUrl: "/api/stream/external?url=https://example.com/c", pageUrl: "https://example.com/c" })],
        },
      ];

      const merged = mergeCustomPlaylistLists(local, remote);
      expect(merged.length).toBe(2);
      const gym = merged.find((p) => p.id === "cpl-1");
      expect(gym?.title).toBe("Gym Updated");
      expect(gym?.tracks.map((t) => t.id)).toEqual(["ext-yt-b", "ext-yt-a"]);

      const importRes = importCustomPlaylistsBackupJson(JSON.stringify(remote));
      expect(importRes.restoredCount).toBe(2);
    });

    it("wires GPU-smooth picker sheet CSS, native backup methods, and allowBackup=true", () => {
      const css = fs.readFileSync(path.resolve(__dirname, "../app/globals.css"), "utf8");
      const picker = fs.readFileSync(path.resolve(__dirname, "../components/PlaylistPickerSheet.tsx"), "utf8");
      const manifest = fs.readFileSync(
        path.resolve(__dirname, "../../android/app/src/main/AndroidManifest.xml"),
        "utf8",
      );
      const msJava = fs.readFileSync(
        path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java"),
        "utf8",
      );

      expect(css).toContain(".sf-picker-sheet");
      expect(css).toContain("sf-backdrop-in");
      expect(picker).toContain("sf-picker-sheet");
      expect(picker).toContain("syncAndRestoreCustomPlaylists");
      expect(picker).toContain("importCustomPlaylistsBackupJson");
      expect(manifest).toContain('android:allowBackup="true"');
      expect(msJava).toContain("saveCustomPlaylistsBackup");
      expect(msJava).toContain("getCustomPlaylistsBackup");
    });
  });

  describe("5. Smart Slang & Context-Aware Lyrics Translation", () => {
    it("normalizes informal English slang and conversational Persian phrasing cleanly", () => {
      const backendTranslator = fs.readFileSync(
        "E:/Soundify/backend/src/services/lyricsTranslator.ts",
        "utf8",
      );
      const apiCode = fs.readFileSync(path.resolve(__dirname, "../lib/api.ts"), "utf8");
      const lyricsPanelCode = fs.readFileSync(path.resolve(__dirname, "../components/LyricsPanel.tsx"), "utf8");

      expect(backendTranslator).toContain('const CACHE_VERSION = "v3";');
      expect(backendTranslator).toContain("normalizeLyricSlangForMachineTranslation");
      expect(apiCode).toContain("بدون کلاه");
      expect(lyricsPanelCode).toContain("title: currentTrack.title");
    });
  });
});
