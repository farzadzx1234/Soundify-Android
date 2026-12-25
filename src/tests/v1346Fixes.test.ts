import { describe, expect, it, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  classifyExternalPlaybackError,
  clearExternalFailure,
  formatExternalPlaybackErrorMessage,
  getPlatformDisplayName,
  getRecentExternalFailure,
  recordExternalFailure,
} from "../lib/networkErrorClassifier";
import { optimizeCoverUrlForDisplay } from "../lib/coverUrlOptimizer";

describe("v1.3.46 Bluetooth, VPN error, cover speed, Explore SWR, and signing readiness", () => {
  beforeEach(() => {
    clearExternalFailure();
  });

  it("pauses native ExoPlayer and cancels crossfade on Bluetooth disconnect (ACTION_AUDIO_BECOMING_NOISY)", () => {
    const javaPath = path.resolve(
      process.cwd(),
      "android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
    );
    const src = fs.readFileSync(javaPath, "utf8");
    const idx = src.indexOf("private final BroadcastReceiver becomingNoisyReceiver");
    expect(idx).toBeGreaterThan(-1);
    const block = src.slice(idx, idx + 1100);
    expect(block).toContain("ACTION_AUDIO_BECOMING_NOISY");
    expect(block).toContain("nativePause()");
    expect(block).toContain("cancelCrossfadeOnMainThread()");
    expect(block).toContain("wasPlayingBeforeTransientLoss = false");
  });

  it("classifies timeouts, TLS, DNS, 403/451, and ExoPlayer IO codes as vpn_required when online", () => {
    expect(
      classifyExternalPlaybackError({ message: "java.net.SocketTimeoutException: timeout", isOffline: false }),
    ).toBe("vpn_required");
    expect(
      classifyExternalPlaybackError({ message: "SSLHandshakeException: Connection reset by peer", isOffline: false }),
    ).toBe("vpn_required");
    expect(
      classifyExternalPlaybackError({ message: "UnknownHostException: youtubei.googleapis.com", isOffline: false }),
    ).toBe("vpn_required");
    expect(
      classifyExternalPlaybackError({ message: "HTTP_403 Forbidden", isOffline: false }),
    ).toBe("vpn_required");
    expect(
      classifyExternalPlaybackError({ errorCode: 2001, isOffline: false }),
    ).toBe("vpn_required");
    expect(
      classifyExternalPlaybackError({ errorCode: 2002, isOffline: false }),
    ).toBe("vpn_required");
    expect(
      classifyExternalPlaybackError({ message: "Sign in to confirm you're not a bot", isOffline: false }),
    ).toBe("bot_blocked");
    expect(
      classifyExternalPlaybackError({ message: "SocketTimeoutException", isOffline: true }),
    ).toBe("offline");
    expect(
      classifyExternalPlaybackError({ message: "Track removed by author", isOffline: false }),
    ).toBe("unavailable");
  });

  it("records recent failure and formats clear Persian/English VPN messages", () => {
    recordExternalFailure("ext-yt-abc12345678", { message: "ConnectException: Connection refused" });
    const hit = getRecentExternalFailure("ext-yt-abc12345678");
    expect(hit?.kind).toBe("vpn_required");
    const faMsg = formatExternalPlaybackErrorMessage("vpn_required", "fa", getPlatformDisplayName("youtube", "fa"));
    expect(faMsg).toContain("یوتیوب");
    expect(faMsg).toContain("فیلترشکن");
    const enMsg = formatExternalPlaybackErrorMessage("vpn_required", "en", getPlatformDisplayName("youtube", "en"));
    expect(enMsg.toLowerCase()).toContain("vpn");
  });

  it("optimizes 1280px Spotify and mosaic playlist covers to 300px thumbnails", () => {
    expect(
      optimizeCoverUrlForDisplay("https://i.scdn.co/image/ab67616d000082c1deadbeef1234", "thumb"),
    ).toBe("https://i.scdn.co/image/ab67616d00001e02deadbeef1234");
    expect(
      optimizeCoverUrlForDisplay("https://mosaic.scdn.co/640/abcd1234", "card"),
    ).toBe("https://mosaic.scdn.co/300/abcd1234");
  });

  it("uses Stale-While-Revalidate in discoveryMixes with non-blocking timeouts", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "src/lib/discoveryMixes.ts"), "utf8");
    expect(src).toContain("getCachedDiscoveryMix");
    expect(src).toContain("prefetchDiscoveryMixes");
    expect(src).toContain("onBackgroundUpdate");
    expect(src).toContain("connectTimeout: 4000");
    expect(src).toContain("readTimeout: 6000");
  });

  it("supports release signing config via keystore.properties or env vars with safe fallback", () => {
    const gradle = fs.readFileSync(path.resolve(process.cwd(), "android/app/build.gradle"), "utf8");
    expect(gradle).toContain("keystore.properties");
    expect(gradle).toContain("SOUNDIFY_KEYSTORE_PATH");
    expect(gradle).toContain("if (hasReleaseKeystore)");
    expect(gradle).toContain("signingConfigs.release");
  });

  it("re-applies highest refresh rate on window focus for >120Hz displays", () => {
    const main = fs.readFileSync(
      path.resolve(process.cwd(), "android/app/src/main/java/com/soundify/app/MainActivity.java"),
      "utf8",
    );
    expect(main).toContain("onWindowFocusChanged");
    expect(main).toContain("applyHighestRefreshRateMode()");
  });
});
