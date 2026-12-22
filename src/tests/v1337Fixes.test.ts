import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Soundify v1.3.37 Fixes & Global Playlist Search", () => {
  it("1. keeps active APK updater downloads running in background when closing the sheet", () => {
    const dialogSrc = readRepoFile("src/components/AppUpdateDialog.tsx");
    expect(dialogSrc).not.toContain("if (isDownloading) {\n      void cancelInAppApkDownload();");
    expect(dialogSrc).toContain("canDismiss: !isForced");
    expect(dialogSrc).toContain("ادامه دانلود در پس‌زمینه");
    expect(dialogSrc).toContain('if (dlState.phase === "error")');

    const versionSrc = readRepoFile("src/lib/appVersion.ts");
    expect(versionSrc).toContain("Never interrupt or restart an active download");
    expect(versionSrc).toContain('downloadState.phase === "ready"');
  });

  it("2. keeps artwork swipe indicator pill background and text colors atomically synced", () => {
    const npSrc = readRepoFile("src/liquidglass/LiquidGlassNowPlaying.tsx");
    const marker = npSrc.indexOf('data-testid="artwork-swipe-indicator"');
    expect(marker).toBeGreaterThan(-1);
    const pillBlock = npSrc.slice(marker, marker + 2200);
    expect(pillBlock).not.toContain("transition-colors duration-150");
    expect(pillBlock).toContain('armed ? "rgba(255, 255, 255, 0.96)" : "rgba(15, 18, 26, 0.88)"');
    expect(pillBlock).toContain('color: armed ? "#09090b" : "#ffffff"');
    expect(npSrc).toContain("String(0.86 + 0.14 * progress)");
  });

  it("3. places Library Playlists tab immediately after My Songs (local)", () => {
    const libSrc = readRepoFile("src/app/library/page.tsx");
    const localIdx = libSrc.indexOf('id: "local" as const');
    const playlistsIdx = libSrc.indexOf('id: "playlists" as const');
    const likedIdx = libSrc.indexOf('id: "liked" as const');
    expect(localIdx).toBeGreaterThan(-1);
    expect(playlistsIdx).toBeGreaterThan(localIdx);
    expect(likedIdx).toBeGreaterThan(playlistsIdx);
  });

  it("4. simplifies Search Load Link button and adds global Tracks / Playlists switcher", () => {
    const searchSrc = readRepoFile("src/app/search/page.tsx");
    expect(searchSrc).not.toContain("بارگذاری لینک (اپل موزیک / یوتیوب / دیزر / اسپاتیفای / ساندکلود)");
    expect(searchSrc).toContain('pickText("Load Link", "بارگذاری لینک")');
    expect(searchSrc).toContain('pickText("Tracks", "آهنگ‌ها")');
    expect(searchSrc).toContain('pickText("Playlists", "پلی‌لیست‌ها")');
    expect(searchSrc).toContain(".searchExternalPlaylists(");
  });

  it("5. exports warmTrackCoverImage and keeps decoded track artwork during res upgrades", () => {
    const imgSrc = readRepoFile("src/components/OptimizedTrackImage.tsx");
    expect(imgSrc).toContain("export function warmTrackCoverImage");
    expect(imgSrc).toContain("lastDecodedCoverByTrackId");
    expect(imgSrc).toContain('decoding={priority ? "sync" : "async"}');

    const playerSrc = readRepoFile("src/context/PlayerContext.tsx");
    expect(playerSrc).toContain("warmTrackCoverImage(");
  });
});
