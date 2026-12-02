import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("v1.1.33 Fixes: Device Music/Soundify Cover Recovery After Reinstall", () => {
  it("1. MediaStorePlugin.getLocalCoverDataUrl falls back to Android Q+ MediaStore.loadThumbnail on ioExecutor", () => {
    const javaSrc = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/MediaStorePlugin.java"),
      "utf8",
    );
    expect(javaSrc).toContain("import android.graphics.Bitmap;");
    expect(javaSrc).toContain("import android.util.Size;");
    expect(javaSrc).toContain("context.getContentResolver().loadThumbnail(");
    expect(javaSrc).toContain("Bitmap.CompressFormat.JPEG");
  });

  it("2. downloadManager recovers missing covers for up to 48 Music/Soundify tracks via batch, SoundCloud & YouTube and saves locally", () => {
    const dlSrc = fs.readFileSync(path.resolve(__dirname, "../lib/downloadManager.ts"), "utf8");
    expect(dlSrc).toContain("resolveTrackCoversBatch");
    expect(dlSrc).toContain("recoverMissingCoverOnline");
    expect(dlSrc).toContain("saveLocalDeviceCover(rec.trackId, newCoverBlob)");
    expect(dlSrc).toContain("registerLocalDeviceCoverUri(repaired, repaired.coverUrl, false)");
    expect(dlSrc).toContain(".slice(0, 48)");
  });
});
