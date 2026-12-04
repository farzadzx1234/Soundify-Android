import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Module 1: Open With Soundify intent & AppUpdater SHA-256 verification", () => {
  it("verifies APK SHA-256 digest in AppUpdaterPlugin and passes digest from appVersion", () => {
    const updaterJava = readRepoFile("android/app/src/main/java/com/soundify/app/update/AppUpdaterPlugin.java");
    expect(updaterJava).toContain("computeFileSha256Hex(");
    expect(updaterJava).toContain("expectedSha256");
    expect(updaterJava).toContain("APK SHA-256 verification failed");

    const appVerTs = readRepoFile("src/lib/appVersion.ts");
    expect(appVerTs).toContain("assetSha256");
    expect(appVerTs).toContain("expectedSha256");
    expect(appVerTs).toContain("apkAsset?.digest");

    const dialogTsx = readRepoFile("src/components/AppUpdateDialog.tsx");
    expect(dialogTsx).toContain("assetSha256: releaseInfo?.assetSha256");
  });

  it("wires ACTION_VIEW audio/* intents from AndroidManifest -> MainActivity -> NativeAudioPlugin -> PlayerContext", () => {
    const manifest = readRepoFile("android/app/src/main/AndroidManifest.xml");
    expect(manifest).toContain('android:mimeType="audio/*"');
    expect(manifest).toContain('android:scheme="content"');
    expect(manifest).toContain('android:scheme="file"');

    const mainAct = readRepoFile("android/app/src/main/java/com/soundify/app/MainActivity.java");
    expect(mainAct).toContain("handleIncomingAudioIntent");
    expect(mainAct).toContain("onNewIntent");
    expect(mainAct).toContain("NativeAudioPlugin.dispatchExternalAudioOpen");

    const bridge = readRepoFile("src/lib/nativeAudioBridge.ts");
    expect(bridge).toContain("consumePendingExternalAudioIntent");
    expect(bridge).toContain("subscribeExternalAudioOpen");

    const player = readRepoFile("src/context/PlayerContext.tsx");
    expect(player).toContain("directLocalIntentUri");
    expect(player).toContain("consumePendingExternalAudioIntent");
    expect(player).toContain("subscribeExternalAudioOpen");
  });
});
