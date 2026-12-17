import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("v1.1.29 regression fixes: car Bluetooth AVRCP live lyrics stability & zero bitmap flooding", () => {
  it("SoundifyMediaService rate-limits AVRCP car lyrics, omits Bitmaps on lyric ticks, and caches Bluetooth output status", () => {
    const servicePath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
    );
    const src = fs.readFileSync(servicePath, "utf8").replace(/\r\n/g, "\n");

    // Updated in v1.2.37: 750ms AVRCP floor (was 3800ms) eliminates 2+ sec car display lag while keeping stability
    expect(src).toContain("MIN_CAR_LYRIC_INTERVAL_MS = 750L");
    expect(src).toContain("PLAYBACK_STATE_HEARTBEAT_MS = 5000L");
    expect(src).toContain("MAX_CAR_LYRIC_LENGTH = 64");
    expect(src).toContain("isBluetoothAudioOutputConnectedCached(");
    expect(src).toContain("sanitizeAvrcpText");
    expect(src).toContain("Character.isSurrogate(c)");
    expect(src).toContain("if (!isLyricUpdate) {\n            notifyAutoStateListeners();\n        }");
    expect(src).toContain("if (!isLyricUpdate && cachedArtworkBitmap != null && !cachedArtworkBitmap.isRecycled())");
    expect(src).toContain("decodeSampledBitmap(imgBytes, 512)");
    expect(src).toContain("elapsedDeltaMs < PLAYBACK_STATE_HEARTBEAT_MS");

    // Preserve previous v1.1.28 audio focus & timeout invariants
    expect(src).not.toMatch(/^\s*requestAudioFocus\(\);/m);
    expect(src).toContain(".setReadTimeoutMs(60_000)");
    expect(src).toContain("setCarLyricLine");
  });

  it("PlayerContext suppresses duplicate JS updateAndroidCarLyric calls during native playback and listens for Settings changes", () => {
    const playerPath = path.resolve(process.cwd(), "src/context/PlayerContext.tsx");
    const playerSrc = fs.readFileSync(playerPath, "utf8");
    expect(playerSrc).toContain("soundify-car-lyrics-changed");
    expect(playerSrc).toContain("if (nativeAudioActiveRef.current && enabled && isPlaying)");
    expect(playerSrc).toContain("updateAndroidCarLyric");
    expect(playerSrc).toContain("setAndroidSyncedLyrics");

    const settingsPath = path.resolve(process.cwd(), "src/app/settings/page.tsx");
    const settingsSrc = fs.readFileSync(settingsPath, "utf8");
    expect(settingsSrc).toContain("soundify-car-lyrics-changed");
  });
});
