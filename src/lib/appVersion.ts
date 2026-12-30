/**
 * Single Source of Truth for Soundify Android Application Version.
 * Automatically kept in sync with package.json, android/app/build.gradle, and public/sw.js
 * via `scripts/bump-version.mjs`.
 */
export const APP_VERSION = "1.4.13";
export const APP_BUILD_NUMBER = 214;
export const APP_CHANNEL = "Android";

/**
 * Minimum version enforced by Soundify Backend (v1.0.15+)
 * Lower versions receive HTTP 426 Upgrade Required.
 */
export const MIN_SERVER_SUPPORTED_VERSION = "1.0.15";

export interface AppUpdateRequiredInfo {
  minSupportedVersion?: string;
  message?: string;
  messageFa?: string;
  messageEn?: string;
}

type UpdateListener = (info: AppUpdateRequiredInfo) => void;
const updateListeners = new Set<UpdateListener>();
let latestUpdateInfo: AppUpdateRequiredInfo | null = null;

export function triggerAppUpdateRequired(info: AppUpdateRequiredInfo): void {
  latestUpdateInfo = info;
  updateListeners.forEach((fn) => {
    try {
      fn(info);
    } catch {}
  });
}

export function subscribeAppUpdateRequired(fn: UpdateListener): () => void {
  updateListeners.add(fn);
  if (latestUpdateInfo) {
    try {
      fn(latestUpdateInfo);
    } catch {}
  }
  return () => {
    updateListeners.delete(fn);
  };
}

export function getLatestAppUpdateInfo(): AppUpdateRequiredInfo | null {
  return latestUpdateInfo;
}

export function clearAppUpdateRequired(): void {
  latestUpdateInfo = null;
}

export const GITHUB_RELEASES_API_URL =
  "https://api.github.com/repos/farzadzx1234/Soundify-Android/releases/latest";
export const GITHUB_RELEASES_LATEST_PAGE =
  "https://github.com/farzadzx1234/Soundify-Android/releases/latest";

export interface AppReleaseUpdateInfo {
  latestVersion: string;
  tagName: string;
  apkUrl: string;
  releasePageUrl: string;
  releaseNotes: string;
  assetName: string;
  assetSize: number;
  assetSha256: string | null;
  publishedAt: string | null;
  hasUpdate: boolean;
}

const DISMISSED_UPDATE_KEY = "soundify_dismissed_release_tag_v1";
const LAST_CHECK_CACHE_TTL_MS = 10 * 60 * 1000;
let cachedReleaseResult: { info: AppReleaseUpdateInfo; fetchedAt: number } | null = null;
const releaseListeners = new Set<(info: AppReleaseUpdateInfo | null) => void>();

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split(".")
      .map((n) => parseInt(n.replace(/[^\d].*$/, ""), 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function isTrustedReleaseUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    return (
      (u.hostname === "github.com" && u.pathname.startsWith("/farzadzx1234/Soundify-Android/")) ||
      u.hostname === "objects.githubusercontent.com" ||
      u.hostname.endsWith(".githubusercontent.com")
    );
  } catch {
    return false;
  }
}

export function getDismissedUpdateVersion(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(DISMISSED_UPDATE_KEY) || "";
  } catch {
    return "";
  }
}

export function dismissAvailableReleaseVersion(version: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DISMISSED_UPDATE_KEY, version.trim());
  } catch {}
}

export function subscribeAvailableRelease(fn: (info: AppReleaseUpdateInfo | null) => void): () => void {
  releaseListeners.add(fn);
  if (cachedReleaseResult?.info) {
    try {
      fn(cachedReleaseResult.info);
    } catch {}
  }
  return () => {
    releaseListeners.delete(fn);
  };
}

function notifyReleaseListeners(info: AppReleaseUpdateInfo | null): void {
  releaseListeners.forEach((fn) => {
    try {
      fn(info);
    } catch {}
  });
}

function normalizeSha256Hex(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().replace(/^sha256:/i, "").trim();
  return /^[a-f0-9]{64}$/i.test(clean) ? clean.toLowerCase() : null;
}

