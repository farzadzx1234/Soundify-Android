import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelInAppApkDownload,
  getAppUpdateDownloadState,
  installReadyApk,
  isTrustedReleaseUrl,
  resetAppUpdateDownload,
  startInAppApkDownload,
  subscribeAppUpdateDownload,
} from "../lib/appVersion";

describe("v1.1.39: In-App APK Updater, Liquid Glass Update Sheet & Fast Search", () => {
  afterEach(() => {
    resetAppUpdateDownload();
    vi.restoreAllMocks();
    if (typeof window !== "undefined") {
      delete (window as unknown as { Capacitor?: unknown }).Capacitor;
    }
  });

  it("1. AndroidManifest, file_paths.xml, MainActivity & AppUpdaterPlugin wire native in-app APK updates securely", () => {
    const manifest = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    expect(manifest).toContain("android.permission.REQUEST_INSTALL_PACKAGES");
    expect(manifest).toContain(".fileprovider");

    const filePaths = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/res/xml/file_paths.xml"),
      "utf8",
    );
    expect(filePaths).toContain('name="apk_updates"');

    const mainActivity = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/MainActivity.java"),
      "utf8",
    );
    expect(mainActivity).toContain("registerPlugin(AppUpdaterPlugin.class);");

    const updaterJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/update/AppUpdaterPlugin.java"),
      "utf8",
    );
    expect(updaterJava).toContain('@CapacitorPlugin(name = "AppUpdater")');
    expect(updaterJava).toContain("setInstanceFollowRedirects(false)");
    expect(updaterJava).toContain("isTrustedReleaseUrl");
    expect(updaterJava).toContain("hasValidApkZipHeader");
    expect(updaterJava).toContain("FileProvider.getUriForFile");
    expect(updaterJava).toContain("canRequestPackageInstalls");
    expect(updaterJava).toContain("ACTION_MANAGE_UNKNOWN_APP_SOURCES");
    expect(updaterJava).toContain("updateDownloadProgress");
  });

  it("2. TypeScript appVersion manages in-app APK progress events, cancellation & permission flow", async () => {
    const events: string[] = [];
    let progressCb: ((ev: { state?: string; downloadedBytes?: number; totalBytes?: number; percent?: number; bytesPerSecond?: number }) => void) | null = null;

    const downloadApkMock = vi.fn(async () => {
      progressCb?.({
        state: "downloading",
        downloadedBytes: 25 * 1024 * 1024,
        totalBytes: 50 * 1024 * 1024,
        percent: 50,
        bytesPerSecond: 5 * 1024 * 1024,
      });
      return {
        downloaded: true,
        fileSize: 50 * 1024 * 1024,
        canInstall: true,
        installerStarted: true,
        needsPermission: false,
      };
    });
    const cancelMock = vi.fn(async () => ({ cancelled: true }));
    const installMock = vi.fn(async () => ({ started: true, needsPermission: false }));

    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      open: vi.fn(),
      addEventListener: vi.fn(),
      Capacitor: {
        Plugins: {
          AppUpdater: {
            downloadApk: downloadApkMock,
            cancelDownload: cancelMock,
            installDownloadedApk: installMock,
            canRequestInstallPermission: vi.fn(async () => ({ granted: true })),
            addListener: vi.fn((_name: string, cb: typeof progressCb) => {
              progressCb = cb;
              return { remove: vi.fn() };
            }),
          },
        },
      },
    };
    (globalThis as unknown as { document: Record<string, unknown> }).document = {
      addEventListener: vi.fn(),
      visibilityState: "visible",
    };

    const unsub = subscribeAppUpdateDownload((s) => {
      events.push(`${s.phase}:${s.percent}`);
    });

    const res = await startInAppApkDownload({
      apkUrl: "https://github.com/farzadzx1234/Soundify-Android/releases/download/v1.1.39/Soundify-v1.1.39.apk",
      assetName: "Soundify-v1.1.39.apk",
      assetSize: 50 * 1024 * 1024,
      assetSha256: "a".repeat(64),
      latestVersion: "1.1.39",
    });

    expect(res).toEqual({ mode: "native", started: true });
    expect(downloadApkMock).toHaveBeenCalledTimes(1);
    expect(events).toContain("connecting:0");
    expect(events).toContain("downloading:50");
    expect(getAppUpdateDownloadState().percent).toBe(100);

    await installReadyApk();
    expect(installMock).toHaveBeenCalledTimes(1);

    await cancelInAppApkDownload();
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(getAppUpdateDownloadState().phase).toBe("idle");
    unsub();

    expect(isTrustedReleaseUrl("https://evil.example.com/Soundify.apk")).toBe(false);
    expect(
      isTrustedReleaseUrl("https://github.com/farzadzx1234/Soundify-Android/releases/download/v1.1.39/Soundify-v1.1.39.apk"),
    ).toBe(true);
  });

  it("3. AppUpdateDialog uses Apple Liquid Glass sheet aesthetics, >=44px targets & progressbar UI", () => {
    const dialogSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/AppUpdateDialog.tsx"),
      "utf8",
    );
    expect(dialogSrc).not.toContain("from-emerald-500");
    expect(dialogSrc).toContain('role="progressbar"');
    expect(dialogSrc).toContain('dir="ltr"');
    expect(dialogSrc).toContain("scaleX(");
    expect(dialogSrc).toContain("sf-progress-indeterminate");
    expect(dialogSrc).toContain("min-h-[44px]");
    expect(dialogSrc).toContain("min-h-[48px]");
    expect(dialogSrc).toContain("/icons/icon-192.png");
    expect(dialogSrc).toContain("startInAppApkDownload");
    expect(dialogSrc).toContain("openInstallPermissionSettings");
  });

  it("3b. AppUpdaterPlugin & appVersion prevent compressed unknown Content-Length and chunk monotonicity regressions", async () => {
    const updaterJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/update/AppUpdaterPlugin.java"),
      "utf8",
    );
    expect(updaterJava).toContain('"Accept-Encoding", "identity"');
    expect(updaterJava).toContain("X-Linked-Content-Length");

    const appVersionTs = fs.readFileSync(path.resolve(__dirname, "../lib/appVersion.ts"), "utf8");
    expect(appVersionTs).toContain("await ensureNativeProgressSubscription(plugin)");

    // Verify monotonic percent & unknown-percent recovery from assetSize fallback
    let progressCb: ((ev: { state?: string; downloadedBytes?: number; totalBytes?: number; percent?: number; bytesPerSecond?: number }) => void) | null = null;
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      open: vi.fn(),
      addEventListener: vi.fn(),
      Capacitor: {
        Plugins: {
          AppUpdater: {
            downloadApk: vi.fn(async () => {
              progressCb?.({ state: "downloading", downloadedBytes: 10 * 1024 * 1024, totalBytes: 0, percent: -1, bytesPerSecond: 1024 * 1024 });
              progressCb?.({ state: "downloading", downloadedBytes: 5 * 1024 * 1024, totalBytes: 50 * 1024 * 1024, percent: 10, bytesPerSecond: 1024 * 1024 });
              return { downloaded: true, fileSize: 50 * 1024 * 1024, canInstall: true, installerStarted: true, needsPermission: false };
            }),
            addListener: vi.fn(async (_name: string, cb: typeof progressCb) => {
              progressCb = cb;
              return { remove: vi.fn() };
            }),
          },
        },
      },
    };
    (globalThis as unknown as { document: Record<string, unknown> }).document = {
      addEventListener: vi.fn(),
      visibilityState: "visible",
    };

    const seenPercents: number[] = [];
    const unsub = subscribeAppUpdateDownload((s) => {
      if (s.phase === "downloading") seenPercents.push(s.percent);
    });
    await startInAppApkDownload({
      apkUrl: "https://github.com/farzadzx1234/Soundify-Android/releases/download/v1.1.46/Soundify-v1.1.46.apk",
      assetSize: 50 * 1024 * 1024,
      assetSha256: "b".repeat(64),
      latestVersion: "1.1.46",
    });
    unsub();
    expect(seenPercents).toEqual([20, 20]);
  });

  it("4. Native & client search pipelines eliminate executor starvation, duplicate Spotify fetches & sequential blocking", () => {
    const ytJava = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/soundify/app/media/YouTubeDirectPlugin.java"),
      "utf8",
    );
    expect(ytJava).toContain("SEARCH_EXECUTOR = Executors.newCachedThreadPool()");
    expect(ytJava).toContain("SEARCH_QUERY_CACHE");
    expect(ytJava).not.toContain("f.get(4500, TimeUnit.MILLISECONDS)");

    const apiTs = fs.readFileSync(path.resolve(__dirname, "../lib/api.ts"), "utf8");
    expect(apiTs).toContain("onPartialResults?:");
    expect(apiTs).toContain("__sfExtSearchCache");

    const searchPage = fs.readFileSync(path.resolve(__dirname, "../app/search/page.tsx"), "utf8");
    expect(searchPage).toContain("onPartialResults:");
    expect(searchPage).toContain("180");
  });
});
