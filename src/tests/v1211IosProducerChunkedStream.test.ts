import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("v1.2.11 IOS_PRODUCER GAPIS, sw.js_data Rotation, Tail-403 Check & Chunked ExoPlayer DataSource", () => {
  it("YouTubeBotGuardEngine uses /youtubei/v1/att/get, sw.js_data visitor minting, and blocks SABR/UMP streams", () => {
    const engine = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeBotGuardEngine.java");

    expect(engine).toContain("https://www.youtube.com/youtubei/v1/att/get?prettyPrint=false");
    expect(engine).toContain("https://www.youtube.com/sw.js_data");
    expect(engine).toContain("fetchSwVisitorData");
    expect(engine).toContain('lower.contains("sabr=1")');
    expect(engine).toContain('lower.contains("ump=1")');
    expect(engine.indexOf("https://m.youtube.com/watch?v=")).toBeLessThan(
      engine.indexOf("https://www.youtube.com/embed/"),
    );
  });

  it("YouTubeDirectPlugin uses IOS_PRODUCER on youtubei.googleapis.com, sw.js_data visitor rotation, and tail-403 probe", () => {
    const plugin = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");

    expect(plugin).toContain("IOS_PRODUCER");
    expect(plugin).toContain("0.147.945");
    expect(plugin).toContain("https://youtubei.googleapis.com");
    expect(plugin).toContain("VISIONOS");
    expect(plugin).toContain("1.02");
    expect(plugin).toContain("visitor_data_sw_v2");
    expect(plugin).toContain('body.put("cpn", generateRandomAlphaNum(16))');
    expect(plugin).toContain("YouTubeBotGuardEngine.fetchSwVisitorData()");
    expect(plugin).toContain("clen - 16384L");
    expect(plugin).toContain("public void probeDirectUrl(PluginCall call)");
    expect(plugin).toContain("PREFETCH_EXECUTOR.execute(() -> getYouTubeVisitorData(appCtx, false))");
    expect(plugin.indexOf('"IOS"')).toBeLessThan(plugin.indexOf('"ANDROID_VR"'));
  });

  it("SoundifyMediaService streams progressive googlevideo URLs in bounded chunks and keeps native headers clean", () => {
    const service = readRel("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    const mediaStore = readRel("android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java");

    expect(service).toContain("FIRST_CHUNK_BYTES = 256L * 1024L");
    expect(service).toContain("NEXT_CHUNK_BYTES = 2048L * 1024L");
    expect(service).toContain("parseTotalLengthFromContentRange");
    expect(service).toContain('lower.contains("googlevideo.com/videoplayback")');
    expect(service).toContain("boolean isBrowserYtUa");

    expect(mediaStore).toContain("boolean isBrowserYtUa");
  });

  it("PlayerContext & youtubeDirect probe Monochrome reachability, prefer audio-first YouTube search, and avoid duplicate mirror races", () => {
    const ytTs = readRel("src/lib/youtubeDirect.ts");
    const playerCtx = readRel("src/context/PlayerContext.tsx");

    expect(ytTs).toContain("export async function probeDirectStreamUrl");
    expect(ytTs).toContain("probeDirectUrl");

    expect(playerCtx).toContain("probeDirectStreamUrl");
    expect(playerCtx).toContain("preferAudioFirst");
    expect(playerCtx).toContain("let mirrorAlreadyAttempted = false;");
    expect(playerCtx).toContain("!mirrorAlreadyAttempted");
  });
});
