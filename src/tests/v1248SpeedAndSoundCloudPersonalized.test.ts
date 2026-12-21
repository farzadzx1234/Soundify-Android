import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.2.48 YouTube iframe_api solver fix, Spotify-speed instant playback & SoundCloud personalized playlists", () => {
  it("fetches YouTube player base.js via /iframe_api with 429 watch-page backoff and extracts live STS", () => {
    const engine = readRepoFile("android/app/src/main/java/com/soundify/app/media/YouTubeBotGuardEngine.java");
    expect(engine).toContain('IFRAME_API_URL = "https://www.youtube.com/iframe_api"');
    expect(engine).toContain("ensurePlayerJsUrlFromIframeApi()");
    expect(engine).toContain("BASE_JS_STS_PATTERN");
    expect(engine).toContain("watchPage429BackoffUntilMs");
    expect(engine).toContain("isPlayerSolverReady()");
  });

  it("updates YouTubeDirectPlugin to guard webAdaptive403UntilMs, over-fetch SC past snippets, and expose transcoding hint cache helper", () => {
    const yt = readRepoFile("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(yt).toContain("isWebClient && YouTubeBotGuardEngine.isPlayerSolverReady()");
    expect(yt).toContain("public static void cacheSoundCloudTranscodingHintFromTrackJson");
    expect(yt).toContain("final int fetchLimit = Math.min(25, Math.max(limit * 3, 18));");
    expect(yt).toContain("PREFETCH_EXECUTOR.execute(() -> getSoundCloudClientId(appCtx, false));");
  });

  it("uses verifiedStreamCache hits immediately, evicts on fallback, parallelizes mirror resolution, uses source-specific thresholds for fast matches, and pre-warms playlist tracks", () => {
    const playerCtx = readRepoFile("src/context/PlayerContext.tsx");
    expect(playerCtx).toContain("const cachedVerifiedStream = !directAudioSource ? getVerifiedPlayableStream(trackToPlay.id) : null;");
    expect(playerCtx).toContain("invalidateVerifiedPlayableStream(curr.id);");
    expect(playerCtx).toContain("resolveFirstMatchingInParallel");
    expect(playerCtx).toContain("match.score >= 165");
    expect(playerCtx).toContain('match.source === "youtube" && match.score >= 140');
    expect(playerCtx).toContain('match.source === "direct" && match.score >= 145');
    expect(playerCtx).toContain("warmTracksForInstantPlay");
    expect(playerCtx).not.toContain("}, 2200);");

    const modal = readRepoFile("src/components/ConnectedPlaylistDetailModal.tsx");
    expect(modal).toContain("warmTracksForInstantPlay?.(tracks, 3)");
    expect(modal).toContain("onPointerDown=");
  });

  it("separates SoundCloud personalized mixes from generic genre charts, supports stations/play-history/stream, adds headless discover capture, and ranks mixes first", () => {
    const plugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java");
    expect(plugin).toContain("isSoundCloudGenericShelfUrn");
    expect(plugin).toContain("isSoundCloudPersonalizedPlaylist");
    expect(plugin).toContain('"sys-" + urn.substring("soundcloud:system-playlists:".length())');
    expect(plugin).toContain("/me/library/stations?limit=30");
    expect(plugin).toContain("/me/play-history/tracks?limit=40");
    expect(plugin).toContain("/me/play-history/contexts?limit=25");
    expect(plugin).toContain("/stream?limit=40");
    expect(plugin).toContain("captureSoundCloudDiscoverViaWebView");
    expect(plugin).toContain('if ("play-history".equals(externalId))');
    expect(plugin).toContain('if ("stream".equals(externalId))');
    expect(plugin).toContain("YouTubeDirectPlugin.cacheSoundCloudTranscodingHintFromTrackJson(trObj);");
    expect(plugin).not.toContain('scEndpoints.add("/me/playlists?limit=50");');

    const hub = readRepoFile("src/components/ConnectedPlatformsHub.tsx");
    expect(hub).toContain('title.includes("daily drop")');
    expect(hub).toContain('title.includes("weekly wave")');
    expect(hub).toContain('title.includes("the upload")');
    expect(hub).toContain('title.includes("recently played")');
  });
});
