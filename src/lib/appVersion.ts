/**
 * Single Source of Truth for Soundify Android Application Version.
 * Automatically kept in sync with package.json, android/app/build.gradle, and public/sw.js
 * via `scripts/bump-version.mjs`.
 */
export const APP_VERSION = "1.1.38";
export const APP_BUILD_NUMBER = 89;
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

function buildUpdateInfo(raw: {
  latestVersion: string;
  tagName?: string;
  apkUrl?: string;
  releasePageUrl?: string;
  releaseNotes?: string;
  assetName?: string;
  assetSize?: number;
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
    publishedAt: raw.publishedAt ?? null,
    hasUpdate: compareSemver(cleanVer, APP_VERSION) > 0,
  };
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
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      body?: string;
      published_at?: string;
      assets?: Array<{ name?: string; size?: number; browser_download_url?: string }>;
    };
    const tag = (json.tag_name || "").trim();
    const ver = tag.replace(/^v/i, "").trim();
    if (!ver) return null;
    const apkAsset = (json.assets || []).find(
      (a) => typeof a?.browser_download_url === "string" && a.browser_download_url.toLowerCase().endsWith(".apk"),
    );
    return buildUpdateInfo({
      latestVersion: ver,
      tagName: tag,
      apkUrl: apkAsset?.browser_download_url,
      releasePageUrl: json.html_url,
      releaseNotes: typeof json.body === "string" ? json.body : "",
      assetName: apkAsset?.name,
      assetSize: apkAsset?.size,
      publishedAt: json.published_at || null,
    });
  };

  const tryBackendRelay = async (): Promise<AppReleaseUpdateInfo | null> => {
    const base = (options?.backendBaseUrl ?? "").replace(/\/+$/, "");
    const url = `${base}/api/mobile/v1/app-update`;
    const res = await fetch(url, {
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
