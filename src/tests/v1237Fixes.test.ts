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

    const modal = readRepoFile("src/components/ConnectedPlaylistDetailModal.tsx");
    expect(modal).toContain("createPortal(modalNode, document.body)");
    expect(modal).toContain("data-glisse-backdrop");
    expect(modal).toContain("syncAndroidSystemBarsStyle");

    const settings = readRepoFile("src/app/settings/page.tsx");
    expect(settings).toContain("اتصال حساب یوتیوب");
    expect(settings).toContain("اتصال حساب ساندکلود");
    expect(settings).toContain("اتصال حساب اسپاتیفای");
  });
});
