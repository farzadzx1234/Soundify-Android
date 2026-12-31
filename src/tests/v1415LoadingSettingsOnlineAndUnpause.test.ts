import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("v1.4.15 Home loading skeleton, clean Settings permissions, anti-flap online pill, and external unpause spinner", () => {
  it("1. renders a Home cold-open loading skeleton strictly for authenticated/loading catalog state", () => {
    const home = read("src/app/page.tsx");
    expect(home).toContain('data-testid="home-loading-skeleton"');
    expect(home).toContain("!archiveLockState.locked");
    expect(home).toContain("safeTracks.length === 0");
    expect(home).toContain("در حال بارگذاری آهنگ‌ها...");
    expect(home).toContain("برای باز شدن لیست موزیک‌ها وارد شوید");
  });

  it("2. simplifies Settings Global Archive row and restores single-switch user rows with inline archive chip", () => {
    const settings = read("src/app/settings/page.tsx");
    expect(settings).toContain("handleToggleGlobalArchive");
    expect(settings).toContain("handleToggleUserArchiveAccess");
    expect(settings).toContain("دسترسی همگانی آرشیو ساندیفای");
    expect(settings).toContain("آرشیو ساندیفای:");
    expect(settings).toContain('aria-label={`Toggle Soundify archive access for ${u.username}`}');
    expect(settings).toContain("سوییچ هر کاربر: سرچ جهانی • دکمه پایین: آرشیو ساندیفای");
  });

  it("3. prevents single-failure online/offline flapping across api, resilience, mobileBackend, and shells", () => {
    const apiSrc = read("src/lib/api.ts");
    const catchIdx = apiSrc.indexOf("if (isNetworkErr) {");
    const catchBlock = apiSrc.slice(catchIdx, catchIdx + 500);
    expect(catchBlock).not.toContain('setServerConnectivityStatus(isDeviceOnline ? "vpn_or_server_down" : "offline")');
    expect(catchBlock).toContain("reportNetworkFailure()");

    const resilience = read("src/lib/networkResilience.ts");
    expect(resilience).toContain("const PROBE_TIMEOUT_MS = 3500;");
    expect(resilience).toContain("if (this.consecutiveFailures >= 2) {");
    expect(resilience).not.toContain("if (this.consecutiveFailures >= 2 || !isBrowserOnline)");

    const mobileBackend = read("src/lib/mobileBackend.ts");
    expect(mobileBackend).toContain("let consecutiveHealthFailures = 0;");
    expect(mobileBackend).toContain("if (consecutiveHealthFailures >= 2) {");

    const lgShell = read("src/liquidglass/LiquidGlassShell.tsx");
    expect(lgShell).toContain("const shouldFlipOffline = !res.ok && (manual || consecutiveOfflineChecks >= 2 || !backendOnlineRef.current);");

    const appShell = read("src/components/AppShell.tsx");
    expect(appShell).toContain("else if (consecutiveOfflineChecks >= 2) {");

    const player = read("src/context/PlayerContext.tsx");
    const notifyIdx = player.indexOf("const notifyServerConnectivityIssue = useCallback(");
    const notifyBlock = player.slice(notifyIdx, notifyIdx + 450);
    expect(notifyBlock).not.toContain("setServerConnectivityStatus(");
  });

  it("4. shows immediate buffering spinner when resuming paused external / Global Search tracks", () => {
    const player = read("src/context/PlayerContext.tsx");
    expect(player).toContain("const pendingExternalResumeRef = useRef<{ trackId: string; at: number; startPos: number } | null>(null);");
    expect(player).toContain("const shouldShowResumeBuffering = !isDownloadedSync && isExternalTrack(curr);");
    expect(player).toContain("holdResumeSpinner");
    expect(player).toContain("if (isExternalTrack(curr) && audio.readyState < 3)");

    const svc = read("android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java");
    expect(svc).toContain("int postPlayState = nativePlayer.getPlaybackState();");
    expect(svc).toContain('emitNativeState(postPlayState == Player.STATE_BUFFERING ? "buffering" : "state", null);');
  });
});
