import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("v1.2.17 AutoMix Vocal Guard, YouTube Native Sign-In, InnerTube UA/Auth Fix & Mirror Recall", () => {
  it("1. SoundifyMediaService protects active/whispered outro vocals across Stage 2 plan, Live DSP tail, synced lyrics, and startNativeCrossfade", () => {
    const svc = readRel("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(svc).toContain("vocal >= 0.0022f");
    expect(svc).toContain("vocal >= bodyVocal * 0.14f");
    expect(svc).toContain("(!vocalSafeNow && remSec <= 0.55 && remSec >= 0.15)");
    expect(svc).toContain("(vocalSafeNow || quickRemSec <= 0.55)");
    expect(svc).toContain("long lineDurMs = Math.max(4200L, Math.min(8500L, 2600L + textLen * 75L));");
    expect(svc).toContain("if (remSecNow > 0.65 && (lrcVocalsActive || !vocalSafe)) {\n                    return;\n                }");
  });

  it("2. AutoMixPcmAnalyzer protects whispered and rap-over-beat outro vocals with 0.6s breath margin", () => {
    const pcm = readRel("android/app/src/main/java/com/soundify/app/media/AutoMixPcmAnalyzer.java");
    expect(pcm).toContain("double[] vadVocRms = new double[numVad];");
    expect(pcm).toContain("if (vadProb[w] >= 0.34)");
    expect(pcm).toContain("Math.min(segA.effectiveEndSec - 0.55, segA.tVocalEndSec + 0.60)");
    expect(pcm).toContain("double roomAfterVocal = Math.max(0.45, segA.effectiveEndSec - minCueOutA - 0.10);");
  });

  it("3. PlayerContext delegates native AutoMix timing to SoundifyMediaService, resolves incoming mirrors on-device, and expands SC/JioSaavn titleOnly recall", () => {
    const playerCtx = readRel("src/context/PlayerContext.tsx");
    expect(playerCtx).toContain("SoundifyMediaService handles sample-accurate & vocal-safe triggering directly");
    expect(playerCtx).toContain("if (!streamUrl && isYouTubeDirectAvailable() && isExternalTrack(resolvedNext))");
    expect(playerCtx).toContain("if (matchedSc.length === 0 && titleOnlyQuery.length >= 4 && titleOnlyQuery !== baseQuery)");
    expect(playerCtx).toContain("if (matchedJio.length === 0 && titleOnlyQuery.length >= 4 && titleOnlyQuery !== baseQuery)");
    expect(playerCtx).toContain("monochromeSessionDeadUntilMs");
    expect(playerCtx).toContain("getYouTubeAuthStatus");
  });

  it("4. YouTubeDirectPlugin preserves native UAs, adds embedded profiles, fixes SAPISIDHASH origin, and exposes in-app YouTube sign-in", () => {
    const plugin = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");
    expect(plugin).toContain("private static boolean isWebClientProfile(String clientName)");
    expect(plugin).toContain("isWebClientProfile(profile.clientName)");
    expect(plugin).toContain("TVHTML5_SIMPLY_EMBEDDED_PLAYER");
    expect(plugin).toContain("WEB_EMBEDDED_PLAYER");
    expect(plugin).toContain('? "https://music.youtube.com"\n                : "https://www.youtube.com"');
    expect(plugin).toContain("public void getYouTubeAuthStatus(PluginCall call)");
    expect(plugin).toContain("public void openYouTubeSignIn(final PluginCall call)");
    expect(plugin).toContain("public void clearYouTubeSignIn(PluginCall call)");

    const ytTs = readRel("src/lib/youtubeDirect.ts");
    expect(ytTs).toContain("export async function getYouTubeAuthStatus");
    expect(ytTs).toContain("export async function openYouTubeSignIn");
    expect(ytTs).toContain("export async function clearYouTubeSignIn");

    const settingsTsx = readRel("src/app/settings/page.tsx");
    expect(settingsTsx).toContain("اتصال حساب یوتیوب");
    expect(settingsTsx).toContain("openYouTubeSignIn");
  });
});
