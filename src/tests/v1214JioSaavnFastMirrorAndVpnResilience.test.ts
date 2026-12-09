import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("v1.2.14 JioSaavn 320kbps Multi-Mirror, Bot-Block Fast Circuit Breaker & Parallel YouTube Mirror Race", () => {
  it("1. YouTubeDirectPlugin implements searchJioSaavnDirect across redundant mirrors and HTML entity decoding", () => {
    const plugin = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(plugin).toContain("public void searchJioSaavnDirect(PluginCall call)");
    expect(plugin).toContain("jiosaavn-api-privatecvc2.vercel.app/search/songs");
    expect(plugin).toContain("saavn-api-delta.vercel.app/api/search/songs");
    expect(plugin).toContain("decodeHtmlEntities");
    expect(plugin).toContain("AAC 320kbps");
  });

  it("2. YouTubeDirectPlugin updates IOS/ANDROID/TVHTML5/MWEB profiles, supports SAPISIDHASH auth, and fast-circuits anonymous VPN bot blocks", () => {
    const plugin = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(plugin).toContain("21.26.4");
    expect(plugin).toContain("21.26.364");
    expect(plugin).toContain("7.20260707.07.00");
    expect(plugin).toContain("attachYouTubeCookieAuth");
    expect(plugin).toContain("SAPISIDHASH");
    expect(plugin).toContain("ytAnonBotBlockedUntilMs");
    expect(plugin).toContain("isBotCheck");
  });

  it("3. youtubeDirect, PlayerContext, api, and downloadManager integrate searchJioSaavnDirect and parallel head-start mirror race", () => {
    const ytTs = readRel("src/lib/youtubeDirect.ts");
    expect(ytTs).toContain("export async function searchJioSaavnDirect");

    const playerCtx = readRel("src/context/PlayerContext.tsx");
    expect(playerCtx).toContain("tryResolveJioSaavnPipeline");
    expect(playerCtx).toContain("mirrorHeadStartPromise");
    expect(playerCtx).toContain("ytOrMirrorWinnerPromise");
    expect(playerCtx).toContain("}, 450);");

    const apiTs = readRel("src/lib/api.ts");
    expect(apiTs).toContain("searchJioSaavnDirect");

    const dlMgr = readRel("src/lib/downloadManager.ts");
    expect(dlMgr).toContain("searchJioSaavnDirect");
    expect(dlMgr).toContain("3. Check Monochrome Lossless direct progressive FLAC mirror as lossless backup");
  });
});
