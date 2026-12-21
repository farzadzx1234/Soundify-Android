import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  extractTrackVersionTag,
  hasMismatchedVersionQualifier,
  isMatchingExternalFallback,
} from "@/lib/externalFallbackMatcher";
import { computeTrackDownloadFingerprints } from "@/lib/downloadManager";

describe("Soundify v1.1.44 Motion Artwork & Wrong-Remix Guard", () => {
  describe("1. BitChord-Grade Motion Artwork Providers & Overlay", () => {
    it("configures Tidal 1280x1280 MP4, NFD strict track/artist/album matching, and CMAF init/byterange guards in MotionArtworkPlugin.java", () => {
      const pluginPath = path.resolve(
        __dirname,
        "../../android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java",
      );
      const code = fs.readFileSync(pluginPath, "utf8");

      expect(code).toContain("TIDAL_SEARCH_URL");
      expect(code).toContain("vNVdglQOjFJJGG2U");
      expect(code).toContain("searchTidal");
      expect(code).toContain("matchesStrictCanvasTrack");
      expect(code).toContain("hasMismatchedStrictEdition");
      expect(code).toContain("MIN_APPLE_SCORE = 20");
      expect(code).toContain("Normalizer.Form.NFD");
      expect(code).toContain("#EXT-X-BYTERANGE:");
      expect(code).toContain("initUrl == null || initUrl.equals(singleUrl)");
      expect(code).toContain("portraitUrl");
      expect(code).toContain("fallbackUrl");

      const appleIdx = code.indexOf("searchAppleMusic(appCtx, title, artist, album");
      const tidalIdx = code.indexOf("searchTidal(title, artist, album");
      const commIdx = code.indexOf("searchCommunityCanvas(appCtx, title, artist, album");
      expect(appleIdx).toBeGreaterThan(-1);
      expect(tidalIdx).toBeGreaterThan(appleIdx);
      expect(commIdx).toBeGreaterThan(tidalIdx);
    });

    it("wires portraitUrl, fallbackUrl failover, and transient error reset through motionArtwork.ts, MotionCoverOverlay.tsx, and LiquidGlassNowPlaying.tsx", () => {
      const bridgeCode = fs.readFileSync(
        path.resolve(__dirname, "../lib/motionArtwork.ts"),
        "utf8",
      );
      const overlayCode = fs.readFileSync(
        path.resolve(__dirname, "../components/MotionCoverOverlay.tsx"),
        "utf8",
      );
      const nowPlayingCode = fs.readFileSync(
        path.resolve(__dirname, "../liquidglass/LiquidGlassNowPlaying.tsx"),
        "utf8",
      );

      expect(bridgeCode).toContain("fallbackUrl?: string;");
      expect(bridgeCode).toContain("portraitUrl?: string;");
      expect(bridgeCode).toContain("withAlbum?: boolean;");

      expect(overlayCode).toContain("preferPortrait");
      expect(overlayCode).toContain("candidateIdx");
      expect(overlayCode).toContain("res.fallbackUrl");
      expect(overlayCode).toContain("setFailedTrackId");

      expect(nowPlayingCode).toContain("preferPortrait");
    });
  });

  describe("2. Wrong-Remix / Edition Guard & Cross-Platform Fingerprints", () => {
    it("extracts version qualifier tags cleanly without false-positives on DJ artist prefixes", () => {
      expect(extractTrackVersionTag("Baroon")).toBe("");
      expect(extractTrackVersionTag("Baroon (Official Audio)")).toBe("");
      expect(extractTrackVersionTag("DJ Snake - Let Me Love You")).toBe("");
      expect(hasMismatchedVersionQualifier("Let Me Love You", "DJ Snake - Let Me Love You")).toBe(false);
      expect(extractTrackVersionTag("Baroon (DJ)")).toBe("dj");
      expect(extractTrackVersionTag("Baroon (۰٫۸۵×)")).toBe("slowed");
      expect(extractTrackVersionTag("Baroon_1.25x.mp3")).toBe("spedup");

      expect(extractTrackVersionTag("Baroon (Remix)")).toBe("remix");
      expect(extractTrackVersionTag("Baroon [DJ Mix]")).toBe("remix");
      expect(extractTrackVersionTag("بارون (ریمیکس)")).toBe("remix");
      expect(extractTrackVersionTag("بارون (رمیکس)")).toBe("remix");
      expect(extractTrackVersionTag("Baroon (Cover)")).toBe("cover");
      expect(extractTrackVersionTag("Baroon (Mashup)")).toBe("mashup");
      expect(extractTrackVersionTag("Baroon (Live)")).toBe("live");
    });

    it("rejects remixes, covers, mashups, and extra-word single-token titles when matching original tracks", () => {
      expect(
        isMatchingExternalFallback("Baroon", "Reza Bahram", "Reza Bahram - Baroon (Remix)", "Reza Bahram"),
      ).toBe(false);
      expect(
        isMatchingExternalFallback("Baroon", "Reza Bahram", "Baroon [DJ Mix]", "DJ Fan"),
      ).toBe(false);
      expect(
        isMatchingExternalFallback("بارون", "رضا بهرام", "بارون (ریمیکس)", "SoundCloud"),
      ).toBe(false);
      expect(
        isMatchingExternalFallback("Baroon", "Reza Bahram", "Baroon (Cover)", "Reza Bahram"),
      ).toBe(false);
      expect(
        isMatchingExternalFallback("Baroon", "Reza Bahram", "Reza Bahram - Baroon Shod", "Reza Bahram"),
      ).toBe(false);

      expect(
        isMatchingExternalFallback("Baroon", "Reza Bahram", "Reza Bahram - Baroon (Official Audio)", "Reza Bahram"),
      ).toBe(true);
      expect(
        isMatchingExternalFallback("Baroon (Remix)", "Reza Bahram", "Reza Bahram - Baroon (Remix)", "Reza Bahram"),
      ).toBe(true);
      expect(hasMismatchedVersionQualifier("Manam Baladam", "Manam Baladam (Remix)")).toBe(true);
    });

    it("separates remix fingerprints from original track fingerprints across all platforms", () => {
      const originalFps = computeTrackDownloadFingerprints({
        title: "Baroon",
        artistName: "Reza Bahram",
      });
      const remixFps = computeTrackDownloadFingerprints({
        title: "Baroon (Remix)",
        artistName: "Reza Bahram",
      });
      const persianRemixFps = computeTrackDownloadFingerprints({
        title: "بارون (ریمیکس)",
        artistName: "رضا بهرام",
      });
      const persianOrigFps = computeTrackDownloadFingerprints({
        title: "بارون",
        artistName: "رضا بهرام",
      });

      expect(originalFps.length).toBeGreaterThan(0);
      expect(remixFps.length).toBeGreaterThan(0);
      expect(remixFps.some((fp) => originalFps.includes(fp))).toBe(false);
      expect(remixFps.some((fp) => fp.endsWith("#v:remix"))).toBe(true);
      expect(persianRemixFps.some((fp) => persianOrigFps.includes(fp))).toBe(false);
    });

    it("prevents unverified blind remix fallbacks in downloadManager, api, and PlayerContext", () => {
      const dmCode = fs.readFileSync(path.resolve(__dirname, "../lib/downloadManager.ts"), "utf8");
      const apiCode = fs.readFileSync(path.resolve(__dirname, "../lib/api.ts"), "utf8");
      const playerCode = fs.readFileSync(path.resolve(__dirname, "../context/PlayerContext.tsx"), "utf8");

      expect(dmCode).toContain("extractTrackVersionTag");
      expect(dmCode).toContain("hasMismatchedVersionQualifier");
      expect(dmCode).not.toContain("for (const sc of scCandidates.slice(0, 3))");

      expect(apiCode).toContain("hasMismatchedVersionQualifier(effectiveTitle, cand.title)");
      expect(apiCode).toContain("hasUnofficialMirrorNoise(effectiveTitle, cleanArtist, c.title, c.artistName, c.pageUrl)");
      expect(apiCode).not.toContain("pushCandidate(candidates[0]);");
      expect(apiCode).not.toContain("verifiedMatch = scMirrors[0];");

      expect(playerCode).toContain("hasUnofficialMirrorNoise(targetTitle, targetArtist, candidateTitle, candidateArtist, candidatePageUrl)");
      expect(playerCode).toContain("hasUnofficialMirrorNoise(targetTitle, cleanArtist, cand.title, cand.artistName, cand.pageUrl)");
    });
  });
});
