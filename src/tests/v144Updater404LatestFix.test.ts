import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_VERSION,
  checkGitHubReleaseUpdate,
  clearCachedReleaseUpdate,
  isStaleReleaseHttpError,
  startInAppApkDownload,
} from "@/lib/appVersion";

const ROOT = path.resolve(__dirname, "../..");
const readRel = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const OLD_SHA = "1".repeat(64);
const NEW_SHA = "2".repeat(64);

describe("v1.4.4 updater 404 auto-recovery & always-latest download", () => {
  beforeEach(() => {
    clearCachedReleaseUpdate();
    vi.restoreAllMocks();
  });

  it("detects stale HTTP 404/410 release download errors cleanly", () => {
    expect(isStaleReleaseHttpError("HTTP 404")).toBe(true);
    expect(isStaleReleaseHttpError("Download failed: HTTP 410")).toBe(true);
    expect(isStaleReleaseHttpError("HTTP 500")).toBe(false);
    expect(isStaleReleaseHttpError(null)).toBe(false);
  });

  it("uses cache: no-store for release lookups and auto-refreshes to the latest release on HTTP 404", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        tag_name: "v9.9.9",
        html_url: "https://github.com/farzadzx1234/Soundify-Android/releases/tag/v9.9.9",
        body: "Latest release",
        published_at: "2026-12-25T16:00:00Z",
        assets: [
          {
            name: "Soundify-v9.9.9.apk",
            size: 90_000_000,
            digest: `sha256:${NEW_SHA}`,
            browser_download_url:
              "https://github.com/farzadzx1234/Soundify-Android/releases/download/v9.9.9/Soundify-v9.9.9.apk",
          },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const downloadApkMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("HTTP 404"))
      .mockResolvedValueOnce({
        downloaded: true,
        fileSize: 90_000_000,
        sha256: NEW_SHA,
        sha256Verified: true,
        installerStarted: true,
      });

    const win = new EventTarget() as unknown as Record<string, unknown>;
    win.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => "android",
      Plugins: {
        AppUpdater: {
          downloadApk: downloadApkMock,
          addListener: vi.fn(),
        },
      },
    };
    win.localStorage = {
      getItem: () => null,
      setItem: () => {},
    };
    (globalThis as unknown as { window?: unknown }).window = win;
    (globalThis as unknown as { document?: unknown }).document = {
      visibilityState: "visible",
      addEventListener: vi.fn(),
    };

    const res = await startInAppApkDownload({
      apkUrl:
        "https://github.com/farzadzx1234/Soundify-Android/releases/download/v1.4.2/Soundify-v1.4.2.apk",
      releasePageUrl: "https://github.com/farzadzx1234/Soundify-Android/releases/tag/v1.4.2",
      assetName: "Soundify-v1.4.2.apk",
      assetSize: 90_000_000,
      assetSha256: OLD_SHA,
      latestVersion: "1.4.2",
    });

    expect(res).toEqual({ mode: "native", started: true });
    expect(downloadApkMock).toHaveBeenCalledTimes(2);
    expect(downloadApkMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: "https://github.com/farzadzx1234/Soundify-Android/releases/download/v9.9.9/Soundify-v9.9.9.apk",
        fileName: "Soundify-v9.9.9.apk",
        expectedSha256: NEW_SHA,
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/releases/latest"),
      expect.objectContaining({ cache: "no-store" }),
    );

    const directCheck = await checkGitHubReleaseUpdate({ force: true });
    expect(directCheck?.latestVersion).toBe("9.9.9");
    expect(directCheck?.hasUpdate).toBe(true);
    expect(APP_VERSION.length).toBeGreaterThan(0);
  });

  it("clears stale partial APK on HTTP 404/410 natively and refreshes before retrying in AppUpdateDialog", () => {
    const updaterJava = readRel(
      "android/app/src/main/java/com/soundify/app/update/AppUpdaterPlugin.java",
    );
    expect(updaterJava).toContain('"HTTP 404".equals(errMsg) || "HTTP 410".equals(errMsg)');
    expect(updaterJava).toContain("isDeadRelease");

    const dialogTsx = readRel("src/components/AppUpdateDialog.tsx");
    expect(dialogTsx).toContain("isStaleReleaseHttpError(dlState.errorMessage)");
    expect(dialogTsx).toContain("checkGitHubReleaseUpdate({ force: true, backendBaseUrl: getBackendUrl() })");
  });
});
