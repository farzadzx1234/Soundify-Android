import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.2.25 Android Direct Downloads, Offline-Independent Global Downloads, Mobile Status Pill, Fast Reconnect, Split Queue Controls & Track-Switch Race Guards", () => {
  it("allows Android native external downloads with empty audioUrl, VPN navigator.onLine=false, and offline backend", () => {
    const dlSrc = fs.readFileSync(
      path.resolve(__dirname, "../lib/downloadManager.ts"),
      "utf8",
    );

    // 1. Android native VPN must not hard-block on navigator.onLine === false
    expect(dlSrc).toContain("function isOfflineDownloadBlocked(): boolean");
    expect(dlSrc).toContain("if (isAndroidNative()) return false;");
    expect(dlSrc).toContain("if (isOfflineDownloadBlocked())");

    // 2. External tracks on Android native with cleared audioUrl must enter native direct pipeline
    expect(dlSrc).toContain("if (!rawAudioUrl && !(isAndroidNative() && isExternalDownload))");
    expect(dlSrc).toContain("isExternalDownload ||");

    // 3. Direct downloads remain authorized via persisted access, verified stream, or cached user when backend is down
    expect(dlSrc).toContain("async function isDirectDownloadAllowed(hasVerifiedPlayable = false)");
    expect(dlSrc).toContain("getCachedUserSync()");
    expect(dlSrc).toContain("hasGlobalSearchPrivilege(cached.user)");
  });

  it("restores clickable mobile Online/Offline status pill and rapid 2.5s auto-reconnect without navigator.onLine short-circuit", () => {
    const shellSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassShell.tsx"),
      "utf8",
    );
    const resilienceSrc = fs.readFileSync(
      path.resolve(__dirname, "../lib/networkResilience.ts"),
      "utf8",
    );

    expect(shellSrc).toContain('data-testid="mobile-connectivity-pill"');
    expect(shellSrc).toContain("handleManualReconnect");
    expect(shellSrc).toContain("const delayMs = onlineNow ? 25000 : 2500;");
    expect(shellSrc).toContain("subscribeToAppState((inFg) =>");
    // Must not short-circuit verifyConnectivity on !navigator.onLine under Android VPN
    const verifyStart = shellSrc.indexOf("const verifyConnectivity = async");
    const verifyEnd = shellSrc.indexOf("verifyConnectivityRef.current = verifyConnectivity;");
    const verifyBlock = shellSrc.slice(verifyStart, verifyEnd);
    expect(verifyBlock).not.toContain("if (typeof navigator !== \"undefined\" && !navigator.onLine)");

    // NetworkResilience must also subscribe to native app foreground resume with fast recovery
    expect(resilienceSrc).toContain("subscribeToAppState((inForeground) =>");
    expect(resilienceSrc).toContain("void this.probeNow(true);");
  });

  it("renders Queue bottom Shuffle, Repeat, and AutoMix controls inside one unified divider-separated Liquid Glass capsule", () => {
    const npSrc = fs.readFileSync(
      path.resolve(__dirname, "../liquidglass/LiquidGlassNowPlaying.tsx"),
      "utf8",
    );

    expect(npSrc).toContain('data-testid="queue-mode-split-pill"');
    expect(npSrc).toContain('data-testid="queue-mode-divider-1"');
    expect(npSrc).toContain('data-testid="queue-mode-divider-2"');
  });

  it("guards against stale STATE_ENDED, dual-player ended events, and premature native state hydration during track switches", () => {
    const javaSrc = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java"),
      "utf8",
    );
    const playerSrc = fs.readFileSync(
      path.resolve(__dirname, "../context/PlayerContext.tsx"),
      "utf8",
    );

    // Java: clear previous media items before setMediaItem and guard STATE_ENDED during switches/startup
    expect(javaSrc).toContain("lastNativeStreamStartElapsedMs = SystemClock.elapsedRealtime();");
    expect(javaSrc).toContain("if (SystemClock.elapsedRealtime() - lastNativeStreamStartElapsedMs < 1500L && currentPositionSec < 1.5)");
    expect(javaSrc).toContain("nativePlayer.clearMediaItems();\n                    nativePlayer.setAudioAttributes");

    // JS: guard HTML5 onEnded when native ExoPlayer or switch is active, guard native "ended", and guard inactive-native hydration
    expect(playerSrc).toContain("nativeAudioActiveRef.current ||\n        isSettingSourceRef.current ||\n        inFlightPlayTrackIdRef.current");
    expect(playerSrc).toContain("state.event === \"ended\"");
    expect(playerSrc).toContain("Date.now() - nativeStopIssuedAtRef.current < 3_500");
    expect(playerSrc).toContain("const webAudioPlaying = Boolean(audio && !audio.paused && !audio.ended);");
  });
});
