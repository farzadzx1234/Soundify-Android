import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const readRepo = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.2.28 Live-Diagnosed Ping-Pong Bridge Race, .m4a Fragment Duration, and Deezer/Apple Resolver Fixes", () => {
  it("prevents ACTION_START_SERVICE / ACTION_SYNC_STATE / ACTION_PLAY intents from overwriting active native metadata", () => {
    const mediaService = readRepo(
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
    );
    const pluginSrc = readRepo(
      "android/app/src/main/java/com/soundify/app/media/MediaSessionPlugin.java",
    );

    expect(pluginSrc).toContain("public static void syncLastMetadata(");
    expect(pluginSrc).toContain("if (activeService == null || !activeService.isNativeAudioActive())");
    expect(mediaService).toContain("public boolean isNativeAudioActive()");
    expect(mediaService).toContain("MediaSessionPlugin.syncLastMetadata(");

    const startBlock = mediaService.slice(
      mediaService.indexOf("case ACTION_START_SERVICE:"),
      mediaService.indexOf("case ACTION_PAUSE:"),
    );
    expect(startBlock).toContain("updateMetadataFromBridge(");
    expect(startBlock).not.toMatch(/^\s*updateMetadata\(/m);
  });

  it("rejects bogus <=20s fragment probe durations on large offline audio files and self-heals existing .meta.json", () => {
    const mediaStore = readRepo(
      "android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java",
    );
    expect(mediaStore).toContain(
      "private int resolvePlausibleDurationSec(File audioFile, int probedDuration, int passedDuration)",
    );
    expect(mediaStore).toContain("audioFile.length() > 400_000L");
    expect(mediaStore).toContain("if (f.length() > 400_000L && metaDur <= 20)");

    const mediaService = readRepo(
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
    );
    const playerSrc = readRepo("src/context/PlayerContext.tsx");
    expect(playerSrc).toContain("const isImplausibleFragmentDur =");
    expect(mediaService).toContain("if (durSecCand > 20.0 || (currentDurationSec <= 0.0");
  });

  it("folds Turkish/accented characters in isRelaxedMirrorMatch, keeps score >= 85, and expands Deezer/Apple fallback resolution", () => {
    const playerSrc = readRepo("src/context/PlayerContext.tsx");
    expect(playerSrc).toContain('.replace(/\\u0131/g, "i")');
    expect(playerSrc).toContain('.replace(/[\\u015F\\u015E]/g, "s")');
    expect(playerSrc).toContain("score = 88;");
    expect(playerSrc).toContain("Tier 3 safe fallback");
    expect(playerSrc).toContain("for (const entry of matchedYt.slice(0, 5))");
    expect(playerSrc).toContain("for (const entry of matchedSc.slice(0, 5))");
    expect(playerSrc).toContain("12000");
    expect(playerSrc).not.toContain(
      "if (matchedYt.length === 0 && !cleanArtist && titleOnlyQuery && titleOnlyQuery !== baseQuery)",
    );
  });
});
