import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearVerifiedPlayableStreams,
  getVerifiedPlayableStream,
  invalidateVerifiedPlayableStream,
  isNativeDownloadableStreamUrl,
  rememberVerifiedPlayableStream,
} from "../lib/verifiedStreamCache";
import {
  extractTrackVersionTag,
  hasMismatchedVersionQualifier,
  isMatchingExternalFallback,
} from "../lib/externalFallbackMatcher";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.1.47 playback reliability, exact-version matching & native HLS download", () => {
  afterEach(() => {
    clearVerifiedPlayableStreams();
    vi.useRealTimers();
  });

  it("caches verified direct/HLS streams with TTL and rejects proxy/encrypted URLs", () => {
    vi.useFakeTimers();
    expect(isNativeDownloadableStreamUrl("https://cf-hls-media.sndcdn.com/playlist/test.m3u8", "audio/mpeg", "hls")).toBe(true);
    expect(isNativeDownloadableStreamUrl("https://manifest.googlevideo.com/api/manifest/hls_playlist/x.m3u8", "application/x-mpegURL")).toBe(true);
    expect(isNativeDownloadableStreamUrl("https://cdn.example.com/encrypted.m3u8", "audio/mpeg", "encrypted-hls")).toBe(false);
    expect(isNativeDownloadableStreamUrl("https://soundify.mashhad-ix.ir/api/stream/external?id=1", "audio/mpeg")).toBe(false);

    rememberVerifiedPlayableStream(
      "ext-spotify-123",
      {
        url: "https://cf-hls-media.sndcdn.com/playlist/track.m3u8",
        userAgent: "Mozilla/5.0",
        mimeType: "audio/mpeg",
        protocol: "hls",
        durationSec: 192,
      },
      10_000,
    );
    const cached = getVerifiedPlayableStream("ext-spotify-123");
    expect(cached?.url).toBe("https://cf-hls-media.sndcdn.com/playlist/track.m3u8");
    expect(cached?.durationSec).toBe(192);

    vi.advanceTimersByTime(11_000);
    expect(getVerifiedPlayableStream("ext-spotify-123")).toBeNull();

    rememberVerifiedPlayableStream("ext-yt-99", {
      url: "https://rr3---sn.googlevideo.com/videoplayback?itag=140",
    });
    invalidateVerifiedPlayableStream("ext-yt-99");
    expect(getVerifiedPlayableStream("ext-yt-99")).toBeNull();
  });

  it("blocks demo, freestyle, snippet, bass-boosted, tiktok edits and substring artist false positives", () => {
    expect(hasMismatchedVersionQualifier("Blinding Lights", "Blinding Lights (Demo)")).toBe(true);
    expect(hasMismatchedVersionQualifier("Billie Eilish", "Billie Eilish (Freestyle)")).toBe(true);
    expect(hasMismatchedVersionQualifier("Mockingbird", "Mockingbird [Snippet]")).toBe(true);
    expect(hasMismatchedVersionQualifier("Starboy", "Starboy Bass Boosted")).toBe(true);
    expect(hasMismatchedVersionQualifier("Lovely", "Lovely (TikTok Edit)")).toBe(true);
    expect(extractTrackVersionTag("Track (Demo)")).toBe("demo");

    // Short artist token "Ali" must NOT substring-match "Quality" in an unrelated uploader
    expect(
      isMatchingExternalFallback("Love Story", "Ali", "Love Story", "High Quality Audio", 200, 200),
    ).toBe(false);
    // Real artist whole-word match still succeeds cleanly
    expect(
      isMatchingExternalFallback("BILLIE EILISH.", "Armani White", "Armani White - BILLIE EILISH (Official Audio)", "Armani White", 99, 102),
    ).toBe(true);
  });

  it("YouTubeDirectPlugin skips Range header on /range/ URLs, isolates external origin headers, and includes Piped bridge", () => {
    const ytJava = readRepoFile("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(ytJava).toContain("public static boolean isSoundifyBackendUrl(String url)");
    expect(ytJava).toContain("!isSoundifyBackendUrl(trimmed)");
    expect(ytJava).toContain("boolean hasPathOrQueryRange = lowerReq.contains(\"/range/\") || lowerReq.contains(\"range=\")");
    expect(ytJava).toContain("if (!isHls && !hasPathOrQueryRange)");
    expect(ytJava).toContain("captureAudioStreamViaStealthWebView(");
    expect(ytJava.indexOf("\"IOS\"")).toBeLessThan(ytJava.indexOf("\"ANDROID_VR\""));
  });

  it("MediaStorePlugin downloads HLS .m3u8 segments natively before googlevideo Range branching", () => {
    const msJava = readRepoFile("android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java");
    const hlsCheckIdx = msJava.indexOf("if (isLikelyHlsUrl(currentUrl))");
    const rangeCheckIdx = msJava.indexOf("else if (currentUrl.contains(\"googlevideo.com\")");
    expect(hlsCheckIdx).toBeGreaterThan(-1);
    expect(rangeCheckIdx).toBeGreaterThan(hlsCheckIdx);
    expect(msJava).toContain("downloadHlsAudioPlaylistToFile(");
    expect(msJava).toContain("#EXT-X-MAP:");
    expect(msJava).toContain("extractElementaryAudioFromMpegTs(");
    expect(msJava).toContain("if (!isExternal)");
  });

  it("PlayerContext scores mirror candidates instead of racing blindly and cascades to server fallback", () => {
    const playerCtx = readRepoFile("src/context/PlayerContext.tsx").replace(/\r\n/g, "\n");
    expect(playerCtx).toContain("scoreMirrorCandidate");
    expect(playerCtx).toContain("if (!artistOk) {\n      return false;");
    expect(playerCtx).toContain("rememberVerifiedPlayableStream(trackToPlay.id");
    expect(playerCtx).toContain("const serverFallbackUrl = stripFastStartParam(resolveMediaUrl(resolvedAudio))");

    const dlMgr = readRepoFile("src/lib/downloadManager.ts");
    expect(dlMgr).toContain("getVerifiedPlayableStream");
    expect(dlMgr).toContain("isNativeDownloadableStreamUrl");
  });
});
