import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { dispatchMediaAction } from "@/lib/androidMediaSession";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("v1.2.26 Playback Stability, Control Center Skip, Spinner, and Header Alignment Fixes", () => {
  it("matches mobile connectivity pill height (h-10) to the adjacent split control pill", () => {
    const shellSrc = readRepoFile("src/liquidglass/LiquidGlassShell.tsx");
    const connBlock = shellSrc.slice(
      shellSrc.indexOf('data-testid="mobile-connectivity-pill"'),
      shellSrc.indexOf('data-testid="mobile-split-control-pill"'),
    );
    expect(connBlock).toContain("inline-flex h-10 px-2.5 items-center");
    expect(connBlock).not.toContain("inline-flex h-9 px-2.5");
  });

  it("pauses ExoPlayer and clears active playing flags on Android task removal so relaunch never auto-plays", () => {
    const javaSrc = readRepoFile(
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
    );
    const taskRemovedStart = javaSrc.indexOf("public void onTaskRemoved(Intent rootIntent)");
    const taskRemovedBlock = javaSrc.slice(taskRemovedStart, taskRemovedStart + 1200);
    expect(taskRemovedBlock).toContain("nativePlayer.setPlayWhenReady(false);");
    expect(taskRemovedBlock).toContain("nativePlayer.pause();");
    expect(taskRemovedBlock).toContain("isPlaying = false;");
    expect(taskRemovedBlock).toContain("nativeSnapshotPlaying = false;");
    expect(taskRemovedBlock).toContain("persistLiveSnapshotIfDue(true);");
    expect(taskRemovedBlock).toContain("stopForegroundService();");

    const playerSrc = readRepoFile("src/context/PlayerContext.tsx");
    expect(playerSrc).toContain("if (st && st.active && (st.isPlaying || st.isBuffering))");
    expect(playerSrc).toContain("if (!localSessionStartedRef.current) {");
    expect(playerSrc).toContain("clearPreservedPlaybackIntent();");
  });

  it("clears buffering state immediately when audio plays instead of waiting 4-5s", () => {
    const javaSrc = readRepoFile(
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
    );
    expect(javaSrc).toContain(
      "boolean activeBuffering = isBufferingState && playWhenReady && !hasSuppression;",
    );
    expect(javaSrc).toContain("if (nativePlayer.isPlaying()) {\n                    activeBuffering = false;\n                }");
    expect(javaSrc).toContain(
      'emitNativeState(postReady ? "ready" : "buffering", null);',
    );
    expect(javaSrc).toContain('emitNativeState(playing ? "ready" : "state", null);');

    const playerSrc = readRepoFile("src/context/PlayerContext.tsx");
    expect(playerSrc).toContain("stablePos > lastAdvancingPlaybackPosRef.current + 0.15");
    expect(playerSrc).toContain(
      'if (state.event !== "buffering" && state.isBuffering === false && isBufferingRef.current)',
    );
  });

  it("prevents passive remote sync snapshots and unguarded visibility events from hijacking active local tracks", () => {
    const syncSrc = readRepoFile("src/context/DeviceSyncContext.tsx");
    expect(syncSrc).toContain("localOwnershipPinnedRef");
    expect(syncSrc).toContain(
      "Never allow passive SSE snapshots to hijack active local playback on this device",
    );
    expect(syncSrc).toContain("!isPinnedLocalPlaying");

    const playerSrc = readRepoFile("src/context/PlayerContext.tsx");
    const visStart = playerSrc.indexOf("const onPageHideOrVisibility = () => {");
    const visBlock = playerSrc.slice(visStart, visStart + 1200);
    expect(visBlock).toContain("webAudioPlaying ||");
    expect(visBlock).toContain("inFlightPlayTrackIdRef.current ||");
    expect(visBlock).toContain("Date.now() - lastUserTrackSwitchAtRef.current < 4_500");
  });

  it("handles Control Center single-tap Next/Prev reliably and passes forcePrev to skip stale seek-to-0 loops", () => {
    const javaSrc = readRepoFile(
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
    );
    expect(javaSrc).toContain("lastSkipPrevReplayElapsedMs");
    expect(javaSrc).toContain('prevData.put("forcePrev", true);');
    expect(javaSrc).toContain('MediaSessionPlugin.sendMediaAction("prev", prevData);');

    const prevHandler = vi.fn();
    dispatchMediaAction("prev", { forcePrev: true }, { onPrev: prevHandler });
    expect(prevHandler).toHaveBeenCalledWith(true);

    dispatchMediaAction("prev", undefined, { onPrev: prevHandler });
    expect(prevHandler).toHaveBeenCalledWith(false);
  });
});
