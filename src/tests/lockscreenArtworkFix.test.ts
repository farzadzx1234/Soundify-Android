import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SERVICE_PATH = path.resolve(
  __dirname,
  "../../android/app/src/main/java/com/soundify/app/media/SoundifyMediaService.java",
);

describe("v1.3.40 Lockscreen & Notification System Artwork Fixes", () => {
  const src = fs.readFileSync(SERVICE_PATH, "utf8");

  it("preserves compact artwork URI keys during lyric updates and sets ART bitmap on full updates", () => {
    expect(src).toContain("builder.putString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI, cachedArtworkContentUri);");
    expect(src).toContain("builder.putString(MediaMetadata.METADATA_KEY_ART_URI, cachedArtworkContentUri);");
    expect(src).toContain("builder.putString(MediaMetadata.METADATA_KEY_DISPLAY_ICON_URI, cachedArtworkContentUri);");
    expect(src).toContain("if (!isLyricUpdate && cachedArtworkBitmap != null && !cachedArtworkBitmap.isRecycled())");
    expect(src).toContain("builder.putBitmap(MediaMetadata.METADATA_KEY_ART, cachedArtworkBitmap);");
    expect(src).toContain("builder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cachedArtworkBitmap);");
  });

  it("grants FileProvider read permission to com.android.systemui alongside Android Auto hosts", () => {
    expect(src).toContain('"com.android.systemui"');
    expect(src).toContain('"com.google.android.projection.gearhead"');
    expect(src).toContain('"com.google.android.apps.automotive.templates.host"');
    expect(src).toContain("grantUriPermission(pkg, contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);");
  });

  it("supports file://, content://, external-cover unwrapping, cross-protocol redirects, and YouTube fallback", () => {
    expect(src).toContain('safeRawUrl.startsWith("file://")');
    expect(src).toContain('safeRawUrl.startsWith("content://")');
    expect(src).toContain('normalizedUrl.contains("/api/stream/external-cover")');
    expect(src).toContain('getQueryParameter("url")');
    expect(src).toContain("conn.setInstanceFollowRedirects(false);");
    expect(src).toContain("code == 307");
    expect(src).toContain("code == 308");
    expect(src).toContain('"/hqdefault.jpg"');
    expect(src).toContain("ARTWORK_BROWSER_USER_AGENT");
    expect(src).toContain("YouTubeDirectPlugin.isSoundifyBackendUrl(currentUrl)");
  });

  it("falls back to local offline/cache covers and preserves valid same-track bitmap on transient empty/blob URLs", () => {
    expect(src).toContain('new File(new File(getFilesDir(), "soundify_offline"), safeId + ".jpg")');
    expect(src).toContain('new File(new File(getCacheDir(), "auto_covers"), safeId + ".jpg")');
    expect(src).toContain("loadLocalCachedArtwork(capturedTrackId)");
    expect(src).toContain("Keep existing decoded cover when same track emits a transient empty/blob URL.");
    expect(src).toContain("capturedTrackId.equals(currentTrackId)");
    expect(src).toContain("scaleBitmapMaxDim(fileBitmap != null ? fileBitmap : bitmap, 384)");
  });

  it("includes cachedArtworkContentUri in notification refresh signature", () => {
    expect(src).toContain('(cachedArtworkContentUri != null ? cachedArtworkContentUri : "")');
  });

  it("uses dedicated artworkExecutor and falls back to backend external-cover proxy for direct external CDNs", () => {
    expect(src).toContain("private final ExecutorService artworkExecutor = Executors.newFixedThreadPool(2);");
    expect(src).toContain("artworkExecutor.execute(() -> {");
    expect(src).toContain("artworkExecutor.shutdownNow();");
    expect(src).toContain('DEFAULT_BASE_URL + "/api/stream/external-cover?url=" + encoded');
    expect(src).toContain("conn.setConnectTimeout(isBackend ? 7000 : 4500);");
    expect(src).toContain("conn.setReadTimeout(isBackend ? 8000 : 6000);");
  });
});
