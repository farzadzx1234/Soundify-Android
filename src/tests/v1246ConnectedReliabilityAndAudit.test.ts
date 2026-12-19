import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  mergeConnectedPlaylistsSafely,
  type ConnectedAccountsMap,
  type ConnectedPlatformPlaylist,
} from "@/lib/connectedAccounts";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makePl(overrides: Partial<ConnectedPlatformPlaylist> & Pick<ConnectedPlatformPlaylist, "id" | "source" | "title">): ConnectedPlatformPlaylist {
  return {
    externalId: overrides.id,
    creator: overrides.source,
    coverUrl: "",
    trackCount: 10,
    pageUrl: "",
    ...overrides,
  };
}

describe("v1.2.46 Spotify/SoundCloud connected playlist reliability & structural audit fixes", () => {
  const signedInAll: ConnectedAccountsMap = {
    youtube: { platform: "youtube", signedIn: true },
    soundcloud: { platform: "soundcloud", signedIn: true },
    spotify: { platform: "spotify", signedIn: true },
  };

  it("preserves cached Spotify/SoundCloud playlists on transient failure or non-authoritative empty responses", () => {
    const prev: ConnectedPlatformPlaylist[] = [
      makePl({ id: "conn-sp-1", source: "spotify", title: "Daily Mix 1", coverUrl: "https://image-cdn-fa.spotifycdn.com/a", trackCount: 50 }),
      makePl({ id: "conn-sp-2", source: "spotify", title: "My Chill Vibes", coverUrl: "https://image-cdn-fa.spotifycdn.com/b", trackCount: 30 }),
      makePl({ id: "conn-sc-1", source: "soundcloud", title: "Liked Tracks", trackCount: 40 }),
    ];

    // Native timed out / returned empty for Spotify & SoundCloud
    const afterFailure = mergeConnectedPlaylistsSafely(prev, [], signedInAll, "all", {
      spotify: { ok: false, authoritative: false, count: 0, error: "timeout" },
      soundcloud: { ok: false, authoritative: false, count: 0, error: "HTTP_403" },
    });
    expect(afterFailure.map((p) => p.id)).toEqual(["conn-sc-1", "conn-sp-1", "conn-sp-2"]);

    // Partial/non-authoritative Spotify sync returns union rather than shrinking user library
    const partialIncoming: ConnectedPlatformPlaylist[] = [
      makePl({ id: "conn-sp-1", source: "spotify", title: "Daily Mix 1", coverUrl: "", trackCount: 0 }),
      makePl({ id: "conn-sp-3", source: "spotify", title: "Release Radar", coverUrl: "https://image-cdn-fa.spotifycdn.com/c", trackCount: 30 }),
    ];
    const afterPartial = mergeConnectedPlaylistsSafely(prev, partialIncoming, signedInAll, "spotify", {
      spotify: { ok: true, authoritative: false, count: 2 },
    });
    const spIds = afterPartial.filter((p) => p.source === "spotify").map((p) => p.id);
    expect(spIds).toEqual(["conn-sp-1", "conn-sp-3", "conn-sp-2"]);
    // Preserves previously cached coverUrl & trackCount when incoming lacks them
    const dm1 = afterPartial.find((p) => p.id === "conn-sp-1");
    expect(dm1?.coverUrl).toBe("https://image-cdn-fa.spotifycdn.com/a");
    expect(dm1?.trackCount).toBe(50);

    // Explicitly signed-out platform removes its playlists; authoritative empty clears them
    const spSignedOut: ConnectedAccountsMap = {
      ...signedInAll,
      spotify: { platform: "spotify", signedIn: false },
    };
    const afterSignOut = mergeConnectedPlaylistsSafely(prev, [], spSignedOut, "all", {
      soundcloud: { ok: true, authoritative: true, count: 0 },
    });
    expect(afterSignOut).toEqual([]);
  });

  it("hardens ConnectedAccountsPlugin for complete Spotify sync, KeyStore fallback, socket cleanup & SoundCloud v2 playlists", () => {
    const plugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java");
    expect(plugin).toContain("APP_ENC_PREFIX");
    expect(plugin).toContain("sp_cached_playlists_json");
    expect(plugin).toContain("sc_cached_playlists_json");
    expect(plugin).toContain("1280, 900");
    expect(plugin).toContain("playlists_without_albums");
    expect(plugin).toContain("playlist_likes");
    expect(plugin).toContain("system-playlists");
    expect(plugin).toContain("soundCloudApiGet");
    expect(plugin).toContain("platformStatus");
    expect(plugin).toContain("finally {");
    expect(plugin).toContain("updateSoundCloudClientIdPublic");
  });

  it("fixes SoundCloud client_id live scraping & bounds native stream caches in YouTubeDirectPlugin", () => {
    const yt = readRepoFile("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(yt).toContain("updateSoundCloudClientIdPublic");
    expect(yt).toContain(`client_id\\\\s*[:=]\\\\s*[\\"'`);
    expect(yt).toContain("checked < 12");
    expect(yt).toContain("trimMapIfOversized(");
  });

  it("applies audited structural lifecycle & cache-bound fixes across MainActivity, MediaStorePlugin & TS caches", () => {
    const mainActivity = readRepoFile("android/app/src/main/java/com/soundify/app/MainActivity.java");
    expect(mainActivity).toContain("public void onDestroy()");
    expect(mainActivity).toContain("externalOpenExecutor.shutdownNow()");

    const mediaStore = readRepoFile("android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java");
    expect(mediaStore).toContain("protected void handleOnDestroy()");
    expect(mediaStore).toContain("pendingChunkUploads.clear()");

    const autoCat = readRepoFile("src/lib/androidAutoCatalog.ts");
    expect(autoCat).toContain("registeredTrackLookup.size > 300");

    const pers = readRepoFile("src/lib/listeningPersonalization.ts");
    expect(pers).toContain("cachedMixesById.size > 40");
  });
});
