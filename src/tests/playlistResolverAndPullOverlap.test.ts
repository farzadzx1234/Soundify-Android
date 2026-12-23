import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function readRepoFile(rel: string) {
  return fs.readFileSync(path.resolve(__dirname, "../..", rel), "utf8");
}

describe("Playlist resolver fallback hardening & PullToRefresh overlap fix", () => {
  const ytJava = readRepoFile(
    "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java",
  );
  const ytTs = readRepoFile("src/lib/youtubeDirect.ts");
  const importerTsx = readRepoFile("src/components/ExternalPlaylistImporter.tsx");
  const pullTsx = readRepoFile("src/components/PullToRefresh.tsx");

  it("handles YouTube Music, Mix/Radio, lockup, and panel renderers in resolveYouTubePlaylistDirect", () => {
    expect(ytJava).toContain("parseYtWebPlaylistVideoNode");
    expect(ytJava).toContain("parseYtMusicPlaylistVideoNode");
    expect(ytJava).toContain("parseYtLockupPlaylistVideoNode");
    expect(ytJava).toContain('obj.has("musicResponsiveListItemRenderer")');
    expect(ytJava).toContain('obj.has("playlistPanelVideoRenderer")');
    expect(ytJava).toContain('obj.has("lockupViewModel")');
    expect(ytJava).toContain("https://music.youtube.com/youtubei/v1/browse?prettyPrint=false");
    expect(ytJava).toContain("https://music.youtube.com/youtubei/v1/next?prettyPrint=false");
    expect(ytJava).toContain("https://www.youtube.com/youtubei/v1/next?prettyPrint=false");
    expect(ytJava).toContain("extractYouTubePlaylistHeaderMeta");
  });

  it("retries SoundCloud client_id refresh when cached ID is absent in resolveSoundCloudLink", () => {
    const start = ytJava.indexOf("public void resolveSoundCloudLink(PluginCall call)");
    const slice = ytJava.slice(start, start + 1200);
    expect(slice).toContain("getSoundCloudClientId(appCtx, false)");
    expect(slice).toContain("getSoundCloudClientId(appCtx, true)");
  });

  it("gives native multi-strategy playlist resolvers enough timeout headroom over VPN", () => {
    expect(ytTs).toContain("setTimeout(() => resolve(null), 15000)");
    expect(ytTs).toContain("setTimeout(() => resolve(null), 14000)");
  });

  it("sanitizes raw backend Python/yt_dlp stderr errors and sets dir=auto on error text", () => {
    expect(importerTsx).toContain("no module named|yt_dlp|yt-dlp|\\/usr\\/bin\\/python|traceback|enoent|spawn\\s");
    expect(importerTsx).toContain('dir="auto"');
  });

  it("keeps the PullToRefresh indicator cleanly above content instead of overlapping headings", () => {
    expect(pullTsx).toContain("translate3d(0, ${damped - 44}px, 0)");
    expect(pullTsx).toContain("translate3d(0, ${damped}px, 0)");
    expect(pullTsx).toContain("translate3d(0, -44px, 0)");
    expect(pullTsx).not.toContain("damped * 0.55");
  });
});
