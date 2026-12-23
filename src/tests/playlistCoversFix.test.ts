import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function readRepoFile(rel: string) {
  return fs.readFileSync(path.resolve(__dirname, "../..", rel), "utf8");
}

describe("SoundCloud & Spotify playlist cover hydration fixes", () => {
  const ytJava = readRepoFile(
    "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java",
  );
  const connJava = readRepoFile(
    "android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java",
  );
  const optImg = readRepoFile("src/components/OptimizedTrackImage.tsx");

  it("hydrates missing SoundCloud playlist search covers from batched track stubs with avatar fallback", () => {
    expect(ytJava).toContain("https://api-v2.soundcloud.com/tracks?ids=");
    expect(ytJava).toContain("playlistsAwaitingTrackId");
    expect(ytJava).toContain("avatarFallbackByPlaylist");
  });

  it("reuses decrypted Spotify bearer token from ConnectedAccountsPlugin instead of dead pref name", () => {
    expect(connJava).toContain("public static String getCachedSpotifyBearer(Context ctx)");
    expect(ytJava).toContain("ConnectedAccountsPlugin.getCachedSpotifyBearer(appCtx)");
    expect(ytJava).not.toContain('getSharedPreferences("soundify_connected_accounts"');
    expect(ytJava).not.toContain('getString("spotify_access_token"');
  });

  it("backfills missing Spotify playlist covers via auth-free oEmbed in both Library and Global Search", () => {
    expect(connJava).toContain("https://open.spotify.com/oembed?url=");
    expect(connJava).toContain("missingCoverPlaylists");
    expect(ytJava).toContain("https://open.spotify.com/oembed?url=");
    expect(ytJava).toContain("missingCovers");
  });

  it("prevents OptimizedTrackImage from stamping unrelated song covers onto playlist cards", () => {
    expect(optImg).toContain('if (trackId.startsWith("ext-pl-") || trackId.startsWith("conn-")) return;');
  });
});