function buildUpdateInfo(raw: {
  latestVersion: string;
  tagName?: string;
  apkUrl?: string;
  releasePageUrl?: string;
  releaseNotes?: string;
  assetName?: string;
  assetSize?: number;
  assetSha256?: string | null;
  publishedAt?: string | null;
}): AppReleaseUpdateInfo | null {
  const cleanVer = (raw.latestVersion || "").replace(/^v/i, "").trim();
  if (!cleanVer) return null;
  const pageUrl =
    raw.releasePageUrl && isTrustedReleaseUrl(raw.releasePageUrl)
      ? raw.releasePageUrl
      : GITHUB_RELEASES_LATEST_PAGE;
  const apkUrl =
    raw.apkUrl && isTrustedReleaseUrl(raw.apkUrl) ? raw.apkUrl : pageUrl;
  return {
    latestVersion: cleanVer,
    tagName: raw.tagName || `v${cleanVer}`,
    apkUrl,
    releasePageUrl: pageUrl,
    releaseNotes: raw.releaseNotes || "",
    assetName: raw.assetName || `Soundify-v${cleanVer}.apk`,
    assetSize: typeof raw.assetSize === "number" ? raw.assetSize : 0,
    assetSha256: normalizeSha256Hex(raw.assetSha256),
    publishedAt: raw.publishedAt ?? null,
    hasUpdate: compareSemver(cleanVer, APP_VERSION) > 0,
  };
}

export function clearCachedReleaseUpdate(): void {
  cachedReleaseResult = null;
}

export function isStaleReleaseHttpError(message: string | null | undefined): boolean {
  if (!message) return false;
  return /\bHTTP\s+(?:404|410)\b/i.test(message);
}

