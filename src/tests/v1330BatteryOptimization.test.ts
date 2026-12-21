import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";

const root = path.resolve(__dirname, "../..");

function read(relPath: string): string {
  return fs.readFileSync(path.join(root, relPath), "utf8");
}

describe("v1.3.30 Battery & Background CPU Optimization + AVRCP/MediaControl Safety", () => {
  const serviceSrc = read("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
  const mainActivitySrc = read("android/app/src/main/java/com/soundify/app/MainActivity.java");
  const dspSrc = read("android/app/src/main/java/com/soundify/app/media/AutoMixDspProcessor.java");
  const resilienceSrc = read("src/lib/networkResilience.ts");
  const shellSrc = read("src/liquidglass/LiquidGlassShell.tsx");
  const appShellSrc = read("src/components/AppShell.tsx");
  const mobileSyncSrc = read("src/lib/mobileSync.ts");
  const deviceSyncSrc = read("src/context/DeviceSyncContext.tsx");
  const playerSrc = read("src/context/PlayerContext.tsx");
  const bufferMgrSrc = read("src/lib/audioBufferManager.ts");

  describe("1. Native Wi-Fi Lock, Duplicate WakeLock & Disk fsync Fixes", () => {
    it("removes WIFI_MODE_FULL_LOW_LATENCY on Android 10+ and prevents duplicate PARTIAL_WAKE_LOCK", () => {
      expect(serviceSrc).not.toContain("WIFI_MODE_FULL_LOW_LATENCY");
      expect(serviceSrc).toContain("if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q)");
      expect(serviceSrc).toContain("wifiLock = null;");
      expect(serviceSrc).toContain("boolean exoHoldsWakeLock = nativeAudioActive && nativePlayer != null && nativePlayer.isPlaying();");
      expect(serviceSrc).toContain("nextDeckPlayer.setWakeMode(androidx.media3.common.C.WAKE_MODE_NONE);");
    });

    it("uses async apply() for periodic snapshots and widens interval to 15s", () => {
      expect(serviceSrc).toContain("saveClientSnapshotJson(ctx, stateJson, false);");
      expect(serviceSrc).toContain("editor.apply();");
      expect(serviceSrc).toContain("(nowMs - lastLiveSnapshotCommitElapsedMs) < 15000L");
      expect(serviceSrc).toContain("forceImmediate\n        );");
    });
  });

  describe("2. Background WebView Bridge Flood, DSP Bypass & AutoMix Gating", () => {
    it("tracks Activity foreground state and stops periodic bridge emits when backgrounded", () => {
      expect(serviceSrc).toContain("public void setActivityForeground(final boolean foreground)");
      expect(serviceSrc).toContain("boolean uiVisible = activityForeground && screenInteractive;");
      expect(serviceSrc).toContain("if (uiVisible) {\n                    emitNativeState(\"state\", null);\n                }");
      expect(serviceSrc).toContain("long nextTickMs = transitionImminent ? 250L : (uiVisible ? 450L : 1500L);");
      expect(mainActivitySrc).toContain("mediaSvc.setActivityForeground(false);");
      expect(mainActivitySrc).toContain("mediaSvc.setActivityForeground(true);");
      expect(mainActivitySrc).toContain("window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);");
      expect(mainActivitySrc).not.toContain("wv.pauseTimers()");
      expect(mainActivitySrc).not.toContain("wv.onPause()");
    });

    it("gates RMS DSP math, 3.0x intro scanning, PCM analyzer, and optimizes chunk/buffer sizes", () => {
      expect(dspSrc).toContain("public void setRmsAnalysisActive(boolean active)");
      expect(dspSrc).toContain("boolean needRms = rmsAnalysisActive || normActive || autoMixActive || processedBlocks < 24;");
      expect(dspSrc).toContain("if (!needRms && !autoMixActive && targetHighPassHz <= 25.0f && hpWet <= 0.001f && !normActive)");
      expect(serviceSrc).toContain("if (nativeAutoMixEnabled && !isCrossfading)");
      expect(serviceSrc).toContain("if (nativeAutoMixEnabled && !isExternalPair && !captureAUrl.isEmpty() && !captureBUrl.isEmpty())");
      expect(serviceSrc).toContain("private static final long NEXT_CHUNK_BYTES = 2048L * 1024L;");
      expect(serviceSrc).toContain(".setBufferDurationsMs(20_000, 60_000, 200, 800)");
      expect(serviceSrc).toContain(".setBackBuffer(30_000, true)");
    });
  });

  describe("3. Web / React Background Network & Snapshot Storm Elimination", () => {
    it("stops background network probes and applies capped exponential backoff", () => {
      expect(resilienceSrc).toContain("private isHiddenOrBackground(): boolean");
      expect(resilienceSrc).toContain("!isAppInForeground()");
      expect(resilienceSrc).toContain("MAX_RECOVERY_BACKOFF_MS = 15000");
      expect(resilienceSrc).toContain("HEALTHY_HEARTBEAT_INTERVAL_MS = 45000");
      expect(shellSrc).toContain("const isUiHidden = () =>");
      expect(shellSrc).toContain("!isAppInForeground() || (typeof document !== \"undefined\" && document.hidden)");
      expect(shellSrc).toContain("clearTimeout(pollTimer);");
      expect(appShellSrc).toContain("if (!isAppInForeground() || (typeof document !== \"undefined\" && document.hidden))");
      expect(mobileSyncSrc).toContain("if (!isAppInForeground() || (typeof document !== \"undefined\" && document.hidden)) return;");
      expect(bufferMgrSrc).toContain("if (!isAppInForeground() || (typeof document !== \"undefined\" && document.hidden)) return false;");
    });

    it("skips unnecessary Connect heartbeats and throttles periodic snapshot/broadcast writes", () => {
      expect(deviceSyncSrc).toContain("const devicesCountRef = useRef<number>(0);");
      expect(deviceSyncSrc).toContain("if (!syncOn) return;");
      expect(deviceSyncSrc).toContain("if (!hasOtherDevices || !(isLocalActive && curState?.isPlaying)) return;");
      expect(deviceSyncSrc).toContain("if (isHidden && devicesCountRef.current <= 1) return;");
      expect(playerSrc).toContain("savePlayerState(stablePos, { positionOnly: true });");
      expect(playerSrc).toContain("Math.abs(stablePos - lastSavedStateTimeRef.current) >= 15");
      expect(playerSrc).toContain("nowMs - lastBroadcastTimeRef.current >= 12000");
    });
  });

  describe("4. Non-Negotiable Safety Guards: Car Stereo AVRCP Lyrics & Notification Controls", () => {
    it("preserves autonomous car stereo AVRCP lyrics scheduler & Bluetooth detection", () => {
      expect(serviceSrc).toContain("private final Runnable carLyricSchedulerRunnable");
      expect(serviceSrc).toContain("private void scheduleNextCarLyricLocked(");
      expect(serviceSrc).toContain("private void syncNativeCarLyricForPosition(long posMs)");
      expect(serviceSrc).toContain("private void applyMediaMetadata(boolean isLyricUpdate)");
      expect(serviceSrc).toContain("private boolean isBluetoothAudioOutputConnected()");
      expect(serviceSrc).toContain("registerAudioDeviceCallback");
    });

    it("preserves MediaSession callbacks and lockscreen/notification media buttons", () => {
      expect(serviceSrc).toContain("private void initMediaSession()");
      expect(serviceSrc).toContain("public void onPlay()");
      expect(serviceSrc).toContain("public void onPause()");
      expect(serviceSrc).toContain("public void onSkipToNext()");
      expect(serviceSrc).toContain("public void onSkipToPrevious()");
      expect(serviceSrc).toContain("public boolean onMediaButtonEvent(");
      expect(serviceSrc).toContain("private void nativeSkipNextFromServiceOnMainThread()");
      expect(serviceSrc).toContain("private void nativeSkipPrevFromServiceOnMainThread()");
      expect(serviceSrc).toContain("private void applyPlaybackState()");
      expect(serviceSrc).toContain("private synchronized void updateNotification()");
    });
  });
});
