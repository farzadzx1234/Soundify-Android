import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.1.32 Fixes: Progressive YouTube Downloads & End-to-End Download Cancellation", () => {
  it("1. YouTubeDirectPlugin & youtubeDirect support preferProgressive with dedicated PROGRESSIVE_CACHE", () => {
    const ytJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    expect(ytJava).toContain("PROGRESSIVE_CACHE");
    expect(ytJava).toContain("preferProgressive");
    expect(ytJava).toContain("isHlsStreamEntry");
    expect(ytJava).toContain("PROGRESSIVE_CACHE.remove(videoId);");

    const ytTs = fs.readFileSync(path.resolve(__dirname, "../lib/youtubeDirect.ts"), "utf8");
    expect(ytTs).toContain("preferProgressive?: boolean;");
    expect(ytTs).toContain("preferProgressive = false");
  });

  it("2. MediaStorePlugin & mediaExport expose cancelAudioDownload and fail-fast CDN socket timeouts", () => {
    const msJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java"),
      "utf8",
    );
    expect(msJava).toContain("ACTIVE_DOWNLOAD_CANCEL_FLAGS");
    expect(msJava).toContain("ACTIVE_DOWNLOAD_CONNS");
    expect(msJava).toContain("public void cancelAudioDownload(PluginCall call)");
    expect(msJava).toContain("Executors.newFixedThreadPool(3)");

    const exportSrc = fs.readFileSync(path.resolve(__dirname, "../lib/mediaExport.ts"), "utf8");
    expect(exportSrc).toContain("export async function cancelTrackAudioDownloadNative");
    expect(exportSrc).toContain("plugin.cancelAudioDownload({ trackId })");
  });

  it("3. downloadManager passes preferProgressive, prioritizes direct mirrors before proxy, and aborts natively", () => {
    const dlSrc = fs.readFileSync(path.resolve(__dirname, "../lib/downloadManager.ts"), "utf8");
    expect(dlSrc).toContain("cancelTrackAudioDownloadNative(trackId)");
    expect(dlSrc).toContain("resolveYouTubeStreamDirect(directYtId, false, true)");
    expect(dlSrc).toContain("resolveYouTubeStreamDirect(directYtId, true, true)");
    expect(dlSrc).toContain("if (signal.aborted) {\n        throw new DOMException(\"Download cancelled\", \"AbortError\");\n      }");
    expect(dlSrc).toContain("earlyMirror = await resolveProgressiveDownloadFallback(trackToSave, directYtId)");
  });

  it("4. DownloadButton and LiquidGlassNowPlaying allow immediate download cancellation without disabling or text selection", () => {
    const btnSrc = fs.readFileSync(path.resolve(__dirname, "../components/DownloadButton.tsx"), "utf8");
    expect(btnSrc).toContain("if (isDownloading || isQueued) {\n      downloadLockRef.current = false;\n      setBusy(false);\n      cancel();\n      return;\n    }");
    expect(btnSrc).not.toMatch(/aria-label=\{`\$\{trackTitle\} - \$\{t\("downloading"\)\}[\s\S]{0,120}disabled=\{busy\}/);

    const npSrc = fs.readFileSync(path.resolve(__dirname, "../liquidglass/LiquidGlassNowPlaying.tsx"), "utf8");
    expect(npSrc).toContain("cancelTrackDownload(currentTrack.id)");
    expect(npSrc).toContain("select-none");
  });
});
