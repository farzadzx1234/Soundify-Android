import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.1.25 Fixes: Active-Switch Native State Guard, Epoch Isolation, and Export Pipeline", () => {
  it("1. PlayerContext tracks nativeStopIssuedAtRef and guards native resume with lastNativeStreamUrlRef", () => {
    const playerCtx = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );

    expect(playerCtx).toContain("const nativeStopIssuedAtRef = useRef<number>(0);");
    expect(playerCtx).toContain("nativeStopIssuedAtRef.current = Date.now();");
    expect(playerCtx).toContain('lastNativeStreamUrlRef.current = "";');
    expect(playerCtx).toContain("Boolean(lastNativeStreamUrlRef.current)");
  });

  it("2. hydrateFromNativeAudioState rejects stale ticks during user pause, in-flight switch, and post-stop grace window", () => {
    const playerCtx = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );

    expect(playerCtx).toContain("if (userPausedIntentRef.current && currentTrackRef.current) {\n        return;\n      }");
    expect(playerCtx).toContain(
      "if (inFlightPlayTrackIdRef.current && targetId !== inFlightPlayTrackIdRef.current) {\n        return;\n      }",
    );
    expect(playerCtx).toContain("Date.now() - nativeStopIssuedAtRef.current < 3_500");
    expect(playerCtx).toContain("targetId !== currentTrackRef.current.id");
    expect(playerCtx).toContain("if (state.active && (state.isPlaying || state.isBuffering || state.trackId))");
  });

  it("3. SoundifyMediaService uses nativeStreamEpoch, invalidates state synchronously on nativeStop, and keeps 60s timeout", () => {
    const javaSrc = fs.readFileSync(
      path.resolve(
        __dirname,
        "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
      ),
      "utf8",
    );

    expect(javaSrc).toContain("private final AtomicLong nativeStreamEpoch = new AtomicLong(0L);");
    expect(javaSrc).toContain("final long myEpoch = nativeStreamEpoch.incrementAndGet();");
    expect(javaSrc).toContain("if (nativeStreamEpoch.get() != myEpoch) {");
    expect(javaSrc).toContain("if (nativeAudioActive) {\n                emitNativeState(\"state\", null);\n            }");

    const stopIdx = javaSrc.indexOf("public void nativeStop() {");
    const postIdx = javaSrc.indexOf("mainHandler.post(() -> {", stopIdx);
    const syncStopBlock = javaSrc.slice(stopIdx, postIdx);
    expect(syncStopBlock).toContain("nativeStreamEpoch.incrementAndGet();");
    expect(syncStopBlock).toContain("nativeAudioActive = false;");
    expect(syncStopBlock).toContain('currentTrackId = "";');
    expect(syncStopBlock).toContain('lastNativeStreamUrl = "";');
    expect(javaSrc).toContain(".setReadTimeoutMs(60_000)");
  });

  it("4. package.json defines build:export and android:build with OUTPUT_EXPORT=true", () => {
    const pkgJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };

    expect(pkgJson.scripts?.["build:export"]).toContain("OUTPUT_EXPORT='true'");
    expect(pkgJson.scripts?.["android:build"]).toContain("npm run build:export");
  });
});
