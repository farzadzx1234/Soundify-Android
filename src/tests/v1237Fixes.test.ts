import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeConnectedTrackItem } from "@/lib/connectedAccounts";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.2.37 WebView resume black-screen fix, Car Bluetooth zero-lag lyrics & Connected Platforms Library", () => {
  it("protects MainActivity WebView renderer priority, handles onRenderProcessGone, and restores surface onResume", () => {
    const mainActivity = readRepoFile("android/app/src/main/java/com/soundify/app/MainActivity.java");
    expect(mainActivity).toContain("RENDERER_PRIORITY_IMPORTANT");
    expect(mainActivity).toContain("onRenderProcessGone");
    expect(mainActivity).toContain("recoverDeadWebView()");
    expect(mainActivity).toContain("wv.onResume()");
    expect(mainActivity).toContain("wv.resumeTimers()");
    expect(mainActivity).toContain("window.__soundifyForceRepaint");

    const bridgeTs = readRepoFile("src/lib/androidBridge.ts");
    expect(bridgeTs).toContain("__soundifyForceRepaint");
  });

  it("removes 3.8s Car Bluetooth lyrics throttle and adds AVRCP lead compensation + screen-off scheduler", () => {
    const svc = readRepoFile("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(svc).toContain("MIN_CAR_LYRIC_INTERVAL_MS = 750L");
    expect(svc).toContain("AVRCP_LYRIC_LEAD_MS = 320L");
    expect(svc).toContain("carLyricSchedulerRunnable");
    expect(svc).toContain("resolveEffectiveCarPositionMs");
    expect(svc).toContain("scheduleNextCarLyricLocked");
    expect(svc).toContain("!parsed.isEmpty() || !alreadyHasNativeForTrack");
    expect(svc).toContain("registerAudioDeviceCallback");
  });

  it("implements native ConnectedAccountsPlugin for YouTube, SoundCloud, and Spotify + registers it in MainActivity", () => {
    const plugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java");
    expect(plugin).toContain('@CapacitorPlugin(name = "ConnectedAccounts")');
    expect(plugin).toContain("getConnectedAccountsStatus");
    expect(plugin).toContain("connectAccount");
    expect(plugin).toContain("disconnectAccount");
    expect(plugin).toContain("fetchConnectedPlaylists");
    expect(plugin).toContain("fetchConnectedPlaylistTracks");
    expect(plugin).toContain("ALLOWED_API_HOSTS");

    const mainActivity = readRepoFile("android/app/src/main/java/com/soundify/app/MainActivity.java");
    expect(mainActivity).toContain("registerPlugin(ConnectedAccountsPlugin.class)");
  });

  it("normalizes connected playlist tracks across YouTube, SoundCloud, and Spotify cleanly", () => {
    const yt = normalizeConnectedTrackItem({
      id: "ext-youtube-dQw4w9WgXcQ",
      title: "Sample YT Track",
      artistName: "Channel",
      durationSec: 212,
      coverUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      pageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      source: "youtube",
    });
    expect(yt?.source).toBe("youtube");
    expect(yt?.pageUrl).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");

    const sc = normalizeConnectedTrackItem({
      id: "ext-sc-123456789",
      title: "Sample SC Track",
      artistName: "Producer",
      durationSec: 185,
      coverUrl: "https://i1.sndcdn.com/artworks-abc-t500x500.jpg",
      pageUrl: "https://soundcloud.com/artist/track",
      source: "soundcloud",
    });
    expect(sc?.source).toBe("soundcloud");

    const sp = normalizeConnectedTrackItem({
      id: "ext-spotify-4uLU6hMCjMI75M1A2tKUQC",
      title: "Sample Spotify Track",
      artistName: "Artist",
      album: "Album",
      durationSec: 213,
      pageUrl: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
      source: "spotify",
    });
    expect(sp?.source).toBe("spotify");
  });

  it("wires ConnectedPlatformsHub & detail modal into Library Playlists and Settings", () => {
    const lib = readRepoFile("src/app/library/page.tsx");
    expect(lib).toContain("ConnectedPlatformsHub");

    const hub = readRepoFile("src/components/ConnectedPlatformsHub.tsx");
    expect(hub).toContain("connected-platforms-hub");
    expect(hub).toContain("ConnectedPlaylistDetailModal");
    expect(hub).toContain("fetchConnectedPlaylistTracksNative");
    expect(hub).toContain("getPlaylistDisplayRank");
    expect(hub).toContain("\\bdaily\\s*mix\\s*(\\d+)?\\b");

    const modal = readRepoFile("src/components/ConnectedPlaylistDetailModal.tsx");
    expect(modal).toContain("createPortal(modalNode, document.body)");
    expect(modal).toContain("data-sheet-backdrop");
    expect(modal).toContain("syncAndroidSystemBarsStyle");

    const settings = readRepoFile("src/app/settings/page.tsx");
    expect(settings).toContain("اتصال حساب یوتیوب");
    expect(settings).toContain("اتصال حساب ساندکلود");
    expect(settings).toContain("اتصال حساب اسپاتیفای");
  });

  it("discovers personalized platform mixes across YouTube, SoundCloud, and Spotify with Keystore-encrypted auth & hardened WebView", () => {
    const plugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/ConnectedAccountsPlugin.java");
    expect(plugin).toContain("FEmusic_home");
    expect(plugin).toContain("https://music.youtube.com/youtubei/v1/next");
    expect(plugin).toContain("mixed-selections");
    expect(plugin).toContain("/v1/me/top/tracks");
    expect(plugin).toContain("AndroidKeyStore");
    expect(plugin).toContain("AES/GCM/NoPadding");
    expect(plugin).toContain("isAllowedSignInUrl");
    expect(plugin).toContain("sanitizeSignInUserAgent");
    expect(plugin).toContain("setAllowFileAccess(false)");
    expect(plugin).toContain("LAYOUT_DIRECTION_RTL");

    const ytPlugin = readRepoFile("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(ytPlugin).toContain("setAllowFileAccess(false)");
    expect(ytPlugin).toContain("accounts.google.com");

    // v1.2.39 Spotify Web Player EME DRM + Desktop UA + Pathfinder + SoundCloud mobile cookie domains
    expect(plugin).toContain("PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID");
    expect(plugin).toContain("ws.setUserAgentString(WEB_DESKTOP_UA);");
    expect(plugin).toContain("extractSpotifyPathfinderNode");
    expect(plugin).toContain("spotifyPathfinderCache.clear()");
    expect(plugin).toContain("https://m.soundcloud.com");
    expect(plugin).toContain("h.put(\"Cookie\", \"sp_dc=\" + spDc);");
    expect(plugin).toContain("decor.addView(wv, 0, new ViewGroup.LayoutParams(1280, 900))");
    expect(plugin).toContain("hostRoot.removeView(wv)");
    expect(plugin).toContain("XMLHttpRequest.prototype.send");
    expect(plugin).toContain("user-widget-link");
  });

  it("renders square edge-to-edge covers, multi-fallback PlaylistMosaic covers, and single-row modal actions", () => {
    const optImg = readRepoFile("src/components/OptimizedTrackImage.tsx");
    expect(optImg).toContain("isYtLetterbox43");
    expect(optImg).toContain("naturalWidth < 64");
    expect(optImg).toContain("referrerPolicy=\"no-referrer\"");

    const mosaic = readRepoFile("src/components/PlaylistMosaic.tsx");
    expect(mosaic).toContain("extractYouTubeIdClient(imgSrc) ||");
    expect(mosaic).toContain("referrerPolicy=\"no-referrer\"");
    expect(mosaic).toContain("mqdefault.jpg");

    const modal = readRepoFile("src/components/ConnectedPlaylistDetailModal.tsx");
    expect(modal).not.toContain("flex-wrap items-center gap-2 mt-4");
    expect(modal).not.toContain("playTrack(tr, tracks, idx,");
    expect(modal).toContain("playTrack(tr, tracksRef.current, 0, true, contextId)");
    expect(modal).toContain("[&>span:nth-child(2)]:hidden sm:[&>span:nth-child(2)]:inline");
    expect(modal).toContain("registerBackButtonHandler");
    expect(modal).toContain("playlist-modal-status-banner");
    expect(modal).toContain("isTrackInCustomPlaylist");
  });
});