export async function checkGitHubReleaseUpdate(
  options?: { force?: boolean; backendBaseUrl?: string },
): Promise<AppReleaseUpdateInfo | null> {
  const now = Date.now();
  if (!options?.force && cachedReleaseResult && now - cachedReleaseResult.fetchedAt < LAST_CHECK_CACHE_TTL_MS) {
    return cachedReleaseResult.info;
  }

  const tryGithubDirect = async (): Promise<AppReleaseUpdateInfo | null> => {
    const res = await fetch(GITHUB_RELEASES_API_URL, {
      cache: "no-store",
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      body?: string;
      published_at?: string;
      assets?: Array<{ name?: string; size?: number; digest?: string; browser_download_url?: string }>;
    };
    const tag = (json.tag_name || "").trim();
    const ver = tag.replace(/^v/i, "").trim();
    if (!ver) return null;
    const apkAsset = (json.assets || []).find(
      (a) => typeof a?.browser_download_url === "string" && a.browser_download_url.toLowerCase().endsWith(".apk"),
    );
    const bodyText = typeof json.body === "string" ? json.body : "";
    const bodyShaMatch = bodyText.match(/sha-?256[:\s`*]+([a-f0-9]{64})/i);
    const resolvedSha256 = apkAsset?.digest ?? bodyShaMatch?.[1] ?? null;
    return buildUpdateInfo({
      latestVersion: ver,
      tagName: tag,
      apkUrl: apkAsset?.browser_download_url,
      releasePageUrl: json.html_url,
      releaseNotes: bodyText,
      assetName: apkAsset?.name,
      assetSize: apkAsset?.size,
      assetSha256: resolvedSha256,
      publishedAt: json.published_at || null,
    });
  };

  const tryBackendRelay = async (): Promise<AppReleaseUpdateInfo | null> => {
    const base = (options?.backendBaseUrl ?? "").replace(/\/+$/, "");
    const url = `${base}/api/mobile/v1/app-update`;
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      ok?: boolean;
      latestVersion?: string;
      tagName?: string;
      apkUrl?: string;
      releasePageUrl?: string;
      releaseNotes?: string;
      assetName?: string;
      assetSize?: number;
      assetSha256?: string | null;
      publishedAt?: string | null;
    };
    if (!json.ok || !json.latestVersion) return null;
    return buildUpdateInfo({
      latestVersion: json.latestVersion,
      tagName: json.tagName,
      apkUrl: json.apkUrl,
      releasePageUrl: json.releasePageUrl,
      releaseNotes: json.releaseNotes,
      assetName: json.assetName,
      assetSize: json.assetSize,
      assetSha256: json.assetSha256,
      publishedAt: json.publishedAt,
    });
  };

  let info: AppReleaseUpdateInfo | null = null;
  try {
    info = await tryGithubDirect();
  } catch {}
  if (!info) {
    try {
      info = await tryBackendRelay();
    } catch {}
  }

  if (info) {
    cachedReleaseResult = { info, fetchedAt: Date.now() };
    notifyReleaseListeners(info);
  }
  return info;
}

export type AppUpdateDownloadPhase =
  | "idle"
  | "connecting"
  | "downloading"
  | "verifying"
  | "ready"
  | "permission_required"
  | "installing"
  | "error";

export interface AppUpdateDownloadState {
  phase: AppUpdateDownloadPhase;
  targetVersion: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSecond: number;
  errorMessage: string | null;
  resumed?: boolean;
  resumedFromBytes?: number;
}

interface NativeAppUpdaterPlugin {
  downloadApk?: (options: {
    url: string;
    fileName?: string;
    expectedBytes?: number;
    expectedSha256?: string;
    autoInstall?: boolean;
  }) => Promise<{
    downloaded?: boolean;
    cancelled?: boolean;
    fileSize?: number;
    sha256?: string;
    sha256Verified?: boolean;
    canInstall?: boolean;
    installerStarted?: boolean;
    needsPermission?: boolean;
  }>;
  cancelDownload?: () => Promise<{ cancelled?: boolean }>;
  installDownloadedApk?: () => Promise<{ started?: boolean; needsPermission?: boolean }>;
  canRequestInstallPermission?: () => Promise<{ granted?: boolean }>;
  openInstallPermissionSettings?: () => Promise<{ opened?: boolean }>;
  addListener?: (
    eventName: "updateDownloadProgress",
    cb: (ev: {
      state?: string;
      downloadedBytes?: number;
      totalBytes?: number;
      percent?: number;
      bytesPerSecond?: number;
      error?: string;
      resumed?: boolean;
      resumedFromBytes?: number;
    }) => void,
  ) => Promise<{ remove?: () => Promise<void> }> | { remove?: () => void };
}

function getNativeAppUpdaterPlugin(): NativeAppUpdaterPlugin | null {
  if (typeof window === "undefined") return null;
  const plugins = (window as unknown as { Capacitor?: { Plugins?: Record<string, unknown> } })
    .Capacitor?.Plugins;
  return (plugins?.AppUpdater as NativeAppUpdaterPlugin) || null;
}

export function isInAppUpdaterSupported(): boolean {
  const plugin = getNativeAppUpdaterPlugin();
  return Boolean(plugin?.downloadApk);
}

const initialDownloadState: AppUpdateDownloadState = {
  phase: "idle",
  targetVersion: "",
  downloadedBytes: 0,
  totalBytes: 0,
  percent: 0,
  bytesPerSecond: 0,
  errorMessage: null,
  resumed: false,
  resumedFromBytes: 0,
};

let downloadState: AppUpdateDownloadState = { ...initialDownloadState };
const downloadListeners = new Set<(state: AppUpdateDownloadState) => void>();
let nativeProgressSubscribed = false;
let subscribedPluginRef: NativeAppUpdaterPlugin | null = null;
let resumeInstallWatcherAttached = false;

function notifyDownloadListeners(): void {
  const snapshot = { ...downloadState };
  downloadListeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {}
  });
}

function setDownloadState(patch: Partial<AppUpdateDownloadState>): void {
  downloadState = { ...downloadState, ...patch };
  notifyDownloadListeners();
}

async function ensureNativeProgressSubscription(plugin: NativeAppUpdaterPlugin): Promise<void> {
  if ((nativeProgressSubscribed && subscribedPluginRef === plugin) || !plugin.addListener) return;
  nativeProgressSubscribed = true;
  subscribedPluginRef = plugin;
  try {
    const handle = plugin.addListener("updateDownloadProgress", (ev) => {
      const nextPhaseRaw = ev.state || "";
      if (nextPhaseRaw === "cancelled") {
        setDownloadState({
          ...initialDownloadState,
        });
        return;
      }
      const mappedPhase: AppUpdateDownloadPhase =
        nextPhaseRaw === "connecting" ||
        nextPhaseRaw === "downloading" ||
        nextPhaseRaw === "verifying" ||
        nextPhaseRaw === "ready" ||
        nextPhaseRaw === "permission_required" ||
        nextPhaseRaw === "installing" ||
        nextPhaseRaw === "error"
          ? nextPhaseRaw
          : downloadState.phase;

      const nextDownloaded =
        typeof ev.downloadedBytes === "number" ? ev.downloadedBytes : downloadState.downloadedBytes;
      const evTotal = typeof ev.totalBytes === "number" && ev.totalBytes > 0 ? ev.totalBytes : 0;
      const nextTotal =
        evTotal > 0 ? Math.max(evTotal, nextDownloaded) : downloadState.totalBytes;

      let nextPercent = typeof ev.percent === "number" ? ev.percent : downloadState.percent;
      if (nextPercent < 0 && nextTotal > 0 && nextDownloaded >= 0) {
        nextPercent = Math.min(99, Math.max(0, Math.floor((nextDownloaded * 100) / nextTotal)));
      }
      if (
        mappedPhase === "downloading" &&
        downloadState.phase === "downloading" &&
        nextPercent >= 0 &&
        downloadState.percent >= 0 &&
        nextPercent < downloadState.percent
      ) {
        nextPercent = downloadState.percent;
      }

      setDownloadState({
        phase: mappedPhase,
        downloadedBytes: nextDownloaded,
        totalBytes: nextTotal,
        percent: nextPercent,
        bytesPerSecond: typeof ev.bytesPerSecond === "number" ? ev.bytesPerSecond : downloadState.bytesPerSecond,
        errorMessage: mappedPhase === "error" ? (ev.error || "Download failed") : null,
        resumed: Boolean(ev.resumed),
        resumedFromBytes:
          typeof ev.resumedFromBytes === "number" ? ev.resumedFromBytes : downloadState.resumedFromBytes,
      });
    });
    if (handle && typeof (handle as Promise<unknown>).then === "function") {
      await handle;
    }
  } catch {
    nativeProgressSubscribed = false;
  }

  if (!resumeInstallWatcherAttached && typeof window !== "undefined") {
    resumeInstallWatcherAttached = true;
    const onAppForeground = () => {
      if (downloadState.phase !== "permission_required") return;
      const activePlugin = getNativeAppUpdaterPlugin();
      if (!activePlugin?.canRequestInstallPermission) return;
      void activePlugin
        .canRequestInstallPermission()
        .then((perm) => {
          if (perm?.granted && downloadState.phase === "permission_required") {
            setDownloadState({ phase: "ready", percent: 100, errorMessage: null });
            void installReadyApk();
          }
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onAppForeground);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") onAppForeground();
    });
  }
}

export function getAppUpdateDownloadState(): AppUpdateDownloadState {
  return { ...downloadState };
}

export function subscribeAppUpdateDownload(fn: (state: AppUpdateDownloadState) => void): () => void {
  downloadListeners.add(fn);
  try {
    fn({ ...downloadState });
  } catch {}
  return () => {
    downloadListeners.delete(fn);
  };
}

export function resetAppUpdateDownload(): void {
  if (
    downloadState.phase === "connecting" ||
    downloadState.phase === "downloading" ||
    downloadState.phase === "verifying" ||
    downloadState.phase === "installing" ||
    downloadState.phase === "ready" ||
    downloadState.phase === "permission_required"
  ) {
    return;
  }
  nativeProgressSubscribed = false;
  subscribedPluginRef = null;
  setDownloadState({ ...initialDownloadState });
}

export async function startInAppApkDownload(info: {
  apkUrl: string;
  releasePageUrl?: string;
  assetName?: string;
  assetSize?: number;
  assetSha256?: string | null;
  latestVersion?: string;
  backendBaseUrl?: string;
  _retryAttempt?: number;
}): Promise<{ mode: "native" | "browser"; started: boolean }> {
  const safeApkUrl = isTrustedReleaseUrl(info.apkUrl)
    ? info.apkUrl
    : info.releasePageUrl && isTrustedReleaseUrl(info.releasePageUrl)
      ? info.releasePageUrl
      : GITHUB_RELEASES_LATEST_PAGE;

  const plugin = getNativeAppUpdaterPlugin();
  if (!plugin?.downloadApk) {
    if (typeof window !== "undefined") {
      window.open(safeApkUrl, "_blank", "noopener,noreferrer");
    }
    return { mode: "browser", started: true };
  }

  const normalizedExpectedSha = normalizeSha256Hex(info.assetSha256);
  if (!normalizedExpectedSha) {
    setDownloadState({
      phase: "error",
      targetVersion: info.latestVersion || "",
      downloadedBytes: 0,
      totalBytes: typeof info.assetSize === "number" && info.assetSize > 0 ? info.assetSize : 0,
      percent: 0,
      bytesPerSecond: 0,
      errorMessage: "Missing APK SHA-256 digest; in-app install blocked",
    });
    return { mode: "native", started: false };
  }

  await ensureNativeProgressSubscription(plugin);

  // Never interrupt or restart an active download if the user reopened the update sheet
  if (
    downloadState.phase === "connecting" ||
    downloadState.phase === "downloading" ||
    downloadState.phase === "verifying" ||
    downloadState.phase === "installing"
  ) {
    return { mode: "native", started: true };
  }

  // Reuse already-verified ready APK for the same version instead of re-downloading
  if (
    downloadState.phase === "ready" &&
    (!info.latestVersion || !downloadState.targetVersion || downloadState.targetVersion === info.latestVersion)
  ) {
    await installReadyApk();
    return { mode: "native", started: true };
  }

  setDownloadState({
    phase: "connecting",
    targetVersion: info.latestVersion || "",
    downloadedBytes: 0,
    totalBytes: typeof info.assetSize === "number" && info.assetSize > 0 ? info.assetSize : 0,
    percent: 0,
    bytesPerSecond: 0,
    errorMessage: null,
  });

  try {
    const res = await plugin.downloadApk({
      url: safeApkUrl,
      fileName: info.assetName || `Soundify-v${info.latestVersion || "latest"}.apk`,
      expectedBytes: info.assetSize || 0,
      expectedSha256: normalizedExpectedSha,
      autoInstall: true,
    });
    if (res?.cancelled) {
      setDownloadState({ ...initialDownloadState });
      return { mode: "native", started: false };
    }
    if (res?.needsPermission) {
      setDownloadState({
        phase: "permission_required",
        downloadedBytes: res.fileSize || downloadState.totalBytes,
        totalBytes: res.fileSize || downloadState.totalBytes,
        percent: 100,
        bytesPerSecond: 0,
        errorMessage: null,
      });
    } else if (res?.downloaded) {
      setDownloadState({
        phase: res.installerStarted ? "ready" : "ready",
        downloadedBytes: res.fileSize || downloadState.totalBytes,
        totalBytes: res.fileSize || downloadState.totalBytes,
        percent: 100,
        bytesPerSecond: 0,
        errorMessage: null,
      });
    }
    return { mode: "native", started: Boolean(res?.downloaded) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || "Download failed");
    const retryAttempt = info._retryAttempt ?? 0;
    // If the cached release tag was deleted/superseded (HTTP 404/410), automatically fetch the
    // newest GitHub release once and retry downloading it instead of looping on the dead URL.
    if (retryAttempt < 1 && isStaleReleaseHttpError(msg)) {
      clearCachedReleaseUpdate();
      const fresh = await checkGitHubReleaseUpdate({
        force: true,
        backendBaseUrl: info.backendBaseUrl,
      });
      if (fresh) {
        if (!fresh.hasUpdate) {
          setDownloadState({ ...initialDownloadState });
          return { mode: "native", started: false };
        }
        if (fresh.apkUrl && fresh.apkUrl !== safeApkUrl && normalizeSha256Hex(fresh.assetSha256)) {
          setDownloadState({ ...initialDownloadState });
          return startInAppApkDownload({
            apkUrl: fresh.apkUrl,
            releasePageUrl: fresh.releasePageUrl,
            assetName: fresh.assetName,
            assetSize: fresh.assetSize,
            assetSha256: fresh.assetSha256,
            latestVersion: fresh.latestVersion,
            backendBaseUrl: info.backendBaseUrl,
            _retryAttempt: retryAttempt + 1,
          });
        }
      }
    }
    setDownloadState({
      phase: "error",
      bytesPerSecond: 0,
      errorMessage: msg,
    });
    return { mode: "native", started: false };
  }
}

export async function cancelInAppApkDownload(): Promise<void> {
  const plugin = getNativeAppUpdaterPlugin();
  try {
    await plugin?.cancelDownload?.();
  } catch {}
  setDownloadState({ ...initialDownloadState });
}

export async function installReadyApk(): Promise<void> {
  const plugin = getNativeAppUpdaterPlugin();
  if (!plugin?.installDownloadedApk) return;
  try {
    const res = await plugin.installDownloadedApk();
    if (res?.needsPermission) {
      setDownloadState({ phase: "permission_required", errorMessage: null });
    } else if (res?.started) {
      setDownloadState({ phase: "ready", errorMessage: null });
    }
  } catch (err) {
    setDownloadState({
      phase: "error",
      errorMessage: err instanceof Error ? err.message : String(err || "Install failed"),
    });
  }
}

export async function openInstallPermissionSettings(): Promise<void> {
  const plugin = getNativeAppUpdaterPlugin();
  try {
    await plugin?.openInstallPermissionSettings?.();
  } catch {}
}
