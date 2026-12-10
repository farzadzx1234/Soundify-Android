import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(__dirname, "..", "..");

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("v1.2.18 StealthWV Audio Leak & Background Playback Fix", () => {
  it("1. YouTubeBotGuardEngine serializes StealthWV with a semaphore, requires user gesture, blocks SABR/videoplayback bytes, and never autoplays", () => {
    const engine = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeBotGuardEngine.java");

    expect(engine).toContain("private static final java.util.concurrent.Semaphore STEALTH_SEMAPHORE = new java.util.concurrent.Semaphore(1);");
    expect(engine).toContain("if (!STEALTH_SEMAPHORE.tryAcquire()) {\n            return null;\n        }");
    expect(engine).toContain("STEALTH_SEMAPHORE.release();");
    expect(engine).toContain("ws.setMediaPlaybackRequiresUserGesture(true);");

    // SABR/UMP must return an empty WebResourceResponse instead of null so WebView never downloads/plays SABR audio
    const sabrBlock = engine.slice(
      engine.indexOf('if (lower.contains("sabr=1")'),
      engine.indexOf("boolean isAudio = lower.contains")
    );
    expect(sabrBlock).toContain("new WebResourceResponse");
    expect(sabrBlock).not.toContain("return null;");

    // Should mute and pause any video/audio element instead of calling v.play() or clicking play buttons
    const onPageFinishedIdx = engine.indexOf("public void onPageFinished(WebView view, String url)");
    const stealthFinishedSlice = engine.slice(onPageFinishedIdx, onPageFinishedIdx + 1200);
    expect(stealthFinishedSlice).toContain("vids[j].muted=true;vids[j].volume=0;vids[j].pause();");
    expect(stealthFinishedSlice).not.toContain("v.play()");
    expect(stealthFinishedSlice).not.toContain("b.click()");
    expect(stealthFinishedSlice).not.toContain(".ytm-play-button");

    // Embed fallback must use autoplay=0 & mute=1 (never autoplay=1)
    expect(engine).toContain("https://www.youtube.com/embed/");
    expect(engine).toContain("?autoplay=0&playsinline=1&mute=1&enablejsapi=1");
    expect(engine).not.toContain("autoplay=1");

    // Clean teardown pauses WebView before destroying
    expect(engine).toContain("wv.onPause();\n                        wv.stopLoading();\n                        wv.loadUrl(\"about:blank\");\n                        wv.destroy();");
  });

  it("2. YouTubeDirectPlugin gates StealthWV behind allowStealthFallback (true only on resolveStream, false on search/prefetch), removes dead TVHTML5_SIMPLY_EMBEDDED_PLAYER, and secures openYouTubeSignIn", () => {
    const plugin = readRel("android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java");

    expect(plugin).toContain("boolean allowStealthFallback");
    expect(plugin).toContain("if (allowStealthFallback && resolved == null && ctx != null");
    expect(plugin).toContain("resolveYouTubeInternal(appCtx, videoId, forceRefresh, preferProgressive, true);");
    expect(plugin).toContain("resolveYouTubeInternal(appCtx, warmVid, false, false, false);");
    expect(plugin).toContain("resolveYouTubeInternal(appCtx, videoId, false, false, false);");

    // Deprecated profile removed; WEB_EMBEDDED_PLAYER excluded from Auth Fast-Path
    expect(plugin).not.toContain("TVHTML5_SIMPLY_EMBEDDED_PLAYER");
    const fastPathStart = plugin.indexOf("// Authenticated Fast-Path:");
    const fastPathEnd = plugin.indexOf("// Phase 1A:");
    const fastPathSlice = plugin.slice(fastPathStart, fastPathEnd);
    expect(fastPathSlice).toContain('"WEB_REMIX".equals(profile.clientName)');
    expect(fastPathSlice).toContain('"TVHTML5".equals(profile.clientName)');
    expect(fastPathSlice).toContain('"MWEB".equals(profile.clientName)');
    expect(fastPathSlice).not.toContain('"WEB_EMBEDDED_PLAYER".equals(profile.clientName)');

    // Sign-in WebView enforces gesture requirement and clean pause+blank+destroy on dismiss
    const signInStart = plugin.indexOf("public void openYouTubeSignIn(");
    const signInSlice = plugin.slice(signInStart);
    expect(signInSlice).toContain("ws.setMediaPlaybackRequiresUserGesture(true);");
    expect(signInSlice).toContain("wv.onPause();\n                        wv.stopLoading();\n                        wv.loadUrl(\"about:blank\");\n                        wv.destroy();");
  });
});
