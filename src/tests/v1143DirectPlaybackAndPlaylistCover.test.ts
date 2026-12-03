import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.1.43 direct playback mirror matching & Spotify-style playlist artwork typography", () => {
  it("uses VPN-resilient timeouts in YouTubeDirectPlugin.java", () => {
    const javaSrc = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8"
    );

    expect(javaSrc).toContain("conn.setConnectTimeout(3800);");
    expect(javaSrc).toContain("conn.setReadTimeout(4500);");
    expect(javaSrc).toContain("long deadline = System.currentTimeMillis() + 5500L;");
    expect(javaSrc).toContain("long deadlineMs = System.currentTimeMillis() + 7500L;");
    expect(javaSrc).toContain("long deadline = System.currentTimeMillis() + 4500L;");
    expect(javaSrc).toContain('getText(apiUrl, WEB_USER_AGENT, null, 4500, 5500)');
  });

  it("supports multi-artist primary query, short words, cross-script Finglish/Persian fallback & Direct Portals in PlayerContext.tsx", () => {
    const playerSrc = fs.readFileSync(path.resolve(process.cwd(), "src/context/PlayerContext.tsx"), "utf8");

    expect(playerSrc).toContain("function extractPrimaryArtist");
    expect(playerSrc).toContain("function buildPrimaryMirrorSearchQuery");
    expect(playerSrc).toContain("function pickCrossScriptMirrorCandidates");
    expect(playerSrc).toContain("filter((w) => w.length >= 2)");
    expect(playerSrc).toContain("hasPersianScript ? tryResolveDirectPortalsPipeline()");
    expect(playerSrc).toContain("}, 13500);");
  });

  it("renders bold Spotify-style typography directly on playlist artwork without pill boxes or borders", () => {
    const mosaicSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/PlaylistMosaic.tsx"), "utf8");
    const homeSrc = fs.readFileSync(path.resolve(process.cwd(), "src/app/page.tsx"), "utf8");
    const librarySrc = fs.readFileSync(path.resolve(process.cwd(), "src/app/library/page.tsx"), "utf8");

    expect(mosaicSrc).not.toContain("SOUNDIFY MIX");
    expect(mosaicSrc).toContain("reserveCornerAction");
    expect(mosaicSrc).toContain("overlaySize?: \"sm\" | \"md\" | \"lg\"");
    expect(homeSrc).toContain("reserveCornerAction");
    expect(homeSrc).not.toContain("{lang === \"fa\" ? mix.badgeFa : mix.badge}");
    expect(librarySrc).toContain("coverText={pl.coverBadge ?? pickText(pl.title, pl.titleFa)}");
    expect(librarySrc).toContain("overlaySize=\"md\"");
  });
});
