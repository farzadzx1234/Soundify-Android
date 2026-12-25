import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("v1.2.29 Motion Canvas Fixes: Zero Play-Icon Poster, HD SDR Selection & Cross-Source Matching", () => {
  it("suppresses Android WebView default play-triangle video poster in MainActivity and resets ready state on background in MotionCoverOverlay", () => {
    const mainActivity = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/MainActivity.java"),
      "utf8",
    );
    expect(mainActivity).toContain("import com.getcapacitor.BridgeWebChromeClient;");
    expect(mainActivity).toContain("getDefaultVideoPoster()");
    expect(mainActivity).toContain("Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)");

    const overlay = fs.readFileSync(
      path.resolve(__dirname, "../components/MotionCoverOverlay.tsx"),
      "utf8",
    );
    expect(overlay).toContain("TRANSPARENT_VIDEO_POSTER");
    expect(overlay).toContain("poster={TRANSPARENT_VIDEO_POSTER}");
    expect(overlay).toContain("disablePictureInPicture");
    expect(overlay).toContain("if (!shouldLoad)");
    expect(overlay).toContain("if (!shouldShow)");
    expect(overlay).toContain("(!shouldPlay || !el.paused)");
  });

  it("selects lightweight data-friendly 450-640p AVC SDR HLS variants while skipping HDR/HEVC and salting cache", () => {
    const plugin = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java"),
      "utf8",
    );
    expect(plugin).toContain("MAX_ASSEMBLE_BYTES = 8 * 1024 * 1024");
    expect(plugin).toContain("bestAvcMobile");
    expect(plugin).toContain("width >= 450 && width <= 640");
    expect(plugin).toContain('lowerInf.contains("video-range=pq")');
    expect(plugin).toContain('"sd2:"');
    expect(plugin).toContain("md5Hex(cachePrefix + cleanUrl)");
  });

  it("strips generic platform album placeholders, VEVO/Lyrics noise, and falls back to title-embedded artist for YouTube/SoundCloud uploaders", () => {
    const plugin = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MotionArtworkPlugin.java"),
      "utf8",
    );
    expect(plugin).toContain('"youtube audio"');
    expect(plugin).toContain('"spotify stream"');
    expect(plugin).toContain('"lossless studio"');
    expect(plugin).toContain('"direct studio"');
    expect(plugin).toContain('final String album = (usedUploaderSplit || isGenericAlbumLabel(cleanedRawAlbum)) ? "" : cleanedRawAlbum;');
    expect(plugin).toContain("searchAppleMusicPass");
    expect(plugin).toContain("wCompact.equals(gCompact)");
    expect(plugin).toContain("DASH_SPLIT_PATTERN");
    expect(plugin).toContain("NORMALIZED_HIT_CACHE");
    expect(plugin).toContain("NEGATIVE_CACHE_TTL_MS");
    expect(plugin).toContain("HTTP_429");
    expect(plugin).toContain("retryOriginalMeta && rawTitle != null && STRICT_EDITION_PATTERN.matcher(rawTitle).find()");
  });
});
